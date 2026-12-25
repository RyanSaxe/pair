import { type KeyboardEvent, useSyncExternalStore } from "react";
import type { UnreadJumpScope } from "../state/threadCycle.ts";
import { isCoarsePointer, readVisualViewport } from "../viewport.ts";
import {
  matchStepDeltaForKey,
  isWaitingOnYouItem,
  type WorkbenchItem,
  type WorkbenchView,
  hasNamespaceToken,
  patchWhere,
  setNamespaceInQuery,
  type OpenFilterMenu,
  type PageVersionEntry,
  type PendingWorkbenchReply,
} from "./workbenchModel.ts";
import type { WorkbenchContextValue } from "./useCommandSheet.ts";
import type { Attachment } from "@ryansaxe/pair-protocol/overlay-types";
import type {
  SheetInitialTab,
  SheetPendingReplyDraft,
} from "../store/overlayStore.ts";
import type { HubArchiveToast, HubStatusFilter } from "./hubModel.ts";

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

interface WorkbenchOpenOptions {
  readonly openKey?: string;
  readonly initialTab?: SheetInitialTab;
  readonly initialThreadId?: string;
  readonly initialNotificationId?: string;
  readonly pendingReplyDraft?: SheetPendingReplyDraft;
}

export interface WorkbenchState {
  readonly openKey: string | null;
  readonly view: WorkbenchView;
  readonly query: string;
  readonly caret: number;
  readonly completionDismissed: boolean;
  readonly localOnly: boolean;
  readonly selectedKinds: readonly string[];
  readonly openFilterMenu: OpenFilterMenu;
  readonly selectedKey: string | null;
  /** Rows read while open keep their unread rank so they stay under the cursor. */
  readonly stickyKeys: ReadonlySet<string>;
  readonly mobileView: "list" | "detail";
  readonly drafts: Readonly<Record<string, string>>;
  readonly draftAttachments: Readonly<Record<string, readonly Attachment[]>>;
  readonly uploadingCount: number;
  readonly uploadError: string | null;
  readonly pendingReplies: readonly PendingWorkbenchReply[];
  readonly pendingSeq: number;
  readonly matchTotal: number;
  readonly matchIndex: number;
  readonly matchStep: { readonly seq: number; readonly delta: -1 | 1 };
  readonly selectedPageVersion: {
    readonly itemKey: string;
    readonly version: PageVersionEntry;
  } | null;
  readonly hubStatusFilter: HubStatusFilter;
  readonly hubSelectedKind: string | null;
  readonly selectedHubId: string | null;
  readonly hubArchiveToast: HubArchiveToast | null;
}

type WorkbenchAction = Readonly<
  | { type: "patch"; partial: Partial<WorkbenchState> }
  | { type: "set_view"; view: WorkbenchView }
  | { type: "set_query"; query: string; caret: number }
  | { type: "apply_namespace_completion"; query: string; caret: number }
  | { type: "set_scope"; localOnly: boolean; namespace: string | null }
  | { type: "toggle_kind"; label: string | null }
  | { type: "clear_filters" }
  | { type: "select_item"; key: string; mobileDetail?: boolean }
  | { type: "latch_selection"; key: string }
  | { type: "add_sticky_key"; key: string }
  | { type: "set_draft"; key: string; text: string }
  | { type: "clear_draft"; key: string }
  | { type: "add_attachment"; key: string; attachment: Attachment }
  | { type: "remove_attachment"; key: string; attachmentId: string }
  | { type: "upload_delta"; delta: number; clearError?: boolean }
  | { type: "enqueue_reply"; entry: PendingWorkbenchReply }
  | {
      type: "set_reply_status";
      id: string;
      status: PendingWorkbenchReply["status"] | "done";
    }
  | { type: "step_match"; delta: -1 | 1 }
>;

type ActionOf<T extends WorkbenchAction["type"]> = Extract<
  WorkbenchAction,
  { type: T }
>;

