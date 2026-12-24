/**
 * Imperative synchronization & transport runtime for OverlayStore:
 * SSE subscription, reconnect resync, artifact bridge (`__pair_inputs__`),
 * unread read-ack deduplication, delayed-delete undo & unload flushing,
 * calm status clock, theme/visibility sync, and feedback mutations.
 */
import { subscribeDocumentTheme } from "@ryansaxe/pair-protocol/page-theme";
import type {
  Attachment,
  DeliveryReceipt,
  FeedbackState,
  InputDescriptor,
  OverlayConfig,
  ServerEvent,
  Thread,
} from "@ryansaxe/pair-protocol/overlay-types";
import { computeItemNumbers } from "../lib/dom.ts";
import {
  matchesActiveCollectionPage,
  notifyLiveOutlineUpdate,
} from "../lib/navigation.ts";
import { isExplicitPreviewUrl } from "../route.ts";
import {
  nextCalmClockDelayMs,
  SENT_TOAST_DURATION_MS,
  UNDO_DELETE_DURATION_MS,
  type UndoDeleteToast,
} from "../console/statusModel.ts";
import { notifyBackgroundAgentReply } from "../state/desktopNotifications.ts";
import {
  latestSubmissionReplyId,
  threadLatestAgentReplyKey,
  writeSeenState,
  type SeenRepliesState,
} from "../state/notifications.ts";
import { writeStorageString } from "../state/storage.ts";
import {
  installArtifactBridge,
  type OverlayTransport,
  type WakeRetryRequest,
} from "../transport.ts";
import {
  reconcileOptimisticAliases,
  type OverlayStore,
} from "./overlayStore.ts";

const REPLY_BANNER_MS = 7000;
const ACTION_ERROR_MS = 5000;
const SENDING_PILL_DELAY_MS = 400;

export type SendReviewOutcome = "sent" | "nothing_new" | "busy";
export type OverlaySyncRuntime = ReturnType<typeof createOverlaySyncRuntime>;

interface PendingDeleteEntry {
  timerId: number;
  noteNumber: number;
  updatedAt: string;
}

export const isDocumentVisible = (): boolean =>
  typeof document === "undefined" || document.visibilityState === "visible";

export const shouldSendThreadReadAck = (options: {
  readonly threadId: string;
  readonly messageId: string;
  readonly isUnread: boolean;
  readonly ackedByThread: ReadonlyMap<string, string>;
}): boolean =>
  options.isUnread &&
  options.ackedByThread.get(options.threadId) !== options.messageId;

const isNothingToSubmitError = (err: unknown): boolean =>
  err instanceof Error &&
  err.message.includes("(400)") &&
  /nothing new to submit|already submitted/i.test(err.message);

function hasNewFeedbackContent(
  prev: FeedbackState,
  next: FeedbackState,
): boolean {
  const prevNoteIds = new Set(prev.notes.map((n) => n.id));
  if (next.notes.some((n) => !prevNoteIds.has(n.id))) return true;
  const prevCounts = new Map(
    prev.threads.map((t) => [t.id, t.messages.length]),
  );
  return next.threads.some(
    (t) => t.messages.length > (prevCounts.get(t.id) ?? -1),
  );
}

function maskOpenThreadUnread(
  feedback: FeedbackState,
  openThreadId: string | null,
): FeedbackState {
  if (!openThreadId) return feedback;
  return {
    ...feedback,
    threads: feedback.threads.map((t) =>
      t.id === openThreadId && t.unread ? { ...t, unread: false } : t,
    ),
  };
}

function sameInputDescriptor(
  a: InputDescriptor | undefined,
  b: InputDescriptor,
): boolean {
  if (!a || a.label !== b.label || a.emptyText !== b.emptyText) return false;
  const aKeys = a.options ? Object.keys(a.options) : [];
  const bKeys = b.options ? Object.keys(b.options) : [];
  return (
    aKeys.length === bKeys.length &&
    aKeys.every((key) => a.options?.[key] === b.options?.[key])
  );
}

function latestPendingToast(
  pending: ReadonlyMap<string, PendingDeleteEntry>,
): UndoDeleteToast | null {
  let latest: UndoDeleteToast | null = null;
  for (const [noteId, entry] of pending) {
    latest = { noteId, noteNumber: entry.noteNumber };
  }
  return latest;
}

