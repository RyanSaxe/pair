/**
 * Pure priority-based dock icon partitioning (slimmed core dock on desktop and
 * mobile), overflow menu viewport-clamped positioning, shortcut badge
 * formatting, and plain Send queue section count formatters (zero JSX / DOM
 * dependencies so both browser components and Node unit tests import them
 * directly).
 */

export const CORE_DOCK_VISIBLE_ICONS = 3;
export const MAX_DOCK_VISIBLE_ICONS = 4;
export const HIGH_PRIORITY_HOST_THRESHOLD = 80;

export const DOCK_ICON_PRIORITIES = {
  comment: 100,
  outline: 95,
  bell: 80,
  general: 60,
  settings: 45,
  capture: 40,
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
}

export function computeDockVisibleLimit(
  items: readonly PriorityItem[],
): number {
  let highPriorityHostCount = 0;
  for (const item of items) {
    if (
      (item.slot === "start" || item.slot === "end") &&
      item.priority >= HIGH_PRIORITY_HOST_THRESHOLD
    ) {
      highPriorityHostCount += 1;
    }
  }
  return Math.min(
    MAX_DOCK_VISIBLE_ICONS,
    CORE_DOCK_VISIBLE_ICONS + highPriorityHostCount,
  );
}

export function partitionByPriority<T extends PriorityItem>(
  items: readonly T[],
  maxVisible: number = computeDockVisibleLimit(items),
): { visible: T[]; overflow: T[] } {
  if (items.length <= maxVisible) {
    return { visible: [...items], overflow: [] };
  }
  const indexed = items.map((item, idx) => ({ item, idx }));
  const ranked = indexed.toSorted(
    (a, b) => b.item.priority - a.item.priority || a.idx - b.idx,
  );
  const keepIndices = new Set(ranked.slice(0, maxVisible).map((e) => e.idx));
  const visible = indexed
    .filter((entry) => keepIndices.has(entry.idx))
    .map((entry) => entry.item);
  const overflow = ranked.slice(maxVisible).map((entry) => entry.item);
  return { visible, overflow };
}

export interface OverflowMenuLayoutInput {
  readonly place: "br" | "bc" | "bl" | "tr" | "tc" | "tl" | "ml" | "mr";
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

  if (input.place === "ml" || input.place === "mr") {
    const rawTop =
      input.triggerTop === undefined
        ? input.coord.y
        : input.triggerTop - RAIL_TRIGGER_OFFSET_PX;
    const top = Math.round(Math.max(minTop, Math.min(maxTop, rawTop)));
    if (input.place === "ml") {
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
  if (input.place.startsWith("t")) {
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
