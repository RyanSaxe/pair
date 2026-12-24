/**
 * Single-owner external OverlayStore backed by `useSyncExternalStore` and a
 * pure reducer (`reduceOverlayState`) owning server-backed snapshots,
 * optimistic feedback mutations & aliasing, pending-delete tombstones,
 * exclusive OverlaySurface transitions, and transient UI state.
 */
import { createContext, useContext, useSyncExternalStore } from "react";
import {
  detectDocumentTheme,
  type PageTheme,
} from "@ryansaxe/pair-protocol/page-theme";
import type {
  Attachment,
  ConnectionState,
  DeliveryReceipt,
  FeedbackState,
  InputDescriptor,
  Note,
  OverlayConfig,
  Thread,
  ThreadMessage,
} from "@ryansaxe/pair-protocol/overlay-types";
import type { UndoDeleteToast } from "../console/statusModel.ts";
import {
  applyDeliveryEvent,
  computeUnreadThreadIds,
  readSeenState,
  type SeenRepliesState,
} from "../state/notifications.ts";
import { readStorageString } from "../state/storage.ts";
import {
  reduceSurface,
  resolveInitialOverlaySurface,
  selectSurfaceFlags,
  type OverlaySurface,
  type SurfaceAction,
  type SurfaceFlags,
} from "./surfaceMachine.ts";

export * from "./surfaceMachine.ts";

// ── Optimistic IDs, Aliasing, & Overlay Feedback Merge ──

export const OPTIMISTIC_ID_PREFIX = "opt-";
let optimisticSeq = 0;

export function nextOptimisticId(prefix: "note" | "thread" | "msg"): string {
  optimisticSeq += 1;
  return `${OPTIMISTIC_ID_PREFIX}${prefix}-${optimisticSeq}`;
}

const stableItemKeys = new Map<string, string>();
const resolvedItemIds = new Map<string, string>();

export function stableItemKey(id: string): string {
  const existing = stableItemKeys.get(id);
  if (existing) return existing;
  stableItemKeys.set(id, id);
  return id;
}

export const resolveAliasedId = (id: string): string =>
  resolvedItemIds.get(id) ?? id;

export function aliasItemKey(fromId: string, toId: string): void {
  resolvedItemIds.set(fromId, toId);
  if (!stableItemKeys.has(toId)) {
    stableItemKeys.set(toId, stableItemKey(fromId));
  }
}

function reconcileOptimisticList<T extends { readonly id: string }>(
  lists: {
    readonly prev: readonly T[];
    readonly next: readonly T[];
    readonly pending: readonly T[];
  },
  isMatch: (opt: T, incoming: T) => boolean,
): void {
  const prevIds = new Set(lists.prev.map((item) => item.id));
  const incoming = lists.next.filter((item) => !prevIds.has(item.id));
  if (incoming.length === 0) return;
  const used = new Set<string>();
  const optItems = [
    ...lists.prev.filter((item) => item.id.startsWith(OPTIMISTIC_ID_PREFIX)),
    ...lists.pending,
  ];
  for (const opt of optItems) {
    if (resolvedItemIds.has(opt.id)) continue;
    const match = incoming.find((it) => !used.has(it.id) && isMatch(opt, it));
    if (match) {
      used.add(match.id);
      aliasItemKey(opt.id, match.id);
    }
  }
}

export function reconcileOptimisticAliases(
  prev: FeedbackState,
  next: FeedbackState,
  pending?: {
    notes: readonly Note[];
    threads: readonly Thread[];
    threadMessages?: ReadonlyMap<string, readonly ThreadMessage[]>;
  },
): void {
  const p = pending ?? { notes: [], threads: [] };
  reconcileOptimisticList(
    { prev: prev.notes, next: next.notes, pending: p.notes },
    (opt, item) =>
      item.text === opt.text && item.anchor.kind === opt.anchor.kind,
  );
  reconcileOptimisticList(
    { prev: prev.threads, next: next.threads, pending: p.threads },
    (opt, item) =>
      item.anchor.kind === opt.anchor.kind &&
      item.messages[0]?.markdown === opt.messages[0]?.markdown,
  );
  const prevById = new Map(prev.threads.map((t) => [t.id, t]));
  for (const nextThread of next.threads) {
    reconcileOptimisticList(
      {
        prev: prevById.get(nextThread.id)?.messages ?? [],
        next: nextThread.messages,
        pending: p.threadMessages?.get(nextThread.id) ?? [],
      },
      (opt, m) => m.author === opt.author && m.markdown === opt.markdown,
    );
  }
}

