import { useSyncExternalStore } from "react";
import type {
  Attachment,
  DeliveryReceipt,
  FeedbackState,
  LiveRun,
  Note,
  Thread,
  ThreadMessage,
} from "@ryansaxe/pair-protocol/overlay-types";
import {
  isDeliveredReviewerFallback,
  resolveThreadActiveStatus,
} from "@ryansaxe/pair-protocol/format";
import { type OverlayTransport, HttpTransportError } from "../transport.ts";
import { isExplicitPreviewUrl } from "../route.ts";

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
  onMatch?: (opt: T, match: T) => void,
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
      onMatch?.(opt, match);
    }
  }
}

function aliasMatchedThreadMessages(opt: Thread, match: Thread): void {
  const used = new Set<string>();
  for (const optMsg of opt.messages) {
    if (
      !optMsg.id.startsWith(OPTIMISTIC_ID_PREFIX) ||
      resolvedItemIds.has(optMsg.id)
    ) {
      continue;
    }
    const found = match.messages.find(
      (msg) =>
        !used.has(msg.id) &&
        msg.author === optMsg.author &&
        msg.markdown === optMsg.markdown,
    );
    if (found) {
      used.add(found.id);
      aliasItemKey(optMsg.id, found.id);
    }
  }
}

export function reconcileOptimisticAliases(
  prev: FeedbackState,
  next: FeedbackState,
  pending: OptimisticFeedbackState,
): void {
  reconcileOptimisticList(
    { prev: prev.notes, next: next.notes, pending: pending.notes },
    (opt, item) =>
      item.text === opt.text && item.anchor.kind === opt.anchor.kind,
  );
  reconcileOptimisticList(
    { prev: prev.threads, next: next.threads, pending: pending.threads },
    (opt, item) =>
      item.anchor.kind === opt.anchor.kind &&
      item.messages[0]?.markdown === opt.messages[0]?.markdown,
    aliasMatchedThreadMessages,
  );
  const prevById = new Map(prev.threads.map((t) => [t.id, t]));
  for (const nextThread of next.threads) {
    reconcileOptimisticList(
      {
        prev: prevById.get(nextThread.id)?.messages ?? [],
        next: nextThread.messages,
        pending: pending.threadMessages.get(nextThread.id) ?? [],
      },
      (opt, m) => m.author === opt.author && m.markdown === opt.markdown,
    );
  }
}

interface OptimisticNotePatch {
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
): T[] {
  const ids = new Set(base.map((item) => item.id));
  return [
    ...base,
    ...pending.filter(
      (item) => !ids.has(item.id) && !ids.has(resolveAliasedId(item.id)),
    ),
  ];
}

export function applyOptimisticFeedback(
  base: FeedbackState,
  opt: OptimisticFeedbackState,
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
    return patch ? { ...note, draft: false, ...patch } : note;
  });
  const withReplies = base.threads.map((thread) => {
    const pending = opt.threadMessages.get(thread.id);
    if (!pending || pending.length === 0) return thread;
    const messages = appendUnresolved(thread.messages, pending);
    return messages.length > thread.messages.length
      ? { ...thread, messages }
      : thread;
  });
  const optThreads = opt.threads.map((thread) => {
    const pending = opt.threadMessages.get(thread.id);
    if (!pending || pending.length === 0) return thread;
    const messages = appendUnresolved(thread.messages, pending);
    return messages.length > thread.messages.length
      ? { ...thread, messages }
      : thread;
  });
  return {
    ...base,
    notes: appendUnresolved(patchedNotes, opt.notes),
    threads: appendUnresolved(withReplies, optThreads),
  };
}

function isThreadSubmittedWithoutNewActivity(
  thread: Thread,
  submissions: FeedbackState["submissions"],
): boolean {
  const last = submissions.findLast((s) => s.threadIds.includes(thread.id));
  return last !== undefined && last.createdAt >= thread.updatedAt;
}