const VIEW_BY_TAB: Readonly<Record<SheetInitialTab, WorkbenchView>> = {
  hubs: "hubs",
  all: "search",
  updates: "inbox",
};

function resolveInitialView({
  initialTab,
  initialThreadId,
}: WorkbenchOpenOptions): WorkbenchView {
  if (initialTab) return VIEW_BY_TAB[initialTab];
  return initialThreadId ? "inbox" : "search";
}

export function createInitialWorkbenchState(
  opts: WorkbenchOpenOptions = {},
): WorkbenchState {
  const { openKey = null, pendingReplyDraft: draft } = opts;
  return {
    openKey,
    view: resolveInitialView(opts),
    query: "",
    caret: 0,
    completionDismissed: false,
    localOnly: false,
    selectedKinds: [],
    openFilterMenu: null,
    selectedKey: draft?.threadKey ?? null,
    drafts: draft ? { [draft.threadKey]: draft.text } : {},
    draftAttachments: draft ? { [draft.threadKey]: draft.attachments } : {},
    stickyKeys: new Set(),
    mobileView:
      opts.initialThreadId || opts.initialNotificationId ? "detail" : "list",
    uploadingCount: 0,
    uploadError: null,
    pendingReplies: [],
    pendingSeq: 0,
    matchTotal: 0,
    matchIndex: 0,
    matchStep: { seq: 0, delta: 1 },
    selectedPageVersion: null,
    hubStatusFilter: "all",
    hubSelectedKind: null,
    selectedHubId: null,
    hubArchiveToast: null,
  };
}

function setDraftAttachments(
  state: WorkbenchState,
  key: string,
  update: (prev: readonly Attachment[]) => readonly Attachment[],
): Partial<WorkbenchState> {
  const { draftAttachments } = state;
  return {
    draftAttachments: {
      ...draftAttachments,
      [key]: update(draftAttachments[key] ?? []),
    },
  };
}

const setDraft = (state: WorkbenchState, key: string, text: string) => ({
  drafts: { ...state.drafts, [key]: text },
});

/** What each action changes; `null` leaves the state object untouched. */
const TRANSITIONS: {
  readonly [T in WorkbenchAction["type"]]: (
    state: WorkbenchState,
    action: ActionOf<T>,
  ) => Partial<WorkbenchState> | null;
} = {
  patch: (state, { partial }) =>
    Object.entries(partial).some(
      ([key, value]) => !Object.is(Reflect.get(state, key), value),
    )
      ? partial
      : null,
  set_view: (state, { view }) => ({
    view,
    openFilterMenu: null,
    ...(view === state.view ? {} : { selectedKey: null }),
  }),
  set_query: (state, { query, caret }) => ({
    query,
    caret,
    completionDismissed: false,
    localOnly: state.localOnly && !hasNamespaceToken(query),
  }),
  apply_namespace_completion: (_state, { query, caret }) => ({
    query,
    caret,
    localOnly: false,
    completionDismissed: true,
  }),
  set_scope: (state, { localOnly, namespace }) => {
    const query = setNamespaceInQuery(state.query, namespace);
    return {
      localOnly,
      query,
      caret: query.length,
      completionDismissed: true,
      openFilterMenu: null,
    };
  },
  toggle_kind: ({ selectedKinds: kinds }, { label }) => {
    if (label === null) return kinds.length > 0 ? { selectedKinds: [] } : null;
    return {
      selectedKinds: kinds.includes(label)
        ? kinds.filter((kind) => kind !== label)
        : [...kinds, label],
    };
  },
  clear_filters: () => ({
    query: "",
    caret: 0,
    completionDismissed: false,
    localOnly: false,
    selectedKinds: [],
  }),
  select_item: (state, { key, mobileDetail }) => ({
    selectedKey: key,
    openFilterMenu: null,
    uploadError: null,
    mobileView: mobileDetail ? "detail" : state.mobileView,
  }),
  latch_selection: (state, { key }) =>
    state.selectedKey === null ? { selectedKey: key } : null,
  add_sticky_key: ({ stickyKeys }, { key }) =>
    stickyKeys.has(key) ? null : { stickyKeys: new Set([...stickyKeys, key]) },
  set_draft: (state, { key, text }) => ({
    ...setDraft(state, key, text),
    ...(state.selectedKey === null ? { selectedKey: key } : {}),
  }),
  clear_draft: (state, { key }) => ({
    ...setDraft(state, key, ""),
    ...setDraftAttachments(state, key, () => []),
    uploadError: null,
  }),
  add_attachment: (state, { key, attachment }) =>
    setDraftAttachments(state, key, (prev) => [...prev, attachment]),
  remove_attachment: (state, { key, attachmentId }) =>
    setDraftAttachments(state, key, (prev) =>
      prev.filter((att) => att.id !== attachmentId),
    ),
  upload_delta: (state, { delta, clearError }) => ({
    uploadingCount: Math.max(0, state.uploadingCount + delta),
    uploadError: clearError ? null : state.uploadError,
  }),
  enqueue_reply: (state, { entry }) => ({
    pendingSeq: state.pendingSeq + 1,
    pendingReplies: [...state.pendingReplies, entry],
    ...(state.selectedKey === null
      ? { selectedKey: `thread:${entry.targetId}:${entry.threadId}` }
      : {}),
  }),
  set_reply_status: ({ pendingReplies }, { id, status }) => ({
    pendingReplies:
      status === "done"
        ? pendingReplies.filter((entry) => entry.id !== id)
        : patchWhere(pendingReplies, (entry) => entry.id === id, { status }),
  }),
  step_match: ({ matchStep }, { delta }) => ({
    matchStep: { seq: matchStep.seq + 1, delta },
  }),
};

