/**
 * Single-owner Workbench state: a pure reducer over what the reviewer has open,
 * typed, filtered, and queued to send, held in one external store.
 */
import { useSyncExternalStore } from "react";
import type { Attachment } from "@ryansaxe/pair-protocol/overlay-types";
import type { UnreadJumpScope } from "../state/threadCycle.ts";
import type {
  SheetInitialTab,
  SheetPendingReplyDraft,
} from "../store/overlayStore.ts";
import type { HubArchiveToast, HubStatusFilter } from "./hubModel.ts";
import {
  hasNamespaceToken,
  patchWhere,
  setNamespaceInQuery,
  type OpenFilterMenu,
  type PageVersionEntry,
  type PendingWorkbenchReply,
  type WorkbenchView,
} from "./workbenchModel.ts";

export interface WorkbenchOpenOptions {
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

export type WorkbenchAction = Readonly<
  | { type: "patch"; partial: Partial<WorkbenchState> }
  | { type: "set_view"; view: WorkbenchView }
  | { type: "set_query"; query: string; caret: number }
  | { type: "apply_namespace_completion"; query: string; caret: number }
  | { type: "set_scope"; localOnly: boolean; namespace: string | null }
  | { type: "toggle_kind"; label: string | null }
  | { type: "clear_filters" }
  | { type: "select_item"; key: string; mobileDetail?: boolean }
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
  patch: (_state, { partial }) => partial,
  set_view: (_state, { view }) => ({ view, openFilterMenu: null }),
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
  add_sticky_key: ({ stickyKeys }, { key }) =>
    stickyKeys.has(key) ? null : { stickyKeys: new Set([...stickyKeys, key]) },
  set_draft: (state, { key, text }) => setDraft(state, key, text),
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
      state = createInitialWorkbenchState(opts);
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