export interface OptimisticNotePatch {
  readonly text: string;
  readonly attachments: Attachment[];
  readonly draft?: boolean;
}

export interface OptimisticFeedbackState {
  readonly notes: readonly Note[];
  readonly notePatches: ReadonlyMap<string, OptimisticNotePatch>;
  readonly threads: readonly Thread[];
  readonly threadMessages: ReadonlyMap<string, readonly ThreadMessage[]>;
}

export interface OptimisticSentSnapshot {
  readonly lastEventId: number;
  readonly submissionCount: number;
  readonly sentNoteIds: ReadonlySet<string>;
  readonly sentThreadUpdatedAt: ReadonlyMap<string, string>;
  readonly sentInputs: Readonly<Record<string, unknown>>;
}

export const EMPTY_OPTIMISTIC: OptimisticFeedbackState = {
  notes: [],
  notePatches: new Map(),
  threads: [],
  threadMessages: new Map(),
};

function appendUnresolved<T extends { readonly id: string }>(
  base: readonly T[],
  pending: readonly T[],
  resolveId: (id: string) => string,
): T[] {
  if (pending.length === 0) return [...base];
  const ids = new Set(base.map((item) => item.id));
  const extra = pending.filter(
    (item) => !ids.has(item.id) && !ids.has(resolveId(item.id)),
  );
  return extra.length > 0 ? [...base, ...extra] : [...base];
}

export function applyOptimisticFeedback(
  base: FeedbackState,
  opt: OptimisticFeedbackState,
  resolveId: (id: string) => string = resolveAliasedId,
): FeedbackState {
  if (
    opt.notes.length === 0 &&
    opt.notePatches.size === 0 &&
    opt.threads.length === 0 &&
    opt.threadMessages.size === 0
  ) {
    return base;
  }
  const patchedNotes = base.notes.map((note) => {
    const patch = opt.notePatches.get(note.id);
    return patch
      ? {
          ...note,
          text: patch.text,
          attachments: patch.attachments,
          draft: patch.draft ?? false,
        }
      : note;
  });
  const withReplies = base.threads.map((thread) => {
    const pending = opt.threadMessages.get(thread.id);
    if (!pending || pending.length === 0) return thread;
    const messages = appendUnresolved(thread.messages, pending, resolveId);
    return messages.length > thread.messages.length
      ? { ...thread, messages }
      : thread;
  });
  return {
    ...base,
    notes: appendUnresolved(patchedNotes, opt.notes, resolveId),
    threads: appendUnresolved(withReplies, opt.threads, resolveId),
  };
}

function isThreadSubmittedWithoutNewActivity(
  thread: Thread,
  submissions: FeedbackState["submissions"],
): boolean {
  for (let i = submissions.length - 1; i >= 0; i -= 1) {
    const sub = submissions[i];
    if (sub && sub.threadIds.includes(thread.id)) {
      return sub.createdAt >= thread.updatedAt;
    }
  }
  return false;
}