export function reduceWorkbenchState<T extends WorkbenchAction["type"]>(
  state: WorkbenchState,
  action: ActionOf<T> & { readonly type: T },
): WorkbenchState {
  const changes = TRANSITIONS[action.type](state, action);
  return changes ? { ...state, ...changes } : state;
}

export interface WorkbenchStore {
  readonly getState: () => WorkbenchState;
  readonly dispatch: (action: WorkbenchAction) => void;
  readonly patch: (partial: Partial<WorkbenchState>) => void;
  readonly subscribe: (listener: () => void) => () => void;
  readonly syncOpenSession: (opts: WorkbenchOpenOptions) => void;
  readonly clearSession: () => void;
  readonly triggerCycleUnread: (scope: UnreadJumpScope) => void;
  readonly bindCycleUnreadHandler: (
    handler: ((scope: UnreadJumpScope) => void) | null,
  ) => void;
}

export function createWorkbenchStore(): WorkbenchStore {
  let state = createInitialWorkbenchState();
  let cycleHandler: ((scope: UnreadJumpScope) => void) | null = null;
  const listeners = new Set<() => void>();
  const dispatch = (action: WorkbenchAction): void => {
    const next = reduceWorkbenchState(state, action);
    if (next === state) return;
    state = next;
    for (const listener of listeners) listener();
  };
  return {
    getState: () => state,
    dispatch,
    patch: (partial): void => dispatch({ type: "patch", partial }),
    subscribe: (listener): (() => void) => {
      listeners.add(listener);
      return (): void => {
        listeners.delete(listener);
      };
    },
    syncOpenSession: (opts): void => {
      if (opts.openKey && state.openKey === opts.openKey) return;
      const next = createInitialWorkbenchState(opts);
      state = {
        ...next,
        drafts: { ...state.drafts, ...next.drafts },
        draftAttachments: {
          ...state.draftAttachments,
          ...next.draftAttachments,
        },
      };
    },
    clearSession: (): void => {
      state = { ...state, openKey: null };
    },
    triggerCycleUnread: (scope): void => cycleHandler?.(scope),
    bindCycleUnreadHandler: (handler): void => {
      cycleHandler = handler;
    },
  };
}

export const useWorkbenchStore = (store: WorkbenchStore): WorkbenchState =>
  useSyncExternalStore(store.subscribe, store.getState, store.getState);