function reconcilePendingDeletes(
  pending: Map<string, PendingDeleteEntry>,
  next: FeedbackState,
): string[] {
  const cancelled: string[] = [];
  for (const [noteId, entry] of pending) {
    const remote = next.notes.find((n) => n.id === noteId);
    if (
      !remote ||
      Boolean(remote.submittedIn) ||
      remote.updatedAt !== entry.updatedAt
    ) {
      window.clearTimeout(entry.timerId);
      pending.delete(noteId);
      cancelled.push(noteId);
    }
  }
  return cancelled;
}

interface SyncInternals {
  readonly store: OverlayStore;
  readonly config: OverlayConfig;
  readonly transport: OverlayTransport;
  readonly rawUnreadByThread: Map<string, boolean>;
  readonly seenReplyMsgIds: Set<string>;
  readonly ackedReadByThread: Map<string, string>;
  readonly pendingDeletes: Map<string, PendingDeleteEntry>;
  readonly inFlightDeletes: Map<string, Promise<void>>;
  readonly timers: Map<string, number>;
  sendingInFlight: boolean;
  loadedRevision: number;
  onAnnotate: (selector: string, label: string) => void;
}

function clearTimerKey(rt: SyncInternals, key: string): void {
  const id = rt.timers.get(key);
  if (id !== undefined) {
    window.clearTimeout(id);
    rt.timers.delete(key);
  }
}

function setTimerKey(
  rt: SyncInternals,
  key: string,
  spec: { fn: () => void; ms: number },
): void {
  clearTimerKey(rt, key);
  rt.timers.set(
    key,
    window.setTimeout(() => {
      rt.timers.delete(key);
      spec.fn();
    }, spec.ms),
  );
}

function commitSeenReplies(
  rt: SyncInternals,
  updater: (prev: SeenRepliesState) => SeenRepliesState,
): void {
  const prev = rt.store.getState().seenReplies;
  const next = updater(prev);
  if (next === prev) return;
  writeSeenState(rt.config.artifactId, next);
  rt.store.patch({ seenReplies: next });
}

const resolveAckMessageId = (
  thread: Thread | undefined,
  explicitMessageId?: string,
): string =>
  explicitMessageId ??
  thread?.messages.at(-1)?.id ??
  thread?.updatedAt ??
  "unread";

function ackThreadRead(
  rt: SyncInternals,
  threadId: string,
  explicitMessageId?: string,
): void {
  if (isExplicitPreviewUrl()) return;
  const thread = rt.store
    .getState()
    .rawFeedback.threads.find((t) => t.id === threadId);
  const isUnread =
    rt.rawUnreadByThread.get(threadId) === true || thread?.unread === true;
  const messageId = resolveAckMessageId(thread, explicitMessageId);
  if (
    !shouldSendThreadReadAck({
      threadId,
      messageId,
      isUnread,
      ackedByThread: rt.ackedReadByThread,
    })
  ) {
    return;
  }
  rt.ackedReadByThread.set(threadId, messageId);
  void rt.transport
    .send({ type: "update_thread", threadId, unread: false })
    .catch(() => {
      if (rt.ackedReadByThread.get(threadId) === messageId) {
        rt.ackedReadByThread.delete(threadId);
      }
    });
}

function recordThreadReplySeen(
  rt: SyncInternals,
  threadId: string,
  threads: readonly Thread[],
): void {
  const thread = threads.find((t) => t.id === threadId);
  const replyKey = thread ? threadLatestAgentReplyKey(thread) : null;
  if (!replyKey) return;
  commitSeenReplies(rt, (prev) =>
    prev.threads[threadId] === replyKey
      ? prev
      : { ...prev, threads: { ...prev.threads, [threadId]: replyKey } },
  );
}

