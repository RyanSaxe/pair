/**
 * Pure keyboard shortcut, selection, navigation, and toast-label helpers for
 * the Split Command Workbench (`CommandSheet`).
 */
import type { KeyboardEvent } from "react";
import type { NotificationItem } from "@ryansaxe/pair-protocol";
import type { ThreadOption } from "@ryansaxe/pair-protocol/overlay-types";
import {
  isWaitingOnYouItem,
  parseRevisionFromHref,
  resolveItemDistance,
  type WorkbenchItem,
  type WorkbenchListSection,
  type WorkbenchPageItem,
  type WorkbenchThreadItem,
  type WorkbenchView,
} from "../hooks/workbenchTypes.ts";
import {
  appendInboxThreadQuery,
  buildArtifactRouteUrl,
  resolveAnchorRoute,
} from "../route.ts";
import { isOriginRelativeHref } from "../state/notifications.ts";
import { navigateHostOrAssign } from "../route.ts";
import type { SheetInitialTab } from "../state/surface.ts";
import { matchStepDeltaForKey } from "../searchDomHighlight.ts";
import type { UnreadJumpScope } from "../state/threadCycle.ts";
import {
  isAttachedUrlPage,
  isStandaloneArtifactPage,
} from "../state/workbenchFilters.ts";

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

