/**
 * Persistent overlay preferences (Dock slot, Working status-bar slot for both
 * desktop and compact viewports, and Activity bar mode) backed by the hub's
 * `~/.config/pair/config.json` via `GET/PATCH /api/config` and live SSE sync.
 */
import { useSyncExternalStore } from "react";
import type {
  OverlayActivityBarMode,
  OverlayCommentMode,
  OverlayPreferences,
  OverlayStatusVisibility,
} from "@ryansaxe/pair-protocol/overlay-types";
import { getHubConfigStore } from "../hub/hubConnection.ts";
import { toRecord } from "../lib/decode.ts";
import {
  edgeOfSlot,
  frameSeamEdgeToSlot,
  isCoarseOrNarrowHorizontalOnly,
  isCompactSlot,
  isDockSlot,
  isStatusSlot,
  isVerticalEdge,
  resolveEffectiveDockSlot,
  type CompactSlot,
  type DockOrientation,
  type DockSize,
  type DockSlot,
  type FrameSeamEdge,
  type StatusSlot,
} from "../dock/dockGeometry.ts";
import { readVisualViewport, subscribeVisualViewport } from "../viewport.ts";
import { createListenerSet } from "./storeUtils.ts";

export type ActivityBarMode = OverlayActivityBarMode;
export type DefaultCommentMode = OverlayCommentMode;
export type StatusVisibility = OverlayStatusVisibility;
export type LayoutBucket = "desktop" | "compact";
export type PlacementTarget = "dock" | "status";

interface ResolvedOverlayPrefs {
  readonly desktop: {
    readonly dockSlot: DockSlot;
    readonly statusSlot: StatusSlot;
    readonly statusVisibility: StatusVisibility;
    readonly attachToFrame: boolean;
  };
  readonly compact: {
    readonly dockSlot: CompactSlot;
    readonly statusSlot: CompactSlot;
    readonly statusVisibility: StatusVisibility;
  };
  readonly activityBar: ActivityBarMode;
  readonly defaultCommentMode: DefaultCommentMode;
  readonly closeThreadOnSend: boolean;
  readonly quickReactions: readonly string[];
  readonly staleRunMinutes: number;
}

const DEFAULT_PREFS: ResolvedOverlayPrefs = {
  desktop: {
    dockSlot: "bc",
    statusSlot: "tc",
    statusVisibility: "visible",
    attachToFrame: true,
  },
  compact: { dockSlot: "bc", statusSlot: "tc", statusVisibility: "visible" },
  activityBar: "sweep",
  defaultCommentMode: "note",
  closeThreadOnSend: false,
  quickReactions: ["👍"],
  staleRunMinutes: 10,
};

const isOneOf =
  <T extends string>(...allowed: readonly T[]) =>
  (raw: unknown): raw is T =>
    allowed.some((item) => item === raw);
const isActivityBarMode = isOneOf<ActivityBarMode>(
  "sweep",
  "pulse",
  "calm",
  "off",
);
const isCommentMode = isOneOf<DefaultCommentMode>("note", "ask");
const isStatusVisibility = isOneOf<StatusVisibility>(
  "visible",
  "active",
  "tucked",
  "hidden",
);
const isBoolean = (raw: unknown): raw is boolean => typeof raw === "boolean";

const oppositeCompact = (slot: CompactSlot): CompactSlot =>
  slot === "tc" ? "bc" : "tc";
const oppositeVerticalSlot = (slot: DockSlot): CompactSlot =>
  slot.startsWith("t") ? "bc" : "tc";

function parseStaleRunMinutes(raw: unknown): number | undefined {
  return typeof raw === "number" && Number.isFinite(raw) && raw >= 0
    ? Math.min(240, Math.round(raw))
    : undefined;
}

function parseQuickReactions(raw: unknown): readonly string[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const emojis = raw
    .filter((item) => typeof item === "string")
    .map((item) => item.trim())
    .filter((item) => item && item.length <= 16);
  return [...new Set(emojis)].slice(0, 2);
}

type Guards<T> = { readonly [K in keyof T]?: (raw: unknown) => raw is T[K] };

/** Keeps the fields of `raw` that pass their guard, over the defaults. */
function mergeValid<T extends object>(
  defaults: T,
  raw: unknown,
  guards: Guards<T>,
): T {
  const merged = { ...defaults };
  const rec = toRecord(raw) ?? {};
  for (const key in guards) {
    const value = rec[key];
    if (guards[key]?.(value)) merged[key] = value;
  }
  return merged;
}

