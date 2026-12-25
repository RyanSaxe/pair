/**
 * The 12 perimeter dock slots: their edges, labels, estimated sizes, resting
 * coordinates, and which slot a drag is closest to.
 */
import type {
  OverlayCompactSlot,
  OverlayDockSlot,
  OverlayStatusSlot,
} from "@ryansaxe/pair-protocol/overlay-types";
import {
  isCoarsePointer,
  isShortLandscapeTouchViewport,
  readLayoutViewportSize,
  readVisualViewport,
  ZERO_INSETS,
  type SafeInsets,
} from "../viewport.ts";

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

export const clamp = (val: number, min: number, max: number): number =>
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
export function railYBounds(h: number, viewport: DockSize, safe: SafeInsets) {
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

export const isFarEdge = (edge: DockEdge): boolean =>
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
