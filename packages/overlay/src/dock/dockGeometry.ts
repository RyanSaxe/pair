/**
 * Pure dock geometry: 12-slot perimeter placement, 4-edge frame-seam math,
 * viewport-aware icon priority packing, overflow menu positioning, and
 * settled expanded-size resolution.
 */
import type {
  OverlayCompactSlot,
  OverlayDockSlot,
  OverlayFrameEdge,
  OverlayStatusSlot,
} from "@ryansaxe/pair-protocol/overlay-types";
import {
  isCoarsePointer,
  isShortLandscapeTouchViewport,
  readLayoutViewportSize,
  readSafeInsets,
  readVisualViewport,
  ZERO_INSETS,
  type SafeInsets,
} from "../viewport.ts";

export { readSafeInsets, ZERO_INSETS, type SafeInsets };

export type DockSlot = OverlayDockSlot;
export type StatusSlot = OverlayStatusSlot;
export type CompactSlot = OverlayCompactSlot;
export type FrameSeamEdge = OverlayFrameEdge;
export type DockEdge = "top" | "right" | "left" | "bottom";
export type DockEdgeFlush = DockEdge | "none";
export type DockOrientation = "vertical" | "horizontal";

export interface DockCoord {
  x: number;
  y: number;
}
export interface DockSize {
  readonly w: number;
  readonly h: number;
}
export interface DockSlotMeta {
  readonly id: DockSlot;
  readonly edge: DockEdge;
  readonly label: string;
  readonly shortLabel: string;
  readonly orientation: DockOrientation;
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
export interface PriorityItem {
  readonly id: string;
  readonly priority: number;
  readonly slot?: "start" | "core" | "end";
  readonly neverOverflow?: boolean;
}

export const DEFAULT_FRAME_SEAM_EDGES: readonly FrameSeamEdge[] = [
  "right",
  "left",
  "top",
  "bottom",
];
export const HIGH_PRIORITY_HOST_THRESHOLD = 80;
export const DOCK_ICON_PRIORITIES = {
  outline: 95,
  bell: 92,
  switcher: 88,
  comments: 84,
  capture: 78,
  general: 70,
  comment: 45,
  settings: 35,
  defaultHostAction: 50,
} as const;

const FRAME_SEAM_ATTACH_GAP_PX = 14;
const FRAME_SEAM_DETACH_GAP_PX = 2;
const FRAME_SEAM_DRAG_HIT_PX = 36;
const MOBILE_BREAKPOINT_PX = 640;
const VERTICAL_DOCK_MIN_TOUCH_HEIGHT_PX = 420;
const TOP_SLOT_CLEARANCE_PX = 56;
const BOTTOM_SLOT_RAIL_PAD_PX = 20;
const EDGE_CLEARANCE_PROXIMITY_PX = 40;
const CORE_DOCK_VISIBLE_ICONS = 3;

const slotMeta = (id: DockSlot, edge: DockEdge, pos: string): DockSlotMeta => {
  const edgeTitle = edge[0]?.toUpperCase() + edge.slice(1);
  return {
    id,
    edge,
    label: `${edgeTitle} · ${pos[0]?.toUpperCase() + pos.slice(1)}`,
    shortLabel: `${edgeTitle} ${pos}`,
    orientation:
      edge === "left" || edge === "right" ? "vertical" : "horizontal",
  };
};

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

const SLOT_ANCHORS: readonly (readonly [DockSlot, number, number])[] = [
  ["tl", 0.2, 0],
  ["tc", 0.5, 0],
  ["tr", 0.8, 0],
  ["lt", 0, 0.2],
  ["lm", 0, 0.5],
  ["lb", 0, 0.8],
  ["rt", 1, 0.2],
  ["rm", 1, 0.5],
  ["rb", 1, 0.8],
  ["bl", 0.2, 1],
  ["bc", 0.5, 1],
  ["br", 0.8, 1],
];

const STATUS_SLOT_SET = new Set<string>(["tl", "tc", "tr", "bl", "bc", "br"]);
const SEAM_EDGE_TO_SLOT: Readonly<Record<FrameSeamEdge, DockSlot>> = {
  right: "rm",
  left: "lm",
  top: "tc",
  bottom: "bc",
};
const SEAM_EDGE_TO_FLUSH: Readonly<Record<FrameSeamEdge, DockEdgeFlush>> = {
  right: "left",
  left: "right",
  top: "bottom",
  bottom: "top",
};
const SLOT_TO_SEAM_EDGE: Readonly<Partial<Record<DockSlot, FrameSeamEdge>>> = {
  rm: "right",
  lm: "left",
  tc: "top",
  bc: "bottom",
};

export const isDockSlot = (raw: unknown): raw is DockSlot =>
  typeof raw === "string" && raw in DOCK_SLOT_META;
export const isStatusSlot = (raw: unknown): raw is StatusSlot =>
  typeof raw === "string" && STATUS_SLOT_SET.has(raw);
export const isCompactSlot = (raw: unknown): raw is CompactSlot =>
  raw === "tc" || raw === "bc";
export const edgeOfSlot = (slot: DockSlot): DockEdge =>
  DOCK_SLOT_META[slot].edge;
export const orientationOfSlot = (slot: DockSlot): DockOrientation =>
  DOCK_SLOT_META[slot].orientation;
export const slotToFrameSeamEdge = (
  slot: DockSlot,
  explicit: boolean,
): FrameSeamEdge | null =>
  explicit ? (SLOT_TO_SEAM_EDGE[slot] ?? null) : "right";
export const frameSeamEdgeToSlot = (edge: FrameSeamEdge): DockSlot =>
  SEAM_EDGE_TO_SLOT[edge];
export const frameSeamEdgeToFlush = (edge: FrameSeamEdge): DockEdgeFlush =>
  SEAM_EDGE_TO_FLUSH[edge];
export const frameSeamEdgeToOrientation = (
  edge: FrameSeamEdge,
): DockOrientation =>
  edge === "left" || edge === "right" ? "vertical" : "horizontal";

const clamp = (val: number, min: number, max: number): number =>
  max < min ? min : Math.max(min, Math.min(max, val));
const clampRound = (val: number, min: number, max: number): number =>
  Math.round(clamp(val, min, max));

function isTooShortForVerticalTouchRail(viewportHeight?: number): boolean {
  if (typeof window === "undefined" || !isCoarsePointer()) return false;
  const vv = readVisualViewport();
  const baseH = viewportHeight ?? vv.height;
  const h = vv.keyboardOpen ? Math.max(baseH, vv.layoutHeight) : baseH;
  return h <= VERTICAL_DOCK_MIN_TOUCH_HEIGHT_PX;
}

export function isCoarseOrNarrowHorizontalOnly(
  viewportWidth?: number,
  viewportHeight?: number,
): boolean {
  const width =
    viewportWidth ??
    (typeof window === "undefined"
      ? MOBILE_BREAKPOINT_PX + 1
      : readVisualViewport().width);
  return (
    width <= MOBILE_BREAKPOINT_PX ||
    isTooShortForVerticalTouchRail(viewportHeight)
  );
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
  if (width <= 480 || isShortLandscapeTouchViewport()) return 8;
  return 14;
}

function fullBleedBarWidth(): number | null {
  if (typeof window === "undefined") return null;
  const vpWidth = readLayoutViewportSize().width;
  return vpWidth <= MOBILE_BREAKPOINT_PX ? Math.round(vpWidth) : null;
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
  const bleedW = isRail ? null : fullBleedBarWidth();
  if (bleedW !== null) return { w: bleedW, h: 48 };
  if (!compact) return isRail ? { w: 44, h: 382 } : { w: 344, h: 40 };
  return isRail ? { w: 54, h: 312 } : { w: 368, h: 44 };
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
  const safe = options.safe ?? ZERO_INSETS;
  const vp = options.viewport ?? {
    w: readLayoutViewportSize().width,
    h: readLayoutViewportSize().height,
  };
  const edge = dockEdgeMargin(vp.w);
  const edgeX = options.flushX ? 0 : edge;
  return {
    x: clampRound(
      coord.x,
      edgeX + safe.left,
      vp.w - size.w - edgeX - safe.right,
    ),
    y: clampRound(
      coord.y,
      edge + safe.top,
      vp.h - size.h - (edge + (safe.domBottom ?? safe.bottom)),
    ),
  };
}

function computeHorizontalSlotCoord(opts: {
  readonly slot: DockSlot;
  readonly edge: "top" | "bottom";
  readonly size: DockSize;
  readonly viewport: DockSize;
  readonly safe: SafeInsets;
  readonly marginBase: number;
  readonly bottomFlush: number;
}): DockCoord {
  const { slot, edge, size, viewport, safe, marginBase, bottomFlush } = opts;
  const fullBleed = size.w >= viewport.w - safe.left - safe.right - 2;
  const margin = fullBleed ? 0 : marginBase;
  const minX = margin + safe.left;
  const maxX = Math.max(minX, viewport.w - size.w - margin - safe.right);
  let x = fullBleed ? safe.left : Math.round((viewport.w - size.w) / 2);
  if (!fullBleed) {
    if (slot === "bl" || slot === "tl") x = minX;
    else if (slot === "br" || slot === "tr") x = maxX;
  }
  const y =
    edge === "top"
      ? Math.max(0, safe.top)
      : Math.max(margin + safe.top, viewport.h - size.h - bottomFlush);
  return { x: clampRound(x, minX, maxX), y: Math.round(y) };
}

export function computeSlotCoord(input: {
  readonly slot: DockSlot;
  readonly size: DockSize;
  readonly viewport: DockSize;
  readonly safe?: SafeInsets;
}): DockCoord {
  const safe = input.safe ?? ZERO_INSETS;
  const { w: vw, h: vh } = input.viewport;
  const { w, h } = input.size;
  const marginBase = dockEdgeMargin(vw);
  const bottomFlush = Math.max(0, safe.domBottom ?? 0);
  const edge = edgeOfSlot(input.slot);
  if (edge === "bottom" || edge === "top") {
    return computeHorizontalSlotCoord({
      slot: input.slot,
      edge,
      size: input.size,
      viewport: input.viewport,
      safe,
      marginBase,
      bottomFlush,
    });
  }
  const x = edge === "right" ? vw - w - safe.right : safe.left;
  const minY = Math.max(marginBase + safe.top, safe.top + 14);
  const maxY = Math.max(minY, vh - h - Math.max(marginBase, bottomFlush + 12));
  let y = Math.round((vh - h) / 2);
  if (input.slot === "rt" || input.slot === "lt") {
    y = safe.top + TOP_SLOT_CLEARANCE_PX;
  } else if (input.slot === "rb" || input.slot === "lb") {
    y = vh - h - Math.max(BOTTOM_SLOT_RAIL_PAD_PX, bottomFlush + 16);
  }
  return { x: Math.round(Math.max(0, x)), y: clampRound(y, minY, maxY) };
}

export function resolveNearestDockSlot(input: {
  readonly pointerX: number;
  readonly pointerY: number;
  readonly viewport: DockSize;
  readonly allowVertical: boolean;
}): DockSlot {
  if (!input.allowVertical) {
    return input.pointerY < input.viewport.h * 0.45 ? "tc" : "bc";
  }
  let best: DockSlot = "rm";
  let bestDist = Number.POSITIVE_INFINITY;
  for (const [slot, fx, fy] of SLOT_ANCHORS) {
    const dist = Math.hypot(
      input.pointerX - input.viewport.w * fx,
      input.pointerY - input.viewport.h * fy,
    );
    if (dist < bestDist) {
      bestDist = dist;
      best = slot;
    }
  }
  return best;
}

// ── Frame-seam geometry ──

function seamEdgeSpace(
  snapshot: FrameSeamSnapshot,
  edge: FrameSeamEdge,
): number {
  if (edge === "left") return snapshot.leftSpace;
  if (edge === "right") return snapshot.rightSpace;
  return edge === "top" ? snapshot.topSpace : snapshot.bottomSpace;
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
  const resolved =
    opts.active && opts.snapshot
      ? {
          ...opts.snapshot,
          leftSpace: Math.max(0, opts.snapshot.left),
          rightSpace: Math.max(
            0,
            Math.round(opts.viewport.w - opts.snapshot.right),
          ),
          topSpace: Math.max(0, opts.snapshot.top),
          bottomSpace: Math.max(
            0,
            Math.round(opts.viewport.h - opts.snapshot.bottom),
          ),
        }
      : null;
  const availableEdges = resolved
    ? opts.frameEdges.filter((edge) => {
        const thick =
          edge === "left" || edge === "right" ? opts.railWidth : opts.barHeight;
        const gap =
          opts.prevEdge === edge
            ? FRAME_SEAM_DETACH_GAP_PX
            : FRAME_SEAM_ATTACH_GAP_PX;
        return seamEdgeSpace(resolved, edge) >= thick + gap;
      })
    : [];
  const attachedEdge =
    opts.attachEnabled &&
    opts.preferredEdge &&
    availableEdges.includes(opts.preferredEdge)
      ? opts.preferredEdge
      : null;
  const target =
    opts.targetEnabled && resolved && availableEdges.length > 0
      ? {
          snapshot: resolved,
          availableEdges,
          railWidth: opts.railWidth,
          barHeight: opts.barHeight,
        }
      : null;
  return { resolved, availableEdges, attachedEdge, target };
}

function visibleVerticalSlice(
  snapshot: Pick<FrameSeamSnapshot, "top" | "bottom">,
  viewportH: number,
): { readonly top: number; readonly height: number } {
  const top = Math.max(0, snapshot.top);
  const bottom = Math.min(viewportH, snapshot.bottom);
  return { top, height: Math.max(0, bottom - top) };
}

export function computeFrameSeamCoordForEdge(opts: {
  readonly edge: FrameSeamEdge;
  readonly snapshot: FrameSeamSnapshot;
  readonly size: DockSize;
  readonly viewport: DockSize;
  readonly safe: SafeInsets;
}): DockCoord {
  const edgePad = dockEdgeMargin(opts.viewport.w);
  const bottomFlush = Math.max(0, opts.safe.domBottom ?? 0);
  if (opts.edge === "right" || opts.edge === "left") {
    const minY = Math.max(edgePad + opts.safe.top, opts.safe.top + 14);
    const maxY =
      opts.viewport.h - opts.size.h - Math.max(edgePad, bottomFlush + 12);
    const vis = visibleVerticalSlice(opts.snapshot, opts.viewport.h);
    const midY = Math.round(
      vis.height > 0
        ? vis.top + (vis.height - opts.size.h) / 2
        : (opts.viewport.h - opts.size.h) / 2,
    );
    const rawX =
      opts.edge === "right"
        ? Math.round(opts.snapshot.right) - 1
        : Math.round(opts.snapshot.left) - opts.size.w + 1;
    return {
      x: clamp(
        rawX,
        opts.safe.left,
        Math.max(0, opts.viewport.w - opts.size.w - opts.safe.right),
      ),
      y: clamp(midY, minY, maxY),
    };
  }
  const minX = Math.max(edgePad + opts.safe.left, opts.safe.left + 12);
  const maxX =
    opts.viewport.w - opts.size.w - Math.max(edgePad, opts.safe.right);
  const midX = Math.round(
    opts.snapshot.left + (opts.snapshot.width - opts.size.w) / 2,
  );
  const rawY =
    opts.edge === "bottom"
      ? Math.round(opts.snapshot.bottom) - 1
      : Math.round(opts.snapshot.top) - opts.size.h + 1;
  return {
    x: clamp(midX, minX, maxX),
    y: clamp(
      rawY,
      opts.safe.top,
      Math.max(0, opts.viewport.h - opts.size.h - bottomFlush),
    ),
  };
}

function seamHitDist(
  pointer: number,
  center: number,
  wall: number,
): number | null {
  const dist = Math.abs(pointer - center);
  return dist <= FRAME_SEAM_DRAG_HIT_PX && dist < wall ? dist : null;
}

function withinDragBand(val: number, start: number, span: number): boolean {
  return span > 0 && val >= start + span * 0.12 && val <= start + span * 0.88;
}

function seamEdgeDragDist(
  edge: FrameSeamEdge,
  opts: {
    readonly pointerX: number;
    readonly pointerY: number;
    readonly snapshot: FrameSeamSnapshot;
    readonly viewport: DockSize;
    readonly railWidth: number;
    readonly barHeight: number;
  },
): number | null {
  const { pointerX, pointerY, snapshot, viewport, railWidth, barHeight } = opts;
  if (edge === "right" || edge === "left") {
    const vis = visibleVerticalSlice(snapshot, viewport.h);
    if (!withinDragBand(pointerY, vis.top, vis.height)) return null;
    const center =
      edge === "right"
        ? snapshot.right + railWidth / 2
        : snapshot.left - railWidth / 2;
    return seamHitDist(
      pointerX,
      center,
      edge === "right" ? viewport.w - pointerX : pointerX,
    );
  }
  if (!withinDragBand(pointerX, snapshot.left, snapshot.width)) return null;
  const center =
    edge === "bottom"
      ? snapshot.bottom + barHeight / 2
      : snapshot.top - barHeight / 2;
  return seamHitDist(
    pointerY,
    center,
    edge === "bottom" ? viewport.h - pointerY : pointerY,
  );
}

export function findNearestFrameSeamEdge(opts: {
  readonly pointerX: number;
  readonly pointerY: number;
  readonly snapshot: FrameSeamSnapshot;
  readonly availableEdges: readonly FrameSeamEdge[];
  readonly viewport: DockSize;
  readonly railWidth: number;
  readonly barHeight: number;
}): FrameSeamEdge | null {
  let bestEdge: FrameSeamEdge | null = null;
  let bestDist = Number.POSITIVE_INFINITY;
  for (const edge of opts.availableEdges) {
    const dist = seamEdgeDragDist(edge, opts);
    if (dist !== null && dist < bestDist) {
      bestDist = dist;
      bestEdge = edge;
    }
  }
  return bestEdge;
}

export function resolveDockPlacement(opts: {
  readonly seamEdge: FrameSeamEdge | null;
  readonly effectiveSlot: DockSlot;
}): DockPlacement {
  if (opts.seamEdge) {
    return {
      slot: frameSeamEdgeToSlot(opts.seamEdge),
      seamEdge: opts.seamEdge,
      edge: opts.seamEdge,
      orientation: frameSeamEdgeToOrientation(opts.seamEdge),
      slotKey: `frame-seam-${opts.seamEdge}`,
    };
  }
  return {
    slot: opts.effectiveSlot,
    seamEdge: null,
    edge: edgeOfSlot(opts.effectiveSlot),
    orientation: orientationOfSlot(opts.effectiveSlot),
    slotKey: opts.effectiveSlot,
  };
}

export function resolveDockEdgeFlushState(opts: {
  readonly dragging: boolean;
  readonly seamEdge: FrameSeamEdge | null;
  readonly effectiveSlot: DockSlot;
}): DockEdgeFlush {
  if (opts.dragging) return "none";
  if (opts.seamEdge) return frameSeamEdgeToFlush(opts.seamEdge);
  return edgeOfSlot(opts.effectiveSlot);
}

export function resolveDockTargetCoord(opts: {
  readonly seamEdge: FrameSeamEdge | null;
  readonly seamSnapshot: FrameSeamSnapshot | null;
  readonly effectiveSlot: DockSlot;
  readonly size: DockSize;
  readonly viewport: DockSize;
  readonly safe: SafeInsets;
}): DockCoord {
  if (opts.seamEdge && opts.seamSnapshot) {
    return computeFrameSeamCoordForEdge({
      edge: opts.seamEdge,
      snapshot: opts.seamSnapshot,
      size: opts.size,
      viewport: opts.viewport,
      safe: opts.safe,
    });
  }
  return computeSlotCoord({
    slot: opts.effectiveSlot,
    size: opts.size,
    viewport: opts.viewport,
    safe: opts.safe,
  });
}

export function resolveDockAnchorOffsets(opts: DockTranslateOptions): {
  readonly rightOffset: number | undefined;
  readonly bottomOffset: number | undefined;
} {
  const rightOffset =
    !opts.frameSeamAttached &&
    opts.orientation === "vertical" &&
    opts.edgeFlush === "right"
      ? Math.max(0, Math.round(opts.safe.right))
      : undefined;
  let bottomOffset: number | undefined;
  if (
    !opts.frameSeamAttached &&
    opts.orientation === "horizontal" &&
    edgeOfSlot(opts.slot) === "bottom"
  ) {
    if (opts.edgeFlush === "bottom") {
      bottomOffset = Math.max(0, opts.safe.domBottom ?? 0);
    } else {
      const floor =
        dockEdgeMargin(opts.viewport.w) +
        (opts.safe.domBottom ?? opts.safe.bottom);
      bottomOffset = Math.max(
        floor,
        Math.round(opts.viewport.h - (opts.coord.y + opts.size.h)),
      );
    }
  }
  return { rightOffset, bottomOffset };
}

export function resolveDockClearancePx(opts: {
  readonly orientation: DockOrientation;
  readonly coord: DockCoord;
  readonly size: DockSize;
  readonly expandedBarHeight?: number;
  readonly viewport: DockSize;
  readonly frameSeamAttached?: boolean;
}): {
  readonly rightPx: number;
  readonly leftPx: number;
  readonly topPx: number;
  readonly bottomPx: number;
} {
  const out = { rightPx: 0, leftPx: 0, topPx: 0, bottomPx: 0 };
  if (opts.orientation === "vertical" && !opts.frameSeamAttached) {
    const rightGap = opts.viewport.w - (opts.coord.x + opts.size.w);
    if (rightGap <= EDGE_CLEARANCE_PROXIMITY_PX) {
      out.rightPx = clampRound(
        opts.viewport.w - opts.coord.x,
        opts.size.w + 8,
        opts.size.w + 24,
      );
    } else if (opts.coord.x <= EDGE_CLEARANCE_PROXIMITY_PX) {
      out.leftPx = clampRound(
        opts.coord.x + opts.size.w,
        opts.size.w + 8,
        opts.size.w + 24,
      );
    }
  } else if (opts.orientation === "horizontal") {
    const steadyH = Math.max(
      opts.size.h,
      opts.expandedBarHeight ?? opts.size.h,
    );
    const bottomGap = opts.viewport.h - (opts.coord.y + opts.size.h);
    if (bottomGap <= EDGE_CLEARANCE_PROXIMITY_PX) {
      out.bottomPx = clampRound(bottomGap + steadyH, 0, steadyH + 24);
    } else if (opts.coord.y <= EDGE_CLEARANCE_PROXIMITY_PX) {
      out.topPx = clampRound(opts.coord.y + steadyH, 0, steadyH + 24);
    }
  }
  return out;
}

// ── Settled dock size resolution ──

const sameDockSize = (a: DockSize | null, b: DockSize): boolean =>
  a !== null && a.w === b.w && a.h === b.h;

export function nextSettledExpandedSizes(
  settled: SettledExpandedSizes,
  opts: {
    readonly orientation: DockOrientation;
    readonly folded: boolean;
    readonly animatingFold: boolean;
    readonly compact: boolean;
  },
  measured: DockSize,
): SettledExpandedSizes | null {
  if (settled.compact !== opts.compact) {
    return { compact: opts.compact, bar: null, railH: null };
  }
  if (opts.folded || opts.animatingFold) return null;
  if (opts.orientation === "vertical") {
    return measured.h >= 120 && settled.railH !== measured.h
      ? { ...settled, railH: measured.h }
      : null;
  }
  return measured.w >= 120 && !sameDockSize(settled.bar, measured)
    ? { ...settled, bar: { w: measured.w, h: measured.h } }
    : null;
}

function isStaleDockMeasurement(
  mode: {
    readonly folded: boolean;
    readonly isRail: boolean;
    readonly isBar: boolean;
  },
  measured: DockSize,
): boolean {
  if (mode.isBar) return measured.w < 120;
  if (mode.isRail) return measured.w > 80 || measured.h < 120;
  return mode.folded && (measured.w > 280 || measured.h > 220);
}

export function resolvedDockSize(
  opts: {
    readonly orientation: DockOrientation;
    readonly folded: boolean;
    readonly compact: boolean;
    readonly animatingFold: boolean;
  },
  measured: DockSize,
  settled: SettledExpandedSizes,
): DockSize {
  const fallback = estimateDockSize(
    opts.orientation,
    opts.folded,
    opts.compact,
  );
  const isRail = !opts.folded && opts.orientation === "vertical";
  const isBar = !opts.folded && !isRail;
  if (
    opts.animatingFold ||
    isStaleDockMeasurement({ folded: opts.folded, isRail, isBar }, measured)
  ) {
    if (opts.folded) return fallback;
    if (isRail) return { w: fallback.w, h: settled.railH ?? fallback.h };
    return settled.bar ?? fallback;
  }
  return measured;
}

// ── Priority packing & overflow positioning ──

export function formatShortcutBadge(shortcut: string): string {
  const trimmed = shortcut.trim();
  return trimmed.length === 1 ? trimmed.toUpperCase() : trimmed;
}

export function formatActionTip(label: string, shortcut?: string): string {
  const badge = shortcut ? formatShortcutBadge(shortcut) : "";
  return badge ? `${label} · ${badge}` : label;
}

interface SafeBox {
  readonly top: number;
  readonly right: number;
  readonly bottom: number;
  readonly left: number;
}

interface DockVisibleCapacityInput {
  readonly slot: DockSlot;
  readonly viewport: DockSize;
  readonly safe?: SafeBox;
  readonly edge?: number;
  readonly compact?: boolean;
}

const DEFAULT_CAPACITY: DockVisibleCapacityInput = {
  slot: "rm",
  viewport: { w: 1280, h: 800 },
  compact: false,
};

function resolveEdgeForCapacity(viewportWidth: number, edge?: number): number {
  if (edge !== undefined) return edge;
  if (viewportWidth <= 360) return 6;
  return viewportWidth <= 480 ? 8 : 14;
}

function resolveDockMetrics(isRail: boolean, vp: DockSize, compact: boolean) {
  if (isRail) {
    if (!compact) return { chromePx: 96, stridePx: 34 };
    if (vp.h <= 460) return { chromePx: 88, stridePx: 38 };
    if (vp.h <= 580) return { chromePx: 100, stridePx: 42 };
    return { chromePx: 116, stridePx: 46 };
  }
  if (vp.w <= 480) return { chromePx: 104, stridePx: 38 };
  return { chromePx: 158, stridePx: compact ? 46 : 36 };
}

export function computeDockVisibleLimit(
  items: readonly PriorityItem[],
  capacity: DockVisibleCapacityInput = DEFAULT_CAPACITY,
): number {
  const safe = capacity.safe ?? ZERO_INSETS;
  const edge = resolveEdgeForCapacity(capacity.viewport.w, capacity.edge);
  const isRail = orientationOfSlot(capacity.slot) === "vertical";
  const metrics = resolveDockMetrics(
    isRail,
    capacity.viewport,
    capacity.compact === true,
  );
  const span = isRail
    ? capacity.viewport.h - safe.top - safe.bottom
    : capacity.viewport.w - safe.left - safe.right;
  const rawSlots = Math.max(
    CORE_DOCK_VISIBLE_ICONS,
    Math.floor((span - edge * 2 - metrics.chromePx) / metrics.stridePx),
  );
  return items.length <= rawSlots
    ? rawSlots
    : Math.max(CORE_DOCK_VISIBLE_ICONS, rawSlots - 1);
}

export function partitionByPriority<T extends PriorityItem>(
  items: readonly T[],
  maxVisible: number = computeDockVisibleLimit(items),
): { visible: T[]; overflow: T[] } {
  if (items.length <= maxVisible) return { visible: [...items], overflow: [] };
  const indexed = items.map((item, idx) => ({ item, idx }));
  const pinned = indexed.filter((e) => e.item.neverOverflow === true);
  const overflowable = indexed
    .filter((e) => e.item.neverOverflow !== true)
    .toSorted((a, b) => b.item.priority - a.item.priority || a.idx - b.idx);
  const remaining = Math.max(0, maxVisible - pinned.length);
  const keep = new Set<number>([
    ...pinned.map((e) => e.idx),
    ...overflowable.slice(0, remaining).map((e) => e.idx),
  ]);
  return {
    visible: indexed.filter((e) => keep.has(e.idx)).map((e) => e.item),
    overflow: overflowable.slice(remaining).map((e) => e.item),
  };
}

export function computeOverflowMenuPosition(input: {
  readonly slot: DockSlot;
  readonly coord: DockCoord;
  readonly dockSize: DockSize;
  readonly menuSize: DockSize;
  readonly viewport: DockSize;
  readonly safe: SafeBox;
  readonly edge: number;
  readonly triggerTop?: number;
}): {
  readonly left?: number;
  readonly right?: number;
  readonly top?: number;
  readonly bottom?: number;
} {
  const minL = input.edge + input.safe.left;
  const minR = input.edge + input.safe.right;
  const minT = input.edge + input.safe.top;
  const minB = input.edge + input.safe.bottom;
  const maxT = Math.max(minT, input.viewport.h - minB - input.menuSize.h);
  const maxR = Math.max(minR, input.viewport.w - minL - input.menuSize.w);
  const maxL = Math.max(minL, input.viewport.w - minR - input.menuSize.w);
  const maxB = Math.max(minB, input.viewport.h - minT - input.menuSize.h);
  const side = edgeOfSlot(input.slot);
  if (side === "left" || side === "right") {
    const top = clampRound(
      input.triggerTop === undefined ? input.coord.y : input.triggerTop - 6,
      minT,
      maxT,
    );
    return side === "left"
      ? {
          left: clampRound(input.coord.x + input.dockSize.w + 8, minL, maxL),
          top,
        }
      : {
          right: clampRound(input.viewport.w - input.coord.x + 8, minR, maxR),
          top,
        };
  }
  const right = clampRound(
    input.viewport.w - (input.coord.x + input.dockSize.w),
    minR,
    maxR,
  );
  return side === "top"
    ? {
        right,
        top: clampRound(input.coord.y + input.dockSize.h + 8, minT, maxT),
      }
    : {
        right,
        bottom: clampRound(input.viewport.h - input.coord.y + 8, minB, maxB),
      };
}
