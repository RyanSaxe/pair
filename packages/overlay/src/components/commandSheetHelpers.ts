/**
 * Pure keyboard shortcut, selection, navigation, and toast-label helpers for
 * the Split Command Workbench (`CommandSheet`).
 */
import type { KeyboardEvent } from "react";
import type { NotificationItem } from "@ryansaxe/pair-protocol";
import type { ThreadOption } from "@ryansaxe/pair-protocol/overlay-types";
import {
  isWaitingOnYouItem,
  type WorkbenchItem,
  type WorkbenchThreadItem,
  type WorkbenchView,
} from "../hooks/workbenchTypes.ts";
import { appendInboxThreadQuery, buildArtifactRouteUrl } from "../route.ts";
import { isOriginRelativeHref } from "../state/notifications.ts";
import { navigateHostOrAssign } from "../route.ts";
import { matchStepDeltaForKey } from "../searchDomHighlight.ts";
import type { SheetInitialTab } from "../store/overlayStore.ts";
import type { UnreadJumpScope } from "../state/threadCycle.ts";

import { NARROW_VIEWPORT_MAX_PX, readVisualViewport } from "../viewport.ts";

export const PHONE_BREAKPOINT_PX = NARROW_VIEWPORT_MAX_PX;

export function isPhoneViewport(): boolean {
  return readVisualViewport().narrow;
}

function isEditableElement(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  return (
    target.tagName === "INPUT" ||
    target.tagName === "TEXTAREA" ||
    target.tagName === "SELECT" ||
    target.isContentEditable
  );
}

export function focusElementInsidePane(
  paneEl: HTMLElement | null,
  composerEl: HTMLTextAreaElement | null,
  selected: WorkbenchItem | null,
): void {
  if (!paneEl) return;
  if (selected?.kind === "thread") {
    if (selected.options.length > 0) {
      const firstPick = paneEl.querySelector(".cw-pick");
      if (firstPick instanceof HTMLElement) {
        firstPick.focus({ preventScroll: true });
        return;
      }
    }
    if (composerEl) {
      composerEl.focus({ preventScroll: true });
      return;
    }
  }
  const openBtn = paneEl.querySelector(".cw-open .btn");
  if (openBtn instanceof HTMLElement) {
    openBtn.focus({ preventScroll: true });
    return;
  }
  paneEl.focus({ preventScroll: true });
}

function navigateToHref(href: string): void {
  navigateHostOrAssign(isOriginRelativeHref(href) ? href : "/");
}

function isUndoShortcut(ev: KeyboardEvent<HTMLDialogElement>): boolean {
  return (
    (ev.metaKey || ev.ctrlKey) && !ev.shiftKey && ev.key.toLowerCase() === "z"
  );
}

function isOpenShortcut(ev: KeyboardEvent<HTMLDialogElement>): boolean {
  return (ev.metaKey || ev.ctrlKey) && ev.key === "Enter";
}

function pickOptionIndexForKey(ev: KeyboardEvent<HTMLDialogElement>): number {
  if (ev.metaKey || ev.ctrlKey || ev.altKey || isPhoneViewport()) return -1;
  if (!/^[1-9]$/.test(ev.key) || isEditableElement(ev.target)) return -1;
  return Number(ev.key) - 1;
}

function handlePaneDigitPick(
  ev: KeyboardEvent<HTMLDialogElement>,
  ctx: {
    selected: WorkbenchItem | null;
    draft: string;
    onPick: (option: ThreadOption) => void;
  },
): boolean {
  const idx = pickOptionIndexForKey(ev);
  if (
    idx < 0 ||
    ctx.draft.trim().length > 0 ||
    ctx.selected?.kind !== "thread" ||
    ctx.selected.resolved
  ) {
    return false;
  }
  const opt = ctx.selected.options[idx];
  if (!opt) return false;
  ev.preventDefault();
  ctx.onPick(opt);
  return true;
}

function itemTargetId(item: WorkbenchItem): string | null {
  if (item.kind === "thread" || item.kind === "page") return item.targetId;
  if (item.kind === "notification") return item.notification.targetId;
  return null;
}

function itemMatchesScope(
  item: WorkbenchItem,
  currentTargetId: string | undefined,
  scope: UnreadJumpScope,
): boolean {
  if (scope === "global" || !currentTargetId) return true;
  return itemTargetId(item) === currentTargetId;
}