export function applyOptimisticSentState(
  feedback: FeedbackState,
  snapshot: OptimisticSentSnapshot | null,
  manualIncludes: ReadonlySet<string>,
): FeedbackState {
  const pendingSend =
    snapshot &&
    feedback.lastEventId <= snapshot.lastEventId &&
    feedback.submissions.length <= snapshot.submissionCount
      ? snapshot
      : null;
  const threads = feedback.threads.map((thread) => {
    if (!thread.includeInReview || manualIncludes.has(thread.id)) return thread;
    const alreadySent =
      snapshot?.sentThreadUpdatedAt.get(thread.id) === thread.updatedAt ||
      isThreadSubmittedWithoutNewActivity(thread, feedback.submissions);
    return alreadySent ? { ...thread, includeInReview: false } : thread;
  });
  if (!pendingSend) return { ...feedback, threads };
  return {
    ...feedback,
    threads,
    notes: feedback.notes.map((n) =>
      pendingSend.sentNoteIds.has(n.id) && !n.submittedIn
        ? { ...n, submittedIn: "__optimistic__" }
        : n,
    ),
    submissions: [
      ...feedback.submissions,
      {
        id: "__optimistic__",
        eventId: String(pendingSend.lastEventId),
        summary: "",
        noteIds: Array.from(pendingSend.sentNoteIds),
        threadIds: Array.from(pendingSend.sentThreadUpdatedAt.keys()),
        inputs: { ...pendingSend.sentInputs },
        createdAt: new Date().toISOString(),
      },
    ],
  };
}

interface DeliveredMessage {
  readonly author: "reviewer" | "agent";
  readonly delivery?: DeliveryReceipt;
}

/** Statuses that stop being news once the agent has replied. */
const AGENT_REPLIED_SUPPRESSED_STATUSES = new Set([
  "Sent to agent",
  "Woke agent",
  "Waiting for agent…",
]);

export function isWakeDeliveryFailed(
  msg: DeliveredMessage | undefined,
): boolean {
  const state = msg?.author === "reviewer" ? msg.delivery?.state : undefined;
  return state === "wake_failed" || state === "wake_unavailable";
}

export function resolveVisibleStatusText(
  messages: readonly DeliveredMessage[],
  statusText?: string,
): string | undefined {
  const lastMsg = messages.at(-1);
  if (!statusText || isWakeDeliveryFailed(lastMsg)) return undefined;
  return lastMsg?.author === "agent" &&
    AGENT_REPLIED_SUPPRESSED_STATUSES.has(statusText)
    ? undefined
    : statusText;
}

export type ThreadDeliveryPhase = "waking" | "sent" | "working";

export interface ThreadDeliveryStage {
  readonly phase: ThreadDeliveryPhase;
  readonly label: string;
  readonly sinceMs: number | null;
  readonly steps?: LiveRun["steps"];
}

const DELIVERY_FALLBACK_STATUSES = new Set([
  "Sending…",
  "Sent to agent",
  "Woke agent",
  "Waiting for agent…",
]);

function parseIsoMs(iso: string | undefined): number | null {
  if (!iso) return null;
  const ms = Date.parse(iso);
  return Number.isFinite(ms) ? ms : null;
}

export function formatStageElapsed(seconds: number): string | null {
  if (!Number.isFinite(seconds) || seconds < 0) return null;
  if (seconds < 60) return `${seconds}s`;
  const mins = Math.floor(seconds / 60);
  const rem = seconds % 60;
  return rem === 0 ? `${mins}m` : `${mins}m ${rem}s`;
}

interface DeliveryStageMessage {
  readonly id?: string;
  readonly author: "reviewer" | "agent";
  readonly delivery?: DeliveryReceipt;
  readonly createdAt?: string;
}

interface DeliveryStageInput {
  readonly threadId: string;
  readonly messages: readonly DeliveryStageMessage[];
  readonly hasPendingReply?: boolean;
  readonly pendingCreatedAt?: string;
  readonly acknowledgedMessageId?: string;
  readonly statusText?: string;
  readonly runError?: string;
  readonly runs?: FeedbackState["runs"];
  readonly fallbackSteps?: LiveRun["steps"];
}

function resolveReviewerSinceMs(
  opts: DeliveryStageInput,
  lastMsg: DeliveryStageMessage | undefined,
): number | null {
  if (opts.hasPendingReply) return parseIsoMs(opts.pendingCreatedAt);
  if (lastMsg?.author === "reviewer") {
    return (
      parseIsoMs(lastMsg.createdAt) ?? parseIsoMs(lastMsg.delivery?.updatedAt)
    );
  }
  return null;
}

function isWakingDelivery(
  opts: DeliveryStageInput,
  lastMsg: DeliveryStageMessage | undefined,
): boolean {
  if (opts.hasPendingReply || opts.threadId.startsWith(OPTIMISTIC_ID_PREFIX)) {
    return true;
  }
  if (lastMsg?.id?.startsWith(OPTIMISTIC_ID_PREFIX)) return true;
  return lastMsg?.author === "reviewer" && lastMsg.delivery?.state === "waking";
}

