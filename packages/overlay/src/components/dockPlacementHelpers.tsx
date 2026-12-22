import type { ReactElement } from "react";
import {
  estimateDockSize,
  type DockCoord,
  type DockOrientation,
  type DockPlace,
  type SafeInsets,
} from "../hooks/useDockPosition.ts";
import {
  computeFrameSeamCoordForEdge,
  useFrameSeam,
  type FrameSeamEdge,
  type FrameSeamSnapshot,
  type FrameSeamState,
} from "../hooks/useFrameSeam.ts";
import {
  computeSlotCoord,
  slotToDockPlace,
  slotToEdgeFlush,
  slotToOrientation,
  type DockEdgeFlush,
  type DockSlot,
} from "../state/dockSlots.ts";
import {
  clearDesktopDockOverride,
  isDesktopDockExplicit,
  setAttachToFrame,
  setBarPlacementSlot,
  toggleDockSlotEdge,
  type LayoutBucket,
} from "../state/overlayPrefs.ts";

export interface FrameSeamDragTarget {
  readonly snapshot: FrameSeamSnapshot;
  readonly availableEdges: readonly FrameSeamEdge[];
  readonly railWidth: number;
  readonly barHeight: number;
}

export interface DockSeamPlacement {
  readonly frameSeam: FrameSeamState;
  readonly seamEdge: FrameSeamEdge | null;
  readonly seamAttached: boolean;
  readonly frameSeamTarget: FrameSeamDragTarget | null;
  readonly orientation: DockOrientation;
  readonly place: DockPlace;
  readonly slotKey: string;
}

export function slotToFrameSeamEdge(
  slot: DockSlot,
  explicit: boolean,
): FrameSeamEdge | null {
  if (!explicit) return "right";
  if (slot === "rm") return "right";
  if (slot === "lm") return "left";
  if (slot === "tc") return "top";
  if (slot === "bc") return "bottom";
  return null;
}

export function frameSeamEdgeToSlot(edge: FrameSeamEdge): DockSlot {
  if (edge === "left") return "lm";
  if (edge === "top") return "tc";
  if (edge === "bottom") return "bc";
  return "rm";
}

export function frameSeamEdgeToFlush(edge: FrameSeamEdge): DockEdgeFlush {
  if (edge === "right") return "left";
  if (edge === "left") return "right";
  if (edge === "top") return "bottom";
  return "top";
}

export function frameSeamEdgeToPlace(edge: FrameSeamEdge): DockPlace {
  if (edge === "left") return "ml";
  if (edge === "top") return "tc";
  if (edge === "bottom") return "bc";
  return "mr";
}

export function frameSeamEdgeToOrientation(
  edge: FrameSeamEdge,
): DockOrientation {
  return edge === "left" || edge === "right" ? "vertical" : "horizontal";
}

export function useDockSeamPlacement(opts: {
  readonly frameSelector?: string;
  readonly frameEdges?: readonly FrameSeamEdge[];
  readonly attachToFrame: boolean;
  readonly allowVertical: boolean;
  readonly bucket: LayoutBucket;
  readonly compact: boolean;
  readonly effectiveSlot: DockSlot;
  readonly viewport: { readonly w: number; readonly h: number };
}): DockSeamPlacement {
  const expandedRailW = estimateDockSize("mr", false, opts.compact).w;
  const expandedBarH = estimateDockSize("bc", false, opts.compact).h;
  const observe = opts.allowVertical && opts.bucket === "desktop";
  const preferredEdge = slotToFrameSeamEdge(
    opts.effectiveSlot,
    isDesktopDockExplicit(),
  );
  const frameSeam = useFrameSeam({
    frameSelector: opts.frameSelector,
    frameEdges: opts.frameEdges,
    preferredEdge,
    observe,
    enabled: observe && opts.attachToFrame,
    railWidth: expandedRailW,
    barHeight: expandedBarH,
    viewport: opts.viewport,
  });
  const seamEdge = frameSeam.attachedEdge;
  const seamAttached = seamEdge !== null && frameSeam.snapshot !== null;
  const frameSeamTarget: FrameSeamDragTarget | null =
    opts.allowVertical &&
    opts.attachToFrame &&
    frameSeam.snapshot !== null &&
    frameSeam.availableEdges.length > 0
      ? {
          snapshot: frameSeam.snapshot,
          availableEdges: frameSeam.availableEdges,
          railWidth: expandedRailW,
          barHeight: expandedBarH,
        }
      : null;
  const base = resolveDockOrientationAndPlace({
    seamEdge: seamAttached ? seamEdge : null,
    effectiveSlot: opts.effectiveSlot,
  });
  return {
    frameSeam,
    seamEdge: seamAttached ? seamEdge : null,
    seamAttached,
    frameSeamTarget,
    ...base,
  };
}

export interface SettledExpandedSizes {
  compact: boolean;
  bar: { w: number; h: number } | null;
  railH: number | null;
}

export function resolveDockEdgeFlushState(opts: {
  readonly dragging: boolean;
  readonly seamEdge: FrameSeamEdge | null;
  readonly effectiveSlot: DockSlot;
}): DockEdgeFlush {
  if (opts.dragging) return "none";
  if (opts.seamEdge) return frameSeamEdgeToFlush(opts.seamEdge);
  return slotToEdgeFlush(opts.effectiveSlot);
}

