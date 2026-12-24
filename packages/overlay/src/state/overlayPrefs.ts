/**
 * Persistent overlay preferences (Dock slot, Working status-bar slot for both
 * desktop and compact viewports, and Activity bar mode) backed by the hub's
 * `~/.config/pair/config.json` via `GET/PATCH /api/config` and live SSE sync.
 */
import type {
  OverlayActivityBarMode,
  OverlayCommentMode,
  OverlayPreferences,
  OverlayStatusVisibility,
} from "@ryansaxe/pair-protocol/overlay-types";
import { toRecord } from "../lib/decode.ts";
import {
  DOCK_SLOT_META,
  isCoarseOrNarrowHorizontalOnly,
  isCompactSlot,
  isDockSlot,
  isStatusSlot,
  type CompactSlot,
  type DockSlot,
  type StatusSlot,
} from "../dock/dockGeometry.ts";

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
  quickReactions: ["👍"],
  staleRunMinutes: 10,
};

const ACTIVITY_MODES = new Set<string>(["sweep", "pulse", "calm", "off"]);
const VISIBILITIES = new Set<string>(["visible", "active", "tucked", "hidden"]);
const isActivityBarMode = (raw: unknown): raw is ActivityBarMode =>
  typeof raw === "string" && ACTIVITY_MODES.has(raw);
const isCommentMode = (raw: unknown): raw is DefaultCommentMode =>
  raw === "note" || raw === "ask";
const isStatusVisibility = (raw: unknown): raw is StatusVisibility =>
  typeof raw === "string" && VISIBILITIES.has(raw);
const oppositeCompact = (slot: CompactSlot): CompactSlot =>
  slot === "tc" ? "bc" : "tc";

function normalizeStaleRunMinutes(raw: unknown): number | undefined {
  return typeof raw === "number" && Number.isFinite(raw) && raw >= 0
    ? Math.min(240, Math.round(raw))
    : undefined;
}

function normalizeQuickReactions(raw: unknown): readonly string[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const out: string[] = [];
  for (const item of raw) {
    if (typeof item !== "string") continue;
    const trimmed = item.trim();
    if (!trimmed || trimmed.length > 16 || out.includes(trimmed)) continue;
    out.push(trimmed);
    if (out.length >= 2) break;
  }
  return out;
}

const oppositeVerticalSlot = (slot: DockSlot): StatusSlot =>
  slot.startsWith("t") ? "bc" : "tc";

function normalizeDesktopPair(
  raw: OverlayPreferences["desktop"],
): ResolvedOverlayPrefs["desktop"] {
  const dockSlot = isDockSlot(raw?.dockSlot)
    ? raw.dockSlot
    : DEFAULT_PREFS.desktop.dockSlot;
  const rawStatus = isStatusSlot(raw?.statusSlot)
    ? raw.statusSlot
    : DEFAULT_PREFS.desktop.statusSlot;
  const statusSlot =
    dockSlot === rawStatus ? oppositeVerticalSlot(dockSlot) : rawStatus;
  return {
    dockSlot,
    statusSlot,
    statusVisibility: isStatusVisibility(raw?.statusVisibility)
      ? raw.statusVisibility
      : DEFAULT_PREFS.desktop.statusVisibility,
    attachToFrame:
      typeof raw?.attachToFrame === "boolean"
        ? raw.attachToFrame
        : DEFAULT_PREFS.desktop.attachToFrame,
  };
}

function normalizeCompactPair(
  raw: OverlayPreferences["compact"],
): ResolvedOverlayPrefs["compact"] {
  const dockSlot = isCompactSlot(raw?.dockSlot)
    ? raw.dockSlot
    : DEFAULT_PREFS.compact.dockSlot;
  const rawStatus = isCompactSlot(raw?.statusSlot)
    ? raw.statusSlot
    : DEFAULT_PREFS.compact.statusSlot;
  return {
    dockSlot,
    statusSlot: dockSlot === rawStatus ? oppositeCompact(dockSlot) : rawStatus,
    statusVisibility: isStatusVisibility(raw?.statusVisibility)
      ? raw.statusVisibility
      : DEFAULT_PREFS.compact.statusVisibility,
  };
}

