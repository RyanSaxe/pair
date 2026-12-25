import type {
  OverlayCompactSlot,
  OverlayDockSlot,
  OverlayStatusSlot,
  OverlayFrameEdge,
} from "@ryansaxe/pair-protocol/overlay-types";
import {
  isCoarsePointer,
  isShortLandscapeTouchViewport,
  readLayoutViewportSize,
  readVisualViewport,
  ZERO_INSETS,
  type SafeInsets,
} from "../viewport.ts";
import type { CSSProperties } from "react";

export type DockSlot = OverlayDockSlot;
export type StatusSlot = OverlayStatusSlot;
export type CompactSlot = OverlayCompactSlot;
export type DockEdge = "top" | "right" | "left" | "bottom";
export type DockOrientation = "vertical" | "horizontal";

export interface DockCoord {
  x: number;
  y: number;
}
export interface DockSize {
  readonly w: number;
  readonly h: number;
}
interface DockSlotMeta {
  readonly id: DockSlot;
  readonly edge: DockEdge;
  readonly label: string;
  readonly shortLabel: string;
  readonly orientation: DockOrientation;
  /** Position along the edge, as a fraction of its length. */
  readonly along: number;
}

const POSITION_ALONG_EDGE = {
  left: 0.2,
  top: 0.2,
  center: 0.5,
  middle: 0.5,
  right: 0.8,
  bottom: 0.8,
} as const;
const MOBILE_BREAKPOINT_PX = 640;
const VERTICAL_DOCK_MIN_TOUCH_HEIGHT_PX = 420;
const TOP_SLOT_CLEARANCE_PX = 56;
const BOTTOM_SLOT_RAIL_PAD_PX = 20;
const RAIL_TOP_GAP_PX = 14;

export const isVerticalEdge = (edge: DockEdge): boolean =>
  edge === "left" || edge === "right";
export const orientationOfEdge = (edge: DockEdge): DockOrientation =>
  isVerticalEdge(edge) ? "vertical" : "horizontal";

