/**
 * Overlay state synchronization hook: subscribes to OverlayTransport SSE
 * events (including delivery receipts and reconnect resync), tracks
 * ConnectionState, manages 3.5s delayed-delete undo (flushed before submit),
 * serialized per-pin PATCH queues with monotonic SSE reconciliation,
 * per-thread/submission unread tracking, background desktop/sound reply alerts,
 * installs window.__artifact, tracks document theme, and derives the dock
 * status pill via selectStatusPill.
 */
import { useCallback, useEffect, useRef, useState } from "react";
import {
  detectDocumentTheme,
  subscribeDocumentTheme,
  type PageTheme,
} from "@ryansaxe/pair-protocol/page-theme";
import type {
  Attachment,
  ConnectionState,
  DeliveryReceipt,
  FeedbackState,
  InputDescriptor,
  OverlayConfig,
  PinOffset,
  ServerEvent,
  Thread,
} from "@ryansaxe/pair-protocol/overlay-types";
import { reconcileOptimisticAliases, resolveAliasedId } from "../actions.ts";
import type { HostStatusMessage } from "../dockActions.ts";
import { computeItemNumbers } from "../itemNumbers.ts";
import { applyOptimisticFeedback } from "../state/optimistic.ts";
import {
  applyPendingPinMoves,
  buildPinPatchRequest,
  pruneDeletedPinMoves,
  reconcilePinPatchFeedback,
  type PendingPinMove,
} from "../state/pinMoves.ts";
import {
  deriveCalmLiveStatus,
  nextRunsMinuteBoundaryMs,
} from "../state/calmStatus.ts";
import {
  applyDeliveryEvent,
  buildIdleStatusPill,
  computeUnreadThreadIds,
  latestSubmissionReplyId,
  readSeenState,
  selectStatusPill,
  SENT_TOAST_DURATION_MS,
  threadLatestAgentReplyKey,
  UNDO_DELETE_DURATION_MS,
  writeSeenState,
  type SeenRepliesState,
  type StatusPillModel,
  type UndoDeleteToast,
} from "../state/status.ts";
import { notifyBackgroundAgentReply } from "../state/desktopNotifications.ts";
import {
  buildOfflineHandoffText,
  clearTimer,
  filterPendingNotes,
  flushPendingDeletesOnUnload,
  hasNewFeedbackContent,
  isDocumentVisible,
  isNothingToSubmitError,
  latestPendingToast,
  maskOpenThreadUnread,
  readStoredSummary,
  reconcilePendingDeletes,
  removeSetItems,
  resolveStatusBanner,
  resyncFeedback,
  sameInputDescriptor,
  shouldSendThreadReadAck,
  writeStoredSummary,
  type PendingDeleteEntry,
  type RawBanner,
} from "../state/syncHelpers.ts";
import {
  useOptimisticFeedback,
  type OptimisticFeedbackController,
} from "./useOptimisticFeedback.ts";
import {
  installArtifactBridge,
  type OverlayTransport,
  type WakeRetryRequest,
} from "../transport.ts";

const REPLY_BANNER_MS = 7000;
const ACTION_ERROR_MS = 5000;
const SENDING_PILL_DELAY_MS = 400;

export type SendReviewOutcome = "sent" | "nothing_new" | "busy";

export interface OverlaySyncState {
  feedback: FeedbackState;
  hydrated: boolean;
  connectionState: ConnectionState;
  sending: boolean;
  revision: number;
  loadedRevision: number;
  hasPrevious: boolean;
  isProxy: boolean;
  statusPill: StatusPillModel | null;
  idleStatus: StatusPillModel | null;
  undoDelete: UndoDeleteToast | null;
  unreadThreadIds: ReadonlySet<string>;
  hasUnreadSubmissionReply: boolean;
  hasUnread: boolean;
  inboxSignal: number;
  theme: PageTheme;
  inputMeta: ReadonlyMap<string, InputDescriptor>;
  summary: string;
  setSummary: (value: string) => void;
  dismissStatus: () => void;
  dismissWake: (key: string) => void;
  markThreadSeen: (threadId: string) => void;
  markSheetOpened: () => void;
  optimistic: OptimisticFeedbackController;
  deleteNote: (noteId: string, immediate?: boolean) => void;
  cancelPendingDelete: (noteId: string) => void;
  resolveThread: (threadId: string, resolved: boolean) => void;
  toggleReaction: (threadId: string, messageId: string, emoji: string) => void;
  toggleThreadInclude: (threadId: string, includeInReview: boolean) => void;
  movePin: (kind: "note" | "thread", id: string, pinOffset: PinOffset) => void;
  reportError: (message: string) => void;
  sendReview: (
    summary: string,
    options?: { intent?: string; attachments?: Attachment[] },
  ) => Promise<SendReviewOutcome>;
  retryWake: (req: WakeRetryRequest) => Promise<DeliveryReceipt | undefined>;
}

