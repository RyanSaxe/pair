import {
  detectDocumentTheme,
  type PageTheme,
} from "@ryansaxe/pair-protocol/page-theme";
import type {
  ConnectionState,
  DeliveryReceipt,
  FeedbackState,
  InputDescriptor,
  Note,
  OverlayConfig,
  Thread,
  ThreadMessage,
} from "@ryansaxe/pair-protocol/overlay-types";
import { applyDeliveryEvent } from "../state/notifications.ts";
import {
  computeUnreadThreadIds,
  readSeenState,
  type SeenRepliesState,
} from "../state/seenStore.ts";
import { readStorageString } from "../state/storeUtils.ts";
import {
  applyOptimisticFeedback,
  dropPendingRepliesForThread,
  EMPTY_OPTIMISTIC,
  mergeResolvedOptimisticThread,
  type OptimisticFeedbackState,
  type OptimisticSentSnapshot,
  type PendingThreadReply,
  remapPendingReplyThreadId,
} from "../state/threadStore.ts";
import {
  resolveInitialOverlaySurface,
  selectSurfaceFlags,
  syncSurfacePopoverDrafts,
  updatePopoverDraftMap,
  type OverlaySurface,
  type PopoverDraft,
  type SurfaceAction,
  type SurfaceFlags,
  reduceSurface,
} from "./surfaceMachine.ts";
import { createContext, useContext, useSyncExternalStore } from "react";

export {
  reconcileOptimisticAliases,
  stableItemKey,
} from "../state/threadStore.ts";
export * from "./surfaceMachine.ts";

export type RawBanner =
  | { kind: "thread_reply"; threadId: string }
  | { kind: "revision_ready"; revision: number }
  | { kind: "submission_reply"; summary: string };

export interface OverlayState {
  readonly rawFeedback: FeedbackState;
  readonly feedback: FeedbackState;
  readonly hydrated: boolean;
  readonly connectionState: ConnectionState;
  readonly sending: boolean;
  readonly showSendingPill: boolean;
  readonly revision: number;
  readonly hasPrevious: boolean;
  readonly isProxy: boolean;
  readonly liveness: "live" | "offline" | "archived" | undefined;
  readonly banner: RawBanner | null;
  readonly pendingDeleteIds: ReadonlySet<string>;
  readonly actionError: string | null;
  readonly popoverError: string | null;
  readonly sheetError: string | null;
  readonly dismissedStates: ReadonlySet<string>;
  readonly seenReplies: SeenRepliesState;
  readonly inboxSeq: number;
  readonly hubsSeq: number;
  readonly docVisible: boolean;
  readonly theme: PageTheme;
  readonly summary: string;
  readonly inputMeta: ReadonlyMap<string, InputDescriptor>;
  readonly optimistic: OptimisticFeedbackState;
  readonly optimisticSent: OptimisticSentSnapshot | null;
  readonly pendingReplies: readonly PendingThreadReply[];
  readonly manualThreadIncludes: ReadonlySet<string>;
  readonly surface: OverlaySurface;
  readonly surfaceFlags: SurfaceFlags;
  readonly popoverDrafts: ReadonlyMap<string, PopoverDraft>;
  readonly pickMode: boolean;
  readonly captureMode: boolean;
  readonly hoveredMarkId: string | null;
  readonly activeWorkbenchThreadId: string | null;
  readonly effectiveOpenThreadId: string | null;
  readonly unreadThreadIds: ReadonlySet<string>;
}

type OverlayPatchFields = Partial<
  Pick<
    OverlayState,
    | "connectionState"
    | "sending"
    | "showSendingPill"
    | "revision"
    | "hasPrevious"
    | "liveness"
    | "actionError"
    | "popoverError"
    | "sheetError"
    | "seenReplies"
    | "docVisible"
    | "theme"
    | "summary"
    | "pickMode"
    | "captureMode"
    | "hoveredMarkId"
    | "activeWorkbenchThreadId"
  >
>;

