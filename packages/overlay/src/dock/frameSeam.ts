/**
 * Geometry for docking against the outside of a host page's framed content:
 * which frame edges have room, where the dock sits, and which edge a drag hits.
 */
import type { OverlayFrameEdge } from "@ryansaxe/pair-protocol/overlay-types";
import type { SafeInsets } from "../viewport.ts";
import {
  clamp,
  dockEdgeMargin,
  isFarEdge,
  isVerticalEdge,
  railYBounds,
  type DockCoord,
  type DockEdge,
  type DockSize,
  type DockSlot,
} from "./dockSlots.ts";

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