const slotMeta = (
  id: DockSlot,
  edge: DockEdge,
  pos: keyof typeof POSITION_ALONG_EDGE,
): DockSlotMeta => {
  const edgeTitle = edge[0]?.toUpperCase() + edge.slice(1);
  return {
    id,
    edge,
    label: `${edgeTitle} · ${pos[0]?.toUpperCase() + pos.slice(1)}`,
    shortLabel: `${edgeTitle} ${pos}`,
    orientation: orientationOfEdge(edge),
    along: POSITION_ALONG_EDGE[pos],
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

export const isDockSlot = (raw: unknown): raw is DockSlot =>
  typeof raw === "string" && raw in DOCK_SLOT_META;
export const isStatusSlot = (raw: unknown): raw is StatusSlot =>
  isDockSlot(raw) && !isVerticalEdge(edgeOfSlot(raw));
export const isCompactSlot = (raw: unknown): raw is CompactSlot =>
  raw === "tc" || raw === "bc";
export const edgeOfSlot = (slot: DockSlot): DockEdge =>
  DOCK_SLOT_META[slot].edge;
export const orientationOfSlot = (slot: DockSlot): DockOrientation =>
  DOCK_SLOT_META[slot].orientation;

const clamp = (val: number, min: number, max: number): number =>
  max < min ? min : Math.max(min, Math.min(max, val));
export const clampRound = (val: number, min: number, max: number): number =>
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
  if (typeof window === "undefined" && viewportWidth === undefined) {
    return false;
  }
  const width = viewportWidth ?? readVisualViewport().width;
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
  return width <= 480 || isShortLandscapeTouchViewport() ? 8 : 14;
}

function estimateFoldedSize(isRail: boolean, compact: boolean): DockSize {
  if (compact) return { w: 96, h: 28 };
  return isRail ? { w: 27, h: 48 } : { w: 80, h: 26 };
}

export function estimateDockSize(
  orientation: DockOrientation,
  folded: boolean,
  compact = false,
): DockSize {
  const isRail = orientation === "vertical";
  if (folded) return estimateFoldedSize(isRail, compact);
  if (isRail) return compact ? { w: 54, h: 312 } : { w: 44, h: 382 };
  if (typeof window !== "undefined") {
    const { width } = readLayoutViewportSize();
    if (width <= MOBILE_BREAKPOINT_PX) return { w: Math.round(width), h: 48 };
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
  const { safe = ZERO_INSETS, viewport: vp = readLayoutDockSize() } = options;
  const edge = dockEdgeMargin(vp.w);
  const edgeX = options.flushX ? 0 : edge;
  const safeBottom = safe.domBottom ?? safe.bottom;
  return {
    x: clampRound(
      coord.x,
      edgeX + safe.left,
      vp.w - size.w - edgeX - safe.right,
    ),
    y: clampRound(coord.y, edge + safe.top, vp.h - size.h - edge - safeBottom),
  };
}

function readLayoutDockSize(): DockSize {
  const { width, height } = readLayoutViewportSize();
  return { w: width, h: height };
}

/** Allowed top positions for a vertical rail of height `h`. */
function railYBounds(h: number, viewport: DockSize, safe: SafeInsets) {
  const flush = Math.max(0, safe.domBottom ?? 0) + 12;
  return {
    min: safe.top + RAIL_TOP_GAP_PX,
    max: viewport.h - h - Math.max(dockEdgeMargin(viewport.w), flush),
  };
}

interface SlotCoordInput {
  readonly slot: DockSlot;
  readonly size: DockSize;
  readonly viewport: DockSize;
  readonly safe: SafeInsets;
}

function computeBarCoord(input: SlotCoordInput): DockCoord {
  const { slot, size, viewport, safe } = input;
  const fullBleed = size.w >= viewport.w - safe.left - safe.right - 2;
  const margin = fullBleed ? 0 : dockEdgeMargin(viewport.w);
  const minX = margin + safe.left;
  const maxX = Math.max(minX, viewport.w - size.w - margin - safe.right);
  let x = (viewport.w - size.w) / 2;
  if (fullBleed || slot.endsWith("l")) x = minX;
  else if (slot.endsWith("r")) x = maxX;
  const bottomFlush = Math.max(0, safe.domBottom ?? 0);
  const y =
    edgeOfSlot(slot) === "top"
      ? Math.max(0, safe.top)
      : Math.max(margin + safe.top, viewport.h - size.h - bottomFlush);
  return { x: clampRound(x, minX, maxX), y: Math.round(y) };
}

function computeRailCoord(input: SlotCoordInput): DockCoord {
  const { slot, size, viewport, safe } = input;
  const x =
    edgeOfSlot(slot) === "right" ? viewport.w - size.w - safe.right : safe.left;
  let y = (viewport.h - size.h) / 2;
  if (slot.endsWith("t")) y = safe.top + TOP_SLOT_CLEARANCE_PX;
  else if (slot.endsWith("b")) {
    const flush = Math.max(0, safe.domBottom ?? 0) + 16;
    y = viewport.h - size.h - Math.max(BOTTOM_SLOT_RAIL_PAD_PX, flush);
  }
  const { min, max } = railYBounds(size.h, viewport, safe);
  return { x: Math.round(Math.max(0, x)), y: clampRound(y, min, max) };
}

export const computeSlotCoord = (input: SlotCoordInput): DockCoord =>
  isVerticalEdge(edgeOfSlot(input.slot))
    ? computeRailCoord(input)
    : computeBarCoord(input);

const isFarEdge = (edge: DockEdge): boolean =>
  edge === "right" || edge === "bottom";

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

export type FrameSeamEdge = OverlayFrameEdge;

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

export const DEFAULT_FRAME_SEAM_EDGES: readonly FrameSeamEdge[] = [
  "right",
  "left",
  "top",
  "bottom",
];
const ATTACH_GAP_PX = 14;
const DETACH_GAP_PX = 2;
const DRAG_HIT_PX = 36;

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

export const frameSeamEdgeToSlot = (edge: FrameSeamEdge): DockSlot =>
  SEAM_EDGE_TO_SLOT[edge];
/** A dock outside the frame's right edge is flush on its own left side. */
export const frameSeamEdgeToFlush = (edge: FrameSeamEdge): DockEdge =>
  OPPOSITE_EDGE[edge];
export const slotToFrameSeamEdge = (
  slot: DockSlot,
  explicit: boolean,
): FrameSeamEdge | null =>
  explicit
    ? (DEFAULT_FRAME_SEAM_EDGES.find((e) => SEAM_EDGE_TO_SLOT[e] === slot) ??
      null)
    : "right";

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
    const gap = opts.prevEdge === edge ? DETACH_GAP_PX : ATTACH_GAP_PX;
    return resolved[`${edge}Space`] >= thickness + gap;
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

/** The stretch of frame a dock on `edge` runs along, clipped to the viewport. */
function seamSpan(
  edge: FrameSeamEdge,
  snapshot: FrameSeamSnapshot,
  viewportH: number,
): { readonly start: number; readonly length: number } {
  if (!isVerticalEdge(edge)) {
    return { start: snapshot.left, length: snapshot.width };
  }
  const start = Math.max(0, snapshot.top);
  const end = Math.min(viewportH, snapshot.bottom);
  return { start, length: Math.max(0, end - start) };
}

export function computeFrameSeamCoordForEdge(opts: {
  readonly edge: FrameSeamEdge;
  readonly snapshot: FrameSeamSnapshot;
  readonly size: DockSize;
  readonly viewport: DockSize;
  readonly safe: SafeInsets;
}): DockCoord {
  const { edge, snapshot, size, viewport, safe } = opts;
  const rail = isVerticalEdge(edge);
  const seamLine = Math.round(snapshot[edge]);
  // Overlaps the frame's border by 1px so the two read as one surface.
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
      x: clamp(flush, safe.left, Math.max(0, viewport.w - size.w - safe.right)),
      y: clamp(Math.round(midY), min, max),
    };
  }
  const margin = dockEdgeMargin(viewport.w);
  const bottomFlush = Math.max(0, safe.domBottom ?? 0);
  return {
    x: clamp(
      Math.round(span.start + (span.length - size.w) / 2),
      safe.left + Math.max(margin, 12),
      viewport.w - size.w - Math.max(margin, safe.right),
    ),
    y: clamp(flush, safe.top, Math.max(0, viewport.h - size.h - bottomFlush)),
  };
}