export function applyOptimisticSentState(
  feedback: FeedbackState,
  snapshot: OptimisticSentSnapshot | null,
  manualIncludes: ReadonlySet<string>,
): FeedbackState {
  const caughtUp =
    snapshot !== null &&
    (feedback.lastEventId > snapshot.lastEventId ||
      feedback.submissions.length > snapshot.submissionCount);
  const notes =
    snapshot && !caughtUp && snapshot.sentNoteIds.size > 0
      ? feedback.notes.map((n) =>
          snapshot.sentNoteIds.has(n.id) && !n.submittedIn
            ? { ...n, submittedIn: "__optimistic__" }
            : n,
        )
      : feedback.notes;
  const threads = feedback.threads.map((thread) => {
    if (!thread.includeInReview || manualIncludes.has(thread.id)) return thread;
    const snapAt = snapshot?.sentThreadUpdatedAt.get(thread.id);
    const shouldMask =
      (snapAt !== undefined && snapAt === thread.updatedAt) ||
      isThreadSubmittedWithoutNewActivity(thread, feedback.submissions);
    return shouldMask ? { ...thread, includeInReview: false } : thread;
  });
  const submissions =
    snapshot && !caughtUp
      ? [
          ...feedback.submissions,
          {
            id: "__optimistic__",
            eventId: String(snapshot.lastEventId),
            summary: "",
            noteIds: Array.from(snapshot.sentNoteIds),
            threadIds: Array.from(snapshot.sentThreadUpdatedAt.keys()),
            inputs: { ...snapshot.sentInputs },
            createdAt: new Date().toISOString(),
          },
        ]
      : feedback.submissions;
  return { ...feedback, notes, threads, submissions };
}

// ── Unified Overlay Store State & Pure Reducer ──

export type RawBanner =
  | { kind: "thread_reply"; threadId: string }
  | { kind: "revision_ready"; revision: number }
  | { kind: "submission_reply"; summary: string }
  | { kind: "feedback_sent" };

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
  readonly banner: RawBanner | null;
  readonly pendingDeleteIds: ReadonlySet<string>;
  readonly undoDelete: UndoDeleteToast | null;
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
  readonly manualThreadIncludes: ReadonlySet<string>;
  readonly surface: OverlaySurface;
  readonly surfaceFlags: SurfaceFlags;
  readonly pickMode: boolean;
  readonly captureMode: boolean;
  readonly hoveredMarkId: string | null;
  readonly activeWorkbenchThreadId: string | null;
  readonly effectiveOpenThreadId: string | null;
  readonly unreadThreadIds: ReadonlySet<string>;
  readonly calmNowMs: number;
}

export type OverlayPatchFields = Partial<
  Pick<
    OverlayState,
    | "connectionState"
    | "sending"
    | "showSendingPill"
    | "revision"
    | "hasPrevious"
    | "undoDelete"
    | "actionError"
    | "popoverError"
    | "sheetError"
    | "seenReplies"
    | "docVisible"
    | "theme"
    | "summary"
    | "calmNowMs"
    | "pickMode"
    | "captureMode"
    | "hoveredMarkId"
    | "activeWorkbenchThreadId"
  >
>;

export type OverlayStoreAction =
  | SurfaceAction
  | { type: "patch"; values: OverlayPatchFields }
  | {
      type: "apply_feedback";
      feedback: FeedbackState;
      hydrated?: boolean;
      revision?: number;
      hasPrevious?: boolean;
      isProxy?: boolean;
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
      onlyIfKind?: RawBanner["kind"];
      onlyIfThreadId?: string;
    }
  | {
      type: "add_pending_delete";
      noteId: string;
      toast?: UndoDeleteToast | null;
    }
  | {
      type: "remove_pending_deletes";
      noteIds: readonly string[];
      toast?: UndoDeleteToast | null;
    }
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
  | { type: "mark_optimistic_sent"; snapshot: OptimisticSentSnapshot }
  | { type: "opt_add_note"; note: Note }
  | { type: "opt_resolve_note"; tempId: string; saved?: Note }
  | {
      type: "opt_patch_note";
      noteId: string;
      patch: OptimisticNotePatch | null;
      saved?: Note;
    }
  | { type: "opt_add_thread"; thread: Thread }
  | { type: "opt_resolve_thread"; tempId: string; saved?: Thread }
  | { type: "opt_add_thread_message"; threadId: string; msg: ThreadMessage }
  | {
      type: "opt_resolve_thread_message";
      threadId: string;
      tempId: string;
      saved?: ThreadMessage;
    };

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
  return applyOptimisticFeedback(filtered, draft.optimistic, resolveAliasedId);
}

