import type { ReactElement } from "react";
import {
  estimateDockSize,
  type DockCoord,
  type DockOrientation,
  type DockPlace,
  type SafeInsets,
} from "../hooks/useDockPosition.ts";
import {
  computeFrameSeamCoord,
  useFrameSeam,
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
  setBarPlacementSlot,
  toggleDockSlotEdge,
  type LayoutBucket,
} from "../state/overlayPrefs.ts";

export interface DockSeamPlacement {
  readonly frameSeam: FrameSeamState;
  readonly seamRight: number | null;
  readonly seamAttached: boolean;
  readonly frameSeamTarget: {
    readonly right: number;
    readonly railWidth: number;
  } | null;
  readonly orientation: DockOrientation;
  readonly place: DockPlace;
  readonly slotKey: string;
}

export function useDockSeamPlacement(opts: {
  readonly frameSelector?: string;
  readonly allowVertical: boolean;
  readonly bucket: LayoutBucket;
  readonly compact: boolean;
  readonly effectiveSlot: DockSlot;
  readonly viewport: { readonly w: number; readonly h: number };
}): DockSeamPlacement {
  const expandedRailW = estimateDockSize("mr", false, opts.compact).w;
  const observe = opts.allowVertical && opts.bucket === "desktop";
  const allowSeamForSlot =
    !isDesktopDockExplicit() || opts.effectiveSlot === "rm";
  const frameSeam = useFrameSeam({
    frameSelector: opts.frameSelector,
    observe,
    enabled: observe && allowSeamForSlot,
    railWidth: expandedRailW,
    viewport: opts.viewport,
  });
  const seamRight = frameSeam.snapshot?.right ?? null;
  const seamAttached = frameSeam.attached && seamRight !== null;
  const frameSeamTarget =
    opts.allowVertical && frameSeam.available && seamRight !== null
      ? { right: seamRight, railWidth: expandedRailW }
      : null;
  const base = resolveDockOrientationAndPlace({
    seamAttached,
    effectiveSlot: opts.effectiveSlot,
  });
  return {
    frameSeam,
    seamRight,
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
  readonly seamAttached: boolean;
  readonly effectiveSlot: DockSlot;
}): DockEdgeFlush {
  if (opts.dragging) return "none";
  if (opts.seamAttached) return "left";
  return slotToEdgeFlush(opts.effectiveSlot);
}

export function resolveDockTargetCoord(opts: {
  readonly seamAttached: boolean;
  readonly seamRight: number | null;
  readonly effectiveSlot: DockSlot;
  readonly size: { readonly w: number; readonly h: number };
  readonly viewport: { readonly w: number; readonly h: number };
  readonly safe: SafeInsets;
}): DockCoord {
  if (opts.seamAttached && opts.seamRight !== null) {
    return computeFrameSeamCoord({
      frameRight: opts.seamRight,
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
  readonly seamAttached: boolean;
  readonly effectiveSlot: DockSlot;
}): {
  readonly orientation: DockOrientation;
  readonly place: DockPlace;
  readonly slotKey: string;
} {
  if (opts.seamAttached) {
    return {
      orientation: "vertical",
      place: "mr",
      slotKey: "frame-seam",
    };
  }
  return {
    orientation: slotToOrientation(opts.effectiveSlot),
    place: slotToDockPlace(opts.effectiveSlot),
    slotKey: opts.effectiveSlot,
  };
}

export function toggleDockPlacementWithSeam(opts: {
  readonly bucket: LayoutBucket;
  readonly seamAttached: boolean;
  readonly frameSeam: FrameSeamState;
  readonly orientation: DockOrientation;
  readonly viewport: { readonly w: number; readonly h: number };
}): void {
  if (opts.seamAttached) {
    setBarPlacementSlot({ bucket: "desktop", target: "dock", slot: "bc" });
    return;
  }
  if (
    opts.bucket === "desktop" &&
    opts.orientation === "horizontal" &&
    opts.frameSeam.available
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
  readonly previewFrameSeam: boolean;
  readonly previewSlot: DockSlot | null;
  readonly seamRight: number | null;
  readonly folded: boolean;
  readonly compact: boolean;
  readonly viewport: { readonly w: number; readonly h: number };
  readonly safe: SafeInsets;
  readonly settled: SettledExpandedSizes;
}): ReactElement | null {
  if (!props.dragging) return null;
  if (props.previewFrameSeam && props.seamRight !== null) {
    const size = resolveGhostSize({
      orientation: "vertical",
      place: "mr",
      folded: props.folded,
      compact: props.compact,
      settled: props.settled,
    });
    const pos = computeFrameSeamCoord({
      frameRight: props.seamRight,
      size,
      viewport: props.viewport,
      safe: props.safe,
    });
    return renderGhostBox({ folded: props.folded, edge: "left", pos, size });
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
