import type {
  OverlayCompactSlot,
  OverlayDockSlot,
  OverlayFrameEdge,
  OverlayStatusSlot,
} from "@ryansaxe/pair-protocol/overlay-types";
import {
  clampEdge,
  isCoarsePointer,
  isShortLandscapeTouchViewport,
  readLayoutViewportSize,
  readVisualViewport,
  ZERO_INSETS,
  type SafeInsets,
} from "../viewport.ts";

export { type SafeInsets } from "../viewport.ts";

export type DockSlot = OverlayDockSlot;
export type StatusSlot = OverlayStatusSlot;
export type CompactSlot = OverlayCompactSlot;
export type DockEdge = "top" | "right" | "left" | "bottom";
export type DockOrientation = "vertical" | "horizontal";
export type DockEdgeFlush = DockEdge | "none";
export type FrameSeamEdge = OverlayFrameEdge;

export interface DockCoord {
  x: number;
  y: number;
}
export interface DockSize {
  readonly w: number;
  readonly h: number;
}
export interface DockPlacement {
  readonly slot: DockSlot;
  readonly seamEdge: FrameSeamEdge | null;
  readonly edge: DockEdge;
  readonly orientation: DockOrientation;
  readonly slotKey: string;
}
export interface DockTranslateOptions {
  readonly coord: DockCoord;
  readonly orientation: DockOrientation;
  readonly slot: DockSlot;
  readonly edgeFlush: DockEdgeFlush;
  readonly frameSeamAttached: boolean;
  readonly size: DockSize;
  readonly safe: SafeInsets;
  readonly viewport: DockSize;
}
export interface SettledExpandedSizes {
  readonly compact: boolean;
  readonly bar: DockSize | null;
  readonly railH: number | null;
}
export interface FrameSeamSnapshot {
  readonly left: number;
  readonly right: number;
  readonly top: number;
  readonly bottom: number;
  readonly width: number;
  readonly height: number;
  readonly leftSpace: number;
  readonly rightSpace: number;
  readonly topSpace: number;
  readonly bottomSpace: number;
  readonly surfaceBg: string | null;
  readonly surfaceBorder?: string | null;
}
export interface FrameSeamSnapTarget {
  readonly snapshot: FrameSeamSnapshot;
  readonly availableEdges: readonly FrameSeamEdge[];
  readonly railWidth: number;
  readonly barHeight: number;
}

interface DockSlotMeta {
  readonly id: DockSlot;
  readonly edge: DockEdge;
  readonly shortLabel: string;
  readonly orientation: DockOrientation;
  readonly along: number;
}

const POS_ALONG = {
  left: 0.2,
  top: 0.2,
  center: 0.5,
  middle: 0.5,
  right: 0.8,
  bottom: 0.8,
} as const;
export const HIGH_PRIORITY_HOST_THRESHOLD = 80;
export const DOCK_ICON_PRIORITIES = {
  outline: 95,
  bell: 92,
  general: 85,
  switcher: 75,
  capture: 65,
  comments: 55,
  comment: 45,
  settings: 35,
  defaultHostAction: 50,
} as const;
export const DEFAULT_FRAME_SEAM_EDGES: readonly FrameSeamEdge[] = [
  "right",
  "left",
  "top",
  "bottom",
];
const SEAM_EDGE_TO_SLOT: Readonly<Record<FrameSeamEdge, DockSlot>> = {
  right: "rm",
  left: "lm",
  top: "tc",
  bottom: "bc",
};
const OPPOSITE_EDGE: Readonly<Record<DockEdge, DockEdge>> = {
  right: "left",
  left: "right",
  top: "bottom",
  bottom: "top",
};

export const isVerticalEdge = (edge: DockEdge): boolean =>
  edge === "left" || edge === "right";
const isFarEdge = (edge: DockEdge): boolean =>
  edge === "right" || edge === "bottom";

const slotMeta = (
  id: DockSlot,
  edge: DockEdge,
  pos: keyof typeof POS_ALONG,
): DockSlotMeta => ({
  id,
  edge,
  shortLabel: `${edge[0]?.toUpperCase() ?? ""}${edge.slice(1)} ${pos}`,
  orientation: isVerticalEdge(edge) ? "vertical" : "horizontal",
  along: POS_ALONG[pos],
});