function resolveDesktop(raw: unknown): ResolvedOverlayPrefs["desktop"] {
  const prefs = mergeValid(DEFAULT_PREFS.desktop, raw, {
    dockSlot: isDockSlot,
    statusSlot: isStatusSlot,
    statusVisibility: isStatusVisibility,
    attachToFrame: isBoolean,
  });
  return prefs.dockSlot === prefs.statusSlot
    ? { ...prefs, statusSlot: oppositeVerticalSlot(prefs.dockSlot) }
    : prefs;
}

function resolveCompact(raw: unknown): ResolvedOverlayPrefs["compact"] {
  const prefs = mergeValid(DEFAULT_PREFS.compact, raw, {
    dockSlot: isCompactSlot,
    statusSlot: isCompactSlot,
    statusVisibility: isStatusVisibility,
  });
  return prefs.dockSlot === prefs.statusSlot
    ? { ...prefs, statusSlot: oppositeCompact(prefs.dockSlot) }
    : prefs;
}

function resolveOverlayPrefs(raw: unknown): ResolvedOverlayPrefs {
  const rec = toRecord(raw);
  return {
    ...mergeValid(DEFAULT_PREFS, rec, {
      activityBar: isActivityBarMode,
      defaultCommentMode: isCommentMode,
    }),
    closeThreadOnSend:
      typeof rec?.closeThreadOnSend === "boolean"
        ? rec.closeThreadOnSend
        : DEFAULT_PREFS.closeThreadOnSend,
    desktop: resolveDesktop(rec?.desktop),
    compact: resolveCompact(rec?.compact),
    quickReactions:
      parseQuickReactions(rec?.quickReactions) ?? DEFAULT_PREFS.quickReactions,
    staleRunMinutes:
      parseStaleRunMinutes(rec?.staleRunMinutes) ??
      DEFAULT_PREFS.staleRunMinutes,
  };
}

/**
 * The `overlay` section of a config payload, or null when it has none. Its
 * fields are checked when `applyServerOverlayPrefs` resolves them.
 */
export function parseOverlayPrefsFromConfigPayload(
  raw: unknown,
): OverlayPreferences | null {
  const top = toRecord(raw);
  return toRecord((toRecord(top?.config) ?? top)?.overlay);
}

function resolveNextDesktopSlots(
  cur: ResolvedOverlayPrefs["desktop"],
  target: PlacementTarget,
  nextSlot: DockSlot,
): ResolvedOverlayPrefs["desktop"] {
  if (target === "status") {
    if (!isStatusSlot(nextSlot)) return cur;
    return nextSlot === cur.dockSlot
      ? { ...cur, dockSlot: cur.statusSlot, statusSlot: nextSlot }
      : { ...cur, statusSlot: nextSlot };
  }
  if (nextSlot !== cur.statusSlot) return { ...cur, dockSlot: nextSlot };
  return {
    ...cur,
    dockSlot: nextSlot,
    statusSlot: isStatusSlot(cur.dockSlot)
      ? cur.dockSlot
      : oppositeVerticalSlot(nextSlot),
  };
}

export function resolveLayoutBucket(
  viewportWidth?: number,
  viewportHeight?: number,
): LayoutBucket {
  return isCoarseOrNarrowHorizontalOnly(viewportWidth, viewportHeight)
    ? "compact"
    : "desktop";
}

let currentPrefs: ResolvedOverlayPrefs = DEFAULT_PREFS;
let desktopDockExplicit = false;
let activeHubBase = "";
let unsubConfigStore: (() => void) | null = null;
const listeners = createListenerSet();

function commitPrefs(
  next: ResolvedOverlayPrefs,
  patch: Record<string, unknown>,
): ResolvedOverlayPrefs {
  currentPrefs = next;
  listeners.emit();
  if (typeof fetch === "function") {
    void getHubConfigStore(activeHubBase)
      .patchConfig({ overlay: patch })
      .catch(() => undefined);
  }
  return currentPrefs;
}

function applyServerOverlayPrefs(
  overlay: OverlayPreferences | undefined | null,
): void {
  desktopDockExplicit = isDockSlot(overlay?.desktop?.dockSlot);
  currentPrefs = resolveOverlayPrefs(overlay);
  listeners.emit();
}

