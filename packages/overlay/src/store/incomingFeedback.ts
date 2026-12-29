import type {
  FeedbackState,
  OverlayConfig,
  ServerEvent,
  Thread,
} from "@ryansaxe/pair-protocol/overlay-types";
import {
  UNDO_DELETE_DURATION_MS,
  type UndoDeleteToast,
} from "../console/statusModel.ts";
import { computeItemNumbers } from "../lib/dom.ts";
import type { OverlayTransport } from "../transport.ts";
import {
  type OverlayStore,
  reconcileOptimisticAliases,
  type RawBanner,
} from "./overlayStore.ts";
import {
  matchesActiveCollectionPage,
  notifyLiveOutlineUpdate,
} from "../lib/navigation.ts";
import { notifyBackgroundAgentReply } from "../state/notifications.ts";
import {
  ackThreadRead,
  latestMessageKey,
  latestSubmissionReplyId,
  threadLatestAgentReplyKey,
  writeSeenState,
  type SeenRepliesState,
} from "../state/seenStore.ts";
import { clearUndoScope, pushUndoToast } from "../state/undoStore.ts";

interface PendingDelete {
  readonly timerId: number;
  readonly noteNumber: number;
  readonly updatedAt: string;
}

export function createPendingDeletes(deps: {
  readonly store: OverlayStore;
  readonly config: OverlayConfig;
  readonly transport: OverlayTransport;
  readonly reportError: (message: string) => void;
}) {
  const { store, transport } = deps;
  const pending = new Map<string, PendingDelete>();
  const inFlight = new Map<string, Promise<void>>();

  const latestToast = (): UndoDeleteToast | null => {
    const latest = Array.from(pending).at(-1);
    return latest
      ? { noteId: latest[0], noteNumber: latest[1].noteNumber }
      : null;
  };
  const syncUndoToast = (toast: UndoDeleteToast | null): void => {
    if (!toast) {
      clearUndoScope("note-delete");
      return;
    }
    pushUndoToast({
      id: `note-delete:${toast.noteId}`,
      scope: "note-delete",
      label: `Note ${toast.noteNumber} deleted`,
      durationMs: 0,
      noteDelete: toast,
      onUndo: () => cancel([toast.noteId]),
    });
  };
  const forget = (noteId: string): void => {
    window.clearTimeout(pending.get(noteId)?.timerId);
    pending.delete(noteId);
  };
  const cancel = (noteIds: readonly string[]): void => {
    for (const noteId of noteIds) forget(noteId);
    syncUndoToast(latestToast());
    store.dispatch({ type: "remove_pending_deletes", noteIds });
  };

  const sendDelete = async (noteId: string): Promise<void> => {
    try {
      await transport.send({ type: "delete_note", noteId });
    } catch (err: unknown) {
      const alreadyGone = err instanceof Error && err.message.includes("(404)");
      if (!alreadyGone) throw err;
    } finally {
      inFlight.delete(noteId);
      store.dispatch({ type: "remove_pending_deletes", noteIds: [noteId] });
    }
  };
  const execute = (noteId: string): Promise<void> => {
    const existing = inFlight.get(noteId);
    if (existing) return existing;
    if (pending.has(noteId)) {
      forget(noteId);
      syncUndoToast(latestToast());
    }
    const task = sendDelete(noteId);
    inFlight.set(noteId, task);
    return task;
  };

  return {
    deleteNote: (noteId: string, immediate?: boolean): void => {
      if (immediate) {
        store.dispatch({ type: "add_pending_delete", noteId });
        void execute(noteId).catch(() => undefined);
        return;
      }
      if (pending.has(noteId)) return;
      const { feedback, rawFeedback } = store.getState();
      const noteNumber =
        computeItemNumbers(
          feedback.notes,
          feedback.threads,
          feedback.artifactId,
        ).get(noteId) ?? 1;
      const updatedAt =
        rawFeedback.notes.find((n) => n.id === noteId)?.updatedAt ?? "";
      const timerId = window.setTimeout(() => {
        void execute(noteId).catch(() =>
          deps.reportError("Could not delete note. Check connection."),
        );
      }, UNDO_DELETE_DURATION_MS);
      pending.set(noteId, { timerId, noteNumber, updatedAt });
      syncUndoToast({ noteId, noteNumber });
      store.dispatch({ type: "add_pending_delete", noteId });
    },
    cancel: (noteId: string): void => cancel([noteId]),
    /** Drops deletes whose note was sent, edited, or removed elsewhere. */
    reconcile: (next: FeedbackState): void => {
      const stale = Array.from(pending.keys()).filter((noteId) => {
        const remote = next.notes.find((n) => n.id === noteId);
        return (
          !remote ||
          Boolean(remote.submittedIn) ||
          remote.updatedAt !== pending.get(noteId)?.updatedAt
        );
      });
      if (stale.length > 0) cancel(stale);
    },
    flush: async (): Promise<void> => {
      const tasks = [...inFlight.values(), ...[...pending.keys()].map(execute)];
      if (tasks.length === 0) return;
      syncUndoToast(null);
      await Promise.all(tasks);
    },
    flushOnUnload: (): void => {
      for (const noteId of pending.keys()) {
        void window
          .fetch(`${deps.config.apiBase}/notes/${encodeURIComponent(noteId)}`, {
            method: "DELETE",
            keepalive: true,
          })
          .catch(() => undefined);
        forget(noteId);
      }
    },
    dispose: (): void => {
      for (const noteId of pending.keys()) forget(noteId);
      syncUndoToast(null);
    },
  };
}