export const DOCK_SLOT_META: Readonly<Record<DockSlot, DockSlotMeta>> = {
  tl: slotMeta("tl", "top", "left"),
  tc: slotMeta("tc", "top", "center"),
  tr: slotMeta("tr", "top", "right"),
  lt: slotMeta("lt", "left", "top"),
  lm: slotMeta("lm", "left", "middle"),
  lb: slotMeta("lb", "left", "bottom"),
  rt: slotMeta("rt", "right", "top"),
  rm: slotMeta("rm", "right", "middle"),
  rb: slotMeta("rb", "right", "bottom"),
  bl: slotMeta("bl", "bottom", "left"),
  bc: slotMeta("bc", "bottom", "center"),
  br: slotMeta("br", "bottom", "right"),
};

export const edgeOfSlot = (slot: DockSlot): DockEdge =>
  DOCK_SLOT_META[slot].edge;
export const orientationOfSlot = (slot: DockSlot): DockOrientation =>
  DOCK_SLOT_META[slot].orientation;
export const isDockSlot = (raw: unknown): raw is DockSlot =>
  typeof raw === "string" && raw in DOCK_SLOT_META;
export const isStatusSlot = (raw: unknown): raw is StatusSlot =>
  isDockSlot(raw) && !isVerticalEdge(edgeOfSlot(raw));
export const isCompactSlot = (raw: unknown): raw is CompactSlot =>
  raw === "tc" || raw === "bc";
export const frameSeamEdgeToSlot = (edge: FrameSeamEdge): DockSlot =>
  SEAM_EDGE_TO_SLOT[edge];
export const slotToFrameSeamEdge = (
  slot: DockSlot,
  explicit: boolean,
): FrameSeamEdge | null =>
  explicit
    ? (DEFAULT_FRAME_SEAM_EDGES.find((e) => SEAM_EDGE_TO_SLOT[e] === slot) ??
      null)
    : "right";

export function isCoarseOrNarrowHorizontalOnly(
  viewportWidth?: number,
  viewportHeight?: number,
): boolean {
  if (typeof window === "undefined" && viewportWidth === undefined) {
    return false;
  }
  const vv = readVisualViewport();
  if ((viewportWidth ?? vv.width) <= 640) return true;
  if (typeof window === "undefined" || !isCoarsePointer()) return false;
  const baseH = viewportHeight ?? vv.height;
  return (vv.keyboardOpen ? Math.max(baseH, vv.layoutHeight) : baseH) <= 420;
}

export function resolveEffectiveDockSlot(
  slot: DockSlot,
  viewportWidth?: number,
  viewportHeight?: number,
): DockSlot {
  if (!isCoarseOrNarrowHorizontalOnly(viewportWidth, viewportHeight)) {
    return slot;
  }
  return edgeOfSlot(slot) === "top" ? "tc" : "bc";
}

export function dockEdgeMargin(vw?: number): number {
  const width = vw ?? readLayoutViewportSize().width;
  if (width <= 360) return 6;
  return width <= 480 || isShortLandscapeTouchViewport() ? 8 : 14;
}

export function estimateDockSize(
  orientation: DockOrientation,
  folded: boolean,
  compact = false,
): DockSize {
  const isRail = orientation === "vertical";
  if (folded) {
    if (compact) return { w: 96, h: 28 };
    return isRail ? { w: 27, h: 48 } : { w: 80, h: 26 };
  }
  if (isRail) return compact ? { w: 54, h: 312 } : { w: 44, h: 382 };
  if (typeof window !== "undefined") {
    const { width } = readLayoutViewportSize();
    if (width <= 640) return { w: Math.round(width), h: 48 };
  }
  return compact ? { w: 368, h: 44 } : { w: 344, h: 40 };
}

export function clampFreeDockCoord(
  coord: DockCoord,
  size: DockSize,
  options: {
    readonly safe?: SafeInsets;
    readonly viewport?: DockSize;
    readonly flushX?: boolean;
  } = {},
): DockCoord {
  const layout = readLayoutViewportSize();
  const safe = options.safe ?? ZERO_INSETS;
  const vp = options.viewport ?? { w: layout.width, h: layout.height };
  const edge = dockEdgeMargin(vp.w);
  const edgeX = options.flushX ? 0 : edge;
  return {
    x: clampEdge(
      coord.x,
      edgeX + safe.left,
      vp.w - size.w - edgeX - safe.right,
    ),
    y: clampEdge(
      coord.y,
      edge + safe.top,
      vp.h - size.h - edge - (safe.domBottom ?? safe.bottom),
    ),
  };
}

