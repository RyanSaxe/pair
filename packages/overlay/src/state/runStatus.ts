/**
 * Single-owner Ping, Wake-Retry, stalled-run eligibility, and canonical thread
 * delivery-stage / active-status / error selectors shared across Popover,
 * Workbench, and Top-Edge Console. Every staleness and retry decision derives
 * exclusively from `LiveClockSnapshot`.
 */
import { useState } from "react";
import {
  isDeliveredReviewerFallback,
  resolveThreadActiveStatus,
} from "@ryansaxe/pair-protocol/format";
import type {
  DeliveryReceipt,
  FeedbackState,
  LiveRun,
  Thread,
} from "@ryansaxe/pair-protocol/overlay-types";
import { useSingleTimer } from "../hooks/useDomPrimitives.ts";
import { HttpTransportError } from "../transport.ts";
import { computeElapsedSeconds, type LiveClockSnapshot } from "./liveClock.ts";

/** Empirical pickup threshold: normal mid-turn waits are 40-55s; offer Ping at 60s. */
const SENT_PING_THRESHOLD_SEC = 60;
export const DEFAULT_STALE_WAIT_MINUTES = 5;
export const PING_CONFIRM_MS = 2500;
export const PING_ERROR_MS = 4500;
export const OPTIMISTIC_ID_PREFIX = "opt-";
export const isOptimisticId = (id: string): boolean =>
  id.startsWith(OPTIMISTIC_ID_PREFIX);

type RunActionKind = "ping" | "retry";
export type RunActionPhase = "idle" | "sending" | "done" | "error";

export interface RunActionController {
  readonly kind: RunActionKind;
  readonly phase: RunActionPhase;
  readonly busy: boolean;
  readonly done: boolean;
  readonly failed: boolean;
  readonly errorMessage: string | null;
  readonly trigger: (event?: { stopPropagation?: () => void }) => void;
}

export function resolveStaleRunMinutes(
  configuredMinutes: number,
  clock: LiveClockSnapshot,
): number {
  return clock.staleAllowed ? configuredMinutes : 0;
}

export function canOfferSentPing(opts: {
  readonly clock: LiveClockSnapshot;
  readonly sinceMs: number | null;
  readonly settled?: boolean;
}): boolean {
  if (!opts.clock.staleAllowed || opts.settled === false) return false;
  if (opts.sinceMs === null) return false;
  return (
    computeElapsedSeconds(opts.sinceMs, opts.clock.nowMs) >=
    SENT_PING_THRESHOLD_SEC
  );
}

export function isQuietRunStale(opts: {
  readonly lastActivityMs: number;
  readonly staleRunMinutes: number;
  readonly clock: LiveClockSnapshot;
}): boolean {
  if (
    !opts.clock.staleAllowed ||
    opts.staleRunMinutes <= 0 ||
    opts.lastActivityMs <= 0
  ) {
    return false;
  }
  return (
    opts.clock.nowMs - opts.lastActivityMs >= opts.staleRunMinutes * 60_000
  );
}

/** Suppresses pre-sleep wake-retry banners while a post-wake resync is in flight. */
export const canShowWakeRetry = (clock: LiveClockSnapshot): boolean =>
  clock.phase === "settled";

function resolveRunActionErrorMessage(
  kind: RunActionKind,
  err: unknown,
): string {
  if (kind === "retry") return "Couldn't reach agent.";
  if (err instanceof HttpTransportError && err.serverError) {
    return `Could not ping agent: ${err.serverError}`;
  }
  if (err instanceof Error) {
    const trimmed = err.message.trim();
    if (trimmed.length > 0 && !trimmed.startsWith("Ping run failed (")) {
      return trimmed;
    }
  }
  return "Could not ping agent.";
}

export function useRunAction(options: {
  readonly kind: RunActionKind;
  readonly run?: () => Promise<unknown> | void;
  readonly holdDone?: boolean;
  readonly resetAfterDoneMs?: number;
  readonly resetAfterErrorMs?: number;
}): RunActionController {
  const [phase, setPhase] = useState<RunActionPhase>("idle");
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const timer = useSingleTimer();

  const trigger = (event?: { stopPropagation?: () => void }): void => {
    event?.stopPropagation?.();
    if (!options.run || phase === "sending") return;
    if (options.holdDone && phase === "done") return;
    timer.clear();
    setPhase("sending");
    setErrorMessage(null);
    void Promise.resolve(options.run()).then(
      () => {
        if (options.holdDone || options.resetAfterDoneMs !== undefined) {
          setPhase("done");
          if (options.resetAfterDoneMs !== undefined) {
            timer.start(() => setPhase("idle"), options.resetAfterDoneMs);
          }
        } else {
          setPhase("idle");
        }
      },
      (err: unknown) => {
        if (options.resetAfterErrorMs === undefined) {
          setPhase("idle");
          return;
        }
        setPhase("error");
        setErrorMessage(resolveRunActionErrorMessage(options.kind, err));
        timer.start(() => {
          setPhase("idle");
          setErrorMessage(null);
        }, options.resetAfterErrorMs);
      },
    );
  };

  return {
    kind: options.kind,
    phase,
    busy: phase === "sending",
    done: phase === "done",
    failed: phase === "error",
    errorMessage,
    trigger,
  };
}

