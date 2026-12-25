/**
 * Resolves where the dock is: its slot or frame seam, coordinate, flush edge,
 * and size, and how much room it takes from the page.
 */
import type { SafeInsets } from "../viewport.ts";
import {
  clampRound,
  computeSlotCoord,
  dockEdgeMargin,
  edgeOfSlot,
  estimateDockSize,
  orientationOfEdge,
  orientationOfSlot,
  type DockCoord,
  type DockEdge,
  type DockOrientation,
  type DockSize,
  type DockSlot,
} from "./dockSlots.ts";
import {
  computeFrameSeamCoordForEdge,
  frameSeamEdgeToFlush,
  frameSeamEdgeToSlot,
  type FrameSeamEdge,
  type FrameSeamSnapshot,
} from "./frameSeam.ts";

export { readSafeInsets, type SafeInsets } from "../viewport.ts";
export { DOCK_ICON_PRIORITIES, partitionByPriority } from "./dockPacking.ts";
export {
  clampFreeDockCoord,
  DOCK_SLOT_META,
  edgeOfSlot,
  estimateDockSize,
  isStatusSlot,
  resolveNearestDockSlot,
  type DockCoord,
  type DockSize,
  type DockSlot,
  type StatusSlot,
} from "./dockSlots.ts";
export {
  findNearestFrameSeamEdge,
  type FrameSeamEdge,
  type FrameSeamSnapshot,
  type FrameSeamSnapTarget,
} from "./frameSeam.ts";

export type DockEdgeFlush = DockEdge | "none";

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

const EDGE_CLEARANCE_PROXIMITY_PX = 40;

export function resolveDockPlacement(opts: {
  readonly seamEdge: FrameSeamEdge | null;
  readonly effectiveSlot: DockSlot;
}): DockPlacement {
  const { seamEdge, effectiveSlot } = opts;
  if (seamEdge) {
    return {
      slot: frameSeamEdgeToSlot(seamEdge),
      seamEdge,
      edge: seamEdge,
      orientation: orientationOfEdge(seamEdge),
      slotKey: `frame-seam-${seamEdge}`,
    };
  }
  return {
    slot: effectiveSlot,
    seamEdge: null,
    edge: edgeOfSlot(effectiveSlot),
    orientation: orientationOfSlot(effectiveSlot),
    slotKey: effectiveSlot,
  };
}

export function resolveDockEdgeFlushState(opts: {
  readonly dragging: boolean;
  readonly seamEdge: FrameSeamEdge | null;
  readonly effectiveSlot: DockSlot;
}): DockEdgeFlush {
  if (opts.dragging) return "none";
  return opts.seamEdge
    ? frameSeamEdgeToFlush(opts.seamEdge)
    : edgeOfSlot(opts.effectiveSlot);
}

export function resolveDockTargetCoord(opts: {
  readonly seamEdge: FrameSeamEdge | null;
  readonly seamSnapshot: FrameSeamSnapshot | null;
  readonly effectiveSlot: DockSlot;
  readonly size: DockSize;
  readonly viewport: DockSize;
  readonly safe: SafeInsets;
}): DockCoord {
  const { seamEdge, seamSnapshot, effectiveSlot, ...box } = opts;
  return seamEdge && seamSnapshot
    ? computeFrameSeamCoordForEdge({
        ...box,
        edge: seamEdge,
        snapshot: seamSnapshot,
      })
    : computeSlotCoord({ ...box, slot: effectiveSlot });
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

/** The dock's last settled size in this mode, or an estimate before one. */
export function settledDockSize(
  mode: DockSizeMode,
  settled: SettledExpandedSizes,
): DockSize {
  const estimate = estimateDockSize(
    mode.orientation,
    mode.folded,
    mode.compact,
  );
  if (mode.folded) return estimate;
  return mode.orientation === "vertical"
    ? { w: estimate.w, h: settled.railH ?? estimate.h }
    : (settled.bar ?? estimate);
}

/** True while a measurement still belongs to the mode the dock is leaving. */
function isStaleMeasurement(mode: DockSizeMode, measured: DockSize): boolean {
  if (mode.folded) return measured.w > 280 || measured.h > 220;
  return mode.orientation === "vertical"
    ? measured.w > 80 || measured.h < 120
    : measured.w < 120;
}

export const resolvedDockSize = (
  mode: DockSizeMode & { readonly animatingFold: boolean },
  measured: DockSize,
  settled: SettledExpandedSizes,
): DockSize =>
  mode.animatingFold || isStaleMeasurement(mode, measured)
    ? settledDockSize(mode, settled)
    : measured;