function computeUnreadIds(
  prev: OverlayState | null,
  draft: OverlayState,
  derived: { feedback: FeedbackState; openThreadId: string | null },
): ReadonlySet<string> {
  const visibleOpen = draft.docVisible ? derived.openThreadId : null;
  const prevOpen = prev?.docVisible ? prev.effectiveOpenThreadId : null;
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
    openThreadId: effectiveOpenThreadId,
  });
  return {
    ...draft,
    feedback,
    surfaceFlags,
    effectiveOpenThreadId,
    unreadThreadIds,
  };
}

export function createInitialOverlayState(config: OverlayConfig): OverlayState {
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
    banner: null,
    pendingDeleteIds: new Set(),
    undoDelete: null,
    actionError: null,
    popoverError: null,
    sheetError: null,
    dismissedStates: new Set(),
    seenReplies: readSeenState(config.artifactId),
    inboxSeq: 0,
    hubsSeq: 0,
    docVisible:
      typeof document === "undefined" || document.visibilityState === "visible",
    theme: detectDocumentTheme(),
    summary:
      readStorageString("session", `pair-mcp:summary:${config.artifactId}`) ??
      "",
    inputMeta: new Map(),
    optimistic: EMPTY_OPTIMISTIC,
    optimisticSent: null,
    manualThreadIncludes: new Set(),
    surface,
    surfaceFlags: selectSurfaceFlags(surface),
    pickMode: false,
    captureMode: false,
    hoveredMarkId: null,
    activeWorkbenchThreadId: null,
    effectiveOpenThreadId: null,
    unreadThreadIds: new Set(),
    calmNowMs: Date.now(),
  });
}

type NonSurfaceAction = Exclude<OverlayStoreAction, SurfaceAction>;

function applyPatchFields(
  state: OverlayState,
  values: OverlayPatchFields,
): OverlayState {
  for (const [key, value] of Object.entries(values)) {
    if (!Object.is(Reflect.get(state, key), value)) {
      return { ...state, ...values };
    }
  }
  return state;
}

function updateBanner(
  state: OverlayState,
  action: Extract<NonSurfaceAction, { type: "set_banner" }>,
): OverlayState {
  if (action.onlyIfKind && state.banner?.kind !== action.onlyIfKind) {
    return state;
  }
  if (
    action.onlyIfThreadId &&
    (state.banner?.kind !== "thread_reply" ||
      state.banner.threadId !== action.onlyIfThreadId)
  ) {
    return state;
  }
  return { ...state, banner: action.banner };
}

function patchThreadFlag(
  state: OverlayState,
  action: Extract<NonSurfaceAction, { type: "patch_thread_flag" }>,
): OverlayState {
  let manualThreadIncludes = state.manualThreadIncludes;
  if (action.field === "includeInReview" && action.manualInclude) {
    const updated = new Set(state.manualThreadIncludes);
    if (action.value) updated.add(action.threadId);
    else updated.delete(action.threadId);
    manualThreadIncludes = updated;
  }
  return {
    ...state,
    manualThreadIncludes,
    rawFeedback: {
      ...state.rawFeedback,
      threads: state.rawFeedback.threads.map((t) =>
        t.id === action.threadId ? { ...t, [action.field]: action.value } : t,
      ),
    },
  };
}

function applyFeedbackAction(
  state: OverlayState,
  action: Extract<NonSurfaceAction, { type: "apply_feedback" }>,
): OverlayState {
  return {
    ...state,
    rawFeedback: action.feedback,
    hydrated: action.hydrated ?? state.hydrated,
    revision: action.revision ?? state.revision,
    hasPrevious: action.hasPrevious ?? state.hasPrevious,
    isProxy: action.isProxy ?? state.isProxy,
    inboxSeq: action.bumpInbox ? state.inboxSeq + 1 : state.inboxSeq,
  };
}

