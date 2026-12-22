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
import { isCoarseOrNarrowHorizontalOnly } from "../hooks/useDockPosition.ts";
import {
  DOCK_SLOT_META,
  isCompactSlot,
  isDockSlot,
  isStatusSlot,
  type CompactSlot,
  type DockSlot,
  type StatusSlot,
} from "./dockSlots.ts";

export type ActivityBarMode = OverlayActivityBarMode;
export type DefaultCommentMode = OverlayCommentMode;
export type StatusVisibility = OverlayStatusVisibility;
export type LayoutBucket = "desktop" | "compact";
export type PlacementTarget = "dock" | "status";

export interface ResolvedOverlayPrefs {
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

const DEFAULT_QUICK_REACTIONS: readonly string[] = ["👍"];
const DEFAULT_STALE_RUN_MINUTES = 10;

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
  quickReactions: DEFAULT_QUICK_REACTIONS,
  staleRunMinutes: DEFAULT_STALE_RUN_MINUTES,
};

function normalizeStaleRunMinutes(raw: unknown): number | undefined {
  if (typeof raw !== "number" || !Number.isFinite(raw) || raw < 0) {
    return undefined;
  }
  return Math.min(240, Math.round(raw));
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

function isActivityBarMode(raw: unknown): raw is ActivityBarMode {
  return raw === "sweep" || raw === "pulse" || raw === "calm" || raw === "off";
}

function isCommentMode(raw: unknown): raw is DefaultCommentMode {
  return raw === "note" || raw === "ask";
}

function isStatusVisibility(raw: unknown): raw is StatusVisibility {
  return (
    raw === "visible" ||
    raw === "active" ||
    raw === "tucked" ||
    raw === "hidden"
  );
}

function oppositeCompact(slot: CompactSlot): CompactSlot {
  return slot === "tc" ? "bc" : "tc";
}

function normalizeAttachToFrame(raw: unknown): boolean {
  return typeof raw === "boolean" ? raw : DEFAULT_PREFS.desktop.attachToFrame;
}

function resolveDesktopStatusSlot(
  dockSlot: DockSlot,
  rawStatus: StatusSlot,
): StatusSlot {
  if (dockSlot === rawStatus) {
    return dockSlot.startsWith("t") ? "bc" : "tc";
  }
  return rawStatus;
}

function normalizeDesktopPair(raw: OverlayPreferences["desktop"]): {
  readonly dockSlot: DockSlot;
  readonly statusSlot: StatusSlot;
  readonly statusVisibility: StatusVisibility;
  readonly attachToFrame: boolean;
} {
  const dockSlot = isDockSlot(raw?.dockSlot)
    ? raw.dockSlot
    : DEFAULT_PREFS.desktop.dockSlot;
  const rawStatus = isStatusSlot(raw?.statusSlot)
    ? raw.statusSlot
    : DEFAULT_PREFS.desktop.statusSlot;
  const statusVisibility = isStatusVisibility(raw?.statusVisibility)
    ? raw.statusVisibility
    : DEFAULT_PREFS.desktop.statusVisibility;
  return {
    dockSlot,
    statusSlot: resolveDesktopStatusSlot(dockSlot, rawStatus),
    statusVisibility,
    attachToFrame: normalizeAttachToFrame(raw?.attachToFrame),
  };
}

function normalizeCompactPair(raw: OverlayPreferences["compact"]): {
  readonly dockSlot: CompactSlot;
  readonly statusSlot: CompactSlot;
  readonly statusVisibility: StatusVisibility;
} {
  const dockSlot = isCompactSlot(raw?.dockSlot)
    ? raw.dockSlot
    : DEFAULT_PREFS.compact.dockSlot;
  const statusSlot = isCompactSlot(raw?.statusSlot)
    ? raw.statusSlot
    : DEFAULT_PREFS.compact.statusSlot;
  const statusVisibility = isStatusVisibility(raw?.statusVisibility)
    ? raw.statusVisibility
    : DEFAULT_PREFS.compact.statusVisibility;
  if (dockSlot !== statusSlot) {
    return { dockSlot, statusSlot, statusVisibility };
  }
  return {
    dockSlot,
    statusSlot: oppositeCompact(dockSlot),
    statusVisibility,
  };
}

export function normalizeOverlayPrefs(
  raw: OverlayPreferences | undefined | null,
): ResolvedOverlayPrefs {
  const activityBar = isActivityBarMode(raw?.activityBar)
    ? raw.activityBar
    : DEFAULT_PREFS.activityBar;
  const defaultCommentMode = isCommentMode(raw?.defaultCommentMode)
    ? raw.defaultCommentMode
    : DEFAULT_PREFS.defaultCommentMode;
  const quickReactions =
    normalizeQuickReactions(raw?.quickReactions) ??
    DEFAULT_PREFS.quickReactions;
  const staleRunMinutes =
    normalizeStaleRunMinutes(readRecordProp(raw, "staleRunMinutes")) ??
    DEFAULT_PREFS.staleRunMinutes;
  return {
    desktop: normalizeDesktopPair(raw?.desktop),
    compact: normalizeCompactPair(raw?.compact),
    activityBar,
    defaultCommentMode,
    quickReactions,
    staleRunMinutes,
  };
}

function readRecordProp(obj: unknown, key: string): unknown {
  if (typeof obj !== "object" || obj === null) return undefined;
  return Reflect.get(obj, key);
}

function parseDesktopBucket(raw: unknown): OverlayPreferences["desktop"] {
  const dockSlot = readRecordProp(raw, "dockSlot");
  const statusSlot = readRecordProp(raw, "statusSlot");
  const statusVisibility = readRecordProp(raw, "statusVisibility");
  const attachToFrame = readRecordProp(raw, "attachToFrame");
  const out: NonNullable<OverlayPreferences["desktop"]> = {};
  if (isDockSlot(dockSlot)) out.dockSlot = dockSlot;
  if (isStatusSlot(statusSlot)) out.statusSlot = statusSlot;
  if (isStatusVisibility(statusVisibility)) {
    out.statusVisibility = statusVisibility;
  }
  if (typeof attachToFrame === "boolean") out.attachToFrame = attachToFrame;
  return out.dockSlot ||
    out.statusSlot ||
    out.statusVisibility ||
    out.attachToFrame !== undefined
    ? out
    : undefined;
}

function parseCompactBucket(raw: unknown): OverlayPreferences["compact"] {
  const dockSlot = readRecordProp(raw, "dockSlot");
  const statusSlot = readRecordProp(raw, "statusSlot");
  const statusVisibility = readRecordProp(raw, "statusVisibility");
  const out: NonNullable<OverlayPreferences["compact"]> = {};
  if (isCompactSlot(dockSlot)) out.dockSlot = dockSlot;
  if (isCompactSlot(statusSlot)) out.statusSlot = statusSlot;
  if (isStatusVisibility(statusVisibility)) {
    out.statusVisibility = statusVisibility;
  }
  return out.dockSlot || out.statusSlot || out.statusVisibility
    ? out
    : undefined;
}

export function parseOverlayPrefsFromConfigPayload(
  raw: unknown,
): OverlayPreferences | null {
  const configObj = readRecordProp(raw, "config");
  const source =
    typeof configObj === "object" && configObj !== null ? configObj : raw;
  const overlay = readRecordProp(source, "overlay");
  if (typeof overlay !== "object" || overlay === null) return null;
  const activityBar = readRecordProp(overlay, "activityBar");
  const defaultCommentMode = readRecordProp(overlay, "defaultCommentMode");
  const quickReactions = normalizeQuickReactions(
    readRecordProp(overlay, "quickReactions"),
  );
  const staleRunMinutes = normalizeStaleRunMinutes(
    readRecordProp(overlay, "staleRunMinutes"),
  );
  const parsed: OverlayPreferences = {
    desktop: parseDesktopBucket(readRecordProp(overlay, "desktop")),
    compact: parseCompactBucket(readRecordProp(overlay, "compact")),
    ...(isActivityBarMode(activityBar) ? { activityBar } : {}),
    ...(isCommentMode(defaultCommentMode) ? { defaultCommentMode } : {}),
    ...(Array.isArray(quickReactions) ? { quickReactions } : {}),
  };
  if (staleRunMinutes !== undefined) {
    Reflect.set(parsed, "staleRunMinutes", staleRunMinutes);
  }
  return parsed;
}

export function resolveNextDesktopSlots(
  cur: ResolvedOverlayPrefs["desktop"],
  target: PlacementTarget,
  nextSlot: DockSlot,
): ResolvedOverlayPrefs["desktop"] {
  if (target === "status") {
    if (!isStatusSlot(nextSlot)) return cur;
    if (nextSlot !== cur.dockSlot) {
      return { ...cur, statusSlot: nextSlot };
    }
    return { ...cur, dockSlot: cur.statusSlot, statusSlot: nextSlot };
  }
  if (nextSlot !== cur.statusSlot) {
    return { ...cur, dockSlot: nextSlot };
  }
  if (isStatusSlot(cur.dockSlot)) {
    return { ...cur, dockSlot: nextSlot, statusSlot: cur.dockSlot };
  }
  return {
    ...cur,
    dockSlot: nextSlot,
    statusSlot: nextSlot.startsWith("t") ? "bc" : "tc",
  };
}

export function resolveNextCompactSlots(
  target: PlacementTarget,
  nextSlot: CompactSlot,
  cur: ResolvedOverlayPrefs["compact"] = DEFAULT_PREFS.compact,
): ResolvedOverlayPrefs["compact"] {
  if (target === "status") {
    return {
      ...cur,
      dockSlot: oppositeCompact(nextSlot),
      statusSlot: nextSlot,
    };
  }
  return { ...cur, dockSlot: nextSlot, statusSlot: oppositeCompact(nextSlot) };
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
  for (const listener of listeners) {
    listener();
  }
}

interface OverlayPreferencesPatch {
  desktop?: {
    dockSlot?: DockSlot | null;
    statusSlot?: StatusSlot;
    statusVisibility?: StatusVisibility;
    attachToFrame?: boolean;
  };
  compact?: OverlayPreferences["compact"];
  activityBar?: OverlayPreferences["activityBar"];
  defaultCommentMode?: OverlayPreferences["defaultCommentMode"];
  quickReactions?: OverlayPreferences["quickReactions"];
  staleRunMinutes?: number;
}

function persistPatchToHub(patch: OverlayPreferencesPatch): void {
  if (typeof fetch !== "function") return;
  const url = `${activeHubBase}/api/config`;
  void fetch(url, {
    method: "PATCH",
    headers: {
      "Content-Type": "application/json",
      Accept: "application/json",
    },
    body: JSON.stringify({ overlay: patch }),
  }).catch(() => {
    // Non-fatal in offline/static test pages
  });
}

export function initOverlayPrefs(options: {
  readonly initial?: OverlayPreferences;
  readonly hubBase?: string;
}): void {
  activeHubBase = options.hubBase ?? "";
  if (options.initial) {
    desktopDockExplicit = isDockSlot(options.initial.desktop?.dockSlot);
    currentPrefs = normalizeOverlayPrefs(options.initial);
    emitChange();
    return;
  }
  if (typeof fetch !== "function") return;
  void fetch(`${activeHubBase}/api/config`, {
    headers: { Accept: "application/json" },
  })
    .then((res) => (res.ok ? res.json() : null))
    .then((raw: unknown) => {
      const parsed = parseOverlayPrefsFromConfigPayload(raw);
      if (!parsed) return;
      desktopDockExplicit = isDockSlot(parsed.desktop?.dockSlot);
      currentPrefs = normalizeOverlayPrefs(parsed);
      emitChange();
    })
    .catch(() => {
      // Offline or standalone harness without /api/config
    });
}

export function applyServerOverlayPrefs(
  overlay: OverlayPreferences | undefined | null,
): void {
  desktopDockExplicit = isDockSlot(overlay?.desktop?.dockSlot);
  currentPrefs = normalizeOverlayPrefs(overlay);
  emitChange();
}

export function isDesktopDockExplicit(): boolean {
  return desktopDockExplicit;
}

export function clearDesktopDockOverride(): ResolvedOverlayPrefs {
  desktopDockExplicit = false;
  const nextDesktop = normalizeDesktopPair({
    statusSlot: currentPrefs.desktop.statusSlot,
    statusVisibility: currentPrefs.desktop.statusVisibility,
  });
  currentPrefs = { ...currentPrefs, desktop: nextDesktop };
  emitChange();
  persistPatchToHub({
    desktop: {
      dockSlot: null,
      statusSlot: nextDesktop.statusSlot,
      statusVisibility: nextDesktop.statusVisibility,
    },
  });
  return currentPrefs;
}

export function readOverlayPrefs(): ResolvedOverlayPrefs {
  return currentPrefs;
}

export function subscribeOverlayPrefs(listener: () => void): () => void {
  listeners.add(listener);
  return (): void => {
    listeners.delete(listener);
  };
}

export function readActiveDockSlot(
  viewportWidth?: number,
  viewportHeight?: number,
): DockSlot {
  const bucket = resolveLayoutBucket(viewportWidth, viewportHeight);
  return bucket === "compact"
    ? currentPrefs.compact.dockSlot
    : currentPrefs.desktop.dockSlot;
}

export function readActiveStatusSlot(
  viewportWidth?: number,
  viewportHeight?: number,
): StatusSlot {
  const bucket = resolveLayoutBucket(viewportWidth, viewportHeight);
  return bucket === "compact"
    ? currentPrefs.compact.statusSlot
    : currentPrefs.desktop.statusSlot;
}

export function readActiveStatusVisibility(
  viewportWidth?: number,
  viewportHeight?: number,
): StatusVisibility {
  const bucket = resolveLayoutBucket(viewportWidth, viewportHeight);
  return bucket === "compact"
    ? currentPrefs.compact.statusVisibility
    : currentPrefs.desktop.statusVisibility;
}

export function setStatusVisibility(
  bucket: LayoutBucket,
  visibility: StatusVisibility,
): ResolvedOverlayPrefs {
  if (bucket === "compact") {
    const nextCompact = {
      ...currentPrefs.compact,
      statusVisibility: visibility,
    };
    currentPrefs = { ...currentPrefs, compact: nextCompact };
    emitChange();
    persistPatchToHub({ compact: { statusVisibility: visibility } });
    return currentPrefs;
  }
  const nextDesktop = { ...currentPrefs.desktop, statusVisibility: visibility };
  currentPrefs = { ...currentPrefs, desktop: nextDesktop };
  emitChange();
  persistPatchToHub({ desktop: { statusVisibility: visibility } });
  return currentPrefs;
}

export function setBarPlacementSlot(options: {
  readonly bucket: LayoutBucket;
  readonly target: PlacementTarget;
  readonly slot: DockSlot;
}): ResolvedOverlayPrefs {
  const { bucket, target, slot } = options;
  if (bucket === "compact") {
    const compactSlot: CompactSlot = slot.startsWith("t") ? "tc" : "bc";
    const nextCompact = resolveNextCompactSlots(
      target,
      compactSlot,
      currentPrefs.compact,
    );
    currentPrefs = { ...currentPrefs, compact: nextCompact };
    emitChange();
    persistPatchToHub({ compact: { ...nextCompact } });
    return currentPrefs;
  }
  const nextDesktop = resolveNextDesktopSlots(
    currentPrefs.desktop,
    target,
    slot,
  );
  const dockSlotChanged =
    nextDesktop.dockSlot !== currentPrefs.desktop.dockSlot;
  if (target === "dock" || dockSlotChanged) {
    desktopDockExplicit = true;
  }
  currentPrefs = { ...currentPrefs, desktop: nextDesktop };
  emitChange();
  if (target === "status" && !desktopDockExplicit) {
    persistPatchToHub({
      desktop: {
        statusSlot: nextDesktop.statusSlot,
        statusVisibility: nextDesktop.statusVisibility,
      },
    });
  } else {
    persistPatchToHub({ desktop: { ...nextDesktop } });
  }
  return currentPrefs;
}

export function setAttachToFrame(enabled: boolean): ResolvedOverlayPrefs {
  const nextDesktop = { ...currentPrefs.desktop, attachToFrame: enabled };
  currentPrefs = { ...currentPrefs, desktop: nextDesktop };
  emitChange();
  persistPatchToHub({ desktop: { attachToFrame: enabled } });
  return currentPrefs;
}

export function setActivityBarMode(
  mode: ActivityBarMode,
): ResolvedOverlayPrefs {
  currentPrefs = { ...currentPrefs, activityBar: mode };
  emitChange();
  persistPatchToHub({ activityBar: mode });
  return currentPrefs;
}

export function setDefaultCommentMode(
  mode: DefaultCommentMode,
): ResolvedOverlayPrefs {
  currentPrefs = { ...currentPrefs, defaultCommentMode: mode };
  emitChange();
  persistPatchToHub({ defaultCommentMode: mode });
  return currentPrefs;
}

export function readDefaultCommentMode(): DefaultCommentMode {
  return currentPrefs.defaultCommentMode;
}

export function setQuickReactions(
  emojis: readonly string[],
): ResolvedOverlayPrefs {
  const next = normalizeQuickReactions(emojis) ?? [];
  currentPrefs = { ...currentPrefs, quickReactions: next };
  emitChange();
  persistPatchToHub({ quickReactions: next });
  return currentPrefs;
}

export function readQuickReactions(): readonly string[] {
  return currentPrefs.quickReactions;
}

export function readStaleRunMinutes(): number {
  return currentPrefs.staleRunMinutes;
}

export function setStaleRunMinutes(minutes: number): ResolvedOverlayPrefs {
  const next =
    normalizeStaleRunMinutes(minutes) ?? DEFAULT_PREFS.staleRunMinutes;
  currentPrefs = { ...currentPrefs, staleRunMinutes: next };
  emitChange();
  persistPatchToHub({ staleRunMinutes: next });
  return currentPrefs;
}

export function toggleDockSlotEdge(
  viewportWidth?: number,
  viewportHeight?: number,
): DockSlot {
  const bucket = resolveLayoutBucket(viewportWidth, viewportHeight);
  if (bucket === "compact") {
    const next: CompactSlot =
      currentPrefs.compact.dockSlot === "bc" ? "tc" : "bc";
    setBarPlacementSlot({ bucket: "compact", target: "dock", slot: next });
    return next;
  }
  const cur = currentPrefs.desktop.dockSlot;
  const next: DockSlot =
    DOCK_SLOT_META[cur].orientation === "horizontal" ? "rm" : "bc";
  setBarPlacementSlot({ bucket: "desktop", target: "dock", slot: next });
  return next;
}