export function initOverlayPrefs(options: {
  readonly initial?: OverlayPreferences;
  readonly hubBase?: string;
}): void {
  activeHubBase = options.hubBase ?? "";
  unsubConfigStore?.();
  const configStore = getHubConfigStore(activeHubBase);
  const syncFromConfig = (): void => {
    const parsed = parseOverlayPrefsFromConfigPayload(
      configStore.getSnapshot().raw,
    );
    if (parsed) applyServerOverlayPrefs(parsed);
  };
  unsubConfigStore = configStore.subscribe(syncFromConfig);
  if (options.initial) {
    applyServerOverlayPrefs(options.initial);
    return;
  }
  if (configStore.getSnapshot().loaded) {
    syncFromConfig();
    return;
  }
  void configStore.ensureLoaded();
}

export const isDesktopDockExplicit = (): boolean => desktopDockExplicit;
const readOverlayPrefs = (): ResolvedOverlayPrefs => currentPrefs;
export const readDefaultCommentMode = (): DefaultCommentMode =>
  currentPrefs.defaultCommentMode;
export const readCloseThreadOnSend = (): boolean =>
  currentPrefs.closeThreadOnSend;
export const readQuickReactions = (): readonly string[] =>
  currentPrefs.quickReactions;

export const subscribeOverlayPrefs = listeners.subscribe;

function clearDesktopDockOverride(): ResolvedOverlayPrefs {
  desktopDockExplicit = false;
  const { statusSlot, statusVisibility } = currentPrefs.desktop;
  const nextDesktop = resolveDesktop({ statusSlot, statusVisibility });
  return commitPrefs(
    { ...currentPrefs, desktop: nextDesktop },
    {
      desktop: {
        dockSlot: null,
        statusSlot: nextDesktop.statusSlot,
        statusVisibility: nextDesktop.statusVisibility,
      },
    },
  );
}

const activeBucketPrefs = (vw?: number, vh?: number) =>
  resolveLayoutBucket(vw, vh) === "compact"
    ? currentPrefs.compact
    : currentPrefs.desktop;

export const readActiveDockSlot = (vw?: number, vh?: number): DockSlot =>
  activeBucketPrefs(vw, vh).dockSlot;
export const readActiveStatusSlot = (vw?: number, vh?: number): StatusSlot =>
  activeBucketPrefs(vw, vh).statusSlot;
export const readActiveStatusVisibility = (
  vw?: number,
  vh?: number,
): StatusVisibility => activeBucketPrefs(vw, vh).statusVisibility;

export const setStatusVisibility = (
  bucket: LayoutBucket,
  statusVisibility: StatusVisibility,
): ResolvedOverlayPrefs =>
  commitPrefs(
    {
      ...currentPrefs,
      [bucket]: { ...currentPrefs[bucket], statusVisibility },
    },
    { [bucket]: { statusVisibility } },
  );

function setCompactSlot(
  target: PlacementTarget,
  slot: DockSlot,
): ResolvedOverlayPrefs {
  const chosen: CompactSlot = slot.startsWith("t") ? "tc" : "bc";
  const other = oppositeCompact(chosen);
  const compact = {
    ...currentPrefs.compact,
    dockSlot: target === "dock" ? chosen : other,
    statusSlot: target === "dock" ? other : chosen,
  };
  return commitPrefs({ ...currentPrefs, compact }, { compact });
}

function setDesktopSlot(
  target: PlacementTarget,
  slot: DockSlot,
): ResolvedOverlayPrefs {
  const desktop = resolveNextDesktopSlots(currentPrefs.desktop, target, slot);
  const { dockSlot, statusSlot, statusVisibility } = desktop;
  desktopDockExplicit ||=
    target === "dock" || dockSlot !== currentPrefs.desktop.dockSlot;
  return commitPrefs(
    { ...currentPrefs, desktop },
    {
      desktop:
        target === "status" && !desktopDockExplicit
          ? { statusSlot, statusVisibility }
          : desktop,
    },
  );
}

export const setBarPlacementSlot = (options: {
  readonly bucket: LayoutBucket;
  readonly target: PlacementTarget;
  readonly slot: DockSlot;
}): ResolvedOverlayPrefs =>
  options.bucket === "compact"
    ? setCompactSlot(options.target, options.slot)
    : setDesktopSlot(options.target, options.slot);