function reduceServerAction(
  state: OverlayState,
  action: NonSurfaceAction,
): OverlayState | null {
  switch (action.type) {
    case "patch":
      return applyPatchFields(state, action.values);
    case "apply_feedback":
      return applyFeedbackAction(state, action);
    case "patch_status":
      return {
        ...state,
        rawFeedback: {
          ...state.rawFeedback,
          status: action.status,
          ...(action.runs === undefined ? {} : { runs: action.runs }),
        },
      };
    case "apply_delivery":
      return {
        ...state,
        rawFeedback: applyDeliveryEvent(
          state.rawFeedback,
          action.target,
          action.receipt,
        ),
      };
    case "set_banner":
      return updateBanner(state, action);
    default:
      return null;
  }
}

function updateDeletes(
  state: OverlayState,
  opts: {
    ids: readonly string[];
    mode: "add" | "remove";
    toast?: UndoDeleteToast | null;
  },
): OverlayState {
  const next = new Set(state.pendingDeleteIds);
  for (const id of opts.ids) {
    if (opts.mode === "add") next.add(id);
    else next.delete(id);
  }
  return {
    ...state,
    pendingDeleteIds: next,
    ...(opts.toast === undefined ? {} : { undoDelete: opts.toast }),
  };
}

function reduceQueueAction(
  state: OverlayState,
  action: NonSurfaceAction,
): OverlayState | null {
  switch (action.type) {
    case "add_pending_delete":
      return updateDeletes(state, {
        ids: [action.noteId],
        mode: "add",
        toast: action.toast,
      });
    case "remove_pending_deletes":
      return updateDeletes(state, {
        ids: action.noteIds,
        mode: "remove",
        toast: action.toast,
      });
    case "dismiss_wake":
      return state.dismissedStates.has(action.key)
        ? state
        : {
            ...state,
            dismissedStates: new Set(state.dismissedStates).add(action.key),
          };
    case "mask_thread_unread":
      return {
        ...state,
        rawFeedback: {
          ...state.rawFeedback,
          threads: state.rawFeedback.threads.map((t) =>
            t.id === action.threadId && t.unread ? { ...t, unread: false } : t,
          ),
        },
      };
    case "bump_signal":
      return action.target === "inbox"
        ? { ...state, inboxSeq: state.inboxSeq + 1 }
        : { ...state, hubsSeq: state.hubsSeq + 1 };
    case "set_input_meta": {
      const nextMeta = new Map(state.inputMeta);
      nextMeta.set(action.key, action.meta);
      return { ...state, inputMeta: nextMeta };
    }
    case "patch_thread_flag":
      return patchThreadFlag(state, action);
    default:
      return null;
  }
}

function resolveOptimisticMessage(
  state: OverlayState,
  action: Extract<NonSurfaceAction, { type: "opt_resolve_thread_message" }>,
): OverlayState {
  const { saved, threadId, tempId } = action;
  const raw = state.rawFeedback;
  const nextRaw: FeedbackState = saved
    ? {
        ...raw,
        threads: raw.threads.map((t) =>
          t.id === threadId && !t.messages.some((m) => m.id === saved.id)
            ? { ...t, messages: [...t.messages, saved] }
            : t,
        ),
      }
    : raw;
  const list = state.optimistic.threadMessages.get(threadId);
  if (!list) return { ...state, rawFeedback: nextRaw };
  const filtered = list.filter((m) => m.id !== tempId);
  const nextMap = new Map(state.optimistic.threadMessages);
  if (filtered.length > 0) nextMap.set(threadId, filtered);
  else nextMap.delete(threadId);
  return {
    ...state,
    rawFeedback: nextRaw,
    optimistic: { ...state.optimistic, threadMessages: nextMap },
  };
}