type OverlayStoreAction =
  | SurfaceAction
  | { type: "patch"; values: OverlayPatchFields }
  | {
      type: "apply_feedback";
      feedback: FeedbackState;
      meta?: Pick<OverlayState, "revision" | "hasPrevious" | "isProxy"> & {
        readonly liveness?: OverlayState["liveness"];
      };
      bumpInbox?: boolean;
    }
  | {
      type: "patch_status";
      status: FeedbackState["status"];
      runs?: FeedbackState["runs"];
    }
  | {
      type: "apply_delivery";
      target: {
        targetKind: "submission" | "thread";
        targetId: string;
        messageId?: string;
      };
      receipt: DeliveryReceipt;
    }
  | {
      type: "set_banner";
      banner: RawBanner | null;
    }
  | { type: "add_pending_delete"; noteId: string }
  | { type: "remove_pending_deletes"; noteIds: readonly string[] }
  | { type: "dismiss_wake"; key: string }
  | { type: "mask_thread_unread"; threadId: string }
  | { type: "bump_signal"; target: "inbox" | "hubs" }
  | { type: "set_input_meta"; key: string; meta: InputDescriptor }
  | {
      type: "patch_thread_flag";
      threadId: string;
      field: "resolved" | "includeInReview";
      value: boolean;
      manualInclude?: boolean;
    }
  | { type: "clear_popover_draft"; key: string }
  | { type: "set_popover_draft"; key: string; draft: PopoverDraft }
  | { type: "mark_optimistic_sent"; snapshot: OptimisticSentSnapshot }
  | { type: "opt_add_note"; note: Note }
  | { type: "opt_resolve_note"; tempId: string; saved?: Note }
  | {
      type: "opt_patch_note";
      noteId: string;
      patch: (Pick<Note, "text" | "attachments"> & { draft?: boolean }) | null;
      saved?: Note;
    }
  | { type: "opt_add_thread"; thread: Thread }
  | { type: "opt_resolve_thread"; tempId: string; saved?: Thread }
  | { type: "enqueue_thread_reply"; entry: PendingThreadReply }
  | {
      type: "set_thread_reply_status";
      id: string;
      status: PendingThreadReply["status"] | "done";
      saved?: ThreadMessage;
    }
  | { type: "drop_thread_replies"; threadId: string };

function computeVisibleFeedback(
  prev: OverlayState | null,
  draft: OverlayState,
): FeedbackState {
  if (
    prev &&
    draft.rawFeedback === prev.rawFeedback &&
    draft.pendingDeleteIds === prev.pendingDeleteIds &&
    draft.optimistic === prev.optimistic
  ) {
    return prev.feedback;
  }
  const filtered =
    draft.pendingDeleteIds.size === 0
      ? draft.rawFeedback
      : {
          ...draft.rawFeedback,
          notes: draft.rawFeedback.notes.filter(
            (n) => !draft.pendingDeleteIds.has(n.id),
          ),
        };
  return applyOptimisticFeedback(filtered, draft.optimistic);
}

function computeUnreadIds(
  prev: OverlayState | null,
  draft: OverlayState,
  derived: { feedback: FeedbackState; openThreadId: string | null },
): ReadonlySet<string> {
  const visibleOpen = draft.docVisible ? derived.openThreadId : null;
  const prevOpen = prev?.docVisible ? prev.surfaceFlags.openThreadId : null;
  if (
    prev &&
    derived.feedback === prev.feedback &&
    draft.seenReplies.threads === prev.seenReplies.threads &&
    visibleOpen === prevOpen
  ) {
    return prev.unreadThreadIds;
  }
  return computeUnreadThreadIds(
    derived.feedback,
    draft.seenReplies.threads,
    visibleOpen,
  );
}

function deriveVisibleState(
  prev: OverlayState | null,
  draft: OverlayState,
): OverlayState {
  const feedback = computeVisibleFeedback(prev, draft);
  const surfaceFlags =
    prev && draft.surface === prev.surface
      ? prev.surfaceFlags
      : selectSurfaceFlags(draft.surface);
  const effectiveOpenThreadId =
    surfaceFlags.openThreadId ??
    (draft.surface.kind === "sheet" ? draft.activeWorkbenchThreadId : null);
  const unreadThreadIds = computeUnreadIds(prev, draft, {
    feedback,
    openThreadId: surfaceFlags.openThreadId,
  });
  return {
    ...draft,
    feedback,
    surfaceFlags,
    effectiveOpenThreadId,
    unreadThreadIds,
  };
}