const REPLY_BANNER_MS = 7000;

export const isDocumentVisible = (): boolean =>
  typeof document === "undefined" || document.visibilityState === "visible";

/** Named single-shot timers, so rescheduling one replaces it. */
export function createNamedTimers() {
  const timers = new Map<string, number>();
  const clear = (key: string): void => {
    window.clearTimeout(timers.get(key));
    timers.delete(key);
  };
  return {
    clear,
    set: (key: string, ms: number, task: () => void): void => {
      clear(key);
      timers.set(key, window.setTimeout(task, ms));
    },
    dispose: (): void => {
      for (const key of timers.keys()) clear(key);
    },
  };
}

function hasNewFeedbackContent(
  prev: FeedbackState,
  next: FeedbackState,
): boolean {
  const prevNoteIds = new Set(prev.notes.map((n) => n.id));
  const prevCounts = new Map(
    prev.threads.map((t) => [t.id, t.messages.length]),
  );
  return (
    next.notes.some((n) => !prevNoteIds.has(n.id)) ||
    next.threads.some((t) => t.messages.length > (prevCounts.get(t.id) ?? -1))
  );
}

export function createIncomingFeedback(deps: {
  readonly store: OverlayStore;
  readonly config: OverlayConfig;
  readonly transport: OverlayTransport;
  readonly timers: ReturnType<typeof createNamedTimers>;
  readonly deletes: ReturnType<typeof createPendingDeletes>;
  readonly loadedRevision: () => number;
}) {
  const { store, config, transport, timers, deletes } = deps;
  const rawUnreadIds = new Set<string>();
  const seenReplyMsgIds = new Set<string>();

  const commitSeen = (
    update: (prev: SeenRepliesState) => SeenRepliesState,
  ): void => {
    const prev = store.getState().seenReplies;
    const next = update(prev);
    if (next === prev) return;
    writeSeenState(config.artifactId, next);
    store.patch({ seenReplies: next });
  };
  const markSubmissionReplySeen = (replyId: string | null): void => {
    if (!replyId) return;
    commitSeen((prev) =>
      prev.submissionReplyId === replyId
        ? prev
        : { ...prev, submissionReplyId: replyId },
    );
  };
  const markThreadReplySeen = (
    threadId: string,
    threads: readonly Thread[],
  ): void => {
    const thread = threads.find((t) => t.id === threadId);
    const replyKey = thread ? threadLatestAgentReplyKey(thread) : null;
    if (!replyKey) return;
    commitSeen((prev) =>
      prev.threads[threadId] === replyKey
        ? prev
        : { ...prev, threads: { ...prev.threads, [threadId]: replyKey } },
    );
  };

  const findRawThread = (threadId: string): Thread | undefined =>
    store.getState().rawFeedback.threads.find((t) => t.id === threadId);
  const isThreadUnread = (threadId: string): boolean =>
    rawUnreadIds.has(threadId) || findRawThread(threadId)?.unread === true;
  const ackRead = (threadId: string, messageId?: string): void =>
    ackThreadRead(transport, {
      threadId,
      messageId: messageId ?? latestMessageKey(findRawThread(threadId)),
      isUnread: isThreadUnread(threadId),
    });

  const clearBanner = (kind: RawBanner["kind"], threadId?: string): void => {
    const { banner } = store.getState();
    if (banner?.kind !== kind) return;
    if (
      threadId &&
      banner.kind === "thread_reply" &&
      banner.threadId !== threadId
    ) {
      return;
    }
    timers.clear("reply");
    store.dispatch({ type: "set_banner", banner: null });
  };

  /** Retires banners and pending deletes the new feedback has overtaken. */
  const settleAfterFeedback = (next: FeedbackState): void => {
    const { banner, surface } = store.getState();
    const replied =
      banner?.kind === "thread_reply"
        ? next.threads.find((t) => t.id === banner.threadId)
        : undefined;
    if (!replied?.unread) clearBanner("thread_reply");
    if (surface.kind === "sheet") {
      markSubmissionReplySeen(latestSubmissionReplyId(next));
    }
    deletes.reconcile(next);
  };

  const apply = (
    feedback: FeedbackState,
    opts: {
      readonly clearToastOnNew?: boolean;
      readonly meta?: {
        readonly revision: number;
        readonly hasPrevious: boolean;
        readonly isProxy: boolean;
        readonly liveness?: "live" | "offline" | "archived";
      };
      readonly bumpInbox?: boolean;
    } = {},
  ): void => {
    const { rawFeedback: prev, ...state } = store.getState();
    if (
      feedback.artifactId === prev.artifactId &&
      feedback.lastEventId < prev.lastEventId
    ) {
      return;
    }
    rawUnreadIds.clear();
    for (const t of feedback.threads) if (t.unread) rawUnreadIds.add(t.id);
    const openId = isDocumentVisible() ? state.effectiveOpenThreadId : null;
    const next: FeedbackState = {
      ...feedback,
      threads: feedback.threads.map((t) =>
        t.id === openId && t.unread ? { ...t, unread: false } : t,
      ),
    };
    reconcileOptimisticAliases(prev, next, state.optimistic);
    store.dispatch({
      type: "apply_feedback",
      feedback: next,
      meta: opts.meta,
      bumpInbox: opts.bumpInbox,
    });
    if (openId) {
      markThreadReplySeen(openId, next.threads);
      ackRead(openId);
    }
    settleAfterFeedback(next);
    if (opts.clearToastOnNew && hasNewFeedbackContent(prev, next)) {
      clearUndoScope("note-delete");
    }
  };

  const onThreadReply = ({
    threadId,
    message,
  }: Extract<ServerEvent, { type: "thread_reply" }>): void => {
    if (seenReplyMsgIds.has(message.id)) return;
    seenReplyMsgIds.add(message.id);
    clearUndoScope("note-delete");
    notifyBackgroundAgentReply({
      title: config.title || "pair",
      body: (message.markdown.trim() || "Agent replied in thread").slice(
        0,
        140,
      ),
      tag: `pair-thread-${threadId}`,
    });
    const isOpen = store.getState().effectiveOpenThreadId === threadId;
    if (isOpen && isDocumentVisible()) {
      ackRead(threadId, message.id);
      return;
    }
    store.dispatch({
      type: "set_banner",
      banner: { kind: "thread_reply", threadId },
    });
    timers.set("reply", REPLY_BANNER_MS, () => clearBanner("thread_reply"));
  };

  const onReplyFeedback = ({
    reply,
  }: Extract<ServerEvent, { type: "reply_feedback" }>): void => {
    timers.clear("reply");
    timers.clear("sent");
    clearUndoScope("note-delete");
    store.dispatch({ type: "patch_status", status: undefined });
    notifyBackgroundAgentReply({
      title: config.title || "pair",
      body: reply.summary.trim() || "Agent replied to your feedback",
      tag: `pair-reply-${reply.id}`,
    });
    const { surface, revision } = store.getState();
    const sheetOpen = surface.kind === "sheet";
    if (sheetOpen) markSubmissionReplySeen(reply.id);
    if (reply.outcome === "updated") {
      if (config.hostOwnsNavigation) {
        timers.set("revisionReady", 1200, () => {
          const latest = store.getState().revision;
          if (latest > deps.loadedRevision()) {
            store.dispatch({
              type: "set_banner",
              banner: { kind: "revision_ready", revision: latest },
            });
          }
        });
      } else {
        store.dispatch({
          type: "set_banner",
          banner: { kind: "revision_ready", revision },
        });
      }
    } else if (!sheetOpen) {
      store.dispatch({
        type: "set_banner",
        banner: { kind: "submission_reply", summary: reply.summary },
      });
    }
  };

  const announceUpdatedRevision = (revision: number): void => {
    if (revision <= deps.loadedRevision()) return;
    timers.clear("reply");
    clearUndoScope("note-delete");
    store.patch({ revision });
    store.dispatch({ type: "patch_status", status: undefined });
    store.dispatch({
      type: "set_banner",
      banner: { kind: "revision_ready", revision },
    });
  };

  const onUpdated = (
    event: Extract<ServerEvent, { type: "updated" }>,
  ): void => {
    const { revision, hasPrevious, liveness } = event;
    if (liveness !== undefined) store.patch({ liveness });
    notifyLiveOutlineUpdate(event.outline);
    if (!matchesActiveCollectionPage(event.pageId)) return;
    if (config.hostOwnsNavigation && revision > deps.loadedRevision()) {
      store.patch({ hasPrevious });
      timers.set("revisionReady", 1200, () =>
        announceUpdatedRevision(revision),
      );
      return;
    }
    store.patch({ revision, hasPrevious });
    announceUpdatedRevision(revision);
  };

  const onSnapshot = ({
    snapshot: { feedback, meta, liveness },
  }: Extract<ServerEvent, { type: "snapshot" }>): void => {
    for (const msg of feedback.threads.flatMap((t) => t.messages)) {
      if (msg.author === "agent") seenReplyMsgIds.add(msg.id);
    }
    apply(feedback, {
      meta: {
        revision: meta.revision,
        hasPrevious: meta.hasPrevious,
        isProxy: meta.format === "proxy",
        ...(liveness === undefined ? {} : { liveness }),
      },
      bumpInbox: store.getState().hydrated,
    });
  };

  const handleStateEvent = (event: ServerEvent): void => {
    switch (event.type) {
      case "status":
        store.dispatch({
          type: "patch_status",
          status: event.status,
          runs: event.runs,
        });
        return;
      case "liveness":
        store.patch({ liveness: event.liveness });
        return;
      case "delivery":
        store.dispatch({
          type: "apply_delivery",
          target: event,
          receipt: event.receipt,
        });
        return;
      case "inbox_changed":
        store.dispatch({ type: "bump_signal", target: "inbox" });
        return;
      case "hubs_changed":
        store.dispatch({ type: "bump_signal", target: "hubs" });
        return;
      default:
        return;
    }
  };

  const handleEvent = (event: ServerEvent): void => {
    switch (event.type) {
      case "snapshot":
        onSnapshot(event);
        return;
      case "feedback":
        apply(event.feedback, { clearToastOnNew: true });
        return;
      case "updated":
        onUpdated(event);
        return;
      case "thread_reply":
        onThreadReply(event);
        return;
      case "reply_feedback":
        onReplyFeedback(event);
        return;
      default:
        handleStateEvent(event);
        return;
    }
  };

  return {
    apply,
    handleEvent,
    isThreadUnread,
    markThreadSeen: (threadId: string): void => {
      clearBanner("thread_reply", threadId);
      markThreadReplySeen(threadId, store.getState().rawFeedback.threads);
      ackRead(threadId);
      store.dispatch({ type: "mask_thread_unread", threadId });
    },
    markSheetOpened: (): void => {
      clearBanner("submission_reply");
      markSubmissionReplySeen(
        latestSubmissionReplyId(store.getState().rawFeedback),
      );
    },
  };
}