function pickNextInWaitingList(
  waiting: readonly WorkbenchItem[],
  selectedKey: string | null,
): WorkbenchItem | null {
  const first = waiting[0];
  if (!first) return null;
  if (!selectedKey) return first;
  const curIdx = waiting.findIndex((item) => item.key === selectedKey);
  if (curIdx < 0) return first;
  return waiting[(curIdx + 1) % waiting.length] ?? first;
}

export function pickNextUnreadWorkbenchItem(
  items: readonly WorkbenchItem[],
  selectedKey: string | null,
  options: {
    readonly scope: UnreadJumpScope;
    readonly currentTargetId?: string;
  },
): WorkbenchItem | null {
  const scoped = items.filter((item) =>
    itemMatchesScope(item, options.currentTargetId, options.scope),
  );
  const unread = scoped
    .filter((item) => item.unread)
    .toSorted((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  if (unread.length > 0) {
    const other = selectedKey
      ? unread.find((item) => item.key !== selectedKey)
      : undefined;
    return other ?? unread[0] ?? null;
  }
  const waiting = scoped
    .filter(isWaitingOnYouItem)
    .toSorted((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  return pickNextInWaitingList(waiting, selectedKey);
}

function handleUnreadCycleKey(
  ev: KeyboardEvent<HTMLDialogElement>,
  onCycleUnread?: (scope: UnreadJumpScope) => void,
): boolean {
  if (!onCycleUnread || ev.metaKey || ev.ctrlKey || ev.altKey) return false;
  if (ev.key.toLowerCase() !== "u" || isEditableElement(ev.target)) {
    return false;
  }
  ev.preventDefault();
  ev.stopPropagation();
  onCycleUnread(ev.shiftKey ? "target" : "global");
  return true;
}

const CTRL_MOVE_KEYS: Readonly<Record<string, -1 | 1>> = { j: 1, k: -1 };
const ARROW_MOVE_KEYS: Readonly<Record<string, -1 | 1>> = {
  ArrowDown: 1,
  ArrowUp: -1,
};

export function listMoveDeltaForKey(ev: {
  key: string;
  ctrlKey: boolean;
  metaKey: boolean;
  altKey: boolean;
  shiftKey: boolean;
}): -1 | 1 | 0 {
  if (ev.metaKey || ev.altKey || ev.shiftKey) return 0;
  if (ev.ctrlKey) return CTRL_MOVE_KEYS[ev.key.toLowerCase()] ?? 0;
  return ARROW_MOVE_KEYS[ev.key] ?? 0;
}

export function hasNavigableTarget(item: WorkbenchItem): boolean {
  if (item.kind !== "thread") return true;
  if (item.isLocal && !item.isExternal) return true;
  return Boolean(item.sourceHref);
}

function isInsideTextArea(target: EventTarget | null): boolean {
  return target instanceof HTMLElement && target.tagName === "TEXTAREA";
}

function isEnterActivatableTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  if (target.tagName === "DIALOG") return true;
  return target.closest(".cw-list") !== null;
}

function isPlainEnterKey(ev: KeyboardEvent<HTMLDialogElement>): boolean {
  return (
    ev.key === "Enter" &&
    !ev.shiftKey &&
    !ev.altKey &&
    !ev.metaKey &&
    !ev.ctrlKey
  );
}

function handleDialogShortcuts(
  ev: KeyboardEvent<HTMLDialogElement>,
  ctx: {
    selected: WorkbenchItem | null;
    hasActiveToast: boolean;
    onUndo: () => void;
    onActivateSelected: () => void;
  },
): boolean {
  if (
    isUndoShortcut(ev) &&
    ctx.hasActiveToast &&
    !isEditableElement(ev.target)
  ) {
    ev.preventDefault();
    ctx.onUndo();
    return true;
  }
  if (isOpenShortcut(ev) && ctx.selected && !isInsideTextArea(ev.target)) {
    ev.preventDefault();
    ev.stopPropagation();
    ctx.onActivateSelected();
    return true;
  }
  return false;
}

export function isEnterPaneKey(ev: {
  key: string;
  ctrlKey: boolean;
  metaKey: boolean;
  altKey: boolean;
  shiftKey: boolean;
}): boolean {
  if (ev.metaKey || ev.altKey || ev.shiftKey) return false;
  return ev.ctrlKey && ev.key.toLowerCase() === "l";
}

export function isPaneReturnSearchKey(ev: {
  key: string;
  ctrlKey: boolean;
  metaKey: boolean;
  altKey: boolean;
  shiftKey: boolean;
}): boolean {
  if (ev.metaKey || ev.altKey) return false;
  if (ev.ctrlKey && !ev.shiftKey && ev.key.toLowerCase() === "h") return true;
  return !ev.ctrlKey && ev.shiftKey && ev.key === "Tab";
}

export function isFocusInsideElement(container: HTMLElement | null): boolean {
  if (!container) return false;
  const root = container.getRootNode();
  const active =
    root instanceof ShadowRoot || root instanceof Document
      ? root.activeElement
      : null;
  return active instanceof Node && container.contains(active);
}

function isInsidePane(target: EventTarget | null): boolean {
  return target instanceof Element && target.closest(".cw-pane") !== null;
}

function handlePaneFocusKeys(
  ev: KeyboardEvent<HTMLDialogElement>,
  ctx: {
    onEnterPane?: () => void;
    onFocusSearch?: () => void;
  },
): boolean {
  if (
    ctx.onFocusSearch &&
    isInsidePane(ev.target) &&
    isPaneReturnSearchKey(ev)
  ) {
    ev.preventDefault();
    ev.stopPropagation();
    ev.nativeEvent.stopImmediatePropagation();
    ctx.onFocusSearch();
    return true;
  }
  if (
    ctx.onEnterPane &&
    !isInsidePane(ev.target) &&
    (isEnterPaneKey(ev) ||
      (ev.key === "ArrowRight" &&
        ev.target instanceof Element &&
        ev.target.closest(".cw-list") !== null))
  ) {
    ev.preventDefault();
    ev.stopPropagation();
    ctx.onEnterPane();
    return true;
  }
  return false;
}

function handleDialogListKey(
  ev: KeyboardEvent<HTMLDialogElement>,
  ctx: {
    selected: WorkbenchItem | null;
    onMoveList: (delta: number) => void;
    onActivateSelected: () => void;
  },
): void {
  const moveDelta = listMoveDeltaForKey(ev);
  if (moveDelta !== 0 && (ev.ctrlKey || !isInsideTextArea(ev.target))) {
    ev.preventDefault();
    ev.stopPropagation();
    ctx.onMoveList(moveDelta);
    return;
  }
  if (
    isPlainEnterKey(ev) &&
    ctx.selected &&
    isEnterActivatableTarget(ev.target)
  ) {
    ev.preventDefault();
    ev.stopPropagation();
    ctx.onActivateSelected();
  }
}

export const WORKBENCH_TABS: readonly WorkbenchView[] = [
  "inbox",
  "waiting",
  "hubs",
  "search",
];

function cycleWorkbenchTab(
  current: WorkbenchView,
  delta: -1 | 1,
): WorkbenchView {
  const idx = WORKBENCH_TABS.indexOf(current);
  const next =
    ((idx < 0 ? 0 : idx) + delta + WORKBENCH_TABS.length) %
    WORKBENCH_TABS.length;
  return WORKBENCH_TABS[next] ?? "inbox";
}

const CTRL_TAB_KEYS: Readonly<Record<string, WorkbenchView>> = {
  "1": "inbox",
  "2": "waiting",
  "3": "hubs",
  "4": "search",
};

const ALT_ARROW_DELTAS: Readonly<Record<string, -1 | 1>> = {
  ArrowLeft: -1,
  ArrowRight: 1,
};

const BRACKET_DELTAS: Readonly<Record<string, -1 | 1>> = {
  "[": -1,
  "]": 1,
};

function tabCycleDelta(
  map: Readonly<Record<string, -1 | 1>>,
  key: string,
  current: WorkbenchView,
): WorkbenchView | null {
  const delta = map[key];
  return delta ? cycleWorkbenchTab(current, delta) : null;
}

export function resolveTabSwitchForKey(
  ev: {
    key: string;
    ctrlKey: boolean;
    metaKey: boolean;
    altKey: boolean;
    shiftKey: boolean;
  },
  current: WorkbenchView,
  allowBracket: boolean,
): WorkbenchView | null {
  if (ev.metaKey || ev.shiftKey) return null;
  if (ev.ctrlKey) {
    return ev.altKey ? null : (CTRL_TAB_KEYS[ev.key] ?? null);
  }
  if (ev.altKey) {
    return tabCycleDelta(ALT_ARROW_DELTAS, ev.key, current);
  }
  return allowBracket ? tabCycleDelta(BRACKET_DELTAS, ev.key, current) : null;
}

function handleDialogTabSwitchKey(
  ev: KeyboardEvent<HTMLDialogElement>,
  ctx: {
    currentView?: WorkbenchView;
    isQueryEmpty?: boolean;
    onChangeView?: (next: WorkbenchView) => void;
  },
): boolean {
  if (!ctx.currentView || !ctx.onChangeView || isInsideTextArea(ev.target)) {
    return false;
  }
  const allowBracket =
    !isEditableElement(ev.target) || Boolean(ctx.isQueryEmpty);
  const nextTab = resolveTabSwitchForKey(ev, ctx.currentView, allowBracket);
  if (!nextTab) return false;
  ev.preventDefault();
  ev.stopPropagation();
  ctx.onChangeView(nextTab);
  return true;
}

export function handleWorkbenchDialogKeyDown(
  ev: KeyboardEvent<HTMLDialogElement>,
  ctx: {
    selected: WorkbenchItem | null;
    draft: string;
    hasActiveToast: boolean;
    hasOpenFilterMenu?: boolean;
    currentView?: WorkbenchView;
    isQueryEmpty?: boolean;
    onChangeView?: (next: WorkbenchView) => void;
    onUndo: () => void;
    onActivateSelected: () => void;
    onPickOption: (option: ThreadOption) => void;
    onMoveList: (delta: number) => void;
    onStepMatch?: (delta: -1 | 1) => void;
    onCycleUnread?: (scope: UnreadJumpScope) => void;
    onEnterPane?: () => void;
    onFocusSearch?: () => void;
  },
): void {
  if (ev.nativeEvent.isComposing || handleDialogShortcuts(ev, ctx)) return;
  if (handleDialogTabSwitchKey(ev, ctx)) return;
  if (ctx.onStepMatch) {
    const stepDelta = matchStepDeltaForKey(ev);
    if (stepDelta !== 0) {
      ev.preventDefault();
      ev.stopPropagation();
      ctx.onStepMatch(stepDelta);
      return;
    }
  }
  if (handlePaneFocusKeys(ev, ctx)) return;
  if (handleUnreadCycleKey(ev, ctx.onCycleUnread)) return;
  if (handlePaneDigitPick(ev, { ...ctx, onPick: ctx.onPickOption })) return;
  if (ctx.hasOpenFilterMenu) return;
  handleDialogListKey(ev, ctx);
}

interface InitialTargetFilter {
  readonly initialThreadId?: string;
  readonly initialNotificationId?: string;
  readonly onlyUnresolvedThreads?: boolean;
}

function findInitialWorkbenchItem(
  items: readonly WorkbenchItem[],
  filter: InitialTargetFilter,
): WorkbenchItem | undefined {
  if (filter.initialThreadId) {
    return items.find(
      (item) =>
        item.kind === "thread" &&
        (!filter.onlyUnresolvedThreads || !item.resolved) &&
        item.threadId === filter.initialThreadId,
    );
  }
  if (filter.initialNotificationId) {
    return items.find(
      (item) =>
        item.kind === "notification" &&
        item.notification.id === filter.initialNotificationId,
    );
  }
  return undefined;
}

export function resolveSelectedWorkbenchItem(options: {
  visibleItems: readonly WorkbenchItem[];
  allItems?: readonly WorkbenchItem[];
  selectedKey: string | null;
  initialThreadId?: string;
  initialNotificationId?: string;
}): WorkbenchItem | null {
  const { visibleItems, allItems, selectedKey } = options;
  if (selectedKey) {
    const match =
      visibleItems.find((item) => item.key === selectedKey) ??
      allItems?.find((item) => item.key === selectedKey);
    if (match) return match;
  }
  return (
    findInitialWorkbenchItem(visibleItems, {
      initialThreadId: options.initialThreadId,
      initialNotificationId: options.initialNotificationId,
    }) ??
    visibleItems[0] ??
    null
  );
}

export function includeInitialThread(options: {
  visibleItems: readonly WorkbenchItem[];
  allItems: readonly WorkbenchItem[];
  effectiveView: WorkbenchView;
  initialThreadId?: string;
  initialNotificationId?: string;
}): readonly WorkbenchItem[] {
  const { visibleItems, allItems, effectiveView } = options;
  if (effectiveView !== "inbox") return visibleItems;
  const initial = findInitialWorkbenchItem(allItems, {
    initialThreadId: options.initialThreadId,
    initialNotificationId: options.initialNotificationId,
    onlyUnresolvedThreads: true,
  });
  if (!initial || visibleItems.some((item) => item.key === initial.key)) {
    return visibleItems;
  }
  return [initial, ...visibleItems];
}

export function resolveInitialWorkbenchView(
  initialTab: SheetInitialTab | undefined,
  initialThreadId: string | undefined,
): WorkbenchView {
  if (initialTab === "hubs") return "hubs";
  if (initialTab === "all") return "search";
  if (initialTab === "updates") return "inbox";
  return initialThreadId ? "inbox" : "search";
}

export function resolveInitialMobileView(
  initialThreadId?: string,
  initialNotificationId?: string,
): "list" | "detail" {
  return initialThreadId || initialNotificationId ? "detail" : "list";
}

export function addKeyToSet(prev: Set<string>, key: string): Set<string> {
  if (prev.has(key)) return prev;
  const next = new Set(prev);
  next.add(key);
  return next;
}

function resolveCrossRouteThreadHref(item: WorkbenchThreadItem): string | null {
  if (item.sourceHref) {
    return item.isExternal
      ? appendInboxThreadQuery(item.sourceHref, item.threadId)
      : item.sourceHref;
  }
  if (item.isLocal && item.anchorRoute) {
    return `${buildArtifactRouteUrl(item.targetId, item.anchorRoute)}#thread=${encodeURIComponent(item.threadId)}`;
  }
  return null;
}

function openWorkbenchThreadAction(
  item: WorkbenchThreadItem,
  handlers: {
    readonly onSelectThread: (threadId: string) => void;
    readonly onClose?: () => void;
  },
): void {
  if (item.isLocal && !item.isExternal && item.isOnCurrentRoute) {
    handlers.onSelectThread(item.threadId);
    return;
  }
  const dest = resolveCrossRouteThreadHref(item);
  if (dest) {
    handlers.onClose?.();
    navigateToHref(dest);
    return;
  }
  if (item.isLocal && !item.isExternal) {
    handlers.onSelectThread(item.threadId);
  }
}

function appendFindHash(href: string, searchText: string | undefined): string {
  const q = searchText?.trim();
  if (!q || href.includes("#")) return href;
  return `${href}#find=${encodeURIComponent(q)}`;
}

export function openWorkbenchItemAction(
  item: WorkbenchItem,
  handlers: {
    readonly onSelectNote: (noteId: string) => void;
    readonly onJumpNotification: (item: NotificationItem) => void;
    readonly onSelectThread: (threadId: string) => void;
    readonly onClose?: () => void;
    readonly searchText?: string;
  },
): void {
  if (item.kind === "page") {
    const dest = appendFindHash(item.href, handlers.searchText);
    handlers.onClose?.();
    navigateToHref(dest);
    return;
  }
  if (item.kind === "note") {
    handlers.onSelectNote(item.note.id);
    return;
  }
  if (item.kind === "notification") {
    handlers.onJumpNotification(item.notification);
    return;
  }
  openWorkbenchThreadAction(item, handlers);
}

export function isParsedQueryActive(parsed: {
  searchText: string;
  activeNamespace: string | null;
  unknownNamespace: string | null;
}): boolean {
  return (
    parsed.searchText.length > 0 ||
    parsed.activeNamespace !== null ||
    parsed.unknownNamespace !== null
  );
}

export function buildOrderEpochKey(opts: {
  readonly effectiveView: WorkbenchView;
  readonly parsedQuery: {
    readonly searchText: string;
    readonly activeNamespace: string | null;
    readonly unknownNamespace: string | null;
  };
  readonly filters: {
    readonly localOnly: boolean;
    readonly selectedKinds: readonly string[];
  };
}): string {
  const { effectiveView, parsedQuery, filters } = opts;
  return [
    effectiveView,
    parsedQuery.searchText,
    parsedQuery.activeNamespace ?? "",
    parsedQuery.unknownNamespace ?? "",
    filters.localOnly ? "1" : "0",
    filters.selectedKinds.join(","),
  ].join("|");
}

export function resolveWorkbenchPlacement(
  surfaceMode: "floating" | "sheet",
): "sheet-bottom" | "center" {
  return surfaceMode === "sheet" ? "sheet-bottom" : "center";
}

export function isSearchOrRowFocused(
  dialog: HTMLDialogElement | null,
  searchInput: HTMLInputElement | null,
): boolean {
  const rootNode = dialog?.getRootNode();
  const activeEl =
    rootNode instanceof ShadowRoot || rootNode instanceof Document
      ? rootNode.activeElement
      : null;
  return (
    activeEl === searchInput ||
    (activeEl instanceof HTMLElement && activeEl.classList.contains("cw-row"))
  );
}

export function resolveBackLabel(
  isSearching: boolean,
  effectiveView: WorkbenchView,
): string {
  if (effectiveView === "hubs") return "Hubs";
  if (isSearching) return "Results";
  if (effectiveView === "waiting") return "Waiting";
  return effectiveView === "search" ? "Search" : "Inbox";
}