function syncPostFeedbackState(
  rt: SyncInternals,
  args: {
    prev: FeedbackState;
    sanitized: FeedbackState;
    clearToastOnNew: boolean;
  },
): void {
  const { prev, sanitized, clearToastOnNew } = args;
  const curBanner = rt.store.getState().banner;
  if (
    curBanner?.kind === "thread_reply" &&
    !sanitized.threads.find((t) => t.id === curBanner.threadId)?.unread
  ) {
    clearTimerKey(rt, "reply");
    rt.store.dispatch({ type: "set_banner", banner: null });
  }
  if (rt.store.getState().surface.kind === "sheet") {
    const latestId = latestSubmissionReplyId(sanitized);
    if (latestId) {
      commitSeenReplies(rt, (p) =>
        p.submissionReplyId === latestId
          ? p
          : { ...p, submissionReplyId: latestId },
      );
    }
  }
  const cancelled = reconcilePendingDeletes(rt.pendingDeletes, sanitized);
  if (cancelled.length > 0) {
    rt.store.dispatch({
      type: "remove_pending_deletes",
      noteIds: cancelled,
      toast: latestPendingToast(rt.pendingDeletes),
    });
  }
  if (clearToastOnNew && hasNewFeedbackContent(prev, sanitized)) {
    rt.store.patch({ undoDelete: null });
  }
}

function applyIncomingFeedback(
  rt: SyncInternals,
  rawFeedback: FeedbackState,
  opts: {
    clearToastOnNew: boolean;
    meta?: { revision: number; hasPrevious: boolean; isProxy: boolean };
    bumpInbox?: boolean;
  },
): void {
  const st = rt.store.getState();
  const prev = st.rawFeedback;
  if (
    rawFeedback.artifactId === prev.artifactId &&
    rawFeedback.lastEventId < prev.lastEventId
  ) {
    return;
  }
  rt.rawUnreadByThread.clear();
  for (const t of rawFeedback.threads) rt.rawUnreadByThread.set(t.id, t.unread);
  const visibleOpenId = isDocumentVisible() ? st.effectiveOpenThreadId : null;
  const sanitized = maskOpenThreadUnread(rawFeedback, visibleOpenId);
  reconcileOptimisticAliases(prev, sanitized, st.optimistic);
  rt.store.dispatch({
    type: "apply_feedback",
    feedback: sanitized,
    hydrated: true,
    ...opts.meta,
    bumpInbox: opts.bumpInbox,
  });
  if (visibleOpenId) {
    recordThreadReplySeen(rt, visibleOpenId, sanitized.threads);
    ackThreadRead(rt, visibleOpenId);
  }
  syncPostFeedbackState(rt, {
    prev,
    sanitized,
    clearToastOnNew: opts.clearToastOnNew,
  });
}

function handleThreadReplyEvent(
  rt: SyncInternals,
  threadId: string,
  message: Extract<ServerEvent, { type: "thread_reply" }>["message"],
): void {
  if (rt.seenReplyMsgIds.has(message.id)) return;
  rt.seenReplyMsgIds.add(message.id);
  rt.store.patch({ undoDelete: null });
  notifyBackgroundAgentReply({
    title: rt.config.title || "pair",
    body: (message.markdown.trim() || "Agent replied in thread").slice(0, 140),
    tag: `pair-thread-${threadId}`,
  });
  if (
    rt.store.getState().effectiveOpenThreadId === threadId &&
    isDocumentVisible()
  ) {
    ackThreadRead(rt, threadId, message.id);
    return;
  }
  rt.store.dispatch({
    type: "set_banner",
    banner: { kind: "thread_reply", threadId },
  });
  setTimerKey(rt, "reply", {
    fn: () =>
      rt.store.dispatch({
        type: "set_banner",
        banner: null,
        onlyIfKind: "thread_reply",
      }),
    ms: REPLY_BANNER_MS,
  });
}

function handleReplyFeedbackEvent(
  rt: SyncInternals,
  reply: Extract<ServerEvent, { type: "reply_feedback" }>["reply"],
): void {
  clearTimerKey(rt, "reply");
  clearTimerKey(rt, "sent");
  rt.store.patch({ undoDelete: null });
  rt.store.dispatch({ type: "patch_status", status: undefined });
  notifyBackgroundAgentReply({
    title: rt.config.title || "pair",
    body: reply.summary.trim() || "Agent replied to your feedback",
    tag: `pair-reply-${reply.id}`,
  });
  const st = rt.store.getState();
  if (st.surface.kind === "sheet") {
    commitSeenReplies(rt, (p) =>
      p.submissionReplyId === reply.id
        ? p
        : { ...p, submissionReplyId: reply.id },
    );
    if (reply.outcome === "updated") {
      rt.store.dispatch({
        type: "set_banner",
        banner: { kind: "revision_ready", revision: st.revision },
      });
    }
    return;
  }
  rt.store.dispatch({
    type: "set_banner",
    banner:
      reply.outcome === "updated"
        ? { kind: "revision_ready", revision: st.revision }
        : { kind: "submission_reply", summary: reply.summary },
  });
}

