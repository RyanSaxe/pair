/**
 * Spotlight keyboard rules for the Workbench: which key moves the list, switches
 * tabs, or crosses between search and the reading pane, and what is selected.
 */
import type { KeyboardEvent } from "react";
import type { UnreadJumpScope } from "../state/threadCycle.ts";
import { isCoarsePointer, readVisualViewport } from "../viewport.ts";
import { matchStepDeltaForKey } from "./domHighlight.ts";
import type { WorkbenchContextValue } from "./useCommandSheet.ts";
import {
  isWaitingOnYouItem,
  type WorkbenchItem,
  type WorkbenchView,
} from "./workbenchModel.ts";

type Delta = -1 | 1;
type KeyDeltas = Readonly<Record<string, Delta>>;

const WORKBENCH_TABS = ["inbox", "waiting", "hubs", "search"] as const;
const CTRL_MOVE_KEYS: KeyDeltas = { j: 1, k: -1 };
const ARROW_MOVE_KEYS: KeyDeltas = { ArrowDown: 1, ArrowUp: -1 };
const ALT_TAB_KEYS: KeyDeltas = { ArrowLeft: -1, ArrowRight: 1 };
const BRACKET_TAB_KEYS: KeyDeltas = { "[": -1, "]": 1 };

export const isPhoneViewport = (): boolean => readVisualViewport().narrow;

type KeyModifiers = Pick<
  globalThis.KeyboardEvent,
  "key" | "ctrlKey" | "metaKey" | "altKey" | "shiftKey"
>;

/** Marks a key as handled so neither the dialog nor the page sees it again. */
export function consumeKey(ev: KeyboardEvent, opts?: { native: true }): true {
  ev.preventDefault();
  ev.stopPropagation();
  if (opts?.native) ev.nativeEvent.stopImmediatePropagation();
  return true;
}

export function listMoveDeltaForKey(ev: KeyModifiers): Delta | 0 {
  if (ev.metaKey || ev.altKey || ev.shiftKey) return 0;
  if (ev.ctrlKey) return CTRL_MOVE_KEYS[ev.key.toLowerCase()] ?? 0;
  return ARROW_MOVE_KEYS[ev.key] ?? 0;
}

const isPlainCtrlKey = (ev: KeyModifiers, key: string): boolean =>
  ev.ctrlKey &&
  !ev.metaKey &&
  !ev.altKey &&
  !ev.shiftKey &&
  ev.key.toLowerCase() === key;

export const isEnterPaneKey = (ev: KeyModifiers): boolean =>
  isPlainCtrlKey(ev, "l");

export const isShiftTab = (ev: KeyModifiers): boolean =>
  ev.key === "Tab" && ev.shiftKey && !ev.ctrlKey && !ev.metaKey && !ev.altKey;

export const isPaneReturnSearchKey = (ev: KeyModifiers): boolean =>
  isPlainCtrlKey(ev, "h") || isShiftTab(ev);

export function resolveTabSwitchForKey(
  ev: KeyModifiers,
  current: WorkbenchView,
  allowBracket: boolean,
): WorkbenchView | null {
  if (ev.metaKey || ev.shiftKey) return null;
  if (ev.ctrlKey) {
    return (!ev.altKey && WORKBENCH_TABS[Number(ev.key) - 1]) || null;
  }
  const bracketDelta = allowBracket ? BRACKET_TAB_KEYS[ev.key] : undefined;
  const delta = ev.altKey ? ALT_TAB_KEYS[ev.key] : bracketDelta;
  return delta ? stepThrough(WORKBENCH_TABS, current, delta) : null;
}

/** Steps with wraparound; an unknown current entry starts from the first one. */
export function stepThrough<T>(
  list: readonly T[],
  current: T | null,
  delta: number,
): T | null {
  const idx = current === null ? -1 : list.indexOf(current);
  const next = idx < 0 ? 0 : (idx + delta + list.length) % list.length;
  return list[next] ?? null;
}

// ── Focus ──

/** Rows and buttons take clicks without taking focus from the search input. */
export function keepSearchFocus(ev: { preventDefault: () => void }): void {
  if (!isCoarsePointer()) ev.preventDefault();
}

function activeElementNear(el: Element | null): Element | null {
  const root = el?.getRootNode();
  return root instanceof ShadowRoot || root instanceof Document
    ? root.activeElement
    : null;
}