export const setAttachToFrame = (enabled: boolean): ResolvedOverlayPrefs =>
  commitPrefs(
    {
      ...currentPrefs,
      desktop: { ...currentPrefs.desktop, attachToFrame: enabled },
    },
    { desktop: { attachToFrame: enabled } },
  );

export const setActivityBarMode = (
  mode: ActivityBarMode,
): ResolvedOverlayPrefs =>
  commitPrefs({ ...currentPrefs, activityBar: mode }, { activityBar: mode });

export const setDefaultCommentMode = (
  mode: DefaultCommentMode,
): ResolvedOverlayPrefs =>
  commitPrefs(
    { ...currentPrefs, defaultCommentMode: mode },
    { defaultCommentMode: mode },
  );

export const setCloseThreadOnSend = (enabled: boolean): ResolvedOverlayPrefs =>
  commitPrefs(
    { ...currentPrefs, closeThreadOnSend: enabled },
    { closeThreadOnSend: enabled },
  );

export function setQuickReactions(
  emojis: readonly string[],
): ResolvedOverlayPrefs {
  const next = parseQuickReactions(emojis) ?? [];
  return commitPrefs(
    { ...currentPrefs, quickReactions: next },
    { quickReactions: next },
  );
}

export function setStaleRunMinutes(minutes: number): ResolvedOverlayPrefs {
  const next = parseStaleRunMinutes(minutes) ?? DEFAULT_PREFS.staleRunMinutes;
  return commitPrefs(
    { ...currentPrefs, staleRunMinutes: next },
    { staleRunMinutes: next },
  );
}

export function toggleDockSlotEdge(
  viewportWidth?: number,
  viewportHeight?: number,
): DockSlot {
  const bucket = resolveLayoutBucket(viewportWidth, viewportHeight);
  const desktopSlot = isVerticalEdge(edgeOfSlot(currentPrefs.desktop.dockSlot))
    ? "bc"
    : "rm";
  const slot =
    bucket === "compact"
      ? oppositeCompact(currentPrefs.compact.dockSlot)
      : desktopSlot;
  setBarPlacementSlot({ bucket, target: "dock", slot });
  return slot;
}

export const useOverlayPrefsLive = (): ResolvedOverlayPrefs =>
  useSyncExternalStore(
    subscribeOverlayPrefs,
    readOverlayPrefs,
    readOverlayPrefs,
  );

const computeActiveDockSlot = (): DockSlot => {
  const vp = readVisualViewport();
  return resolveEffectiveDockSlot(
    readActiveDockSlot(vp.width, vp.height),
    vp.width,
    vp.height,
  );
};

const subscribeActiveDockSlot = (listener: () => void): (() => void) => {
  const unsubPrefs = subscribeOverlayPrefs(listener);
  const unsubVp = subscribeVisualViewport(listener);
  return (): void => {
    unsubPrefs();
    unsubVp();
  };
};

export const useActiveDockSlot = (): DockSlot =>
  useSyncExternalStore(
    subscribeActiveDockSlot,
    computeActiveDockSlot,
    computeActiveDockSlot,
  );

export function commitFrameSeamEdge(edge: FrameSeamEdge): void {
  if (!readOverlayPrefs().desktop.attachToFrame) setAttachToFrame(true);
  if (edge === "right") {
    clearDesktopDockOverride();
    return;
  }
  setBarPlacementSlot({
    bucket: "desktop",
    target: "dock",
    slot: frameSeamEdgeToSlot(edge),
  });
}

export function toggleDockPlacementWithSeam(opts: {
  readonly bucket: LayoutBucket;
  readonly seamAttached: boolean;
  readonly seamAvailableEdges: readonly FrameSeamEdge[];
  readonly attachToFrame: boolean;
  readonly orientation: DockOrientation;
  readonly viewport: DockSize;
}): void {
  if (opts.seamAttached) {
    setBarPlacementSlot({ bucket: "desktop", target: "dock", slot: "bc" });
    return;
  }
  if (
    opts.bucket === "desktop" &&
    opts.attachToFrame &&
    opts.orientation === "horizontal" &&
    opts.seamAvailableEdges.includes("right")
  ) {
    clearDesktopDockOverride();
    return;
  }
  toggleDockSlotEdge(opts.viewport.w, opts.viewport.h);
}