function isSentDelivery(
  opts: DeliveryStageInput,
  lastMsg: DeliveryStageMessage | undefined,
  visibleStatus: string | undefined,
): boolean {
  if (lastMsg?.author !== "reviewer") return false;
  if (lastMsg.delivery?.state === "delivered") return true;
  if (lastMsg.id !== undefined && lastMsg.id === opts.acknowledgedMessageId) {
    return true;
  }
  return Boolean(
    visibleStatus && AGENT_REPLIED_SUPPRESSED_STATUSES.has(visibleStatus),
  );
}

function resolveRunningRunSteps(
  runs: FeedbackState["runs"],
  threadId: string,
  fallback?: LiveRun["steps"],
): LiveRun["steps"] | undefined {
  const run = findThreadRun(runs, threadId);
  if (run?.state === "running" && run.steps.length > 0) return run.steps;
  return fallback?.length ? fallback : undefined;
}

export function resolveThreadDeliveryStage(
  opts: DeliveryStageInput,
): ThreadDeliveryStage | null {
  if (opts.runError) return null;
  const lastMsg = opts.messages.at(-1);
  if (!opts.hasPendingReply && isWakeDeliveryFailed(lastMsg)) return null;
  const visibleStatus = resolveVisibleStatusText(
    opts.messages,
    opts.statusText,
  );
  const steps = resolveRunningRunSteps(
    opts.runs,
    opts.threadId,
    opts.fallbackSteps,
  );
  const sinceMs = resolveReviewerSinceMs(opts, lastMsg);
  if (visibleStatus && !DELIVERY_FALLBACK_STATUSES.has(visibleStatus)) {
    return { phase: "working", label: visibleStatus, sinceMs, steps };
  }
  if (isWakingDelivery(opts, lastMsg)) {
    return { phase: "waking", label: "Saved · Waking agent", sinceMs };
  }
  if (isSentDelivery(opts, lastMsg, visibleStatus)) {
    return { phase: "sent", label: "Sent to agent", sinceMs, steps };
  }
  return null;
}

const clockListeners = new Set<() => void>();
let clockNowMs = Date.now();
let clockTimer: ReturnType<typeof setInterval> | null = null;

function subscribeSecondClock(listener: () => void): () => void {
  clockListeners.add(listener);
  if (clockTimer === null) {
    clockNowMs = Date.now();
    clockTimer = setInterval(() => {
      clockNowMs = Date.now();
      for (const fn of clockListeners) fn();
    }, 1000);
  }
  return () => {
    clockListeners.delete(listener);
    if (clockListeners.size === 0 && clockTimer !== null) {
      clearInterval(clockTimer);
      clockTimer = null;
    }
  };
}

const noopClockSubscribe = (): (() => void) => () => undefined;

function readSecondClockNow(sinceMs: number | null): number {
  if (sinceMs === null) return 0;
  return clockListeners.size > 0 ? clockNowMs : Date.now();
}

export function useLiveElapsedSeconds(sinceMs: number | null): number {
  const now = useSyncExternalStore(
    sinceMs === null ? noopClockSubscribe : subscribeSecondClock,
    () => readSecondClockNow(sinceMs),
    () => 0,
  );
  if (sinceMs === null) return 0;
  return Math.max(0, Math.floor((now - sinceMs) / 1000));
}

type StatusSource = Pick<
  NonNullable<FeedbackState["status"]>,
  "targetId" | "text" | "state"
>;
interface StatusContext {
  readonly artifactId?: string;
  readonly runs?: FeedbackState["runs"];
}

function findThreadRun(
  runs: FeedbackState["runs"],
  threadId: string,
): NonNullable<FeedbackState["runs"]>[string] | undefined {
  if (!runs) return undefined;
  const direct = runs[`thread:${threadId}`];
  if (direct) return direct;
  const suffix = `:${threadId}`;
  return Object.values(runs).find(
    (run) => run.runId.startsWith("thread:") && run.runId.endsWith(suffix),
  );
}

function isErrorSupersededByMessage(
  thread: Thread,
  errorUpdatedAt: string | undefined,
): boolean {
  const lastMsg = thread.messages.at(-1);
  if (!lastMsg || !errorUpdatedAt) return false;
  const msgMs = Date.parse(lastMsg.createdAt);
  const errMs = Date.parse(errorUpdatedAt);
  return Number.isFinite(msgMs) && Number.isFinite(errMs) && msgMs > errMs;
}

function readErrorSource(
  threadId: string,
  status: FeedbackState["status"] | undefined,
  runs: FeedbackState["runs"],
): { readonly updatedAt: string; readonly text: string } | null {
  const run = findThreadRun(runs, threadId);
  if (run?.state === "error") {
    return {
      updatedAt: run.updatedAt,
      text: run.steps.at(-1)?.text.trim() ?? "",
    };
  }
  if (status?.targetId === threadId && status.state === "error") {
    return { updatedAt: status.updatedAt, text: status.text.trim() };
  }
  return null;
}

