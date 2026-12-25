/** Overlay state shape, its actions, and the fields derived from each update. */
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
import type { UndoDeleteToast } from "../console/statusModel.ts";
import {
  computeUnreadThreadIds,
  readSeenState,
  type SeenRepliesState,
} from "../state/notifications.ts";
import { readStorageString } from "../state/storage.ts";
import {
  applyOptimisticFeedback,
  EMPTY_OPTIMISTIC,
  type OptimisticFeedbackState,
  type OptimisticSentSnapshot,
} from "./optimisticFeedback.ts";
import {
  resolveInitialOverlaySurface,
  selectSurfaceFlags,
  type OverlaySurface,
  type SurfaceAction,
  type SurfaceFlags,
} from "./surfaceMachine.ts";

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
      meta?: Pick<OverlayState, "revision" | "hasPrevious" | "isProxy">;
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
      patch: (Pick<Note, "text" | "attachments"> & { draft?: boolean }) | null;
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
  return applyOptimisticFeedback(filtered, draft.optimistic);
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

export function deriveVisibleState(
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