// ── Thread delivery stages, active status, and run errors ──

interface DeliveredMessage {
  readonly author: "reviewer" | "agent";
  readonly delivery?: DeliveryReceipt;
}

const AGENT_REPLIED_SUPPRESSED_STATUSES = new Set([
  "Sent to agent",
  "Woke agent",
  "Waiting for agent…",
]);

const DELIVERY_FALLBACK_STATUSES = new Set([
  "Sending…",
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

type ThreadDeliveryPhase = "waking" | "sent" | "working";

export interface ThreadDeliveryStage {
  readonly phase: ThreadDeliveryPhase;
  readonly label: string;
  readonly sinceMs: number | null;
  readonly steps?: LiveRun["steps"];
}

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

export function findThreadRun(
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

export function resolveWaitingThreadLastActivityMs(opts: {
  readonly threadId: string;
  readonly updatedAt: string;
  readonly runs?: FeedbackState["runs"];
  readonly isLocalRun?: boolean;
  readonly fallbackSteps?: LiveRun["steps"];
}): number {
  const run =
    opts.isLocalRun === false
      ? undefined
      : findThreadRun(opts.runs, opts.threadId);
  const runIso = run?.state === "running" ? run.updatedAt : undefined;
  return Math.max(
    parseIsoMs(opts.updatedAt) ?? 0,
    parseIsoMs(runIso) ?? 0,
    parseIsoMs(opts.fallbackSteps?.at(-1)?.at) ?? 0,
  );
}

export function resolveLocalThreadStalledSinceMs(opts: {
  readonly thread: Thread;
  readonly runs?: FeedbackState["runs"];
  readonly fallbackSteps?: LiveRun["steps"];
  readonly hasUnsent?: boolean;
  readonly runError?: string;
  readonly staleRunMinutes: number;
  readonly clock: LiveClockSnapshot;
}): number | undefined {
  const { thread, clock } = opts;
  if (
    !clock.staleAllowed ||
    thread.resolved ||
    isOptimisticId(thread.id) ||
    opts.hasUnsent ||
    opts.runError
  ) {
    return undefined;
  }
  const last = thread.messages.at(-1);
  if (last?.author !== "reviewer" || isWakeDeliveryFailed(last)) {
    return undefined;
  }
  const lastActivityMs = resolveWaitingThreadLastActivityMs({
    threadId: thread.id,
    updatedAt: thread.updatedAt,
    runs: opts.runs,
    fallbackSteps: opts.fallbackSteps,
  });
  return isQuietRunStale({
    lastActivityMs,
    staleRunMinutes: resolveStaleRunMinutes(opts.staleRunMinutes, clock),
    clock,
  })
    ? lastActivityMs
    : undefined;
}

export function needsThreadOfflineNotice(
  thread: {
    readonly resolved: boolean;
    readonly messages: readonly DeliveredMessage[];
  },
  liveness: string | undefined,
): boolean {
  if (liveness !== "offline" && liveness !== "archived") return false;
  const last = thread.messages.at(-1);
  if (isWakeDeliveryFailed(last)) return false;
  return last?.author === "reviewer" || !thread.resolved;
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
    return { phase: "waking", label: "Sending…", sinceMs };
  }
  if (isSentDelivery(opts, lastMsg, visibleStatus)) {
    return { phase: "sent", label: "Waiting for agent", sinceMs, steps };
  }
  return null;
}

type StatusSource = Pick<
  NonNullable<FeedbackState["status"]>,
  "targetId" | "text" | "state"
>;
interface StatusContext {
  readonly artifactId?: string;
  readonly runs?: FeedbackState["runs"];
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

function hasActiveThreadError(
  thread: Thread,
  context: StatusContext | undefined,
): boolean {
  const run = findThreadRun(context?.runs, thread.id);
  return (
    run?.state === "error" && !isErrorSupersededByMessage(thread, run.updatedAt)
  );
}

export function activeThreadError(
  target:
    | { readonly kind: "thread"; readonly thread: Thread }
    | { readonly kind: "new" | "note" }
    | null,
  status?: FeedbackState["status"],
  context?: StatusContext,
): string | undefined {
  if (target?.kind !== "thread") return undefined;
  const { thread } = target;
  if (thread.resolved || thread.id.startsWith(OPTIMISTIC_ID_PREFIX)) {
    return undefined;
  }
  const err = readErrorSource(thread.id, status, context?.runs);
  if (!err || isErrorSupersededByMessage(thread, err.updatedAt)) {
    return undefined;
  }
  return err.text || "Agent stopped with an error";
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