function railYBounds(h: number, vp: DockSize, safe: SafeInsets) {
  return {
    min: safe.top + 14,
    max:
      vp.h -
      h -
      Math.max(dockEdgeMargin(vp.w), Math.max(0, safe.domBottom ?? 0) + 12),
  };
}

interface DockBox {
  readonly size: DockSize;
  readonly viewport: DockSize;
  readonly safe: SafeInsets;
}

function barCoord(
  slot: DockSlot,
  { size, viewport: vp, safe }: DockBox,
): DockCoord {
  const full = size.w >= vp.w - safe.left - safe.right - 2;
  const margin = full ? 0 : dockEdgeMargin(vp.w);
  const minX = margin + safe.left;
  const maxX = Math.max(minX, vp.w - size.w - margin - safe.right);
  let x = (vp.w - size.w) / 2;
  if (full || slot.endsWith("l")) x = minX;
  else if (slot.endsWith("r")) x = maxX;
  const y =
    edgeOfSlot(slot) === "top"
      ? Math.max(0, safe.top)
      : Math.max(
          margin + safe.top,
          vp.h - size.h - Math.max(0, safe.domBottom ?? 0),
        );
  return { x: clampEdge(x, minX, maxX), y: Math.round(y) };
}

function computeSlotCoord(slot: DockSlot, box: DockBox): DockCoord {
  const { size, viewport: vp, safe } = box;
  const edge = edgeOfSlot(slot);
  if (!isVerticalEdge(edge)) return barCoord(slot, box);
  const x = edge === "right" ? vp.w - size.w - safe.right : safe.left;
  let y = (vp.h - size.h) / 2;
  if (slot.endsWith("t")) y = safe.top + 56;
  else if (slot.endsWith("b")) {
    y = vp.h - size.h - Math.max(20, Math.max(0, safe.domBottom ?? 0) + 16);
  }
  const { min, max } = railYBounds(size.h, vp, safe);
  return { x: Math.round(Math.max(0, x)), y: clampEdge(y, min, max) };
}

export function resolveNearestDockSlot(input: {
  readonly pointerX: number;
  readonly pointerY: number;
  readonly viewport: DockSize;
  readonly allowVertical: boolean;
}): DockSlot {
  const { pointerX, pointerY, viewport } = input;
  if (!input.allowVertical) return pointerY < viewport.h * 0.45 ? "tc" : "bc";
  let best: DockSlot = "rm";
  let bestDist = Number.POSITIVE_INFINITY;
  for (const { id, edge, along } of Object.values(DOCK_SLOT_META)) {
    const across = isFarEdge(edge) ? 1 : 0;
    const [x, y] = isVerticalEdge(edge) ? [across, along] : [along, across];
    const dist = Math.hypot(
      pointerX - viewport.w * x,
      pointerY - viewport.h * y,
    );
    if (dist < bestDist) {
      bestDist = dist;
      best = id;
    }
  }
  return best;
}