function resolveThreadError(
  thread: Thread,
  status: FeedbackState["status"] | undefined,
  context: StatusContext | undefined,
): string | undefined {
  if (thread.resolved || thread.id.startsWith(OPTIMISTIC_ID_PREFIX)) {
    return undefined;
  }
  const err = readErrorSource(thread.id, status, context?.runs);
  if (!err || isErrorSupersededByMessage(thread, err.updatedAt)) {
    return undefined;
  }
  return err.text || "Agent stopped with an error";
}

export function activeThreadError(
  target:
    | { readonly kind: "thread"; readonly thread: Thread }
    | { readonly kind: "new" | "note" }
    | null,
  status?: FeedbackState["status"],
  context?: StatusContext,
): string | undefined {
  return target?.kind === "thread"
    ? resolveThreadError(target.thread, status, context)
    : undefined;
}

export function activeThreadStatus(
  target:
    | { readonly kind: "thread"; readonly thread: Thread }
    | { readonly kind: "new" | "note" }
    | null,
  status?: StatusSource,
  context?: StatusContext,
): string | undefined {
  return target?.kind === "thread"
    ? resolveThreadStatus(target.thread, status, context)
    : undefined;
}

function hasActiveThreadError(
  thread: Thread,
  context: StatusContext | undefined,
): boolean {
  const run = findThreadRun(context?.runs, thread.id);
  return (
    run?.state === "error" && !isErrorSupersededByMessage(thread, run.updatedAt)
  );
}

function resolveThreadStatus(
  thread: Thread,
  status: StatusSource | undefined,
  context: StatusContext | undefined,
): string | undefined {
  if (thread.id.startsWith(OPTIMISTIC_ID_PREFIX)) return "Sending…";
  const lastMsg = thread.messages.at(-1);
  if (isWakeDeliveryFailed(lastMsg) || hasActiveThreadError(thread, context)) {
    return undefined;
  }
  const author = lastMsg?.author;
  const deliveryState = lastMsg?.delivery?.state;
  if (lastMsg?.id.startsWith(OPTIMISTIC_ID_PREFIX)) {
    return isDeliveredReviewerFallback(author, deliveryState)
      ? "Sent to agent"
      : undefined;
  }
  return resolveThreadActiveStatus({
    threadId: thread.id,
    lastAuthor: author,
    lastDeliveryState: deliveryState,
    status,
    ...context,
  });
}

const ackedByTransport = new WeakMap<OverlayTransport, Map<string, string>>();

export const shouldSendThreadReadAck = (options: {
  readonly threadId: string;
  readonly messageId: string;
  readonly isUnread: boolean;
  readonly ackedByThread: ReadonlyMap<string, string>;
}): boolean =>
  options.isUnread &&
  options.ackedByThread.get(options.threadId) !== options.messageId;

/** Tells the hub a thread was read up to its latest message; retries later. */
export function ackThreadRead(
  transport: OverlayTransport,
  read: {
    readonly threadId: string;
    readonly messageId: string;
    readonly isUnread: boolean;
  },
): void {
  const { threadId, messageId } = read;
  const ackedByThread =
    ackedByTransport.get(transport) ?? new Map<string, string>();
  ackedByTransport.set(transport, ackedByThread);
  if (
    isExplicitPreviewUrl() ||
    !shouldSendThreadReadAck({ ...read, ackedByThread })
  ) {
    return;
  }
  ackedByThread.set(threadId, messageId);
  void transport
    .send({ type: "update_thread", threadId, unread: false })
    .catch(() => {
      if (ackedByThread.get(threadId) === messageId) {
        ackedByThread.delete(threadId);
      }
    });
}

export const latestMessageKey = (
  thread:
    | {
        readonly messages: readonly { readonly id: string }[];
        readonly updatedAt?: string;
      }
    | undefined,
): string => thread?.messages.at(-1)?.id ?? thread?.updatedAt ?? "unread";

export const SAVE_ERROR_TEXT =
  "Could not save. Check connection and try again.";
export const STALE_SUBMISSION_ERROR_TEXT =
  "This round was already sent from another tab or device. Refresh to see the latest round.";

export function formatSubmissionError(err: unknown): string {
  if (err instanceof HttpTransportError && err.status === 409) {
    return err.serverError || STALE_SUBMISSION_ERROR_TEXT;
  }
  return err instanceof Error && err.message.includes("(409)")
    ? STALE_SUBMISSION_ERROR_TEXT
    : SAVE_ERROR_TEXT;
}
