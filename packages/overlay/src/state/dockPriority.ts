/**
 * Pure priority-based mobile dock icon partitioning, shortcut badge formatting,
 * and plain Send queue section count formatters (zero JSX / DOM dependencies
 * so both browser components and Node unit tests import them directly).
 */

export const MAX_MOBILE_DOCK_ICONS = 5;
export const MOBILE_OVERFLOW_MAX_WIDTH = 480;

export const DOCK_ICON_PRIORITIES = {
  comment: 100,
  bell: 80,
  search: 70,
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
}

export function partitionByPriority<T extends PriorityItem>(
  items: readonly T[],
  isNarrow: boolean,
  maxVisible: number = MAX_MOBILE_DOCK_ICONS,
): { visible: T[]; overflow: T[] } {
  if (!isNarrow || items.length <= maxVisible) {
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