export function resolveSeamDerived(opts: {
  readonly snapshot: FrameSeamSnapshot | null;
  readonly frameEdges: readonly FrameSeamEdge[];
  readonly prevEdge: FrameSeamEdge | null;
  readonly railWidth: number;
  readonly barHeight: number;
  readonly viewport: DockSize;
  readonly active: boolean;
  readonly attachEnabled: boolean;
  readonly targetEnabled: boolean;
  readonly preferredEdge: FrameSeamEdge | null;
}): {
  readonly resolved: FrameSeamSnapshot | null;
  readonly availableEdges: readonly FrameSeamEdge[];
  readonly attachedEdge: FrameSeamEdge | null;
  readonly target: FrameSeamSnapTarget | null;
} {
  const { snapshot, viewport, railWidth, barHeight, preferredEdge } = opts;
  if (!opts.active || !snapshot) {
    return {
      resolved: null,
      availableEdges: [],
      attachedEdge: null,
      target: null,
    };
  }
  const resolved: FrameSeamSnapshot = {
    ...snapshot,
    leftSpace: Math.max(0, snapshot.left),
    rightSpace: Math.max(0, Math.round(viewport.w - snapshot.right)),
    topSpace: Math.max(0, snapshot.top),
    bottomSpace: Math.max(0, Math.round(viewport.h - snapshot.bottom)),
  };
  const availableEdges = opts.frameEdges.filter((edge) => {
    const thickness = isVerticalEdge(edge) ? railWidth : barHeight;
    return (
      resolved[`${edge}Space`] >= thickness + (opts.prevEdge === edge ? 2 : 14)
    );
  });
  const canAttach =
    opts.attachEnabled &&
    preferredEdge !== null &&
    availableEdges.includes(preferredEdge);
  return {
    resolved,
    availableEdges,
    attachedEdge: canAttach ? preferredEdge : null,
    target:
      opts.targetEnabled && availableEdges.length > 0
        ? { snapshot: resolved, availableEdges, railWidth, barHeight }
        : null,
  };
}

function seamSpan(
  edge: FrameSeamEdge,
  snapshot: FrameSeamSnapshot,
  viewportH: number,
) {
  if (!isVerticalEdge(edge)) {
    return { start: snapshot.left, length: snapshot.width };
  }
  const start = Math.max(0, snapshot.top);
  return {
    start,
    length: Math.max(0, Math.min(viewportH, snapshot.bottom) - start),
  };
}

function computeFrameSeamCoordForEdge(
  edge: FrameSeamEdge,
  snapshot: FrameSeamSnapshot,
  box: DockBox,
): DockCoord {
  const { size, viewport, safe } = box;
  const rail = isVerticalEdge(edge);
  const seamLine = Math.round(snapshot[edge]);
  const flush = isFarEdge(edge)
    ? seamLine - 1
    : seamLine - (rail ? size.w : size.h) + 1;
  const span = seamSpan(edge, snapshot, viewport.h);
  if (rail) {
    const midY =
      span.length > 0
        ? span.start + (span.length - size.h) / 2
        : (viewport.h - size.h) / 2;
    const { min, max } = railYBounds(size.h, viewport, safe);
    return {
      x: clampEdge(
        flush,
        safe.left,
        Math.max(0, viewport.w - size.w - safe.right),
      ),
      y: clampEdge(midY, min, max),
    };
  }
  const margin = dockEdgeMargin(viewport.w);
  const bottomFlush = Math.max(0, safe.domBottom ?? 0);
  return {
    x: clampEdge(
      span.start + (span.length - size.w) / 2,
      safe.left + Math.max(margin, 12),
      viewport.w - size.w - Math.max(margin, safe.right),
    ),
    y: clampEdge(
      flush,
      safe.top,
      Math.max(0, viewport.h - size.h - bottomFlush),
    ),
  };
}

type SeamDragInput = FrameSeamSnapTarget & {
  readonly pointerX: number;
  readonly pointerY: number;
  readonly viewport: DockSize;
};

function seamDragDistance(
  edge: FrameSeamEdge,
  opts: SeamDragInput,
): number | null {
  const { snapshot, viewport } = opts;
  const rail = isVerticalEdge(edge);
  const [along, across] = rail
    ? [opts.pointerY, opts.pointerX]
    : [opts.pointerX, opts.pointerY];
  const span = seamSpan(edge, snapshot, viewport.h);
  const progress = (along - span.start) / span.length;
  if (!(progress >= 0.12 && progress <= 0.88)) return null;
  const half = (rail ? opts.railWidth : opts.barHeight) / 2;
  const far = isFarEdge(edge);
  const extent = rail ? viewport.w : viewport.h;
  const center = snapshot[edge] + (far ? half : -half);
  const dist = Math.abs(across - center);
  return dist <= 36 && dist < (far ? extent - across : across) ? dist : null;
}

export function findNearestFrameSeamEdge(
  opts: SeamDragInput,
): FrameSeamEdge | null {
  let bestEdge: FrameSeamEdge | null = null;
  let bestDist = Number.POSITIVE_INFINITY;
  for (const edge of opts.availableEdges) {
    const dist = seamDragDistance(edge, opts);
    if (dist !== null && dist < bestDist) {
      bestDist = dist;
      bestEdge = edge;
    }
  }
  return bestEdge;
}