function createInitialOverlayState(config: OverlayConfig): OverlayState {
  const rawFeedback: FeedbackState = {
    artifactId: config.artifactId,
    lastEventId: 0,
    notes: [],
    threads: [],
    submissions: [],
    inputs: {},
  };
  const surface = resolveInitialOverlaySurface();
  return deriveVisibleState(null, {
    rawFeedback,
    feedback: rawFeedback,
    hydrated: false,
    connectionState: "connecting",
    sending: false,
    showSendingPill: false,
    revision: config.revision,
    hasPrevious: config.hasPrevious,
    isProxy: false,
    liveness: config.liveness,
    banner: null,
    pendingDeleteIds: new Set(),
    actionError: null,
    popoverError: null,
    sheetError: null,
    dismissedStates: new Set(),
    seenReplies: readSeenState(config.artifactId),
    inboxSeq: 0,
    hubsSeq: 0,
    docVisible:
      typeof document === "undefined" || document.visibilityState === "visible",
    theme: typeof document === "undefined" ? "dark" : detectDocumentTheme(),
    summary:
      readStorageString("session", `pair-mcp:summary:${config.artifactId}`) ??
      "",
    inputMeta: new Map(),
    optimistic: EMPTY_OPTIMISTIC,
    optimisticSent: null,
    pendingReplies: [],
    manualThreadIncludes: new Set(),
    surface,
    surfaceFlags: selectSurfaceFlags(surface),
    popoverDrafts: new Map(),
    pickMode: false,
    captureMode: false,
    hoveredMarkId: null,
    activeWorkbenchThreadId: null,
    effectiveOpenThreadId: null,
    unreadThreadIds: new Set(),
  });
}

type NonSurfaceAction = Exclude<OverlayStoreAction, SurfaceAction>;
type ActionOf<T extends NonSurfaceAction["type"]> = Extract<
  NonSurfaceAction,
  { type: T }
>;

const withRaw = (
  state: OverlayState,
  raw: Partial<FeedbackState>,
): OverlayState => ({
  ...state,
  rawFeedback: { ...state.rawFeedback, ...raw },
});

const withOptimistic = (
  state: OverlayState,
  optimistic: Partial<OptimisticFeedbackState>,
): OverlayState => ({
  ...state,
  optimistic: { ...state.optimistic, ...optimistic },
});

const mapThread = (
  threads: readonly Thread[],
  threadId: string,
  update: (thread: Thread) => Thread,
): Thread[] | null =>
  threads.some((t) => t.id === threadId)
    ? threads.map((t) => (t.id === threadId ? update(t) : t))
    : null;

const patchThread = (
  state: OverlayState,
  threadId: string,
  update: (thread: Thread) => Thread,
): OverlayState => {
  const rawThreads = mapThread(state.rawFeedback.threads, threadId, update);
  const optThreads = mapThread(state.optimistic.threads, threadId, update);
  let next = rawThreads ? withRaw(state, { threads: rawThreads }) : state;
  if (optThreads) next = withOptimistic(next, { threads: optThreads });
  return next;
};

const without = <T extends { readonly id: string }>(
  list: readonly T[],
  id: string,
): T[] => list.filter((item) => item.id !== id);

const withSaved = <T extends { readonly id: string }>(
  list: readonly T[],
  saved: T | undefined,
): T[] =>
  !saved || list.some((item) => item.id === saved.id)
    ? [...list]
    : [...list, saved];

function applyPatchFields(
  state: OverlayState,
  values: OverlayPatchFields,
): OverlayState {
  const changed = Object.entries(values).some(
    ([key, value]) => !Object.is(Reflect.get(state, key), value),
  );
  return changed ? { ...state, ...values } : state;
}

function patchThreadFlag(
  state: OverlayState,
  action: ActionOf<"patch_thread_flag">,
): OverlayState {
  const { threadId, field, value } = action;
  const next = patchThread(state, threadId, (t) => ({
    ...t,
    [field]: value,
    ...(field === "resolved" ? { includeInReview: true } : {}),
  }));
  if (field !== "includeInReview" || !action.manualInclude) return next;
  const manualThreadIncludes = new Set(state.manualThreadIncludes);
  if (value) manualThreadIncludes.add(threadId);
  else manualThreadIncludes.delete(threadId);
  return { ...next, manualThreadIncludes };
}

