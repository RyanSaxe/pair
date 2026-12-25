/**
 * Which dock icons fit, which overflow into the `…` menu, and where that menu
 * opens.
 */
import type { SafeInsets } from "../viewport.ts";
import {
  clampRound,
  edgeOfSlot,
  orientationOfSlot,
  type DockCoord,
  type DockSize,
  type DockSlot,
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
  switcher: 88,
  comments: 84,
  capture: 78,
  general: 70,
  comment: 45,
  settings: 35,
  defaultHostAction: 50,
} as const;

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
  return { chromePx: 158, stridePx: compact ? 46 : 36 };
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