function isStaleFeedback(prev: FeedbackState, raw: FeedbackState): boolean {
  return (
    raw.artifactId === prev.artifactId && raw.lastEventId < prev.lastEventId
  );
}

function clearBannerIf(
  prev: RawBanner | null,
  match: boolean,
  timerRef: { current: number | null },
): RawBanner | null {
  if (!match) return prev;
  clearTimer(timerRef);
  return null;
}

function sendThreadReadAckIfNeeded(opts: {
  threadId: string;
  threads: readonly Thread[];
  rawUnread: ReadonlyMap<string, boolean>;
  ackedByThread: Map<string, string>;
  transport: OverlayTransport;
  explicitMessageId?: string;
}): void {
  const thread = opts.threads.find((t) => t.id === opts.threadId);
  const isUnread =
    opts.rawUnread.get(opts.threadId) === true || thread?.unread === true;
  const messageId =
    opts.explicitMessageId ??
    thread?.messages.at(-1)?.id ??
    thread?.updatedAt ??
    "unread";
  if (!shouldSendThreadReadAck({ ...opts, messageId, isUnread })) return;
  opts.ackedByThread.set(opts.threadId, messageId);
  void opts.transport
    .send({ type: "update_thread", threadId: opts.threadId, unread: false })
    .catch(() => {
      if (opts.ackedByThread.get(opts.threadId) === messageId) {
        opts.ackedByThread.delete(opts.threadId);
      }
    });
}

function seedSeenAgentReplyIds(
  seen: Set<string>,
  threads: readonly Thread[],
): void {
  for (const thread of threads) {
    for (const msg of thread.messages) {
      if (msg.author === "agent") seen.add(msg.id);
    }
  }
}

function computeCalmWakeupMs(
  feedback: FeedbackState,
  nowMs: number,
): number | null {
  const minuteDelay = nextRunsMinuteBoundaryMs(feedback, nowMs);
  if (minuteDelay !== null) return minuteDelay;
  const summary = deriveCalmLiveStatus(feedback, nowMs);
  return summary?.kind === "done" ? (summary.drainRemainingMs ?? null) : null;
}

function deriveBannerAndHandoff(opts: {
  config: OverlayConfig;
  feedback: FeedbackState;
  summary: string;
  banner: RawBanner | null;
  loadedRevision: number;
}): { handoffText: string | undefined; effectiveBanner: RawBanner | null } {
  const { config, feedback, summary, banner, loadedRevision } = opts;
  const handoffText =
    config.liveness === "offline" || config.liveness === "archived"
      ? buildOfflineHandoffText({
          title: config.title,
          handoffPrompt: config.handoffPrompt,
          feedback,
          summary,
        })
      : undefined;
  const effectiveBanner =
    banner?.kind === "revision_ready" && banner.revision <= loadedRevision
      ? null
      : banner;
  return { handoffText, effectiveBanner };
}

function useCalmStatusClock(feedback: FeedbackState): number {
  const [nowMs, setNowMs] = useState<number>(() => Date.now());
  useEffect(() => {
    const currentNow = Date.now();
    const delayMs = computeCalmWakeupMs(feedback, currentNow);
    const staleClock = currentNow - nowMs > 500;
    if (delayMs === null && !staleClock) return undefined;
    const waitMs = staleClock ? 0 : Math.max(50, (delayMs ?? 0) + 50);
    const timerId = window.setTimeout(() => setNowMs(Date.now()), waitMs);
    return (): void => window.clearTimeout(timerId);
  }, [feedback, nowMs]);
  return nowMs;
}