interface SeamDragInput extends FrameSeamSnapTarget {
  readonly pointerX: number;
  readonly pointerY: number;
  readonly viewport: DockSize;
}

/** Pointer distance from a dock on `edge`, or null when it isn't a hit. */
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
  const halfThickness = (rail ? opts.railWidth : opts.barHeight) / 2;
  const far = isFarEdge(edge);
  const extent = rail ? viewport.w : viewport.h;
  const center = snapshot[edge] + (far ? halfThickness : -halfThickness);
  const wall = far ? extent - across : across;
  const dist = Math.abs(across - center);
  return dist <= DRAG_HIT_PX && dist < wall ? dist : null;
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

export interface SelectionBarRect {
  left: number;
  top: number;
  width: number;
  height: number;
  docLeft?: number;
  docTop?: number;
}

export function computeSelectionBarPosition(input: {
  rect: SelectionBarRect;
  scrollX: number;
  scrollY: number;
  docWidth: number;
  readOnlyNotes?: boolean;
}): { left: number; top: number; placement: "above" | "below" } {
  const { rect } = input;
  const docLeft = rect.docLeft ?? rect.left + input.scrollX;
  const docTop = rect.docTop ?? rect.top + input.scrollY;
  const halfW = input.readOnlyNotes ? 38 : 78;
  const maxRightPad = input.readOnlyNotes ? 96 : 172;
  const preferAbove = rect.top > 52 && docTop > 52;
  return {
    left: Math.min(
      Math.max(12, docLeft + rect.width / 2 - halfW),
      Math.max(12, input.docWidth - maxRightPad),
    ),
    top: Math.max(12, preferAbove ? docTop - 44 : docTop + rect.height + 8),
    placement: preferAbove ? "above" : "below",
  };
}

export function computeDockSelectionPillPlacement(input: {
  readonly slot: DockSlot;
  readonly folded: boolean;
  readonly coord: DockCoord;
  readonly size: DockSize;
  readonly safe: SafeInsets;
  readonly viewport: DockSize;
  readonly kb: number;
}): { style: CSSProperties; direction: "above" | "below" } {
  const { slot, folded, coord, size, safe, viewport, kb } = input;
  const edge = dockEdgeMargin(viewport.w);
  const padL = edge + safe.left;
  const padR = edge + safe.right;
  const centered: CSSProperties = {
    left: `${padL}px`,
    right: `${padR}px`,
    width: "fit-content",
    marginInline: "auto",
    maxWidth: `min(460px, calc(100vw - ${padL + padR}px))`,
  };
  const above = (bottom: number, horiz = centered) => ({
    style: { bottom: `${bottom}px`, ...horiz },
    direction: "above" as const,
  });
  if (kb > 0) return above(Math.round(kb + 12));
  const floor = edge + safe.bottom;
  const overDock = Math.max(floor, viewport.h - coord.y + 8);
  const side = edgeOfSlot(slot);
  if (folded || isVerticalEdge(side)) {
    return above(folded && slot === "bc" ? overDock : floor);
  }
  let horiz = centered;
  if (slot.endsWith("r")) {
    const right = Math.max(padR, viewport.w - (coord.x + size.w));
    horiz = { right: `${right}px` };
  } else if (slot.endsWith("l")) {
    horiz = { left: `${Math.max(padL, coord.x)}px` };
  }
  return side === "top"
    ? {
        style: { top: `${coord.y + size.h + 8}px`, ...horiz },
        direction: "below",
      }
    : above(overDock, horiz);
}
