/**
 * Pure viewport-aware dock icon partitioning, overflow menu viewport-clamped
 * positioning, shortcut badge formatting, and plain Send queue section count
 * formatters (zero JSX / DOM dependencies).
 */
import { edgeOfSlot, orientationOfSlot, type DockSlot } from "./dockModel.ts";

const CORE_DOCK_VISIBLE_ICONS = 3;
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

export function formatShortcutBadge(shortcut: string): string {
  const trimmed = shortcut.trim();
  return trimmed.length === 1 ? trimmed.toUpperCase() : trimmed;
}

export function formatActionTip(label: string, shortcut?: string): string {
  const badge = shortcut ? formatShortcutBadge(shortcut) : "";
  return badge ? `${label} · ${badge}` : label;
}

interface PriorityItem {
  readonly id: string;
  readonly priority: number;
  readonly slot?: "start" | "core" | "end";
  readonly neverOverflow?: boolean;
}

interface SafeBox {
  readonly top: number;
  readonly right: number;
  readonly bottom: number;
  readonly left: number;
}

interface DockVisibleCapacityInput {
  readonly slot: DockSlot;
  readonly viewport: { readonly w: number; readonly h: number };
  readonly safe?: SafeBox;
  readonly edge?: number;
  readonly compact?: boolean;
}

const DEFAULT_CAPACITY: DockVisibleCapacityInput = {
  slot: "rm",
  viewport: { w: 1280, h: 800 },
  compact: false,
};

const clampRound = (val: number, min: number, max: number): number =>
  Math.round(Math.max(min, Math.min(max, val)));

function resolveEdgeMargin(viewportWidth: number, edge?: number): number {
  if (edge !== undefined) return edge;
  if (viewportWidth <= 360) return 6;
  return viewportWidth <= 480 ? 8 : 14;
}

function resolveRailMetrics(vh: number, compact: boolean) {
  if (!compact) return { chromePx: 96, stridePx: 34 };
  if (vh <= 460) return { chromePx: 88, stridePx: 38 };
  if (vh <= 580) return { chromePx: 100, stridePx: 42 };
  return { chromePx: 116, stridePx: 46 };
}

function resolveDockMetrics(
  isRail: boolean,
  vp: { readonly w: number; readonly h: number },
  compact: boolean,
) {
  if (isRail) return resolveRailMetrics(vp.h, compact);
  if (vp.w <= 480) return { chromePx: 104, stridePx: 38 };
  return { chromePx: 158, stridePx: compact ? 46 : 36 };
}

export function computeDockVisibleLimit(
  items: readonly PriorityItem[],
  capacity: DockVisibleCapacityInput = DEFAULT_CAPACITY,
): number {
  const safe = capacity.safe ?? { top: 0, right: 0, bottom: 0, left: 0 };
  const edge = resolveEdgeMargin(capacity.viewport.w, capacity.edge);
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
  readonly coord: { readonly x: number; readonly y: number };
  readonly dockSize: { readonly w: number; readonly h: number };
  readonly menuSize: { readonly w: number; readonly h: number };
  readonly viewport: { readonly w: number; readonly h: number };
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
  if (side === "top") {
    return {
      right,
      top: clampRound(input.coord.y + input.dockSize.h + 8, minT, maxT),
    };
  }
  return {
    right,
    bottom: clampRound(input.viewport.h - input.coord.y + 8, minB, maxB),
  };
}

export const formatNotesCount = (count: number): string =>
  count === 1 ? "1 note" : `${count} notes`;
export const formatThreadsCount = (included: number, total: number): string =>
  included === total
    ? `${included} included`
    : `${included} of ${total} included`;
export const formatAnswersCount = (count: number): string =>
  count === 1 ? "1 answer" : `${count} answers`;