export function formatShortcutBadge(shortcut: string): string {
  const trimmed = shortcut.trim();
  return trimmed.length === 1 ? trimmed.toUpperCase() : trimmed;
}

export function formatActionTip(label: string, shortcut?: string): string {
  const badge = shortcut ? formatShortcutBadge(shortcut) : "";
  return badge ? `${label} · ${badge}` : label;
}

const RAIL_METRICS: readonly (readonly [number, number, number])[] = [
  [460, 88, 38],
  [580, 100, 42],
];

export function computeDockVisibleLimit(
  itemCount: number,
  capacity: {
    readonly slot: DockSlot;
    readonly viewport: DockSize;
    readonly safe: SafeInsets;
    readonly edge: number;
    readonly compact: boolean;
  },
): number {
  const { viewport: vp, safe, edge, compact } = capacity;
  const isRail = orientationOfSlot(capacity.slot) === "vertical";
  let [chromePx, stridePx] = vp.w <= 480 ? [104, 38] : [92, compact ? 38 : 34];
  if (isRail && compact) {
    const [, c, s] = RAIL_METRICS.find(([maxH]) => vp.h <= maxH) ?? [
      0, 116, 46,
    ];
    [chromePx, stridePx] = [c, s];
  } else if (isRail) {
    [chromePx, stridePx] = [96, 34];
  }
  const span = isRail
    ? vp.h - safe.top - safe.bottom
    : vp.w - safe.left - safe.right;
  const fits = Math.max(3, Math.floor((span - edge * 2 - chromePx) / stridePx));
  return itemCount <= fits ? fits : Math.max(3, fits - 1);
}

export function partitionByPriority<
  T extends {
    readonly id: string;
    readonly priority: number;
    readonly neverOverflow?: boolean;
  },
>(items: readonly T[], maxVisible: number): { visible: T[]; overflow: T[] } {
  if (items.length <= maxVisible) return { visible: [...items], overflow: [] };
  const indexed = items.map((item, idx) => ({ item, idx }));
  const pinned = indexed.filter((e) => e.item.neverOverflow === true);
  const rest = indexed
    .filter((e) => e.item.neverOverflow !== true)
    .toSorted((a, b) => b.item.priority - a.item.priority || a.idx - b.idx);
  const rem = Math.max(0, maxVisible - pinned.length);
  const keep = new Set([...pinned, ...rest.slice(0, rem)].map((e) => e.idx));
  return {
    visible: indexed.filter((e) => keep.has(e.idx)).map((e) => e.item),
    overflow: rest.slice(rem).map((e) => e.item),
  };
}

export function resolveDockPlacement(opts: {
  readonly seamEdge: FrameSeamEdge | null;
  readonly effectiveSlot: DockSlot;
}): DockPlacement {
  const { seamEdge, effectiveSlot } = opts;
  const edge = seamEdge ?? edgeOfSlot(effectiveSlot);
  return {
    slot: seamEdge ? frameSeamEdgeToSlot(seamEdge) : effectiveSlot,
    seamEdge,
    edge,
    orientation: isVerticalEdge(edge) ? "vertical" : "horizontal",
    slotKey: seamEdge ? `frame-seam-${seamEdge}` : effectiveSlot,
  };
}

export function resolveDockEdgeFlushState(opts: {
  readonly dragging: boolean;
  readonly seamEdge: FrameSeamEdge | null;
  readonly effectiveSlot: DockSlot;
}): DockEdgeFlush {
  if (opts.dragging) return "none";
  return opts.seamEdge
    ? OPPOSITE_EDGE[opts.seamEdge]
    : edgeOfSlot(opts.effectiveSlot);
}

export function resolveDockTargetCoord(
  opts: DockBox & {
    readonly seamEdge: FrameSeamEdge | null;
    readonly seamSnapshot: FrameSeamSnapshot | null;
    readonly effectiveSlot: DockSlot;
  },
): DockCoord {
  const { seamEdge, seamSnapshot, effectiveSlot, ...box } = opts;
  return seamEdge && seamSnapshot
    ? computeFrameSeamCoordForEdge(seamEdge, seamSnapshot, box)
    : computeSlotCoord(effectiveSlot, box);
}