export function focusElementInsidePane(
  paneEl: HTMLElement | null,
  composerEl: HTMLTextAreaElement | null,
  selected: WorkbenchItem | null,
): void {
  const pick = paneEl?.querySelector<HTMLElement>(".cw-pick");
  const threadTarget =
    selected?.kind === "thread" ? (pick ?? composerEl) : null;
  (threadTarget ?? paneEl)?.focus({ preventScroll: true });
}

export const isFocusInsideElement = (container: HTMLElement | null): boolean =>
  container?.contains(activeElementNear(container)) ?? false;

export function isSearchOrRowFocused(searchInput: HTMLElement | null): boolean {
  const active = activeElementNear(searchInput);
  return (
    active !== null &&
    (active === searchInput || active.classList.contains("cw-row"))
  );
}

// ── Selection ──

const newestFirst = (items: readonly WorkbenchItem[]): WorkbenchItem[] =>
  items.toSorted((a, b) => b.updatedAt.localeCompare(a.updatedAt));

/** Unread items first, newest first; then cycles threads waiting on you. */
export function pickNextUnreadWorkbenchItem(
  items: readonly WorkbenchItem[],
  selected: WorkbenchItem | null,
  options: {
    readonly scope: UnreadJumpScope;
    readonly currentTargetId: string;
  },
): WorkbenchItem | null {
  const scoped =
    options.scope === "global"
      ? items
      : items.filter((item) => item.targetId === options.currentTargetId);
  const unread = newestFirst(scoped.filter((item) => item.unread));
  if (unread.length > 0) {
    return unread.find((i) => i.key !== selected?.key) ?? unread[0] ?? null;
  }
  const waiting = newestFirst(scoped.filter(isWaitingOnYouItem));
  const current = waiting.find((i) => i.key === selected?.key) ?? null;
  return stepThrough(waiting, current, 1);
}

function findInitialItem(
  items: readonly WorkbenchItem[],
  opts: {
    readonly initialThreadId?: string;
    readonly initialNotificationId?: string;
  },
): WorkbenchItem | undefined {
  const { initialThreadId, initialNotificationId } = opts;
  if (!initialThreadId && !initialNotificationId) return undefined;
  return items.find((item) =>
    initialThreadId
      ? item.kind === "thread" && item.threadId === initialThreadId
      : item.kind === "notification" &&
        item.notification.id === initialNotificationId,
  );
}

export function resolveSelectedWorkbenchItem(options: {
  readonly visibleItems: readonly WorkbenchItem[];
  readonly selectedKey: string | null;
  readonly initialThreadId?: string;
  readonly initialNotificationId?: string;
}): WorkbenchItem | null {
  const { visibleItems, selectedKey } = options;
  return (
    visibleItems.find((item) => item.key === selectedKey) ??
    findInitialItem(visibleItems, options) ??
    visibleItems[0] ??
    null
  );
}

/** Keeps the thread the Workbench was opened for in the inbox once it is read. */
export function includeInitialThread(options: {
  readonly visibleItems: readonly WorkbenchItem[];
  readonly allItems: readonly WorkbenchItem[];
  readonly effectiveView: WorkbenchView;
  readonly isSearching?: boolean;
  readonly initialThreadId?: string;
  readonly initialNotificationId?: string;
}): readonly WorkbenchItem[] {
  const { visibleItems, allItems } = options;
  if (options.effectiveView !== "inbox" || options.isSearching) {
    return visibleItems;
  }
  const open = allItems.filter((i) => i.kind !== "thread" || !i.resolved);
  const initial = findInitialItem(open, options);
  return !initial || visibleItems.some((i) => i.key === initial.key)
    ? visibleItems
    : [initial, ...visibleItems];
}

// ── Dialog shortcuts ──

type DialogKeyEvent = KeyboardEvent<HTMLDialogElement>;
type DialogKeyRule = (
  ev: DialogKeyEvent,
  ctx: WorkbenchContextValue,
) => boolean;

const isWithin = (ev: DialogKeyEvent, selector: string): boolean =>
  ev.target instanceof Element && ev.target.closest(selector) !== null;

const isTextArea = (ev: DialogKeyEvent): boolean =>
  ev.target instanceof HTMLTextAreaElement;

const isEditable = (ev: DialogKeyEvent): boolean =>
  ev.target instanceof HTMLElement &&
  (ev.target.isContentEditable ||
    ["INPUT", "TEXTAREA", "SELECT"].includes(ev.target.tagName));