export function resolveSelectedWorkbenchItem(options: {
  visibleItems: readonly WorkbenchItem[];
  allItems?: readonly WorkbenchItem[];
  selectedKey: string | null;
  initialThreadId?: string;
}): WorkbenchItem | null {
  const { visibleItems, allItems, selectedKey, initialThreadId } = options;
  if (selectedKey) {
    const exact = visibleItems.find((item) => item.key === selectedKey);
    if (exact) return exact;
    const fallback = allItems?.find((item) => item.key === selectedKey);
    if (fallback) return fallback;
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
  handlers: {
    readonly onSelectThread: (threadId: string) => void;
    readonly onClose?: () => void;
  },
  flushAll: () => Promise<void>,
): void {
  if (item.isLocal && !item.isExternal && item.isOnCurrentRoute) {
    void flushAll();
    handlers.onSelectThread(item.threadId);
    return;
  }
  const dest = resolveCrossRouteThreadHref(item);
  if (dest) {
    handlers.onClose?.();
    flushThenRun(flushAll, () => navigateToHref(dest));
    return;
  }
  if (item.isLocal && !item.isExternal) {
    void flushAll();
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
  flushAll: () => Promise<void>,
): void {
  if (item.kind === "page") {
    const dest = appendFindHash(item.href, handlers.searchText);
    handlers.onClose?.();
    flushThenRun(flushAll, () => navigateToHref(dest));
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
  openWorkbenchThreadAction(item, handlers, flushAll);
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
  if (initialTab === "hubs") return "hubs";
  if (initialTab === "all") return "search";
  if (initialTab === "updates") return "inbox";
  return initialThreadId ? "inbox" : "search";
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

export interface FrozenWorkbenchOrderState {
  readonly epochKey: string;
  readonly rankByKey: ReadonlyMap<string, number>;
  readonly sectionByKey: ReadonlyMap<string, string | null>;
  readonly sectionOrder: readonly (string | null)[];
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
    readonly revisionFilter: number | null;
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
    filters.revisionFilter ?? "",
    filters.selectedKinds.join(","),
  ].join("|");
}

export function createFrozenOrderState(
  epochKey: string,
): FrozenWorkbenchOrderState {
  return {
    epochKey,
    rankByKey: new Map(),
    sectionByKey: new Map(),
    sectionOrder: [],
  };
}

function hasUnseenKeysOrSections(
  rawSections: readonly WorkbenchListSection[],
  state: FrozenWorkbenchOrderState,
): boolean {
  for (const section of rawSections) {
    if (!state.sectionOrder.includes(section.title)) return true;
    for (const item of section.items) {
      if (!state.rankByKey.has(item.key)) return true;
    }
  }
  return false;
}

export function reconcileFrozenOrderState(
  prev: FrozenWorkbenchOrderState,
  rawSections: readonly WorkbenchListSection[],
  epochKey: string,
): FrozenWorkbenchOrderState {
  const base =
    prev.epochKey === epochKey ? prev : createFrozenOrderState(epochKey);
  if (
    prev.epochKey === epochKey &&
    !hasUnseenKeysOrSections(rawSections, base)
  ) {
    return prev;
  }
  const rankByKey = new Map(base.rankByKey);
  const sectionByKey = new Map(base.sectionByKey);
  const sectionOrder = [...base.sectionOrder];
  for (const section of rawSections) {
    if (!sectionOrder.includes(section.title)) {
      sectionOrder.push(section.title);
    }
    for (const item of section.items) {
      if (!rankByKey.has(item.key)) {
        rankByKey.set(item.key, rankByKey.size);
        sectionByKey.set(item.key, section.title);
      }
    }
  }
  return { epochKey, rankByKey, sectionByKey, sectionOrder };
}

export function projectFrozenWorkbenchSections(
  rawSections: readonly WorkbenchListSection[],
  state: FrozenWorkbenchOrderState,
): WorkbenchListSection[] {
  const buckets = new Map<string | null, WorkbenchItem[]>();
  for (const section of rawSections) {
    for (const item of section.items) {
      const title = state.sectionByKey.get(item.key) ?? section.title;
      const list = buckets.get(title);
      if (list) list.push(item);
      else buckets.set(title, [item]);
    }
  }
  const out: WorkbenchListSection[] = [];
  for (const title of state.sectionOrder) {
    const list = buckets.get(title);
    if (!list || list.length === 0) continue;
    list.sort(
      (a, b) =>
        (state.rankByKey.get(a.key) ?? 0) - (state.rankByKey.get(b.key) ?? 0),
    );
    out.push({ title, items: list });
  }
  return out;
}

export interface RowDestinationBadge {
  readonly label: string;
  readonly navigates: boolean;
}

export interface RowDestinationContext {
  readonly artifactId: string;
  readonly currentRoute: string;
  readonly revisionLabel?: string;
  readonly currentRevision?: number;
}

function capitalizeWord(word: string): string {
  const trimmed = word.trim();
  if (!trimmed) return "";
  return trimmed.charAt(0).toUpperCase() + trimmed.slice(1);
}

function humanizeSlug(slug: string): string {
  let decoded = slug;
  try {
    decoded = decodeURIComponent(slug);
  } catch {
    decoded = slug;
  }
  const words = decoded.replaceAll(/[-_]+/g, " ").trim();
  return capitalizeWord(words);
}

const INTERNAL_DEST_NAMESPACES = new Set([
  "default",
  "artifact",
  "collection",
  "pair",
  "ask",
]);

function isInternalDestNamespace(value: string): boolean {
  return INTERNAL_DEST_NAMESPACES.has(value.trim().toLowerCase());
}

function nonInternalText(value: string | null | undefined): string | null {
  const trimmed = value?.trim() ?? "";
  if (!trimmed || isInternalDestNamespace(trimmed)) return null;
  return trimmed;
}

function isIgnoredSubtitleHead(head: string): boolean {
  return (
    /^(?:round|rev|html|tsx|url|markdown|md)\b/i.test(head) ||
    /^\d+\s+proposals?$/i.test(head) ||
    isInternalDestNamespace(head)
  );
}

function extractRouteLeaf(href: string): string | null {
  const clean = (href.split(/[?#]/, 1)[0] ?? "").replace(/\/+$/, "");
  if (!clean || clean === "/") return null;
  const pageMatch = /\/p\/([^/]+)$/.exec(clean);
  if (pageMatch?.[1]) return humanizeSlug(pageMatch[1]);
  if (/^\/(?:a\/[^/]+\/rev|s\/[^/]+\/r)\/\d+$/.test(clean)) return null;
  const segs = clean.split("/").filter(Boolean);
  const last = segs.at(-1);
  if (!last || segs.length <= 2) return null;
  return humanizeSlug(last);
}

function formatRevPrefix(
  rev: number | null,
  ctx: Pick<RowDestinationContext, "revisionLabel" | "currentRevision">,
): string | null {
  if (rev === null) return null;
  if (ctx.currentRevision !== undefined && rev === ctx.currentRevision) {
    return null;
  }
  const word = capitalizeWord(ctx.revisionLabel?.trim() || "Rev");
  return `${word} ${rev}`;
}

function joinDestinationParts(
  revPrefix: string | null,
  leaf: string | null,
): string | null {
  if (revPrefix && leaf) return `${revPrefix} › ${leaf}`;
  return leaf ?? revPrefix;
}

function extractSubtitleContainer(item: WorkbenchPageItem): string | null {
  const head = item.subtitle?.trim().split(" · ")[0]?.trim() ?? "";
  if (!head || isIgnoredSubtitleHead(head)) return null;
  if (head.toLowerCase() === item.title.trim().toLowerCase()) return null;
  return head;
}

function extractSessionTitleFromPage(item: WorkbenchPageItem): string {
  const trimmed = item.title.trim();
  const stripped = trimmed.replace(/:\s*(?:Agreed|Work)$/i, "").trim();
  return stripped || trimmed;
}

function resolveScopeThreadLabel(
  item: WorkbenchThreadItem,
  ctx: RowDestinationContext,
): string {
  const route = item.anchorRoute ?? item.sourceHref ?? "";
  const rev = item.revision ?? (route ? parseRevisionFromHref(route) : null);
  const revPrefix = formatRevPrefix(rev, ctx);
  const leaf =
    (route ? extractRouteLeaf(route) : null) ??
    nonInternalText(item.sourceLabel) ??
    nonInternalText(item.targetTitle);
  return joinDestinationParts(revPrefix, leaf) ?? "Open";
}

function resolveScopePageLabel(
  item: WorkbenchPageItem,
  ctx: RowDestinationContext,
): string {
  const rev = item.revision ?? parseRevisionFromHref(item.href);
  const leaf = extractRouteLeaf(item.href) ?? item.title;
  return joinDestinationParts(formatRevPrefix(rev, ctx), leaf) ?? item.title;
}

function resolveScopeDestinationLabel(
  item: WorkbenchItem,
  ctx: RowDestinationContext,
): string {
  if (item.kind === "page") return resolveScopePageLabel(item, ctx);
  if (item.kind === "thread") return resolveScopeThreadLabel(item, ctx);
  if (item.kind === "note") {
    const route = resolveAnchorRoute(item.note.anchor, ctx.artifactId) ?? "";
    return (route ? extractRouteLeaf(route) : null) ?? "Other page";
  }
  return extractRouteLeaf(item.notification.href) ?? "Open";
}

function formatCollectionPageLabel(
  item: WorkbenchPageItem,
  rev: number | null,
  ctx: RowDestinationContext,
): string | null {
  if (!item.href.startsWith("/s/") && !item.docId.startsWith("collection:")) {
    return null;
  }
  const sessionTitle = extractSessionTitleFromPage(item);
  if (!sessionTitle) return null;
  if (rev !== null && sessionTitle === item.title.trim()) {
    const label = ctx.revisionLabel?.trim();
    return label
      ? `${capitalizeWord(label)} ${rev} · ${sessionTitle}`
      : `v${rev} · ${sessionTitle}`;
  }
  return sessionTitle;
}

function resolveElsewherePageLabel(
  item: WorkbenchPageItem,
  ctx: RowDestinationContext,
): string {
  if (isAttachedUrlPage(item)) return "Attached page";
  if (isStandaloneArtifactPage(item) || item.href.startsWith("/a/")) {
    return "Standalone";
  }
  const container = extractSubtitleContainer(item);
  if (container) return container;
  const rev = item.revision ?? parseRevisionFromHref(item.href);
  const collectionLabel = formatCollectionPageLabel(item, rev, ctx);
  if (collectionLabel) return collectionLabel;
  const ns = nonInternalText(item.namespace);
  return joinDestinationParts(formatRevPrefix(rev, ctx), ns) ?? item.title;
}

function resolveElsewhereThreadLabel(item: WorkbenchThreadItem): string {
  const target = nonInternalText(item.targetTitle);
  if (target && target !== "Question") return target;
  const source = nonInternalText(item.sourceLabel);
  if (source) return source;
  if (item.sourceHref?.startsWith("/a/")) return "Standalone";
  return nonInternalText(item.namespace) ?? "Other";
}

function resolveElsewhereDestinationLabel(
  item: WorkbenchItem,
  ctx: RowDestinationContext,
): string {
  if (item.kind === "thread") return resolveElsewhereThreadLabel(item);
  if (item.kind === "page") return resolveElsewherePageLabel(item, ctx);
  if (item.kind === "notification") {
    const leaf = extractRouteLeaf(item.notification.href);
    if (leaf) return leaf;
    return isInternalDestNamespace(item.notification.namespace)
      ? "Other"
      : item.notification.namespace;
  }
  return "Other";
}

export function resolveWorkbenchPlacement(
  surfaceMode: "floating" | "sheet",
): "sheet-bottom" | "center" {
  return surfaceMode === "sheet" ? "sheet-bottom" : "center";
}

export function isWorkbenchBusyResizing(
  resizing: boolean,
  sheetDragging: boolean,
): boolean {
  return resizing || sheetDragging;
}

export function resolveRowDestination(
  item: WorkbenchItem,
  ctx: RowDestinationContext,
): RowDestinationBadge {
  const dist = resolveItemDistance(item, ctx);
  if (dist === "here") return { label: "Here", navigates: false };
  if (!hasNavigableTarget(item)) {
    const ns =
      item.namespace && !isInternalDestNamespace(item.namespace)
        ? item.namespace
        : "Inbox";
    return { label: ns, navigates: false };
  }
  const label =
    dist === "scope"
      ? resolveScopeDestinationLabel(item, ctx)
      : resolveElsewhereDestinationLabel(item, ctx);
  return { label, navigates: true };
}