export function useOverlaySync(options: {
  config: OverlayConfig;
  transport: OverlayTransport;
  openThreadId: string | null;
  sheetOpen?: boolean;
  readOnlyNotes?: boolean;
  loadedRevision?: number;
  hostStatus?: HostStatusMessage | null;
  onAnnotate: (selector: string, label: string) => void;
}): OverlaySyncState {
  const {
    config,
    transport,
    openThreadId,
    sheetOpen = false,
    readOnlyNotes = config.readOnlyNotes === true,
    loadedRevision = config.revision,
    hostStatus = null,
    onAnnotate,
  } = options;
  const [feedback, setFeedback] = useState<FeedbackState>(() => ({
    artifactId: config.artifactId,
    lastEventId: 0,
    notes: [],
    threads: [],
    submissions: [],
    inputs: {},
  }));
  const [hydrated, setHydrated] = useState(false);
  const [connectionState, setConnectionState] =
    useState<ConnectionState>("connecting");
  const [sending, setSending] = useState(false);
  const [showSendingPill, setShowSendingPill] = useState(false);
  const [revision, setRevision] = useState(config.revision);
  const [hasPrevious, setHasPrevious] = useState(config.hasPrevious);
  const [isProxy, setIsProxy] = useState(false);
  const [banner, setBanner] = useState<RawBanner | null>(null);
  const [pendingDeleteIds, setPendingDeleteIds] = useState<ReadonlySet<string>>(
    () => new Set(),
  );
  const [pendingPinMoves, setPendingPinMoves] = useState<
    ReadonlyMap<string, PendingPinMove>
  >(() => new Map());
  const [undoDelete, setUndoDelete] = useState<UndoDeleteToast | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [dismissedStates, setDismissedStates] = useState<ReadonlySet<string>>(
    () => new Set(),
  );
  const [seenReplies, setSeenReplies] = useState<SeenRepliesState>(() =>
    readSeenState(config.artifactId),
  );
  const [inboxSeq, setInboxSeq] = useState(0);
  const [docVisible, setDocVisible] = useState<boolean>(isDocumentVisible);
  const [theme, setTheme] = useState<PageTheme>(detectDocumentTheme);
  const [summary, setSummaryState] = useState(() =>
    readStoredSummary(config.artifactId),
  );
  const [inputMeta, setInputMeta] = useState<
    ReadonlyMap<string, InputDescriptor>
  >(() => new Map());
  const optimistic = useOptimisticFeedback(setFeedback);
  const { getState: getOptimisticState } = optimistic;

  const feedbackRef = useRef<FeedbackState>(feedback);
  const hydratedRef = useRef<boolean>(false);
  const inputsRef = useRef<Record<string, unknown>>({});
  const inputMetaRef = useRef<Map<string, InputDescriptor>>(new Map());
  const revisionRef = useRef<number>(config.revision);
  const loadedRevisionRef = useRef<number>(loadedRevision);
  const openThreadRef = useRef<string | null>(openThreadId);
  const sheetOpenRef = useRef<boolean>(sheetOpen);
  const sendingRef = useRef<boolean>(false);
  const sendingPillTimerRef = useRef<number | null>(null);
  const replyTimerRef = useRef<number | null>(null);
  const sentTimerRef = useRef<number | null>(null);
  const errorTimerRef = useRef<number | null>(null);
  const rawUnreadByThreadRef = useRef<Map<string, boolean>>(new Map());
  const seenReplyMsgIdsRef = useRef<Set<string>>(new Set());
  const ackedReadByThreadRef = useRef<Map<string, string>>(new Map());
  const pendingDeletesRef = useRef<Map<string, PendingDeleteEntry>>(new Map());
  const inFlightDeletesRef = useRef<Map<string, Promise<void>>>(new Map());
  const pinMoveSeqRef = useRef(0);
  const pendingPinMovesRef = useRef<Map<string, PendingPinMove>>(new Map());
  const inFlightPinPatchesRef = useRef<Set<string>>(new Set());
  const queuedPinPatchesRef = useRef<Map<string, PendingPinMove>>(new Map());

  const reportError = useCallback((message: string): void => {
    setActionError(message);
    clearTimer(errorTimerRef);
    errorTimerRef.current = window.setTimeout(() => {
      errorTimerRef.current = null;
      setActionError(null);
    }, ACTION_ERROR_MS);
  }, []);

  const commitSeenReplies = useCallback(
    (updater: (prev: SeenRepliesState) => SeenRepliesState): void => {
      setSeenReplies((prev) => {
        const next = updater(prev);
        if (next !== prev) writeSeenState(config.artifactId, next);
        return next;
      });
    },
    [config.artifactId],
  );

  const markSubmissionReplySeen = useCallback(
    (replyId: string): void =>
      commitSeenReplies((prev) =>
        prev.submissionReplyId === replyId
          ? prev
          : { ...prev, submissionReplyId: replyId },
      ),
    [commitSeenReplies],
  );

  const recordThreadReplySeen = useCallback(
    (threadId: string, threads: readonly Thread[]): void => {
      const thread = threads.find((t) => t.id === threadId);
      const replyKey = thread ? threadLatestAgentReplyKey(thread) : null;
      if (!replyKey) return;
      commitSeenReplies((prev) =>
        prev.threads[threadId] === replyKey
          ? prev
          : { ...prev, threads: { ...prev.threads, [threadId]: replyKey } },
      );
    },
    [commitSeenReplies],
  );

  const ackThreadRead = useCallback(
    (
      threadId: string,
      threads: readonly Thread[],
      explicitMessageId?: string,
    ): void =>
      sendThreadReadAckIfNeeded({
        threadId,
        threads,
        rawUnread: rawUnreadByThreadRef.current,
        ackedByThread: ackedReadByThreadRef.current,
        transport,
        explicitMessageId,
      }),
    [transport],
  );

  const markThreadSeen = useCallback(
    (threadId: string): void => {
      setBanner((prev) =>
        clearBannerIf(
          prev,
          prev?.kind === "thread_reply" && prev.threadId === threadId,
          replyTimerRef,
        ),
      );
      const threads = feedbackRef.current.threads;
      recordThreadReplySeen(threadId, threads);
      ackThreadRead(threadId, threads);
      setFeedback((prev) =>
        prev.threads.some((t) => t.id === threadId && t.unread)
          ? maskOpenThreadUnread(prev, threadId)
          : prev,
      );
    },
    [recordThreadReplySeen, ackThreadRead],
  );

  const markSheetOpened = useCallback((): void => {
    setBanner((prev) =>
      clearBannerIf(prev, prev?.kind === "submission_reply", replyTimerRef),
    );
    const latestId = latestSubmissionReplyId(feedbackRef.current);
    if (latestId) markSubmissionReplySeen(latestId);
  }, [markSubmissionReplySeen]);

  useEffect(() => {
    feedbackRef.current = feedback;
    openThreadRef.current = openThreadId;
    sheetOpenRef.current = sheetOpen;
    revisionRef.current = revision;
    loadedRevisionRef.current = loadedRevision;
  }, [feedback, openThreadId, sheetOpen, revision, loadedRevision]);

  useEffect(() => {
    const syncVisibility = (): void => {
      const visible = isDocumentVisible();
      setDocVisible(visible);
      if (!visible || !openThreadId) return;
      const isUnread =
        rawUnreadByThreadRef.current.get(openThreadId) === true ||
        feedbackRef.current.threads.some(
          (t) => t.id === openThreadId && t.unread,
        );
      if (isUnread) markThreadSeen(openThreadId);
    };
    syncVisibility();
    document.addEventListener("visibilitychange", syncVisibility);
    return (): void =>
      document.removeEventListener("visibilitychange", syncVisibility);
  }, [openThreadId, markThreadSeen]);

  useEffect(() => {
    inputsRef.current = feedback.inputs;
    window.dispatchEvent(
      new CustomEvent("__pair_inputs__", { detail: feedback.inputs }),
    );
  }, [feedback.inputs]);

  useEffect(() => {
    const pending = pendingDeletesRef.current;
    const onBeforeUnload = (): void =>
      flushPendingDeletesOnUnload(pending, config.apiBase);
    window.addEventListener("beforeunload", onBeforeUnload);
    return (): void => {
      window.removeEventListener("beforeunload", onBeforeUnload);
      for (const entry of pending.values()) window.clearTimeout(entry.timerId);
      pending.clear();
      clearTimer(errorTimerRef);
      clearTimer(sendingPillTimerRef);
      clearTimer(sentTimerRef);
    };
  }, [config.apiBase]);

  const applyIncomingFeedback = useCallback(
    (rawFeedback: FeedbackState, clearToastOnNew: boolean): void => {
      const prev = feedbackRef.current;
      if (isStaleFeedback(prev, rawFeedback)) return;
      rawUnreadByThreadRef.current = new Map(
        rawFeedback.threads.map((t) => [t.id, t.unread]),
      );
      const visibleOpenId = isDocumentVisible() ? openThreadRef.current : null;
      const sanitized = maskOpenThreadUnread(rawFeedback, visibleOpenId);
      reconcileOptimisticAliases(prev, sanitized, getOptimisticState());
      feedbackRef.current = sanitized;
      hydratedRef.current = true;
      setFeedback(sanitized);
      setHydrated(true);
      if (visibleOpenId) {
        recordThreadReplySeen(visibleOpenId, sanitized.threads);
        ackThreadRead(visibleOpenId, rawFeedback.threads);
      }
      setBanner((prevBanner) =>
        clearBannerIf(
          prevBanner,
          prevBanner?.kind === "thread_reply" &&
            !sanitized.threads.find((t) => t.id === prevBanner.threadId)
              ?.unread,
          replyTimerRef,
        ),
      );
      const latestId = sheetOpenRef.current
        ? latestSubmissionReplyId(sanitized)
        : null;
      if (latestId) markSubmissionReplySeen(latestId);
      const cancelled = reconcilePendingDeletes(
        pendingDeletesRef.current,
        sanitized,
      );
      if (cancelled.length > 0) {
        setPendingDeleteIds((ids) => removeSetItems(ids, cancelled));
        setUndoDelete(latestPendingToast(pendingDeletesRef.current));
      }
      if (
        pruneDeletedPinMoves(
          pendingPinMovesRef.current,
          queuedPinPatchesRef.current,
          sanitized,
        )
      ) {
        setPendingPinMoves(new Map(pendingPinMovesRef.current));
      }
      if (clearToastOnNew && hasNewFeedbackContent(prev, sanitized)) {
        setUndoDelete(null);
      }
    },
    [
      recordThreadReplySeen,
      ackThreadRead,
      markSubmissionReplySeen,
      getOptimisticState,
    ],
  );

  useEffect(() => {
    const registerInput = (key: string, meta: InputDescriptor): boolean => {
      if (sameInputDescriptor(inputMetaRef.current.get(key), meta)) {
        return false;
      }
      inputMetaRef.current.set(key, meta);
      setInputMeta(new Map(inputMetaRef.current));
      return true;
    };

    installArtifactBridge({
      transport,
      getInputs: () => inputsRef.current,
      registerInput,
      getInputMeta: (key) => inputMetaRef.current.get(key),
      onAnnotate,
    });
    window.dispatchEvent(
      new CustomEvent("__pair_inputs__", { detail: inputsRef.current }),
    );

    const handleThreadReply = (
      threadId: string,
      message: Extract<ServerEvent, { type: "thread_reply" }>["message"],
    ): void => {
      if (seenReplyMsgIdsRef.current.has(message.id)) return;
      seenReplyMsgIdsRef.current.add(message.id);
      setUndoDelete(null);
      const replyPreview = message.markdown.trim() || "Agent replied in thread";
      notifyBackgroundAgentReply({
        title: config.title || "pair",
        body: replyPreview.slice(0, 140),
        tag: `pair-thread-${threadId}`,
      });
      if (openThreadRef.current === threadId && isDocumentVisible()) {
        ackThreadRead(threadId, feedbackRef.current.threads, message.id);
        return;
      }
      setBanner({ kind: "thread_reply", threadId });
      clearTimer(replyTimerRef);
      replyTimerRef.current = window.setTimeout(() => {
        replyTimerRef.current = null;
        setBanner((prev) => (prev?.kind === "thread_reply" ? null : prev));
      }, REPLY_BANNER_MS);
    };

    const handleReplyFeedback = (
      reply: Extract<ServerEvent, { type: "reply_feedback" }>["reply"],
    ): void => {
      clearTimer(replyTimerRef);
      clearTimer(sentTimerRef);
      setUndoDelete(null);
      setFeedback((prev) => ({ ...prev, status: undefined }));
      notifyBackgroundAgentReply({
        title: config.title || "pair",
        body: reply.summary.trim() || "Agent replied to your feedback",
        tag: `pair-reply-${reply.id}`,
      });
      if (sheetOpenRef.current) {
        markSubmissionReplySeen(reply.id);
        if (reply.outcome === "updated") {
          setBanner({ kind: "revision_ready", revision: revisionRef.current });
        }
        return;
      }
      setBanner(
        reply.outcome === "updated"
          ? { kind: "revision_ready", revision: revisionRef.current }
          : { kind: "submission_reply", summary: reply.summary },
      );
    };

    const handleSnapshot = (
      snapshot: Extract<ServerEvent, { type: "snapshot" }>["snapshot"],
    ): void => {
      const wasHydrated = hydratedRef.current;
      seedSeenAgentReplyIds(
        seenReplyMsgIdsRef.current,
        snapshot.feedback.threads,
      );
      applyIncomingFeedback(snapshot.feedback, false);
      setRevision(snapshot.meta.revision);
      setHasPrevious(snapshot.meta.hasPrevious);
      setIsProxy(snapshot.meta.format === "proxy");
      if (wasHydrated) setInboxSeq((n) => n + 1);
    };

    const handleUpdated = (
      event: Extract<ServerEvent, { type: "updated" }>,
    ): void => {
      setRevision(event.revision);
      setHasPrevious(event.hasPrevious);
      if (event.revision > loadedRevisionRef.current) {
        clearTimer(replyTimerRef);
        setUndoDelete(null);
        setFeedback((prev) => ({ ...prev, status: undefined }));
        setBanner({ kind: "revision_ready", revision: event.revision });
      }
    };

    const handleEvent = (event: ServerEvent): void => {
      switch (event.type) {
        case "snapshot":
          return handleSnapshot(event.snapshot);
        case "feedback":
          return applyIncomingFeedback(event.feedback, true);
        case "status":
          return setFeedback((prev) => ({
            ...prev,
            status: event.status,
            ...(event.runs === undefined ? {} : { runs: event.runs }),
          }));
        case "updated":
          return handleUpdated(event);
        case "thread_reply":
          return handleThreadReply(event.threadId, event.message);
        case "reply_feedback":
          return handleReplyFeedback(event.reply);
        case "delivery": {
          const { targetKind, targetId, messageId, receipt } = event;
          return setFeedback((prev) =>
            applyDeliveryEvent(
              prev,
              { targetKind, targetId, messageId },
              receipt,
            ),
          );
        }
        case "inbox_changed":
          return setInboxSeq((n) => n + 1);
      }
    };

    let disposed = false;
    const unsubscribe = transport.subscribe(handleEvent, {
      onConnectionChange: setConnectionState,
      onReconnect: () => {
        if (!disposed) setInboxSeq((n) => n + 1);
        void resyncFeedback(transport, { current: null }, (raw) => {
          if (!disposed) applyIncomingFeedback(raw, false);
        });
      },
    });
    return (): void => {
      disposed = true;
      unsubscribe();
      clearTimer(replyTimerRef);
    };
  }, [
    transport,
    config.title,
    onAnnotate,
    applyIncomingFeedback,
    markSubmissionReplySeen,
    ackThreadRead,
  ]);

  useEffect(() => subscribeDocumentTheme(setTheme), []);

  const visibleFeedback = applyOptimisticFeedback(
    applyPendingPinMoves(
      filterPendingNotes(feedback, pendingDeleteIds),
      pendingPinMoves,
    ),
    optimistic.state,
    resolveAliasedId,
  );

  const visibleOpenThreadId = docVisible ? openThreadId : null;
  const unreadThreadIds = computeUnreadThreadIds(
    visibleFeedback,
    seenReplies.threads,
    visibleOpenThreadId,
  );
  const latestReplyId = latestSubmissionReplyId(visibleFeedback);
  const hasUnreadSubmissionReply =
    !sheetOpen &&
    latestReplyId !== null &&
    seenReplies.submissionReplyId !== latestReplyId;
  const hasUnread = unreadThreadIds.size > 0 || hasUnreadSubmissionReply;

  const setSummary = (value: string): void => {
    setSummaryState(value);
    writeStoredSummary(config.artifactId, value);
  };

  const removePendingDeleteId = (noteId: string): void =>
    setPendingDeleteIds((prev) => removeSetItems(prev, [noteId]));

  const executeDeleteNote = (noteId: string): Promise<void> => {
    const existing = inFlightDeletesRef.current.get(noteId);
    if (existing) return existing;
    const entry = pendingDeletesRef.current.get(noteId);
    if (entry) {
      window.clearTimeout(entry.timerId);
      pendingDeletesRef.current.delete(noteId);
      setUndoDelete(latestPendingToast(pendingDeletesRef.current));
    }
    const task = transport
      .send({ type: "delete_note", noteId })
      .then(() => removePendingDeleteId(noteId))
      .catch((err: unknown) => {
        removePendingDeleteId(noteId);
        if (err instanceof Error && err.message.includes("(404)")) return;
        throw err;
      })
      .finally(() => {
        inFlightDeletesRef.current.delete(noteId);
      });
    inFlightDeletesRef.current.set(noteId, task);
    return task;
  };

  const flushPendingDeletes = async (): Promise<void> => {
    const tasks: Array<Promise<void>> = [
      ...inFlightDeletesRef.current.values(),
    ];
    for (const noteId of Array.from(pendingDeletesRef.current.keys())) {
      tasks.push(executeDeleteNote(noteId));
    }
    if (tasks.length === 0) return;
    setUndoDelete(null);
    await Promise.all(tasks);
  };

  const deleteNote = (noteId: string, immediate?: boolean): void => {
    if (immediate) {
      setPendingDeleteIds((prev) => new Set(prev).add(noteId));
      void executeDeleteNote(noteId).catch(() => undefined);
      return;
    }
    if (pendingDeletesRef.current.has(noteId)) return;
    const numbers = computeItemNumbers(
      visibleFeedback.notes,
      visibleFeedback.threads,
      visibleFeedback.artifactId,
    );
    const noteNumber = numbers.get(noteId) ?? 1;
    const updatedAt =
      feedbackRef.current.notes.find((n) => n.id === noteId)?.updatedAt ?? "";
    const timerId = window.setTimeout(() => {
      void executeDeleteNote(noteId).catch(() => {
        reportError("Could not delete note. Check connection.");
      });
    }, UNDO_DELETE_DURATION_MS);
    pendingDeletesRef.current.set(noteId, { timerId, noteNumber, updatedAt });
    setPendingDeleteIds((prev) => new Set(prev).add(noteId));
    setUndoDelete({ noteId, noteNumber });
  };

  const cancelPendingDelete = (noteId: string): void => {
    const entry = pendingDeletesRef.current.get(noteId);
    if (entry) {
      window.clearTimeout(entry.timerId);
      pendingDeletesRef.current.delete(noteId);
    }
    removePendingDeleteId(noteId);
    setUndoDelete(latestPendingToast(pendingDeletesRef.current));
  };

  const sendReview = async (
    text: string,
    sendOptions?: { intent?: string; attachments?: Attachment[] },
  ): Promise<SendReviewOutcome> => {
    if (sendingRef.current) return "busy";
    sendingRef.current = true;
    clearTimer(replyTimerRef);
    setBanner(null);
    setSending(true);
    clearTimer(sendingPillTimerRef);
    sendingPillTimerRef.current = window.setTimeout(() => {
      sendingPillTimerRef.current = null;
      if (sendingRef.current) setShowSendingPill(true);
    }, SENDING_PILL_DELAY_MS);
    try {
      await flushPendingDeletes();
      const noteIds = feedbackRef.current.notes
        .filter((n) => !n.submittedIn && !n.draft)
        .map((n) => n.id);
      await transport.send({
        type: "create_submission",
        summary: text,
        noteIds,
        ...(sendOptions?.intent ? { intent: sendOptions.intent } : {}),
        ...(sendOptions?.attachments && sendOptions.attachments.length > 0
          ? { attachments: sendOptions.attachments }
          : {}),
      });
      setSummary("");
      setBanner({ kind: "feedback_sent" });
      clearTimer(sentTimerRef);
      sentTimerRef.current = window.setTimeout(() => {
        sentTimerRef.current = null;
        setBanner((prev) => (prev?.kind === "feedback_sent" ? null : prev));
      }, SENT_TOAST_DURATION_MS);
      return "sent";
    } catch (err: unknown) {
      if (isNothingToSubmitError(err)) {
        await resyncFeedback(transport, { current: null }, (raw) => {
          applyIncomingFeedback(raw, false);
        });
        return "nothing_new";
      }
      throw err;
    } finally {
      sendingRef.current = false;
      clearTimer(sendingPillTimerRef);
      setShowSendingPill(false);
      setSending(false);
    }
  };

  const retryWake = async (
    req: WakeRetryRequest,
  ): Promise<DeliveryReceipt | undefined> => {
    try {
      const receipt = await transport.retryWake(req);
      setFeedback((prev) => applyDeliveryEvent(prev, req, receipt));
      return receipt;
    } catch {
      reportError("Couldn't reach agent. Check connection.");
      return undefined;
    }
  };

  const stepPinPatchQueue = (key: string): void => {
    const move = queuedPinPatchesRef.current.get(key);
    if (!move) {
      inFlightPinPatchesRef.current.delete(key);
      return;
    }
    queuedPinPatchesRef.current.delete(key);
    const { action, base } = buildPinPatchRequest(feedbackRef.current, move);
    const finishIfLatest = (ok: boolean): void => {
      if (queuedPinPatchesRef.current.has(key)) {
        stepPinPatchQueue(key);
        return;
      }
      inFlightPinPatchesRef.current.delete(key);
      if (pendingPinMovesRef.current.get(key)?.seq !== move.seq) return;
      if (ok) {
        setFeedback((prev) => {
          const next = reconcilePinPatchFeedback(prev, move, base);
          feedbackRef.current = next;
          return next;
        });
      }
      pendingPinMovesRef.current.delete(key);
      setPendingPinMoves(new Map(pendingPinMovesRef.current));
      if (!ok) reportError("Could not move pin. Check connection.");
    };
    void transport.send(action).then(
      () => finishIfLatest(true),
      () => finishIfLatest(false),
    );
  };

  const { handoffText, effectiveBanner } = deriveBannerAndHandoff({
    config,
    feedback: visibleFeedback,
    summary,
    banner,
    loadedRevision,
  });
  const calmNowMs = useCalmStatusClock(visibleFeedback);

  const statusPill = selectStatusPill({
    connectionState,
    sending: showSendingPill,
    feedback: visibleFeedback,
    revision,
    loadedRevision,
    openThreadId: visibleOpenThreadId,
    seenThreadReplyKeys: seenReplies.threads,
    errorMessage: actionError,
    banner: resolveStatusBanner(effectiveBanner, visibleFeedback),
    undoDelete,
    dismissedStates,
    liveness: config.liveness,
    readOnlyNotes,
    handoffText,
    hostStatus,
    nowMs: calmNowMs,
  });
  const idleStatus = buildIdleStatusPill(
    visibleFeedback,
    config.liveness,
    calmNowMs,
  );

  const patchThreadFlag = (
    threadId: string,
    field: "resolved" | "includeInReview",
    value: boolean,
  ): void => {
    const apply = (next: boolean): void =>
      setFeedback((prev) => ({
        ...prev,
        threads: prev.threads.map((t) =>
          t.id === threadId ? { ...t, [field]: next } : t,
        ),
      }));
    apply(value);
    void transport
      .send({ type: "update_thread", threadId, [field]: value })
      .catch(() => {
        apply(!value);
        reportError("Could not update thread. Check connection.");
      });
  };

  return {
    feedback: visibleFeedback,
    hydrated,
    connectionState,
    sending,
    revision,
    loadedRevision,
    hasPrevious,
    isProxy,
    statusPill,
    idleStatus,
    undoDelete,
    unreadThreadIds,
    hasUnreadSubmissionReply,
    hasUnread,
    inboxSignal: visibleFeedback.lastEventId + inboxSeq,
    theme,
    inputMeta,
    summary,
    setSummary,
    dismissStatus: (): void => setBanner(null),
    dismissWake: (key: string): void =>
      setDismissedStates((prev) =>
        prev.has(key) ? prev : new Set(prev).add(key),
      ),
    markThreadSeen,
    markSheetOpened,
    optimistic,
    deleteNote,
    cancelPendingDelete,
    resolveThread: (threadId: string, resolved: boolean): void =>
      patchThreadFlag(threadId, "resolved", resolved),
    toggleReaction: (threadId, messageId, emoji): void => {
      void transport
        .send({
          type: "update_thread",
          threadId,
          toggleReaction: { messageId, emoji },
        })
        .catch(() =>
          reportError("Could not update reaction. Check connection."),
        );
    },
    toggleThreadInclude: (threadId: string, includeInReview: boolean): void =>
      patchThreadFlag(threadId, "includeInReview", includeInReview),
    movePin: (kind, id, pinOffset): void => {
      const key = `${kind}:${id}`;
      pinMoveSeqRef.current += 1;
      const move: PendingPinMove = {
        kind,
        id,
        pinOffset,
        seq: pinMoveSeqRef.current,
      };
      pendingPinMovesRef.current.set(key, move);
      setPendingPinMoves(new Map(pendingPinMovesRef.current));
      queuedPinPatchesRef.current.set(key, move);
      if (!inFlightPinPatchesRef.current.has(key)) {
        inFlightPinPatchesRef.current.add(key);
        stepPinPatchQueue(key);
      }
    },
    reportError,
    sendReview,
    retryWake,
  };
}
