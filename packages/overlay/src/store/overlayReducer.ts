/** Pure reducer for every overlay state transition. */
import type {
  FeedbackState,
  Thread,
} from "@ryansaxe/pair-protocol/overlay-types";
import type { UndoDeleteToast } from "../console/statusModel.ts";
import { applyDeliveryEvent } from "../state/notifications.ts";
import type { OptimisticFeedbackState } from "./optimisticFeedback.ts";
import {
  deriveVisibleState,
  type OverlayPatchFields,
  type OverlayState,
  type OverlayStoreAction,
} from "./overlayState.ts";
import { reduceSurface, type SurfaceAction } from "./surfaceMachine.ts";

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

const patchThread = (
  state: OverlayState,
  threadId: string,
  update: (thread: Thread) => Thread,
): OverlayState =>
  withRaw(state, {
    threads: state.rawFeedback.threads.map((t) =>
      t.id === threadId ? update(t) : t,
    ),
  });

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
  const next = patchThread(state, threadId, (t) => ({ ...t, [field]: value }));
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
    case "set_banner": {
      const { banner, onlyIfKind } = action;
      return [undefined, state.banner?.kind].includes(onlyIfKind)
        ? { ...state, banner }
        : state;
    }
    default:
      return null;
  }
}

function withDeletes(
  state: OverlayState,
  pendingDeleteIds: ReadonlySet<string>,
  toast: UndoDeleteToast | null | undefined,
): OverlayState {
  return {
    ...state,
    pendingDeleteIds,
    undoDelete: toast === undefined ? state.undoDelete : toast,
  };
}

function reduceQueueAction(
  state: OverlayState,
  action: NonSurfaceAction,
): OverlayState | null {
  switch (action.type) {
    case "add_pending_delete": {
      const ids = new Set(state.pendingDeleteIds).add(action.noteId);
      return withDeletes(state, ids, action.toast);
    }
    case "remove_pending_deletes": {
      const ids = new Set(state.pendingDeleteIds);
      for (const id of action.noteIds) ids.delete(id);
      return withDeletes(state, ids, action.toast);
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

function resolveOptimisticMessage(
  state: OverlayState,
  { saved, threadId, tempId }: ActionOf<"opt_resolve_thread_message">,
): OverlayState {
  const next = patchThread(state, threadId, (t) => ({
    ...t,
    messages: withSaved(t.messages, saved),
  }));
  const threadMessages = new Map(state.optimistic.threadMessages);
  const remaining = without(threadMessages.get(threadId) ?? [], tempId);
  if (remaining.length > 0) threadMessages.set(threadId, remaining);
  else threadMessages.delete(threadId);
  return withOptimistic(next, { threadMessages });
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
      return withOptimistic(
        withRaw(state, { threads: withSaved(raw.threads, action.saved) }),
        { threads: without(opt.threads, action.tempId) },
      );
    case "opt_add_thread_message": {
      const pending = opt.threadMessages.get(action.threadId) ?? [];
      return withOptimistic(state, {
        threadMessages: new Map(opt.threadMessages).set(action.threadId, [
          ...pending,
          action.msg,
        ]),
      });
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

const isSurfaceAction = (action: OverlayStoreAction): action is SurfaceAction =>
  SURFACE_ACTION_TYPES.has(action.type);

export function reduceOverlayState(
  state: OverlayState,
  action: OverlayStoreAction,
): OverlayState {
  if (isSurfaceAction(action)) {
    const surface = reduceSurface(state.surface, action);
    return surface === state.surface
      ? state
      : deriveVisibleState(state, { ...state, surface });
  }
  const next =
    reduceServerAction(state, action) ??
    reduceQueueAction(state, action) ??
    reduceOptimisticAction(state, action) ??
    state;
  return next === state ? state : deriveVisibleState(state, next);
}