function upsertById<T extends { readonly id: string }>(
  list: readonly T[],
  saved: T | undefined,
): T[] {
  if (!saved || list.some((item) => item.id === saved.id)) return [...list];
  return [...list, saved];
}

function patchOptimisticNote(
  state: OverlayState,
  action: Extract<NonSurfaceAction, { type: "opt_patch_note" }>,
): OverlayState {
  const { saved } = action;
  const nextRaw: FeedbackState = saved
    ? {
        ...state.rawFeedback,
        notes: state.rawFeedback.notes.map((n) =>
          n.id === saved.id ? saved : n,
        ),
      }
    : state.rawFeedback;
  const nextPatches = new Map(state.optimistic.notePatches);
  if (action.patch) nextPatches.set(action.noteId, action.patch);
  else nextPatches.delete(action.noteId);
  return {
    ...state,
    rawFeedback: nextRaw,
    optimistic: { ...state.optimistic, notePatches: nextPatches },
  };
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
      return {
        ...state,
        optimistic: { ...opt, notes: [...opt.notes, action.note] },
      };
    case "opt_resolve_note":
      return {
        ...state,
        rawFeedback: { ...raw, notes: upsertById(raw.notes, action.saved) },
        optimistic: {
          ...opt,
          notes: opt.notes.filter((n) => n.id !== action.tempId),
        },
      };
    case "opt_patch_note":
      return patchOptimisticNote(state, action);
    case "opt_add_thread":
      return {
        ...state,
        optimistic: { ...opt, threads: [...opt.threads, action.thread] },
      };
    case "opt_resolve_thread":
      return {
        ...state,
        rawFeedback: {
          ...raw,
          threads: upsertById(raw.threads, action.saved),
        },
        optimistic: {
          ...opt,
          threads: opt.threads.filter((t) => t.id !== action.tempId),
        },
      };
    case "opt_add_thread_message": {
      const nextMap = new Map(opt.threadMessages);
      nextMap.set(action.threadId, [
        ...(nextMap.get(action.threadId) ?? []),
        action.msg,
      ]);
      return { ...state, optimistic: { ...opt, threadMessages: nextMap } };
    }
    case "opt_resolve_thread_message":
      return resolveOptimisticMessage(state, action);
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

function isSurfaceAction(action: OverlayStoreAction): action is SurfaceAction {
  return SURFACE_ACTION_TYPES.has(action.type);
}

export function reduceOverlayState(
  state: OverlayState,
  action: OverlayStoreAction,
): OverlayState {
  if (isSurfaceAction(action)) {
    const nextSurface = reduceSurface(state.surface, action);
    return nextSurface === state.surface
      ? state
      : deriveVisibleState(state, { ...state, surface: nextSurface });
  }
  const next =
    reduceServerAction(state, action) ??
    reduceQueueAction(state, action) ??
    reduceOptimisticAction(state, action) ??
    state;
  return next === state ? state : deriveVisibleState(state, next);
}

// ── External Store Container & React Hooks ──

export interface OverlayStore {
  readonly getState: () => OverlayState;
  readonly dispatch: (action: OverlayStoreAction) => void;
  readonly patch: (values: OverlayPatchFields) => void;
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
    subscribe: (listener: () => void): (() => void) => {
      listeners.add(listener);
      return (): void => {
        listeners.delete(listener);
      };
    },
  };
}

export const OverlayStoreContext = createContext<OverlayStore | null>(null);

export function useOverlayStoreInstance(): OverlayStore {
  const store = useContext(OverlayStoreContext);
  if (!store) {
    throw new Error("OverlayStoreContext is missing above this component.");
  }
  return store;
}

export function useOverlaySelector<T>(selector: (state: OverlayState) => T): T {
  const store = useOverlayStoreInstance();
  return useSyncExternalStore(
    store.subscribe,
    () => selector(store.getState()),
    () => selector(store.getState()),
  );
}

export function useOverlayStore(): OverlayState {
  const store = useOverlayStoreInstance();
  return useSyncExternalStore(store.subscribe, store.getState, store.getState);
}
