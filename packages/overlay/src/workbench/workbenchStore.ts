import { useSyncExternalStore } from "react";
import type { Attachment } from "@ryansaxe/pair-protocol/overlay-types";
import type { UnreadJumpScope } from "../state/threadCycle.ts";
import type {
  SheetInitialTab,
  SheetPendingReplyDraft,
} from "../store/overlayStore.ts";
import type { HubSection, HubStatusFilter } from "./hubModel.ts";
import {
  isWaitingOnYouItem,
  listItemUpdates,
  type WorkbenchItem,
  type WorkbenchView,
  hasNamespaceToken,
  patchWhere,
  setNamespaceInQuery,
  type OpenFilterMenu,
  type PageVersionEntry,
  type PendingWorkbenchReply,
} from "./workbenchModel.ts";
import { isPhoneViewport, stepThrough } from "./workbenchKeys.ts";

export {
  consumeKey,
  handleWorkbenchDialogKeyDown,
  isEnterPaneKey,
  isPhoneViewport,
  isShiftTab,
  keepSearchFocus,
  listMoveDeltaForKey,
  resolveTabSwitchForKey,
  stepThrough,
} from "./workbenchKeys.ts";

// ── Focus ──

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

/** Selects the next remaining row, or the previous one when removing the tail. */
export function pickNeighbourKey(
  orderedKeys: readonly string[],
  leavingKeys: ReadonlySet<string>,
  currentKey: string | null,
): string | null {
  if (!currentKey || !leavingKeys.has(currentKey)) return currentKey;
  const idx = orderedKeys.indexOf(currentKey);
  const keep = (key: string): boolean => !leavingKeys.has(key);
  if (idx < 0) return orderedKeys.find(keep) ?? null;
  return (
    orderedKeys.slice(idx + 1).find(keep) ??
    orderedKeys.slice(0, idx).findLast(keep) ??
    null
  );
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
      : listItemUpdates(item).some((u) => u.id === initialNotificationId),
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

// ── Store ──

interface WorkbenchOpenOptions {
  readonly openKey?: string;
  readonly initialTab?: SheetInitialTab;
  readonly initialThreadId?: string;
  readonly initialNotificationId?: string;
  readonly pendingReplyDraft?: SheetPendingReplyDraft;
}

export const sheetOpenKey = (opts: {
  readonly initialTab?: SheetInitialTab;
  readonly initialThreadId?: string;
  readonly initialNotificationId?: string;
}): string =>
  `${opts.initialTab ?? "default"}:${opts.initialThreadId ?? ""}:${opts.initialNotificationId ?? ""}`;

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
  /** Incremented only for explicit keyboard/unread moves that should scroll a row into view. */
  readonly revealSeq: number;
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
  readonly hubRevealSeq: number;
  readonly expandedHubSections: readonly HubSection[];
}

type WorkbenchAction = Readonly<
  | { type: "patch"; partial: Partial<WorkbenchState> }
  | { type: "set_view"; view: WorkbenchView }
  | { type: "set_query"; query: string; caret: number }
  | { type: "apply_namespace_completion"; query: string; caret: number }
  | { type: "set_scope"; localOnly: boolean; namespace: string | null }
  | { type: "toggle_kind"; label: string | null }
  | { type: "clear_filters" }
  | {
      type: "select_item";
      key: string;
      mobileDetail?: boolean;
      reveal?: boolean;
    }
  | {
      type: "select_after_removal";
      nextKey: string | null;
      returnToListOnPhone?: boolean;
    }
  | {
      type: "select_hub";
      hubId: string;
      mobileDetail?: boolean;
      reveal?: boolean;
    }
  | { type: "toggle_hub_section"; section: HubSection }
  | { type: "latch_selection"; key: string }
  | { type: "add_sticky_key"; key: string }
  | { type: "set_draft"; key: string; text: string }
  | {
      type: "sync_draft";
      key: string;
      text: string;
      attachments: readonly Attachment[];
    }
  | { type: "clear_draft"; key: string }
  | { type: "add_attachment"; key: string; attachment: Attachment }
  | { type: "remove_attachment"; key: string; attachmentId: string }
  | {
      type: "remap_thread_id";
      targetId: string;
      fromId: string;
      toId: string;
    }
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
    revealSeq: 0,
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
    hubRevealSeq: 0,
    expandedHubSections: [],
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

const sameAttachmentIds = (
  a: readonly Attachment[],
  b: readonly Attachment[],
): boolean =>
  a === b ||
  (a.length === b.length && a.every((att, i) => att.id === b[i]?.id));

