/**
 * Pure Spotlight keyboard navigation, focus, selection, unread cycling, and
 * item-activation helpers for the Split Command Workbench.
 */
import type { KeyboardEvent } from "react";
import type { NotificationItem } from "@ryansaxe/pair-protocol";
import type {
  Attachment,
  ThreadOption,
} from "@ryansaxe/pair-protocol/overlay-types";
import {
  appendInboxThreadQuery,
  buildArtifactRouteUrl,
  isExplicitPreviewUrl,
  navigateHostOrAssign,
} from "../route.ts";
import {
  isOriginRelativeHref,
  notificationMatchesThread,
} from "../state/notifications.ts";
import type { UnreadJumpScope } from "../state/threadCycle.ts";
import { NARROW_VIEWPORT_MAX_PX, readVisualViewport } from "../viewport.ts";
import { matchStepDeltaForKey } from "./domHighlight.ts";
import type {
  CrossTargetReplyInput,
  CrossTargetReplyResult,
} from "./hubDataClient.ts";
import {
  isWaitingOnAgentItem,
  isWaitingOnYouItem,
  sortWorkbenchItems,
  type ParsedWorkbenchQuery,
  type PendingWorkbenchReply,
  type WorkbenchItem,
  type WorkbenchThreadItem,
  type WorkbenchView,
} from "./workbenchModel.ts";

export const PHONE_BREAKPOINT_PX = NARROW_VIEWPORT_MAX_PX;
export const isPhoneViewport = (): boolean => readVisualViewport().narrow;

export const WORKBENCH_TABS: readonly WorkbenchView[] = [
  "inbox",
  "waiting",
  "hubs",
  "search",
];

const CTRL_MOVE_KEYS: Readonly<Record<string, -1 | 1>> = { j: 1, k: -1 };
const ARROW_MOVE_KEYS: Readonly<Record<string, -1 | 1>> = {
  ArrowDown: 1,
  ArrowUp: -1,
};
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
const BRACKET_DELTAS: Readonly<Record<string, -1 | 1>> = { "[": -1, "]": 1 };

interface KeyModEvent {
  readonly key: string;
  readonly ctrlKey: boolean;
  readonly metaKey: boolean;
  readonly altKey: boolean;
  readonly shiftKey: boolean;
}

const isEditableElement = (target: EventTarget | null): boolean =>
  target instanceof HTMLElement &&
  (target.tagName === "INPUT" ||
    target.tagName === "TEXTAREA" ||
    target.tagName === "SELECT" ||
    target.isContentEditable);

const isInsideTextArea = (target: EventTarget | null): boolean =>
  target instanceof HTMLElement && target.tagName === "TEXTAREA";

const isInsidePane = (target: EventTarget | null): boolean =>
  target instanceof Element && target.closest(".cw-pane") !== null;

const navigateOriginHref = (href: string): void =>
  navigateHostOrAssign(isOriginRelativeHref(href) ? href : "/");

export function listMoveDeltaForKey(ev: KeyModEvent): -1 | 1 | 0 {
  if (ev.metaKey || ev.altKey || ev.shiftKey) return 0;
  if (ev.ctrlKey) return CTRL_MOVE_KEYS[ev.key.toLowerCase()] ?? 0;
  return ARROW_MOVE_KEYS[ev.key] ?? 0;
}

export function isEnterPaneKey(ev: KeyModEvent): boolean {
  return (
    !ev.metaKey &&
    !ev.altKey &&
    !ev.shiftKey &&
    ev.ctrlKey &&
    ev.key.toLowerCase() === "l"
  );
}

export function isPaneReturnSearchKey(ev: KeyModEvent): boolean {
  if (ev.metaKey || ev.altKey) return false;
  if (ev.ctrlKey && !ev.shiftKey && ev.key.toLowerCase() === "h") return true;
  return !ev.ctrlKey && ev.shiftKey && ev.key === "Tab";
}