function reduceServerAction(
  state: OverlayState,
  action: NonSurfaceAction,
): OverlayState | null {
  switch (action.type) {
    case "patch":
      return applyPatchFields(state, action.values);
    case "apply_feedback":
      return {
        ...state,
        rawFeedback: action.feedback,
        hydrated: true,
        ...action.meta,
        inboxSeq: action.bumpInbox ? state.inboxSeq + 1 : state.inboxSeq,
      };
    case "patch_status":
      return withRaw(state, {
        status: action.status,
        ...(action.runs === undefined ? {} : { runs: action.runs }),
      });
    case "apply_delivery":
      return withRaw(
        state,
        applyDeliveryEvent(state.rawFeedback, action.target, action.receipt),
      );
    case "set_banner":
      return { ...state, banner: action.banner };
    default:
      return null;
  }
}

function reduceQueueAction(
  state: OverlayState,
  action: NonSurfaceAction,
): OverlayState | null {
  switch (action.type) {
    case "add_pending_delete":
      return {
        ...state,
        pendingDeleteIds: new Set(state.pendingDeleteIds).add(action.noteId),
      };
    case "remove_pending_deletes": {
      const pendingDeleteIds = new Set(state.pendingDeleteIds);
      for (const id of action.noteIds) pendingDeleteIds.delete(id);
      return { ...state, pendingDeleteIds };
    }
    case "dismiss_wake":
      return {
        ...state,
        dismissedStates: new Set(state.dismissedStates).add(action.key),
      };
    case "mask_thread_unread":
      return patchThread(state, action.threadId, (t) =>
        t.unread ? { ...t, unread: false } : t,
      );
    case "bump_signal": {
      const field = action.target === "inbox" ? "inboxSeq" : "hubsSeq";
      return { ...state, [field]: state[field] + 1 };
    }
    case "set_input_meta":
      return {
        ...state,
        inputMeta: new Map(state.inputMeta).set(action.key, action.meta),
      };
    case "patch_thread_flag":
      return patchThreadFlag(state, action);
    default:
      return null;
  }
}

function setThreadReplyStatus(
  state: OverlayState,
  { id, status, saved }: ActionOf<"set_thread_reply_status">,
): OverlayState {
  const target = state.pendingReplies.find((entry) => entry.id === id);
  if (!target) return state;
  if (status !== "done") {
    return {
      ...state,
      pendingReplies: state.pendingReplies.map((entry) =>
        entry.id === id ? { ...entry, status } : entry,
      ),
    };
  }
  const next = saved
    ? patchThread(state, target.threadId, (t) => ({
        ...t,
        messages: withSaved(t.messages, saved),
      }))
    : state;
  return {
    ...next,
    pendingReplies: next.pendingReplies.filter((entry) => entry.id !== id),
  };
}

function resolveOptimisticThread(
  state: OverlayState,
  { tempId, saved }: ActionOf<"opt_resolve_thread">,
): OverlayState {
  const merged = mergeResolvedOptimisticThread(
    state.optimistic.threads,
    tempId,
    saved,
  );
  const manualThreadIncludes = new Set(state.manualThreadIncludes);
  if (manualThreadIncludes.delete(tempId) && merged) {
    manualThreadIncludes.add(merged.id);
  }
  return {
    ...withOptimistic(
      withRaw(state, { threads: withSaved(state.rawFeedback.threads, merged) }),
      { threads: without(state.optimistic.threads, tempId) },
    ),
    manualThreadIncludes,
  };
}

function patchOptimisticNote(
  state: OverlayState,
  { noteId, patch, saved }: ActionOf<"opt_patch_note">,
): OverlayState {
  const notePatches = new Map(state.optimistic.notePatches);
  if (patch) notePatches.set(noteId, patch);
  else notePatches.delete(noteId);
  const notes = state.rawFeedback.notes.map((n) =>
    saved && n.id === saved.id ? saved : n,
  );
  return withOptimistic(withRaw(state, { notes }), { notePatches });
}

function reduceOptimisticAction(
  state: OverlayState,
  action: NonSurfaceAction,
): OverlayState | null {
  const { optimistic: opt, rawFeedback: raw } = state;
  switch (action.type) {
    case "mark_optimistic_sent":
      return {
        ...state,
        optimisticSent: action.snapshot,
        manualThreadIncludes: new Set(),
      };
    case "opt_add_note":
      return withOptimistic(state, { notes: [...opt.notes, action.note] });
    case "opt_resolve_note":
      return withOptimistic(
        withRaw(state, { notes: withSaved(raw.notes, action.saved) }),
        { notes: without(opt.notes, action.tempId) },
      );
    case "opt_patch_note":
      return patchOptimisticNote(state, action);
    case "opt_add_thread":
      return withOptimistic(state, {
        threads: [...opt.threads, action.thread],
      });
    case "opt_resolve_thread":
      return resolveOptimisticThread(state, action);
    case "enqueue_thread_reply":
      return {
        ...state,
        pendingReplies: [...state.pendingReplies, action.entry],
      };
    case "set_thread_reply_status":
      return setThreadReplyStatus(state, action);
    case "drop_thread_replies":
      return {
        ...state,
        pendingReplies: dropPendingRepliesForThread(
          state.pendingReplies,
          action.threadId,
        ),
      };
    default:
      return null;
  }
}