export function resolveDockAnchorOffsets(opts: DockTranslateOptions): {
  readonly rightOffset: number | undefined;
  readonly bottomOffset: number | undefined;
} {
  if (opts.frameSeamAttached) {
    return { rightOffset: undefined, bottomOffset: undefined };
  }
  const rightOffset =
    opts.orientation === "vertical" && opts.edgeFlush === "right"
      ? Math.max(0, Math.round(opts.safe.right))
      : undefined;
  if (opts.orientation !== "horizontal" || edgeOfSlot(opts.slot) !== "bottom") {
    return { rightOffset, bottomOffset: undefined };
  }
  const floor =
    dockEdgeMargin(opts.viewport.w) + (opts.safe.domBottom ?? opts.safe.bottom);
  const freeBottom = Math.max(
    floor,
    Math.round(opts.viewport.h - (opts.coord.y + opts.size.h)),
  );
  const bottomOffset =
    opts.edgeFlush === "bottom"
      ? Math.max(0, opts.safe.domBottom ?? 0)
      : freeBottom;
  return { rightOffset, bottomOffset };
}

export function resolveDockClearancePx(opts: {
  readonly orientation: DockOrientation;
  readonly coord: DockCoord;
  readonly size: DockSize;
  readonly expandedBarHeight?: number;
  readonly viewport: DockSize;
  readonly frameSeamAttached?: boolean;
}) {
  const { orientation, coord, size, viewport: vp } = opts;
  const out = { rightPx: 0, leftPx: 0, topPx: 0, bottomPx: 0 };
  if (orientation === "vertical" && !opts.frameSeamAttached) {
    const [min, max] = [size.w + 8, size.w + 24];
    if (vp.w - (coord.x + size.w) <= 40) {
      out.rightPx = clampEdge(vp.w - coord.x, min, max);
    } else if (coord.x <= 40) {
      out.leftPx = clampEdge(coord.x + size.w, min, max);
    }
    return out;
  }
  if (orientation !== "horizontal") return out;
  const steadyH = Math.max(size.h, opts.expandedBarHeight ?? size.h);
  const bottomGap = vp.h - (coord.y + size.h);
  if (bottomGap <= 40) {
    out.bottomPx = clampEdge(bottomGap + steadyH, 0, steadyH + 24);
  } else if (coord.y <= 40) {
    out.topPx = clampEdge(coord.y + steadyH, 0, steadyH + 24);
  }
  return out;
}

interface DockSizeMode {
  readonly orientation: DockOrientation;
  readonly folded: boolean;
  readonly compact: boolean;
}

export const sameSize = (a: DockSize | null, b: DockSize): boolean =>
  a?.w === b.w && a.h === b.h;

export function nextSettledExpandedSizes(
  settled: SettledExpandedSizes,
  mode: DockSizeMode & { readonly animatingFold: boolean },
  measured: DockSize,
): SettledExpandedSizes {
  if (settled.compact !== mode.compact) {
    return { compact: mode.compact, bar: null, railH: null };
  }
  if (mode.folded || mode.animatingFold) return settled;
  if (mode.orientation === "vertical") {
    return measured.h < 120 || settled.railH === measured.h
      ? settled
      : { ...settled, railH: measured.h };
  }
  return measured.w < 120 || sameSize(settled.bar, measured)
    ? settled
    : { ...settled, bar: measured };
}

export function settledDockSize(
  mode: DockSizeMode,
  settled: SettledExpandedSizes,
): DockSize {
  const est = estimateDockSize(mode.orientation, mode.folded, mode.compact);
  if (mode.folded) return est;
  return mode.orientation === "vertical"
    ? { w: est.w, h: settled.railH ?? est.h }
    : (settled.bar ?? est);
}

export function resolvedDockSize(
  mode: DockSizeMode & { readonly animatingFold: boolean },
  measured: DockSize,
  settled: SettledExpandedSizes,
): DockSize {
  if (mode.animatingFold) return settledDockSize(mode, settled);
  const wrongExpanded =
    mode.orientation === "vertical"
      ? measured.w > 80 || measured.h < 120
      : measured.w < 120;
  const stale = mode.folded
    ? measured.w > 280 || measured.h > 220
    : wrongExpanded;
  return stale ? settledDockSize(mode, settled) : measured;
}