function cycleTab(current: WorkbenchView, delta: -1 | 1): WorkbenchView {
  const idx = WORKBENCH_TABS.indexOf(current);
  const next =
    ((idx < 0 ? 0 : idx) + delta + WORKBENCH_TABS.length) %
    WORKBENCH_TABS.length;
  return WORKBENCH_TABS[next] ?? "inbox";
}

export function resolveTabSwitchForKey(
  ev: KeyModEvent,
  current: WorkbenchView,
  allowBracket: boolean,
): WorkbenchView | null {
  if (ev.metaKey || ev.shiftKey) return null;
  if (ev.ctrlKey) return ev.altKey ? null : (CTRL_TAB_KEYS[ev.key] ?? null);
  if (ev.altKey) {
    const delta = ALT_ARROW_DELTAS[ev.key];
    return delta ? cycleTab(current, delta) : null;
  }
  const delta = allowBracket ? BRACKET_DELTAS[ev.key] : undefined;
  return delta ? cycleTab(current, delta) : null;
}

export function focusElementInsidePane(
  paneEl: HTMLElement | null,
  composerEl: HTMLTextAreaElement | null,
  selected: WorkbenchItem | null,
): void {
  if (!paneEl) return;
  if (selected?.kind === "thread") {
    const firstPick =
      selected.options.length > 0 ? paneEl.querySelector(".cw-pick") : null;
    if (firstPick instanceof HTMLElement) {
      firstPick.focus({ preventScroll: true });
      return;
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

export function isFocusInsideElement(container: HTMLElement | null): boolean {
  if (!container) return false;
  const root = container.getRootNode();
  const active =
    root instanceof ShadowRoot || root instanceof Document
      ? root.activeElement
      : null;
  return active instanceof Node && container.contains(active);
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

export function hasNavigableTarget(item: WorkbenchItem): boolean {
  if (item.kind !== "thread") return true;
  return (item.isLocal && !item.isExternal) || Boolean(item.sourceHref);
}

function itemTargetId(item: WorkbenchItem): string | null {
  if (item.kind === "thread" || item.kind === "page") return item.targetId;
  return item.kind === "notification" ? item.notification.targetId : null;
}

function pickNextInList(
  list: readonly WorkbenchItem[],
  selectedKey: string | null,
): WorkbenchItem | null {
  const first = list[0];
  if (!first) return null;
  const curIdx = selectedKey
    ? list.findIndex((i) => i.key === selectedKey)
    : -1;
  return curIdx < 0 ? first : (list[(curIdx + 1) % list.length] ?? first);
}

export function pickNextUnreadWorkbenchItem(
  items: readonly WorkbenchItem[],
  selectedKey: string | null,
  options: {
    readonly scope: UnreadJumpScope;
    readonly currentTargetId?: string;
  },
): WorkbenchItem | null {
  const scoped =
    options.scope === "global" || !options.currentTargetId
      ? items
      : items.filter((item) => itemTargetId(item) === options.currentTargetId);
  const unread = scoped
    .filter((item) => item.unread)
    .toSorted((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  if (unread.length > 0) {
    return (
      (selectedKey ? unread.find((i) => i.key !== selectedKey) : undefined) ??
      unread[0] ??
      null
    );
  }
  const waiting = scoped
    .filter(isWaitingOnYouItem)
    .toSorted((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  return pickNextInList(waiting, selectedKey);
}

export interface WorkbenchDialogKeyContext {
  readonly selected: WorkbenchItem | null;
  readonly draft: string;
  readonly hasActiveToast: boolean;
  readonly hasOpenFilterMenu?: boolean;
  readonly currentView?: WorkbenchView;
  readonly isQueryEmpty?: boolean;
  readonly onChangeView?: (next: WorkbenchView) => void;
  readonly onUndo: () => void;
  readonly onActivateSelected: () => void;
  readonly onPickOption: (option: ThreadOption) => void;
  readonly onMoveList: (delta: number) => void;
  readonly onStepMatch?: (delta: -1 | 1) => void;
  readonly onCycleUnread?: (scope: UnreadJumpScope) => void;
  readonly onEnterPane?: () => void;
  readonly onFocusSearch?: () => void;
}

function handleModKeyAction(
  ev: KeyboardEvent<HTMLDialogElement>,
  ctx: WorkbenchDialogKeyContext,
): boolean {
  if (!ev.metaKey && !ev.ctrlKey) return false;
  if (
    !ev.shiftKey &&
    ev.key.toLowerCase() === "z" &&
    ctx.hasActiveToast &&
    !isEditableElement(ev.target)
  ) {
    ev.preventDefault();
    ctx.onUndo();
    return true;
  }
  if (ev.key === "Enter" && ctx.selected && !isInsideTextArea(ev.target)) {
    ev.preventDefault();
    ev.stopPropagation();
    ctx.onActivateSelected();
    return true;
  }
  return false;
}

function handleTabAndMatchKey(
  ev: KeyboardEvent<HTMLDialogElement>,
  ctx: WorkbenchDialogKeyContext,
): boolean {
  if (ctx.currentView && ctx.onChangeView && !isInsideTextArea(ev.target)) {
    const allowBracket =
      !isEditableElement(ev.target) || Boolean(ctx.isQueryEmpty);
    const nextTab = resolveTabSwitchForKey(ev, ctx.currentView, allowBracket);
    if (nextTab) {
      ev.preventDefault();
      ev.stopPropagation();
      ctx.onChangeView(nextTab);
      return true;
    }
  }
  if (ctx.onStepMatch) {
    const delta = matchStepDeltaForKey(ev);
    if (delta !== 0) {
      ev.preventDefault();
      ev.stopPropagation();
      ctx.onStepMatch(delta);
      return true;
    }
  }
  return false;
}

function handlePaneKeys(
  ev: KeyboardEvent<HTMLDialogElement>,
  ctx: WorkbenchDialogKeyContext,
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
  const arrowRightInList =
    ev.key === "ArrowRight" &&
    ev.target instanceof Element &&
    ev.target.closest(".cw-list") !== null;
  if (
    ctx.onEnterPane &&
    !isInsidePane(ev.target) &&
    (isEnterPaneKey(ev) || arrowRightInList)
  ) {
    ev.preventDefault();
    ev.stopPropagation();
    ctx.onEnterPane();
    return true;
  }
  return false;
}

function pickDigitOption(
  ev: KeyboardEvent<HTMLDialogElement>,
  ctx: WorkbenchDialogKeyContext,
): boolean {
  if (
    isPhoneViewport() ||
    !/^[1-9]$/.test(ev.key) ||
    ctx.draft.trim().length > 0 ||
    ctx.selected?.kind !== "thread" ||
    ctx.selected.resolved
  ) {
    return false;
  }
  const opt = ctx.selected.options[Number(ev.key) - 1];
  if (!opt) return false;
  ev.preventDefault();
  ctx.onPickOption(opt);
  return true;
}

function handleSingleKeyActions(
  ev: KeyboardEvent<HTMLDialogElement>,
  ctx: WorkbenchDialogKeyContext,
): boolean {
  if (ev.metaKey || ev.ctrlKey || ev.altKey || isEditableElement(ev.target)) {
    return false;
  }
  if (ctx.onCycleUnread && ev.key.toLowerCase() === "u") {
    ev.preventDefault();
    ev.stopPropagation();
    ctx.onCycleUnread(ev.shiftKey ? "target" : "global");
    return true;
  }
  return pickDigitOption(ev, ctx);
}

function isPlainListEnter(
  ev: KeyboardEvent<HTMLDialogElement>,
  hasSelected: boolean,
): boolean {
  if (
    !hasSelected ||
    ev.key !== "Enter" ||
    ev.shiftKey ||
    ev.altKey ||
    ev.metaKey ||
    ev.ctrlKey
  ) {
    return false;
  }
  return (
    ev.target instanceof HTMLElement &&
    (ev.target.tagName === "DIALOG" || ev.target.closest(".cw-list") !== null)
  );
}

function handlePreListShortcuts(
  ev: KeyboardEvent<HTMLDialogElement>,
  ctx: WorkbenchDialogKeyContext,
): boolean {
  return (
    handleModKeyAction(ev, ctx) ||
    handleTabAndMatchKey(ev, ctx) ||
    handlePaneKeys(ev, ctx) ||
    handleSingleKeyActions(ev, ctx) ||
    Boolean(ctx.hasOpenFilterMenu)
  );
}

export function handleWorkbenchDialogKeyDown(
  ev: KeyboardEvent<HTMLDialogElement>,
  ctx: WorkbenchDialogKeyContext,
): void {
  if (ev.nativeEvent.isComposing || handlePreListShortcuts(ev, ctx)) return;
  const moveDelta = listMoveDeltaForKey(ev);
  if (moveDelta !== 0 && (ev.ctrlKey || !isInsideTextArea(ev.target))) {
    ev.preventDefault();
    ev.stopPropagation();
    ctx.onMoveList(moveDelta);
    return;
  }
  if (isPlainListEnter(ev, ctx.selected !== null)) {
    ev.preventDefault();
    ev.stopPropagation();
    ctx.onActivateSelected();
  }
}

function findInitialItem(
  items: readonly WorkbenchItem[],
  opts: {
    readonly initialThreadId?: string;
    readonly initialNotificationId?: string;
    readonly onlyUnresolvedThreads?: boolean;
  },
): WorkbenchItem | undefined {
  if (opts.initialThreadId) {
    return items.find(
      (i) =>
        i.kind === "thread" &&
        (!opts.onlyUnresolvedThreads || !i.resolved) &&
        i.threadId === opts.initialThreadId,
    );
  }
  if (opts.initialNotificationId) {
    return items.find(
      (i) =>
        i.kind === "notification" &&
        i.notification.id === opts.initialNotificationId,
    );
  }
  return undefined;
}

export function resolveSelectedWorkbenchItem(options: {
  readonly visibleItems: readonly WorkbenchItem[];
  readonly selectedKey: string | null;
  readonly initialThreadId?: string;
  readonly initialNotificationId?: string;
}): WorkbenchItem | null {
  if (options.selectedKey) {
    const match = options.visibleItems.find(
      (i) => i.key === options.selectedKey,
    );
    if (match) return match;
  }
  return (
    findInitialItem(options.visibleItems, options) ??
    options.visibleItems[0] ??
    null
  );
}

export function includeInitialThread(options: {
  readonly visibleItems: readonly WorkbenchItem[];
  readonly allItems: readonly WorkbenchItem[];
  readonly effectiveView: WorkbenchView;
  readonly isSearching?: boolean;
  readonly initialThreadId?: string;
  readonly initialNotificationId?: string;
}): readonly WorkbenchItem[] {
  if (options.effectiveView !== "inbox" || options.isSearching) {
    return options.visibleItems;
  }
  const initial = findInitialItem(options.allItems, {
    ...options,
    onlyUnresolvedThreads: true,
  });
  if (!initial || options.visibleItems.some((i) => i.key === initial.key)) {
    return options.visibleItems;
  }
  return [initial, ...options.visibleItems];
}

function resolveThreadDest(item: WorkbenchThreadItem): string | null {
  if (item.sourceHref) {
    return item.isExternal
      ? appendInboxThreadQuery(item.sourceHref, item.threadId)
      : item.sourceHref;
  }
  return item.isLocal && item.anchorRoute
    ? `${buildArtifactRouteUrl(item.targetId, item.anchorRoute)}#thread=${encodeURIComponent(item.threadId)}`
    : null;
}

function openThreadItem(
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
  const dest = resolveThreadDest(item);
  if (dest) {
    handlers.onClose?.();
    navigateOriginHref(dest);
  } else if (item.isLocal && !item.isExternal) {
    handlers.onSelectThread(item.threadId);
  }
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
    const q = handlers.searchText?.trim();
    const dest =
      q && !item.href.includes("#")
        ? `${item.href}#find=${encodeURIComponent(q)}`
        : item.href;
    handlers.onClose?.();
    navigateOriginHref(dest);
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
  openThreadItem(item, handlers);
}

export function buildOrderEpochKey(opts: {
  readonly effectiveView: WorkbenchView;
  readonly parsedQuery: ParsedWorkbenchQuery;
  readonly localOnly: boolean;
  readonly selectedKinds: readonly string[];
}): string {
  return [
    opts.effectiveView,
    opts.parsedQuery.searchText,
    opts.parsedQuery.activeNamespace ?? "",
    opts.parsedQuery.unknownNamespace ?? "",
    opts.localOnly ? "1" : "0",
    opts.selectedKinds.join(","),
  ].join("|");
}

export const resolveWorkbenchPlacement = (
  surfaceMode: "floating" | "sheet",
): "sheet-bottom" | "center" =>
  surfaceMode === "sheet" ? "sheet-bottom" : "center";

export function resolveBackLabel(
  isSearching: boolean,
  effectiveView: WorkbenchView,
): string {
  if (effectiveView === "hubs") return "Hubs";
  if (isSearching) return "Results";
  if (effectiveView === "waiting") return "Waiting";
  return effectiveView === "search" ? "Search" : "Inbox";
}

export function markThreadNotificationsRead(
  threadId: string,
  notifications: readonly NotificationItem[],
  onMarkNotificationRead: (id: string) => void,
): void {
  if (isExplicitPreviewUrl()) return;
  const threadIds = new Set([threadId]);
  for (const notif of notifications) {
    if (notif.unread && notificationMatchesThread(notif, threadIds)) {
      onMarkNotificationRead(notif.id);
    }
  }
}

export async function commitWorkbenchReply(opts: {
  readonly entry: PendingWorkbenchReply;
  readonly artifactId: string;
  readonly notifications: readonly NotificationItem[];
  readonly sendCrossTargetReply: (
    input: CrossTargetReplyInput,
  ) => Promise<CrossTargetReplyResult>;
  readonly onReplyThread: (
    threadId: string,
    text: string,
    attachments: Attachment[],
  ) => void;
  readonly onMarkNotificationRead: (id: string) => void;
  readonly onMarkThreadRead: (threadId: string) => void;
}): Promise<boolean> {
  const { entry } = opts;
  const result = await opts.sendCrossTargetReply({
    targetId: entry.targetId,
    threadId: entry.threadId,
    text: entry.text,
    selectedOptionId: entry.selectedOptionId,
    attachments: entry.attachments,
  });
  if (result.ok) {
    markThreadNotificationsRead(
      entry.threadId,
      opts.notifications,
      opts.onMarkNotificationRead,
    );
    if (entry.targetId === opts.artifactId) {
      opts.onMarkThreadRead(entry.threadId);
    }
    return true;
  }
  if (
    result.notFound &&
    entry.targetId === opts.artifactId &&
    !entry.selectedOptionId
  ) {
    opts.onReplyThread(entry.threadId, entry.text, [
      ...(entry.attachments ?? []),
    ]);
    markThreadNotificationsRead(
      entry.threadId,
      opts.notifications,
      opts.onMarkNotificationRead,
    );
    opts.onMarkThreadRead(entry.threadId);
    return true;
  }
  return false;
}

export function resolveWorkbenchThread(opts: {
  readonly item: WorkbenchThreadItem;
  readonly notifications: readonly NotificationItem[];
  readonly onMarkNotificationRead: (id: string) => void;
  readonly onMarkThreadRead: (threadId: string) => void;
  readonly onResolveLocal: (threadId: string, resolved: boolean) => void;
  readonly onPatchRemote: (input: {
    readonly targetId: string;
    readonly threadId: string;
    readonly resolved: boolean;
  }) => Promise<boolean>;
}): void {
  const nextResolved = !opts.item.resolved;
  if (nextResolved) {
    markThreadNotificationsRead(
      opts.item.threadId,
      opts.notifications,
      opts.onMarkNotificationRead,
    );
    if (opts.item.isLocal) opts.onMarkThreadRead(opts.item.threadId);
  }
  if (opts.item.isLocal) {
    opts.onResolveLocal(opts.item.threadId, nextResolved);
  } else {
    void opts.onPatchRemote({
      targetId: opts.item.targetId,
      threadId: opts.item.threadId,
      resolved: nextResolved,
    });
  }
}

function threadMatchesNeedle(
  item: WorkbenchThreadItem,
  needle: string,
): boolean {
  return (
    Boolean(item.anchorQuote?.toLowerCase().includes(needle)) ||
    item.targetTitle.toLowerCase().includes(needle) ||
    item.messages.some((m) => m.text.toLowerCase().includes(needle)) ||
    item.options.some((o) => o.label.toLowerCase().includes(needle))
  );
}

function matchesTextNeedle(item: WorkbenchItem, needle: string): boolean {
  if (!needle || item.title.toLowerCase().includes(needle)) return true;
  if (item.kind === "thread") return threadMatchesNeedle(item, needle);
  if (item.kind === "notification") {
    return item.notification.summary.toLowerCase().includes(needle);
  }
  if (item.kind === "note") {
    return (
      item.note.text.toLowerCase().includes(needle) ||
      Boolean(item.anchorQuote?.toLowerCase().includes(needle))
    );
  }
  return (
    item.hubHit !== null ||
    item.snippet.toLowerCase().includes(needle) ||
    item.targetId.toLowerCase().includes(needle)
  );
}

function isInboxItem(
  item: WorkbenchItem,
  stickyKeys: ReadonlySet<string>,
): boolean {
  if (item.kind === "thread" && item.resolved) return false;
  if (stickyKeys.has(item.key)) return true;
  if (item.kind === "thread") return item.unread || isWaitingOnYouItem(item);
  return item.kind === "notification" && item.unread;
}

export function filterAndSortVisibleItems(opts: {
  readonly rawItems: readonly WorkbenchItem[];
  readonly allItems: readonly WorkbenchItem[];
  readonly view: WorkbenchView;
  readonly parsedQuery: ParsedWorkbenchQuery;
  readonly stickyKeys: ReadonlySet<string>;
}): readonly WorkbenchItem[] {
  if (opts.parsedQuery.unknownNamespace !== null) return [];
  const isSearching =
    opts.parsedQuery.searchText.length > 0 ||
    opts.parsedQuery.activeNamespace !== null;
  const source = isSearching ? opts.rawItems : opts.allItems;
  let scoped = source;
  if (opts.view === "inbox") {
    scoped = source.filter((item) => isInboxItem(item, opts.stickyKeys));
  } else if (opts.view === "waiting") {
    scoped = source.filter(isWaitingOnAgentItem);
  }
  const needle = opts.parsedQuery.searchText.toLowerCase();
  const activeNs = opts.parsedQuery.activeNamespace?.toLowerCase() ?? null;
  const filtered = scoped.filter(
    (item) =>
      (!activeNs || item.namespace.toLowerCase() === activeNs) &&
      matchesTextNeedle(item, needle),
  );
  if (isSearching) {
    return sortWorkbenchItems(filtered, {
      mode: "search",
      stickyKeys: opts.stickyKeys,
    });
  }
  return opts.view === "inbox"
    ? sortWorkbenchItems(filtered, {
        mode: "inbox",
        stickyKeys: opts.stickyKeys,
      })
    : filtered;
}