const SURFACE_ACTION_TYPES = new Set<string>([
  "set_surface",
  "popover_edit",
  "host_modal_edit",
  "remap_thread_id",
  "stage_edit",
  "stage_attached",
  "close_lightbox",
  "dismiss_escape",
]);

const isSurfaceAction = (action: OverlayStoreAction): action is SurfaceAction =>
  SURFACE_ACTION_TYPES.has(action.type);

function reduceDraftAction(
  state: OverlayState,
  action: NonSurfaceAction,
): OverlayState | null {
  if (action.type === "clear_popover_draft") {
    const popoverDrafts = updatePopoverDraftMap(
      state.popoverDrafts,
      action.key,
      null,
    );
    return popoverDrafts === state.popoverDrafts
      ? state
      : { ...state, popoverDrafts };
  }
  if (action.type === "set_popover_draft") {
    const popoverDrafts = updatePopoverDraftMap(
      state.popoverDrafts,
      action.key,
      action.draft,
    );
    return popoverDrafts === state.popoverDrafts
      ? state
      : { ...state, popoverDrafts };
  }
  return null;
}

function reduceSurfaceAction(
  state: OverlayState,
  action: SurfaceAction,
): OverlayState {
  const rawNext = reduceSurface(state.surface, action);
  const synced = syncSurfacePopoverDrafts(state.popoverDrafts, action, rawNext);
  const pendingReplies =
    action.type === "remap_thread_id"
      ? remapPendingReplyThreadId(
          state.pendingReplies,
          action.fromId,
          action.toId,
        )
      : state.pendingReplies;
  if (
    synced.surface === state.surface &&
    synced.popoverDrafts === state.popoverDrafts &&
    pendingReplies === state.pendingReplies
  ) {
    return state;
  }
  const shouldClearError =
    (action.type === "set_surface" || action.type === "dismiss_escape") &&
    synced.surface !== state.surface &&
    state.popoverError !== null;
  return deriveVisibleState(state, {
    ...state,
    ...synced,
    pendingReplies,
    ...(shouldClearError ? { popoverError: null } : {}),
  });
}

function reduceOverlayState(
  state: OverlayState,
  action: OverlayStoreAction,
): OverlayState {
  if (isSurfaceAction(action)) return reduceSurfaceAction(state, action);
  const next =
    reduceDraftAction(state, action) ??
    reduceServerAction(state, action) ??
    reduceQueueAction(state, action) ??
    reduceOptimisticAction(state, action) ??
    state;
  return next === state ? state : deriveVisibleState(state, next);
}

export interface OverlayStore {
  readonly getState: () => OverlayState;
  readonly dispatch: (action: OverlayStoreAction) => void;
  readonly patch: (values: OverlayPatchFields) => void;
  readonly setSurface: (next: OverlaySurface) => void;
  readonly subscribe: (listener: () => void) => () => void;
}

export function createOverlayStore(config: OverlayConfig): OverlayStore {
  let state = createInitialOverlayState(config);
  const listeners = new Set<() => void>();
  const dispatch = (action: OverlayStoreAction): void => {
    const next = reduceOverlayState(state, action);
    if (next === state) return;
    state = next;
    for (const listener of listeners) listener();
  };
  return {
    getState: () => state,
    dispatch,
    patch: (values) => dispatch({ type: "patch", values }),
    setSurface: (next) => dispatch({ type: "set_surface", next }),
    subscribe: (listener) => {
      listeners.add(listener);
      return (): void => {
        listeners.delete(listener);
      };
    },
  };
}

export const OverlayStoreContext = createContext<OverlayStore | null>(null);

export function useOverlayStore(): OverlayState {
  const store = useContext(OverlayStoreContext);
  if (!store) {
    throw new Error("OverlayStoreContext is missing above this component.");
  }
  return useSyncExternalStore(store.subscribe, store.getState, store.getState);
}
