/** Applies server events to the store: snapshots, replies, status, delivery. */
import type {
  FeedbackState,
  OverlayConfig,
  ServerEvent,
  Thread,
} from "@ryansaxe/pair-protocol/overlay-types";
import {
  matchesActiveCollectionPage,
  notifyLiveOutlineUpdate,
} from "../lib/navigation.ts";
import { notifyBackgroundAgentReply } from "../state/desktopNotifications.ts";
import {
  latestSubmissionReplyId,
  threadLatestAgentReplyKey,
  writeSeenState,
  type SeenRepliesState,
} from "../state/notifications.ts";
import type { OverlayTransport } from "../transport.ts";
import {
  reconcileOptimisticAliases,
  type OverlayStore,
  type RawBanner,
} from "./overlayStore.ts";
import type { createPendingDeletes } from "./pendingDeletes.ts";
import { ackThreadRead, latestMessageKey } from "./readAck.ts";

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
      store.patch({ undoDelete: null });
    }
  };

  const onThreadReply = ({
    threadId,
    message,
  }: Extract<ServerEvent, { type: "thread_reply" }>): void => {
    if (seenReplyMsgIds.has(message.id)) return;
    seenReplyMsgIds.add(message.id);
    store.patch({ undoDelete: null });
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
    store.patch({ undoDelete: null });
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
      store.dispatch({
        type: "set_banner",
        banner: { kind: "revision_ready", revision },
      });
    } else if (!sheetOpen) {
      store.dispatch({
        type: "set_banner",
        banner: { kind: "submission_reply", summary: reply.summary },
      });
    }
  };

  const onUpdated = (
    event: Extract<ServerEvent, { type: "updated" }>,
  ): void => {
    const { revision, hasPrevious } = event;
    notifyLiveOutlineUpdate(event.outline);
    if (!matchesActiveCollectionPage(event.pageId)) return;
    store.patch({ revision, hasPrevious });
    if (revision <= deps.loadedRevision()) return;
    timers.clear("reply");
    store.patch({ undoDelete: null });
    store.dispatch({ type: "patch_status", status: undefined });
    store.dispatch({
      type: "set_banner",
      banner: { kind: "revision_ready", revision },
    });
  };

  const onSnapshot = ({
    snapshot: { feedback, meta },
  }: Extract<ServerEvent, { type: "snapshot" }>): void => {
    for (const msg of feedback.threads.flatMap((t) => t.messages)) {
      if (msg.author === "agent") seenReplyMsgIds.add(msg.id);
    }
    apply(feedback, {
      meta: {
        revision: meta.revision,
        hasPrevious: meta.hasPrevious,
        isProxy: meta.format === "proxy",
      },
      bumpInbox: store.getState().hydrated,
    });
  };

  const handleEvent = (event: ServerEvent): void => {
    switch (event.type) {
      case "snapshot":
        onSnapshot(event);
        return;
      case "feedback":
        apply(event.feedback, { clearToastOnNew: true });
        return;
      case "status":
        store.dispatch({
          type: "patch_status",
          status: event.status,
          runs: event.runs,
        });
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