const hasCommandModifier = (ev: DialogKeyEvent): boolean =>
  ev.metaKey || ev.ctrlKey || ev.altKey;

const undoArchive: DialogKeyRule = (ev, { model, handlers }) => {
  const isUndo =
    (ev.metaKey || ev.ctrlKey) && !ev.shiftKey && ev.key.toLowerCase() === "z";
  const canUndo = model.isHubsView && model.state.hubArchiveToast !== null;
  if (!isUndo || !canUndo || isEditable(ev)) return false;
  ev.preventDefault();
  handlers.undoArchive();
  return true;
};

const switchTab: DialogKeyRule = (ev, { model, handlers }) => {
  if (isTextArea(ev)) return false;
  const { view, query } = model.state;
  const next = resolveTabSwitchForKey(ev, view, !isEditable(ev) || !query);
  if (!next) return false;
  handlers.changeView(next);
  return consumeKey(ev);
};

const stepMatch: DialogKeyRule = (ev, { onStepMatch }) => {
  const delta = matchStepDeltaForKey(ev);
  if (delta === 0 || !onStepMatch) return false;
  onStepMatch(delta);
  return consumeKey(ev);
};

const crossPane: DialogKeyRule = (ev, { handlers }) => {
  if (isWithin(ev, ".cw-pane")) {
    if (!isPaneReturnSearchKey(ev)) return false;
    handlers.focusSearch();
    return consumeKey(ev, { native: true });
  }
  const rightFromList = ev.key === "ArrowRight" && isWithin(ev, ".cw-list");
  if (!isEnterPaneKey(ev) && !rightFromList) return false;
  handlers.enterPane();
  return consumeKey(ev);
};

const cycleUnread: DialogKeyRule = (ev, { handlers }) => {
  if (ev.key.toLowerCase() !== "u") return false;
  if (hasCommandModifier(ev) || isEditable(ev)) return false;
  handlers.cycleUnread(ev.shiftKey ? "target" : "global");
  return consumeKey(ev);
};

const pickByNumber: DialogKeyRule = (ev, { model, handlers }) => {
  const { selected, active, isHubsView } = model;
  if (hasCommandModifier(ev) || isEditable(ev) || isPhoneViewport()) {
    return false;
  }
  if (isHubsView || selected?.kind !== "thread" || selected.resolved) {
    return false;
  }
  const option = selected.options[Number(ev.key) - 1];
  if (!option || active.draft.trim()) return false;
  ev.preventDefault();
  handlers.pickOption(option);
  return true;
};

const moveList: DialogKeyRule = (ev, { handlers }) => {
  const delta = listMoveDeltaForKey(ev);
  if (delta === 0 || (isTextArea(ev) && !ev.ctrlKey)) return false;
  handlers.moveActiveList(delta);
  return consumeKey(ev);
};

const openSelected: DialogKeyRule = (ev, { model, handlers }) => {
  if (!model.selected && !model.isHubsView) return false;
  handlers.activateActive();
  return consumeKey(ev);
};

const openByCommand: DialogKeyRule = (ev, ctx) =>
  ev.key === "Enter" &&
  (ev.metaKey || ev.ctrlKey) &&
  !isTextArea(ev) &&
  openSelected(ev, ctx);

const openFromList: DialogKeyRule = (ev, ctx) =>
  ev.key === "Enter" &&
  !ev.shiftKey &&
  !hasCommandModifier(ev) &&
  (ev.target === ev.currentTarget || isWithin(ev, ".cw-list")) &&
  openSelected(ev, ctx);

/** An open filter menu owns the arrow keys and Enter. */
const deferToFilterMenu: DialogKeyRule = (_ev, { model }) =>
  model.state.openFilterMenu !== null;

const DIALOG_KEY_RULES: readonly DialogKeyRule[] = [
  undoArchive,
  openByCommand,
  switchTab,
  stepMatch,
  crossPane,
  cycleUnread,
  pickByNumber,
  deferToFilterMenu,
  moveList,
  openFromList,
];

export function handleWorkbenchDialogKeyDown(
  ev: DialogKeyEvent,
  ctx: WorkbenchContextValue,
): void {
  if (ev.nativeEvent.isComposing) return;
  DIALOG_KEY_RULES.some((rule) => rule(ev, ctx));
}
