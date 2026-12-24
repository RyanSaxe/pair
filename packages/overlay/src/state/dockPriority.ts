/**
 * Pure viewport-aware dock icon partitioning (shows every icon directly when
 * the active edge has room and overflows only the lowest-priority actions when
 * space is tight), overflow menu viewport-clamped positioning, shortcut badge
 * formatting, and plain Send queue section count formatters (zero JSX / DOM
 * dependencies so both browser components and Node unit tests import them
 * directly).
 */

import { edgeOfSlot, orientationOfSlot, type DockSlot } from "./dockModel.ts";

const CORE_DOCK_VISIBLE_ICONS = 3;
export const HIGH_PRIORITY_HOST_THRESHOLD = 80;

const DESKTOP_RAIL_CHROME_PX = 96;
const TOUCH_RAIL_CHROME_PX = 116;
const MEDIUM_TOUCH_RAIL_CHROME_PX = 100;
const SHORT_TOUCH_RAIL_CHROME_PX = 88;
const DESKTOP_RAIL_STRIDE_PX = 34;
const TOUCH_RAIL_STRIDE_PX = 46;
const MEDIUM_TOUCH_RAIL_STRIDE_PX = 42;
const SHORT_TOUCH_RAIL_STRIDE_PX = 38;
const MEDIUM_TOUCH_RAIL_MAX_HEIGHT_PX = 580;
const SHORT_TOUCH_RAIL_MAX_HEIGHT_PX = 460;
const BAR_CHROME_PX = 158;
const COMPACT_BAR_CHROME_PX = 104;
const DESKTOP_BAR_STRIDE_PX = 36;
const TOUCH_BAR_STRIDE_PX = 46;
const COMPACT_BAR_STRIDE_PX = 38;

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

export interface PriorityItem {
  readonly id: string;
  readonly priority: number;
  readonly slot?: "start" | "core" | "end";
  readonly neverOverflow?: boolean;
}

export interface DockVisibleCapacityInput {
  readonly slot: DockSlot;
  readonly viewport: { readonly w: number; readonly h: number };
  readonly safe?: {
    readonly top: number;
    readonly right: number;
    readonly bottom: number;
    readonly left: number;
  };
  readonly edge?: number;
  readonly compact?: boolean;
}

const DEFAULT_CAPACITY: DockVisibleCapacityInput = {
  slot: "rm",
  viewport: { w: 1280, h: 800 },
  compact: false,
};

function resolveEdgeMargin(viewportWidth: number, edge?: number): number {
  if (edge !== undefined) return edge;
  if (viewportWidth <= 360) return 6;
  if (viewportWidth <= 480) return 8;
  return 14;
}

function resolveBarMetrics(
  viewportWidth: number,
  compact: boolean,
): { chromePx: number; stridePx: number } {
  if (viewportWidth <= 480) {
    return {
      chromePx: COMPACT_BAR_CHROME_PX,
      stridePx: COMPACT_BAR_STRIDE_PX,
    };
  }
  return {
    chromePx: BAR_CHROME_PX,
    stridePx: compact ? TOUCH_BAR_STRIDE_PX : DESKTOP_BAR_STRIDE_PX,
  };
}

function resolveRailMetrics(
  viewportHeight: number,
  compact: boolean,
): { chromePx: number; stridePx: number } {
  if (!compact) {
    return {
      chromePx: DESKTOP_RAIL_CHROME_PX,
      stridePx: DESKTOP_RAIL_STRIDE_PX,
    };
  }
  if (viewportHeight <= SHORT_TOUCH_RAIL_MAX_HEIGHT_PX) {
    return {
      chromePx: SHORT_TOUCH_RAIL_CHROME_PX,
      stridePx: SHORT_TOUCH_RAIL_STRIDE_PX,
    };
  }
  if (viewportHeight <= MEDIUM_TOUCH_RAIL_MAX_HEIGHT_PX) {
    return {
      chromePx: MEDIUM_TOUCH_RAIL_CHROME_PX,
      stridePx: MEDIUM_TOUCH_RAIL_STRIDE_PX,
    };
  }
  return { chromePx: TOUCH_RAIL_CHROME_PX, stridePx: TOUCH_RAIL_STRIDE_PX };
}

function computeRawDockSlots(capacity: DockVisibleCapacityInput): number {
  const safe = capacity.safe ?? { top: 0, right: 0, bottom: 0, left: 0 };
  const edge = resolveEdgeMargin(capacity.viewport.w, capacity.edge);
  const compact = capacity.compact === true;
  const isRail = orientationOfSlot(capacity.slot) === "vertical";

  if (isRail) {
    const { chromePx, stridePx } = resolveRailMetrics(
      capacity.viewport.h,
      compact,
    );
    const availablePx =
      capacity.viewport.h - safe.top - safe.bottom - edge * 2 - chromePx;
    return Math.max(
      CORE_DOCK_VISIBLE_ICONS,
      Math.floor(availablePx / stridePx),
    );
  }

  const { chromePx, stridePx } = resolveBarMetrics(
    capacity.viewport.w,
    compact,
  );
  const availablePx =
    capacity.viewport.w - safe.left - safe.right - edge * 2 - chromePx;
  return Math.max(CORE_DOCK_VISIBLE_ICONS, Math.floor(availablePx / stridePx));
}