function normalizeOverlayPrefs(
  raw: OverlayPreferences | undefined | null,
): ResolvedOverlayPrefs {
  if (!raw) return DEFAULT_PREFS;
  return {
    desktop: normalizeDesktopPair(raw.desktop),
    compact: normalizeCompactPair(raw.compact),
    activityBar: isActivityBarMode(raw.activityBar)
      ? raw.activityBar
      : DEFAULT_PREFS.activityBar,
    defaultCommentMode: isCommentMode(raw.defaultCommentMode)
      ? raw.defaultCommentMode
      : DEFAULT_PREFS.defaultCommentMode,
    quickReactions:
      normalizeQuickReactions(raw.quickReactions) ??
      DEFAULT_PREFS.quickReactions,
    staleRunMinutes:
      normalizeStaleRunMinutes(toRecord(raw)?.staleRunMinutes) ??
      DEFAULT_PREFS.staleRunMinutes,
  };
}

function parseDesktopBucket(raw: unknown): OverlayPreferences["desktop"] {
  const rec = toRecord(raw);
  if (!rec) return undefined;
  const out: NonNullable<OverlayPreferences["desktop"]> = {
    ...(isDockSlot(rec.dockSlot) ? { dockSlot: rec.dockSlot } : {}),
    ...(isStatusSlot(rec.statusSlot) ? { statusSlot: rec.statusSlot } : {}),
    ...(isStatusVisibility(rec.statusVisibility)
      ? { statusVisibility: rec.statusVisibility }
      : {}),
    ...(typeof rec.attachToFrame === "boolean"
      ? { attachToFrame: rec.attachToFrame }
      : {}),
  };
  return Object.keys(out).length > 0 ? out : undefined;
}

function parseCompactBucket(raw: unknown): OverlayPreferences["compact"] {
  const rec = toRecord(raw);
  if (!rec) return undefined;
  const out: NonNullable<OverlayPreferences["compact"]> = {
    ...(isCompactSlot(rec.dockSlot) ? { dockSlot: rec.dockSlot } : {}),
    ...(isCompactSlot(rec.statusSlot) ? { statusSlot: rec.statusSlot } : {}),
    ...(isStatusVisibility(rec.statusVisibility)
      ? { statusVisibility: rec.statusVisibility }
      : {}),
  };
  return Object.keys(out).length > 0 ? out : undefined;
}

export function parseOverlayPrefsFromConfigPayload(
  raw: unknown,
): OverlayPreferences | null {
  const top = toRecord(raw);
  const overlay = toRecord((toRecord(top?.config) ?? top)?.overlay);
  if (!overlay) return null;
  const quickReactions = normalizeQuickReactions(overlay.quickReactions);
  const staleRunMinutes = normalizeStaleRunMinutes(overlay.staleRunMinutes);
  const parsed: OverlayPreferences = {
    desktop: parseDesktopBucket(overlay.desktop),
    compact: parseCompactBucket(overlay.compact),
    ...(isActivityBarMode(overlay.activityBar)
      ? { activityBar: overlay.activityBar }
      : {}),
    ...(isCommentMode(overlay.defaultCommentMode)
      ? { defaultCommentMode: overlay.defaultCommentMode }
      : {}),
    ...(Array.isArray(quickReactions) ? { quickReactions } : {}),
  };
  if (staleRunMinutes !== undefined) {
    Reflect.set(parsed, "staleRunMinutes", staleRunMinutes);
  }
  return parsed;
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
const listeners = new Set<() => void>();

function emitChange(): void {
  for (const listener of listeners) listener();
}

function commitPrefs(
  next: ResolvedOverlayPrefs,
  patch: Record<string, unknown>,
): ResolvedOverlayPrefs {
  currentPrefs = next;
  emitChange();
  if (typeof fetch === "function") {
    void fetch(`${activeHubBase}/api/config`, {
      method: "PATCH",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json",
      },
      body: JSON.stringify({ overlay: patch }),
    }).catch(() => {});
  }
  return currentPrefs;
}

export function applyServerOverlayPrefs(
  overlay: OverlayPreferences | undefined | null,
): void {
  desktopDockExplicit = isDockSlot(overlay?.desktop?.dockSlot);
  currentPrefs = normalizeOverlayPrefs(overlay);
  emitChange();
}