function remapRecordKey<T>(
  rec: Readonly<Record<string, T>>,
  fromKey: string,
  toKey: string,
): Readonly<Record<string, T>> {
  if (!Object.hasOwn(rec, fromKey)) return rec;
  const { [fromKey]: moved, ...rest } = rec;
  return moved === undefined ? rest : { ...rest, [toKey]: moved };
}

function remapWorkbenchThreadId(
  state: WorkbenchState,
  remap: {
    readonly targetId: string;
    readonly fromId: string;
    readonly toId: string;
  },
): Partial<WorkbenchState> | null {
  const { targetId, fromId, toId } = remap;
  const fromKey = `thread:${targetId}:${fromId}`;
  const toKey = `thread:${targetId}:${toId}`;
  const nextSelected =
    state.selectedKey === fromKey ? toKey : state.selectedKey;
  const nextSticky = state.stickyKeys.has(fromKey)
    ? new Set([...[...state.stickyKeys].filter((k) => k !== fromKey), toKey])
    : state.stickyKeys;
  const nextDrafts = remapRecordKey(state.drafts, fromKey, toKey);
  const nextAttachments = remapRecordKey(
    state.draftAttachments,
    fromKey,
    toKey,
  );
  const nextReplies = state.pendingReplies.some(
    (entry) => entry.targetId === targetId && entry.threadId === fromId,
  )
    ? state.pendingReplies.map((entry) =>
        entry.targetId === targetId && entry.threadId === fromId
          ? { ...entry, threadId: toId }
          : entry,
      )
    : state.pendingReplies;
  if (
    nextSelected === state.selectedKey &&
    nextSticky === state.stickyKeys &&
    nextDrafts === state.drafts &&
    nextAttachments === state.draftAttachments &&
    nextReplies === state.pendingReplies
  ) {
    return null;
  }
  return {
    selectedKey: nextSelected,
    stickyKeys: nextSticky,
    drafts: nextDrafts,
    draftAttachments: nextAttachments,
    pendingReplies: nextReplies,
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
  select_item: (state, { key, mobileDetail, reveal }) => ({
    selectedKey: key,
    openFilterMenu: null,
    uploadError: null,
    mobileView: mobileDetail ? "detail" : state.mobileView,
    ...(reveal ? { revealSeq: state.revealSeq + 1 } : {}),
  }),
  select_after_removal: (state, { nextKey, returnToListOnPhone }) => ({
    selectedKey: nextKey,
    openFilterMenu: null,
    uploadError: null,
    mobileView:
      returnToListOnPhone && isPhoneViewport() ? "list" : state.mobileView,
  }),
  select_hub: (state, { hubId, mobileDetail, reveal }) => ({
    selectedHubId: hubId,
    openFilterMenu: null,
    mobileView: mobileDetail ? "detail" : state.mobileView,
    ...(reveal ? { hubRevealSeq: state.hubRevealSeq + 1 } : {}),
  }),
  toggle_hub_section: ({ expandedHubSections: open }, { section }) => ({
    expandedHubSections: open.includes(section)
      ? open.filter((key) => key !== section)
      : [...open, section],
  }),
  latch_selection: (state, { key }) =>
    state.selectedKey === null ? { selectedKey: key } : null,
  add_sticky_key: ({ stickyKeys }, { key }) =>
    stickyKeys.has(key) ? null : { stickyKeys: new Set([...stickyKeys, key]) },
  set_draft: (state, { key, text }) => ({
    ...setDraft(state, key, text),
    ...(state.selectedKey === null ? { selectedKey: key } : {}),
  }),
  sync_draft: (state, { key, text, attachments }) => {
    const curText = state.drafts[key] ?? "";
    const curAtts = state.draftAttachments[key] ?? [];
    if (curText === text && sameAttachmentIds(curAtts, attachments)) {
      return null;
    }
    return {
      ...setDraft(state, key, text),
      ...setDraftAttachments(state, key, () => [...attachments]),
    };
  },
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
  remap_thread_id: (state, action) => remapWorkbenchThreadId(state, action),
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
  const notify = (): void => {
    for (const listener of listeners) listener();
  };
  const dispatch = (action: WorkbenchAction): void => {
    const next = reduceWorkbenchState(state, action);
    if (next === state) return;
    state = next;
    notify();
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
        pendingReplies: state.pendingReplies,
        pendingSeq: state.pendingSeq,
      };
      notify();
    },
    clearSession: (): void => {
      if (state.openKey === null) return;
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