function handleUpdatedEvent(
  rt: SyncInternals,
  event: Extract<ServerEvent, { type: "updated" }>,
): void {
  notifyLiveOutlineUpdate(event.outline);
  if (!matchesActiveCollectionPage(event.pageId)) return;
  rt.store.patch({ revision: event.revision, hasPrevious: event.hasPrevious });
  if (event.revision <= rt.loadedRevision) return;
  clearTimerKey(rt, "reply");
  rt.store.patch({ undoDelete: null });
  rt.store.dispatch({ type: "patch_status", status: undefined });
  rt.store.dispatch({
    type: "set_banner",
    banner: { kind: "revision_ready", revision: event.revision },
  });
}

function handleSnapshotEvent(
  rt: SyncInternals,
  snapshot: Extract<ServerEvent, { type: "snapshot" }>["snapshot"],
): void {
  const wasHydrated = rt.store.getState().hydrated;
  for (const thread of snapshot.feedback.threads) {
    for (const msg of thread.messages) {
      if (msg.author === "agent") rt.seenReplyMsgIds.add(msg.id);
    }
  }
  applyIncomingFeedback(rt, snapshot.feedback, {
    clearToastOnNew: false,
    meta: {
      revision: snapshot.meta.revision,
      hasPrevious: snapshot.meta.hasPrevious,
      isProxy: snapshot.meta.format === "proxy",
    },
    bumpInbox: wasHydrated,
  });
}

function handleServerEvent(rt: SyncInternals, event: ServerEvent): void {
  switch (event.type) {
    case "snapshot":
      handleSnapshotEvent(rt, event.snapshot);
      return;
    case "feedback":
      applyIncomingFeedback(rt, event.feedback, { clearToastOnNew: true });
      return;
    case "status":
      rt.store.dispatch({
        type: "patch_status",
        status: event.status,
        runs: event.runs,
      });
      return;
    case "updated":
      handleUpdatedEvent(rt, event);
      return;
    case "thread_reply":
      handleThreadReplyEvent(rt, event.threadId, event.message);
      return;
    case "reply_feedback":
      handleReplyFeedbackEvent(rt, event.reply);
      return;
    case "delivery":
      rt.store.dispatch({
        type: "apply_delivery",
        target: {
          targetKind: event.targetKind,
          targetId: event.targetId,
          messageId: event.messageId,
        },
        receipt: event.receipt,
      });
      return;
    case "inbox_changed":
      rt.store.dispatch({ type: "bump_signal", target: "inbox" });
      return;
    case "hubs_changed":
      rt.store.dispatch({ type: "bump_signal", target: "hubs" });
      return;
  }
}

function scheduleCalmClock(rt: SyncInternals): void {
  const st = rt.store.getState();
  const now = Date.now();
  const delayMs = nextCalmClockDelayMs(st.feedback, now);
  const staleClock = now - st.calmNowMs > 500;
  clearTimerKey(rt, "calm");
  if (delayMs === null && !staleClock) return;
  setTimerKey(rt, "calm", {
    fn: () => rt.store.patch({ calmNowMs: Date.now() }),
    ms: staleClock ? 0 : Math.max(50, (delayMs ?? 0) + 50),
  });
}

function executeDeleteNote(rt: SyncInternals, noteId: string): Promise<void> {
  const existing = rt.inFlightDeletes.get(noteId);
  if (existing) return existing;
  const entry = rt.pendingDeletes.get(noteId);
  if (entry) {
    window.clearTimeout(entry.timerId);
    rt.pendingDeletes.delete(noteId);
    rt.store.patch({ undoDelete: latestPendingToast(rt.pendingDeletes) });
  }
  const task = rt.transport
    .send({ type: "delete_note", noteId })
    .then(() => {
      rt.store.dispatch({ type: "remove_pending_deletes", noteIds: [noteId] });
    })
    .catch((err: unknown) => {
      rt.store.dispatch({ type: "remove_pending_deletes", noteIds: [noteId] });
      if (err instanceof Error && err.message.includes("(404)")) return;
      throw err;
    })
    .finally(() => {
      rt.inFlightDeletes.delete(noteId);
    });
  rt.inFlightDeletes.set(noteId, task);
  return task;
}

