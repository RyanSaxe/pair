import type { SafeInsets } from "../viewport.ts";
import {
  clampRound,
  edgeOfSlot,
  orientationOfSlot,
  type DockCoord,
  type DockSize,
  type DockSlot,
  computeSlotCoord,
  dockEdgeMargin,
  estimateDockSize,
  orientationOfEdge,
  type DockEdge,
  type DockOrientation,
  computeFrameSeamCoordForEdge,
  frameSeamEdgeToFlush,
  frameSeamEdgeToSlot,
  type FrameSeamEdge,
  type FrameSeamSnapshot,
} from "./dockSlots.ts";

export { type SafeInsets } from "../viewport.ts";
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
} from "./dockSlots.ts";

interface PriorityItem {
  readonly id: string;
  readonly priority: number;
  readonly neverOverflow?: boolean;
}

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

const COMPACT_DOCK_ICON_PRIORITIES = {
  ...DOCK_ICON_PRIORITIES,
  comment: 70,
  capture: 45,
} as const;

export const resolveDockIconPriorities = (compact: boolean) =>
  compact ? COMPACT_DOCK_ICON_PRIORITIES : DOCK_ICON_PRIORITIES;

const CORE_DOCK_VISIBLE_ICONS = 3;

export function formatShortcutBadge(shortcut: string): string {
  const trimmed = shortcut.trim();
  return trimmed.length === 1 ? trimmed.toUpperCase() : trimmed;
}

export function formatActionTip(label: string, shortcut?: string): string {
  const badge = shortcut ? formatShortcutBadge(shortcut) : "";
  return badge ? `${label} · ${badge}` : label;
}

function resolveDockMetrics(isRail: boolean, vp: DockSize, compact: boolean) {
  if (isRail) {
    if (!compact) return { chromePx: 96, stridePx: 34 };
    if (vp.h <= 460) return { chromePx: 88, stridePx: 38 };
    if (vp.h <= 580) return { chromePx: 100, stridePx: 42 };
    return { chromePx: 116, stridePx: 46 };
  }
  if (vp.w <= 480) return { chromePx: 104, stridePx: 38 };
  return compact
    ? { chromePx: 92, stridePx: 38 }
    : { chromePx: 92, stridePx: 34 };
}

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
  const { viewport, safe, edge, compact } = capacity;
  const isRail = orientationOfSlot(capacity.slot) === "vertical";
  const { chromePx, stridePx } = resolveDockMetrics(isRail, viewport, compact);
  const span = isRail
    ? viewport.h - safe.top - safe.bottom
    : viewport.w - safe.left - safe.right;
  const fits = Math.max(
    CORE_DOCK_VISIBLE_ICONS,
    Math.floor((span - edge * 2 - chromePx) / stridePx),
  );
  // The `…` button takes one place when anything overflows.
  return itemCount <= fits ? fits : Math.max(CORE_DOCK_VISIBLE_ICONS, fits - 1);
}

export function partitionByPriority<T extends PriorityItem>(
  items: readonly T[],
  maxVisible: number,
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
  readonly safe: SafeInsets;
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