export function resolveDockTargetCoord(opts: {
  readonly seamEdge: FrameSeamEdge | null;
  readonly seamSnapshot: FrameSeamSnapshot | null;
  readonly effectiveSlot: DockSlot;
  readonly size: { readonly w: number; readonly h: number };
  readonly viewport: { readonly w: number; readonly h: number };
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

export function resolveDockOrientationAndPlace(opts: {
  readonly seamEdge: FrameSeamEdge | null;
  readonly effectiveSlot: DockSlot;
}): {
  readonly orientation: DockOrientation;
  readonly place: DockPlace;
  readonly slotKey: string;
} {
  if (opts.seamEdge) {
    return {
      orientation: frameSeamEdgeToOrientation(opts.seamEdge),
      place: frameSeamEdgeToPlace(opts.seamEdge),
      slotKey: `frame-seam-${opts.seamEdge}`,
    };
  }
  return {
    orientation: slotToOrientation(opts.effectiveSlot),
    place: slotToDockPlace(opts.effectiveSlot),
    slotKey: opts.effectiveSlot,
  };
}

export function commitFrameSeamEdge(edge: FrameSeamEdge): DockPlace {
  setAttachToFrame(true);
  if (edge === "right") {
    clearDesktopDockOverride();
    return "mr";
  }
  const slot = frameSeamEdgeToSlot(edge);
  setBarPlacementSlot({ bucket: "desktop", target: "dock", slot });
  return frameSeamEdgeToPlace(edge);
}

export function toggleDockPlacementWithSeam(opts: {
  readonly bucket: LayoutBucket;
  readonly seamAttached: boolean;
  readonly frameSeam: FrameSeamState;
  readonly attachToFrame: boolean;
  readonly orientation: DockOrientation;
  readonly viewport: { readonly w: number; readonly h: number };
}): void {
  if (opts.seamAttached) {
    setBarPlacementSlot({ bucket: "desktop", target: "dock", slot: "bc" });
    return;
  }
  if (
    opts.bucket === "desktop" &&
    opts.attachToFrame &&
    opts.orientation === "horizontal" &&
    opts.frameSeam.availableEdges.includes("right")
  ) {
    clearDesktopDockOverride();
    return;
  }
  toggleDockSlotEdge(opts.viewport.w, opts.viewport.h);
}

function resolveGhostSize(opts: {
  readonly orientation: DockOrientation;
  readonly place: DockPlace;
  readonly folded: boolean;
  readonly compact: boolean;
  readonly settled: SettledExpandedSizes;
}): { readonly w: number; readonly h: number } {
  const fallback = estimateDockSize(opts.place, opts.folded, opts.compact);
  if (opts.folded) return fallback;
  if (opts.orientation === "vertical" && opts.settled.railH) {
    return { w: fallback.w, h: opts.settled.railH };
  }
  if (opts.orientation === "horizontal" && opts.settled.bar) {
    return opts.settled.bar;
  }
  return fallback;
}

function renderGhostBox(opts: {
  readonly folded: boolean;
  readonly edge: DockEdgeFlush;
  readonly pos: DockCoord;
  readonly size: { readonly w: number; readonly h: number };
}): ReactElement {
  return (
    <div
      className={opts.folded ? "dock-snap-ghost is-min" : "dock-snap-ghost"}
      data-edge-flush={opts.edge}
      aria-hidden="true"
      style={{
        left: `${opts.pos.x}px`,
        top: `${opts.pos.y}px`,
        width: `${opts.size.w}px`,
        height: `${opts.size.h}px`,
      }}
    />
  );
}

export function DockDragPreviewGhost(props: {
  readonly dragging: boolean;
  readonly previewFrameSeamEdge: FrameSeamEdge | null;
  readonly previewSlot: DockSlot | null;
  readonly seamSnapshot: FrameSeamSnapshot | null;
  readonly folded: boolean;
  readonly compact: boolean;
  readonly viewport: { readonly w: number; readonly h: number };
  readonly safe: SafeInsets;
  readonly settled: SettledExpandedSizes;
}): ReactElement | null {
  if (!props.dragging) return null;
  if (props.previewFrameSeamEdge && props.seamSnapshot) {
    const edge = props.previewFrameSeamEdge;
    const size = resolveGhostSize({
      orientation: frameSeamEdgeToOrientation(edge),
      place: frameSeamEdgeToPlace(edge),
      folded: props.folded,
      compact: props.compact,
      settled: props.settled,
    });
    const pos = computeFrameSeamCoordForEdge({
      edge,
      snapshot: props.seamSnapshot,
      size,
      viewport: props.viewport,
      safe: props.safe,
    });
    return renderGhostBox({
      folded: props.folded,
      edge: frameSeamEdgeToFlush(edge),
      pos,
      size,
    });
  }
  if (!props.previewSlot) return null;
  const size = resolveGhostSize({
    orientation: slotToOrientation(props.previewSlot),
    place: slotToDockPlace(props.previewSlot),
    folded: props.folded,
    compact: props.compact,
    settled: props.settled,
  });
  const pos = computeSlotCoord({
    slot: props.previewSlot,
    size,
    viewport: props.viewport,
    safe: props.safe,
  });
  return renderGhostBox({
    folded: props.folded,
    edge: slotToEdgeFlush(props.previewSlot),
    pos,
    size,
  });
}