async function flushPendingDeletes(rt: SyncInternals): Promise<void> {
  const tasks: Array<Promise<void>> = [...rt.inFlightDeletes.values()];
  for (const noteId of Array.from(rt.pendingDeletes.keys())) {
    tasks.push(executeDeleteNote(rt, noteId));
  }
  if (tasks.length === 0) return;
  rt.store.patch({ undoDelete: null });
  await Promise.all(tasks);
}

export function createOverlaySyncRuntime(opts: {
  readonly store: OverlayStore;
  readonly config: OverlayConfig;
  readonly transport: OverlayTransport;
  readonly onAnnotate: (selector: string, label: string) => void;
}) {
  const rt: SyncInternals = {
    store: opts.store,
    config: opts.config,
    transport: opts.transport,
    rawUnreadByThread: new Map(),
    seenReplyMsgIds: new Set(),
    ackedReadByThread: new Map(),
    pendingDeletes: new Map(),
    inFlightDeletes: new Map(),
    timers: new Map(),
    sendingInFlight: false,
    loadedRevision: opts.config.revision,
    onAnnotate: opts.onAnnotate,
  };

  const reportError = (message: string): void => {
    rt.store.patch({ actionError: message });
    setTimerKey(rt, "error", {
      fn: () => rt.store.patch({ actionError: null }),
      ms: ACTION_ERROR_MS,
    });
  };

  const markThreadSeen = (threadId: string): void => {
    if (isExplicitPreviewUrl()) return;
    const curBanner = rt.store.getState().banner;
    if (curBanner?.kind === "thread_reply" && curBanner.threadId === threadId) {
      clearTimerKey(rt, "reply");
      rt.store.dispatch({
        type: "set_banner",
        banner: null,
        onlyIfThreadId: threadId,
      });
    }
    recordThreadReplySeen(
      rt,
      threadId,
      rt.store.getState().rawFeedback.threads,
    );
    ackThreadRead(rt, threadId);
    rt.store.dispatch({ type: "mask_thread_unread", threadId });
  };

  const markSheetOpened = (): void => {
    if (rt.store.getState().banner?.kind === "submission_reply") {
      clearTimerKey(rt, "reply");
      rt.store.dispatch({
        type: "set_banner",
        banner: null,
        onlyIfKind: "submission_reply",
      });
    }
    const latestId = latestSubmissionReplyId(rt.store.getState().rawFeedback);
    if (latestId) {
      commitSeenReplies(rt, (p) =>
        p.submissionReplyId === latestId
          ? p
          : { ...p, submissionReplyId: latestId },
      );
    }
  };

  const setSummary = (value: string): void => {
    rt.store.patch({ summary: value });
    writeStorageString(
      "session",
      `pair-mcp:summary:${rt.config.artifactId}`,
      value || null,
    );
  };

  const deleteNote = (noteId: string, immediate?: boolean): void => {
    if (immediate) {
      rt.store.dispatch({ type: "add_pending_delete", noteId });
      void executeDeleteNote(rt, noteId).catch(() => undefined);
      return;
    }
    if (rt.pendingDeletes.has(noteId)) return;
    const st = rt.store.getState();
    const noteNumber =
      computeItemNumbers(
        st.feedback.notes,
        st.feedback.threads,
        st.feedback.artifactId,
      ).get(noteId) ?? 1;
    const updatedAt =
      st.rawFeedback.notes.find((n) => n.id === noteId)?.updatedAt ?? "";
    const timerId = window.setTimeout(() => {
      void executeDeleteNote(rt, noteId).catch(() =>
        reportError("Could not delete note. Check connection."),
      );
    }, UNDO_DELETE_DURATION_MS);
    rt.pendingDeletes.set(noteId, { timerId, noteNumber, updatedAt });
    rt.store.dispatch({
      type: "add_pending_delete",
      noteId,
      toast: { noteId, noteNumber },
    });
  };

  const cancelPendingDelete = (noteId: string): void => {
    const entry = rt.pendingDeletes.get(noteId);
    if (entry) {
      window.clearTimeout(entry.timerId);
      rt.pendingDeletes.delete(noteId);
    }
    rt.store.dispatch({
      type: "remove_pending_deletes",
      noteIds: [noteId],
      toast: latestPendingToast(rt.pendingDeletes),
    });
  };

  const patchThreadFlag = (args: {
    threadId: string;
    field: "resolved" | "includeInReview";
    value: boolean;
    manualInclude?: boolean;
  }): void => {
    rt.store.dispatch({ type: "patch_thread_flag", ...args });
    void rt.transport
      .send({
        type: "update_thread",
        threadId: args.threadId,
        [args.field]: args.value,
      })
      .catch(() => {
        rt.store.dispatch({
          type: "patch_thread_flag",
          ...args,
          value: !args.value,
        });
        reportError("Could not update thread. Check connection.");
      });
  };

  const sendReview = async (
    text: string,
    sendOptions?: { intent?: string; attachments?: Attachment[] },
  ): Promise<SendReviewOutcome> => {
    if (rt.sendingInFlight) return "busy";
    rt.sendingInFlight = true;
    clearTimerKey(rt, "reply");
    rt.store.dispatch({ type: "set_banner", banner: null });
    rt.store.patch({ sending: true });
    setTimerKey(rt, "sendingPill", {
      fn: () => {
        if (rt.sendingInFlight) rt.store.patch({ showSendingPill: true });
      },
      ms: SENDING_PILL_DELAY_MS,
    });
    try {
      await flushPendingDeletes(rt);
      const noteIds = rt.store
        .getState()
        .rawFeedback.notes.filter((n) => !n.submittedIn && !n.draft)
        .map((n) => n.id);
      await rt.transport.send({
        type: "create_submission",
        summary: text,
        noteIds,
        ...(sendOptions?.intent ? { intent: sendOptions.intent } : {}),
        ...(sendOptions?.attachments && sendOptions.attachments.length > 0
          ? { attachments: sendOptions.attachments }
          : {}),
      });
      setSummary("");
      rt.store.dispatch({
        type: "set_banner",
        banner: { kind: "feedback_sent" },
      });
      setTimerKey(rt, "sent", {
        fn: () =>
          rt.store.dispatch({
            type: "set_banner",
            banner: null,
            onlyIfKind: "feedback_sent",
          }),
        ms: SENT_TOAST_DURATION_MS,
      });
      return "sent";
    } catch (err: unknown) {
      if (isNothingToSubmitError(err)) {
        try {
          applyIncomingFeedback(rt, await rt.transport.fetchFeedback(), {
            clearToastOnNew: false,
          });
        } catch {
          // Next SSE snapshot will resync.
        }
        return "nothing_new";
      }
      throw err;
    } finally {
      rt.sendingInFlight = false;
      clearTimerKey(rt, "sendingPill");
      rt.store.patch({ sending: false, showSendingPill: false });
    }
  };

  const retryWake = async (
    req: WakeRetryRequest,
  ): Promise<DeliveryReceipt | undefined> => {
    try {
      const receipt = await rt.transport.retryWake(req);
      if (!req.artifactId || req.artifactId === rt.config.artifactId) {
        rt.store.dispatch({ type: "apply_delivery", target: req, receipt });
      }
      rt.store.dispatch({ type: "bump_signal", target: "inbox" });
      return receipt;
    } catch {
      reportError("Couldn't reach agent. Check connection.");
      return undefined;
    }
  };

  const start = (): (() => void) => {
    let disposed = false;
    let lastInputs = rt.store.getState().rawFeedback.inputs;
    let lastFeedback = rt.store.getState().feedback;
    let lastCalmNow = rt.store.getState().calmNowMs;

    installArtifactBridge({
      transport: rt.transport,
      getInputs: () => rt.store.getState().rawFeedback.inputs,
      registerInput: (key, meta) => {
        if (sameInputDescriptor(rt.store.getState().inputMeta.get(key), meta)) {
          return false;
        }
        rt.store.dispatch({ type: "set_input_meta", key, meta });
        return true;
      },
      getInputMeta: (key) => rt.store.getState().inputMeta.get(key),
      onAnnotate: (selector, label) => rt.onAnnotate(selector, label),
    });
    window.dispatchEvent(
      new CustomEvent("__pair_inputs__", { detail: lastInputs }),
    );

    const unsubStore = rt.store.subscribe(() => {
      const st = rt.store.getState();
      if (st.rawFeedback.inputs !== lastInputs) {
        lastInputs = st.rawFeedback.inputs;
        window.dispatchEvent(
          new CustomEvent("__pair_inputs__", { detail: lastInputs }),
        );
      }
      if (st.feedback !== lastFeedback || st.calmNowMs !== lastCalmNow) {
        lastFeedback = st.feedback;
        lastCalmNow = st.calmNowMs;
        scheduleCalmClock(rt);
      }
    });
    scheduleCalmClock(rt);

    const onVisibility = (): void => {
      const visible = isDocumentVisible();
      rt.store.patch({ docVisible: visible });
      const openId = rt.store.getState().effectiveOpenThreadId;
      if (!visible || !openId) return;
      const isUnread =
        rt.rawUnreadByThread.get(openId) === true ||
        rt.store
          .getState()
          .rawFeedback.threads.some((t) => t.id === openId && t.unread);
      if (isUnread) markThreadSeen(openId);
    };
    onVisibility();
    document.addEventListener("visibilitychange", onVisibility);

    const onBeforeUnload = (): void => {
      for (const [noteId, entry] of rt.pendingDeletes) {
        window.clearTimeout(entry.timerId);
        void window
          .fetch(`${rt.config.apiBase}/notes/${encodeURIComponent(noteId)}`, {
            method: "DELETE",
            keepalive: true,
          })
          .catch(() => undefined);
      }
      rt.pendingDeletes.clear();
    };
    window.addEventListener("beforeunload", onBeforeUnload);

    const unsubTheme = subscribeDocumentTheme((theme) =>
      rt.store.patch({ theme }),
    );

    const unsubTransport = rt.transport.subscribe(
      (event) => handleServerEvent(rt, event),
      {
        onConnectionChange: (connectionState) =>
          rt.store.patch({ connectionState }),
        onReconnect: () => {
          if (!disposed) {
            rt.store.dispatch({ type: "bump_signal", target: "inbox" });
          }
          void rt.transport
            .fetchFeedback()
            .then((raw) => {
              if (!disposed) {
                applyIncomingFeedback(rt, raw, { clearToastOnNew: false });
              }
            })
            .catch(() => undefined);
        },
      },
    );

    return (): void => {
      disposed = true;
      unsubStore();
      unsubTheme();
      unsubTransport();
      document.removeEventListener("visibilitychange", onVisibility);
      window.removeEventListener("beforeunload", onBeforeUnload);
      for (const entry of rt.pendingDeletes.values()) {
        window.clearTimeout(entry.timerId);
      }
      rt.pendingDeletes.clear();
      for (const timerId of rt.timers.values()) window.clearTimeout(timerId);
      rt.timers.clear();
    };
  };

  return {
    start,
    updateLiveContext: (next: {
      loadedRevision: number;
      onAnnotate: (selector: string, label: string) => void;
    }): void => {
      rt.loadedRevision = next.loadedRevision;
      rt.onAnnotate = next.onAnnotate;
    },
    setSummary,
    dismissStatus: (): void =>
      rt.store.dispatch({ type: "set_banner", banner: null }),
    dismissWake: (key: string): void =>
      rt.store.dispatch({ type: "dismiss_wake", key }),
    markThreadSeen,
    markSheetOpened,
    deleteNote,
    cancelPendingDelete,
    resolveThread: (threadId: string, resolved: boolean): void =>
      patchThreadFlag({ threadId, field: "resolved", value: resolved }),
    toggleReaction: (
      threadId: string,
      messageId: string,
      emoji: string,
    ): void => {
      void rt.transport
        .send({
          type: "update_thread",
          threadId,
          toggleReaction: { messageId, emoji },
        })
        .catch(() =>
          reportError("Could not update reaction. Check connection."),
        );
    },
    toggleThreadInclude: (
      threadId: string,
      includeInReview: boolean,
      manualInclude?: boolean,
    ): void =>
      patchThreadFlag({
        threadId,
        field: "includeInReview",
        value: includeInReview,
        manualInclude,
      }),
    reportError,
    sendReview,
    retryWake,
  };
}