export function computeDockVisibleLimit(
  items: readonly PriorityItem[],
  capacity: DockVisibleCapacityInput = DEFAULT_CAPACITY,
): number {
  const rawSlots = computeRawDockSlots(capacity);
  if (items.length <= rawSlots) {
    return rawSlots;
  }
  return Math.max(CORE_DOCK_VISIBLE_ICONS, rawSlots - 1);
}

export function partitionByPriority<T extends PriorityItem>(
  items: readonly T[],
  maxVisible: number = computeDockVisibleLimit(items),
): { visible: T[]; overflow: T[] } {
  if (items.length <= maxVisible) {
    return { visible: [...items], overflow: [] };
  }
  const indexed = items.map((item, idx) => ({ item, idx }));
  const pinned = indexed.filter((entry) => entry.item.neverOverflow === true);
  const overflowable = indexed
    .filter((entry) => entry.item.neverOverflow !== true)
    .toSorted((a, b) => b.item.priority - a.item.priority || a.idx - b.idx);
  const remainingSlots = Math.max(0, maxVisible - pinned.length);
  const keepIndices = new Set<number>([
    ...pinned.map((entry) => entry.idx),
    ...overflowable.slice(0, remainingSlots).map((entry) => entry.idx),
  ]);
  const visible = indexed
    .filter((entry) => keepIndices.has(entry.idx))
    .map((entry) => entry.item);
  const overflow = overflowable
    .slice(remainingSlots)
    .map((entry) => entry.item);
  return { visible, overflow };
}

export interface OverflowMenuLayoutInput {
  readonly slot: DockSlot;
  readonly coord: { readonly x: number; readonly y: number };
  readonly dockSize: { readonly w: number; readonly h: number };
  readonly menuSize: { readonly w: number; readonly h: number };
  readonly viewport: { readonly w: number; readonly h: number };
  readonly safe: {
    readonly top: number;
    readonly right: number;
    readonly bottom: number;
    readonly left: number;
  };
  readonly edge: number;
  readonly triggerTop?: number;
}

export interface OverflowMenuLayoutResult {
  readonly left?: number;
  readonly right?: number;
  readonly top?: number;
  readonly bottom?: number;
}

const OVERFLOW_GAP_PX = 8;
const RAIL_TRIGGER_OFFSET_PX = 6;

export function computeOverflowMenuPosition(
  input: OverflowMenuLayoutInput,
): OverflowMenuLayoutResult {
  const minLeft = input.edge + input.safe.left;
  const minRight = input.edge + input.safe.right;
  const minTop = input.edge + input.safe.top;
  const minBottom = input.edge + input.safe.bottom;
  const maxTop = Math.max(
    minTop,
    input.viewport.h - minBottom - input.menuSize.h,
  );
  const maxRight = Math.max(
    minRight,
    input.viewport.w - minLeft - input.menuSize.w,
  );
  const maxLeft = Math.max(
    minLeft,
    input.viewport.w - minRight - input.menuSize.w,
  );
  const maxBottom = Math.max(
    minBottom,
    input.viewport.h - minTop - input.menuSize.h,
  );

  const side = edgeOfSlot(input.slot);
  if (side === "left" || side === "right") {
    const rawTop =
      input.triggerTop === undefined
        ? input.coord.y
        : input.triggerTop - RAIL_TRIGGER_OFFSET_PX;
    const top = Math.round(Math.max(minTop, Math.min(maxTop, rawTop)));
    if (side === "left") {
      const left = Math.round(
        Math.max(
          minLeft,
          Math.min(maxLeft, input.coord.x + input.dockSize.w + OVERFLOW_GAP_PX),
        ),
      );
      return { left, top };
    }
    const right = Math.round(
      Math.max(
        minRight,
        Math.min(maxRight, input.viewport.w - input.coord.x + OVERFLOW_GAP_PX),
      ),
    );
    return { right, top };
  }

  const desiredRight = input.viewport.w - (input.coord.x + input.dockSize.w);
  const right = Math.round(
    Math.max(minRight, Math.min(maxRight, desiredRight)),
  );
  if (side === "top") {
    const top = Math.round(
      Math.max(
        minTop,
        Math.min(maxTop, input.coord.y + input.dockSize.h + OVERFLOW_GAP_PX),
      ),
    );
    return { right, top };
  }
  const desiredBottom = input.viewport.h - input.coord.y + OVERFLOW_GAP_PX;
  const bottom = Math.round(
    Math.max(minBottom, Math.min(maxBottom, desiredBottom)),
  );
  return { right, bottom };
}

export function formatNotesCount(count: number): string {
  return count === 1 ? "1 note" : `${count} notes`;
}

export function formatThreadsCount(included: number, total: number): string {
  return included === total
    ? `${included} included`
    : `${included} of ${total} included`;
}

export function formatAnswersCount(count: number): string {
  return count === 1 ? "1 answer" : `${count} answers`;
}
