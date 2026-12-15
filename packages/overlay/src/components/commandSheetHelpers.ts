/**
 * Pure keyboard shortcut, selection, navigation, and toast-label helpers for
 * the Split Command Workbench (`CommandSheet`).
 */
import type { KeyboardEvent } from "react";
import type { NotificationItem } from "@ryansaxe/pair-protocol";
import type { ThreadOption } from "@ryansaxe/pair-protocol/overlay-types";
import type {
  WorkbenchItem,
  WorkbenchThreadItem,
  WorkbenchView,
} from "../hooks/workbenchTypes.ts";
import { appendInboxThreadQuery, buildArtifactRouteUrl } from "../route.ts";
import { isOriginRelativeHref } from "../state/notifications.ts";
import type { SheetInitialTab } from "../state/surface.ts";

export const PHONE_BREAKPOINT_PX = 640;

export function isPhoneViewport(): boolean {
  return (
    typeof window !== "undefined" && window.innerWidth <= PHONE_BREAKPOINT_PX
  );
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
  window.location.assign(isOriginRelativeHref(href) ? href : "/");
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

export function pickNextUnreadWorkbenchItem(
  items: readonly WorkbenchItem[],
  selectedKey: string | null,
  delta: 1 | -1,
): WorkbenchItem | null {
  const len = items.length;
  if (len === 0) return null;
  const curIdx = selectedKey
    ? items.findIndex((item) => item.key === selectedKey)
    : -1;
  let start = curIdx + delta;
  if (curIdx < 0) start = delta > 0 ? 0 : len - 1;
  for (let offset = 0; offset < len; offset += 1) {
    const idx = (((start + offset * delta) % len) + len) % len;
    const candidate = items[idx];
    if (candidate?.unread) return candidate;
  }
  return null;
}

function handleUnreadCycleKey(
  ev: KeyboardEvent<HTMLDialogElement>,
  onCycleUnread?: (delta: 1 | -1) => void,
): boolean {
  if (!onCycleUnread || ev.metaKey || ev.ctrlKey || ev.altKey) return false;
  if (ev.key.toLowerCase() !== "u" || isEditableElement(ev.target)) {
    return false;
  }
  ev.preventDefault();
  ev.stopPropagation();
  onCycleUnread(ev.shiftKey ? -1 : 1);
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

function isReturnSearchKey(ev: KeyboardEvent<HTMLDialogElement>): boolean {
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
  return target instanceof HTMLElement && target.closest(".cw-pane") !== null;
}

function handlePaneFocusKeys(
  ev: KeyboardEvent<HTMLDialogElement>,
  ctx: {
    onEnterPane?: () => void;
    onFocusSearch?: () => void;
  },
): boolean {
  if (ctx.onFocusSearch && isInsidePane(ev.target) && isReturnSearchKey(ev)) {
    ev.preventDefault();
    ev.stopPropagation();
    ctx.onFocusSearch();
    return true;
  }
  if (
    ctx.onEnterPane &&
    !isInsidePane(ev.target) &&
    (isEnterPaneKey(ev) ||
      (ev.key === "ArrowRight" &&
        ev.target instanceof HTMLElement &&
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
  if (moveDelta !== 0 && !isInsideTextArea(ev.target)) {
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

export function handleWorkbenchDialogKeyDown(
  ev: KeyboardEvent<HTMLDialogElement>,
  ctx: {
    selected: WorkbenchItem | null;
    draft: string;
    hasActiveToast: boolean;
    hasOpenFilterMenu?: boolean;
    onUndo: () => void;
    onActivateSelected: () => void;
    onPickOption: (option: ThreadOption) => void;
    onMoveList: (delta: number) => void;
    onCycleUnread?: (delta: 1 | -1) => void;
    onEnterPane?: () => void;
    onFocusSearch?: () => void;
  },
): void {
  if (ev.nativeEvent.isComposing || handleDialogShortcuts(ev, ctx)) return;
  if (handlePaneFocusKeys(ev, ctx)) return;
  if (handleUnreadCycleKey(ev, ctx.onCycleUnread)) return;
  if (handlePaneDigitPick(ev, { ...ctx, onPick: ctx.onPickOption })) return;
  if (ctx.hasOpenFilterMenu) return;
  handleDialogListKey(ev, ctx);
}

export function resolveSelectedWorkbenchItem(options: {
  visibleItems: readonly WorkbenchItem[];
  selectedKey: string | null;
  initialThreadId?: string;
}): WorkbenchItem | null {
  const { visibleItems, selectedKey, initialThreadId } = options;
  if (selectedKey) {
    const exact = visibleItems.find((item) => item.key === selectedKey);
    if (exact) return exact;
  }
  if (initialThreadId) {
    const byInitial = visibleItems.find(
      (item) => item.kind === "thread" && item.threadId === initialThreadId,
    );
    if (byInitial) return byInitial;
  }
  return visibleItems[0] ?? null;
}

function formatPickToastLabel(optionLabel: string): string {
  const short =
    optionLabel.length > 28
      ? `${optionLabel.slice(0, 27).trimEnd()}…`
      : optionLabel;
  return `Answered “${short}”`;
}

export function addKeyToSet(prev: Set<string>, key: string): Set<string> {
  if (prev.has(key)) return prev;
  const next = new Set(prev);
  next.add(key);
  return next;
}

export function flushThenRun(
  flushAll: () => Promise<void>,
  fn: () => void,
): void {
  void flushAll()
    .catch(() => undefined)
    .finally(fn);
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
  onSelectThread: (threadId: string) => void,
  flushAll: () => Promise<void>,
): void {
  if (item.isLocal && !item.isExternal && item.isOnCurrentRoute) {
    void flushAll();
    onSelectThread(item.threadId);
    return;
  }
  const dest = resolveCrossRouteThreadHref(item);
  if (dest) {
    flushThenRun(flushAll, () => navigateToHref(dest));
    return;
  }
  if (item.isLocal && !item.isExternal) {
    void flushAll();
    onSelectThread(item.threadId);
  }
}

export function openWorkbenchItemAction(
  item: WorkbenchItem,
  handlers: {
    readonly onSelectNote: (noteId: string) => void;
    readonly onJumpNotification: (item: NotificationItem) => void;
    readonly onSelectThread: (threadId: string) => void;
  },
  flushAll: () => Promise<void>,
): void {
  if (item.kind === "page") {
    flushThenRun(flushAll, () => navigateToHref(item.href));
    return;
  }
  if (item.kind === "note") {
    void flushAll();
    handlers.onSelectNote(item.note.id);
    return;
  }
  if (item.kind === "notification") {
    flushThenRun(flushAll, () =>
      handlers.onJumpNotification(item.notification),
    );
    return;
  }
  openWorkbenchThreadAction(item, handlers.onSelectThread, flushAll);
}

export function includeInitialThread(options: {
  visibleItems: readonly WorkbenchItem[];
  allItems: readonly WorkbenchItem[];
  effectiveView: WorkbenchView;
  initialThreadId?: string;
}): readonly WorkbenchItem[] {
  const { visibleItems, allItems, effectiveView, initialThreadId } = options;
  if (!initialThreadId || effectiveView !== "inbox") return visibleItems;
  const initial = allItems.find(
    (item) =>
      item.kind === "thread" &&
      !item.resolved &&
      item.threadId === initialThreadId,
  );
  if (!initial || visibleItems.some((item) => item.key === initial.key)) {
    return visibleItems;
  }
  return [initial, ...visibleItems];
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

export function resolveInitialWorkbenchView(
  initialTab: SheetInitialTab | undefined,
  initialThreadId: string | undefined,
): WorkbenchView {
  if (initialTab === "all") return "everything";
  if (initialTab === "updates") return "inbox";
  return initialThreadId ? "inbox" : "everything";
}

export function resolveInitialMobileView(
  initialThreadId: string | undefined,
): "list" | "detail" {
  return initialThreadId ? "detail" : "list";
}

export function resolveReplyToastLabel(
  selectedOption: ThreadOption | undefined,
  text: string,
  attachmentCount: number,
): string {
  if (selectedOption) return formatPickToastLabel(selectedOption.label);
  if (text.trim().length > 0) return "Sent reply";
  return attachmentCount === 1 ? "Sent attachment" : "Sent attachments";
}