export function initOverlayPrefs(options: {
  readonly initial?: OverlayPreferences;
  readonly hubBase?: string;
}): void {
  activeHubBase = options.hubBase ?? "";
  if (options.initial) {
    applyServerOverlayPrefs(options.initial);
    return;
  }
  if (typeof fetch !== "function") return;
  void fetch(`${activeHubBase}/api/config`, {
    headers: { Accept: "application/json" },
  })
    .then((res) => (res.ok ? res.json() : null))
    .then((raw: unknown) => {
      const parsed = parseOverlayPrefsFromConfigPayload(raw);
      if (parsed) applyServerOverlayPrefs(parsed);
    })
    .catch(() => {});
}

export const isDesktopDockExplicit = (): boolean => desktopDockExplicit;
export const readOverlayPrefs = (): ResolvedOverlayPrefs => currentPrefs;
export const readDefaultCommentMode = (): DefaultCommentMode =>
  currentPrefs.defaultCommentMode;
export const readQuickReactions = (): readonly string[] =>
  currentPrefs.quickReactions;
export const readStaleRunMinutes = (): number => currentPrefs.staleRunMinutes;

export function subscribeOverlayPrefs(listener: () => void): () => void {
  listeners.add(listener);
  return (): void => {
    listeners.delete(listener);
  };
}

export function clearDesktopDockOverride(): ResolvedOverlayPrefs {
  desktopDockExplicit = false;
  const nextDesktop = normalizeDesktopPair({
    statusSlot: currentPrefs.desktop.statusSlot,
    statusVisibility: currentPrefs.desktop.statusVisibility,
  });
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

export function setStatusVisibility(
  bucket: LayoutBucket,
  visibility: StatusVisibility,
): ResolvedOverlayPrefs {
  if (bucket === "compact") {
    return commitPrefs(
      {
        ...currentPrefs,
        compact: { ...currentPrefs.compact, statusVisibility: visibility },
      },
      { compact: { statusVisibility: visibility } },
    );
  }
  return commitPrefs(
    {
      ...currentPrefs,
      desktop: { ...currentPrefs.desktop, statusVisibility: visibility },
    },
    { desktop: { statusVisibility: visibility } },
  );
}

export function setBarPlacementSlot(options: {
  readonly bucket: LayoutBucket;
  readonly target: PlacementTarget;
  readonly slot: DockSlot;
}): ResolvedOverlayPrefs {
  const { bucket, target, slot } = options;
  if (bucket === "compact") {
    const compactSlot: CompactSlot = slot.startsWith("t") ? "tc" : "bc";
    const nextCompact =
      target === "status"
        ? {
            ...currentPrefs.compact,
            dockSlot: oppositeCompact(compactSlot),
            statusSlot: compactSlot,
          }
        : {
            ...currentPrefs.compact,
            dockSlot: compactSlot,
            statusSlot: oppositeCompact(compactSlot),
          };
    return commitPrefs(
      { ...currentPrefs, compact: nextCompact },
      { compact: { ...nextCompact } },
    );
  }
  const nextDesktop = resolveNextDesktopSlots(
    currentPrefs.desktop,
    target,
    slot,
  );
  if (
    target === "dock" ||
    nextDesktop.dockSlot !== currentPrefs.desktop.dockSlot
  ) {
    desktopDockExplicit = true;
  }
  const desktopPatch =
    target === "status" && !desktopDockExplicit
      ? {
          statusSlot: nextDesktop.statusSlot,
          statusVisibility: nextDesktop.statusVisibility,
        }
      : { ...nextDesktop };
  return commitPrefs(
    { ...currentPrefs, desktop: nextDesktop },
    { desktop: desktopPatch },
  );
}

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

export function setQuickReactions(
  emojis: readonly string[],
): ResolvedOverlayPrefs {
  const next = normalizeQuickReactions(emojis) ?? [];
  return commitPrefs(
    { ...currentPrefs, quickReactions: next },
    { quickReactions: next },
  );
}

export function setStaleRunMinutes(minutes: number): ResolvedOverlayPrefs {
  const next =
    normalizeStaleRunMinutes(minutes) ?? DEFAULT_PREFS.staleRunMinutes;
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
  let next: DockSlot;
  if (bucket === "compact") {
    next = oppositeCompact(currentPrefs.compact.dockSlot);
  } else {
    next =
      DOCK_SLOT_META[currentPrefs.desktop.dockSlot].orientation === "horizontal"
        ? "rm"
        : "bc";
  }
  setBarPlacementSlot({ bucket, target: "dock", slot: next });
  return next;
}
