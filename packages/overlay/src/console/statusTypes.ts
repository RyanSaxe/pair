import type {
  FeedbackState,
  LiveRun,
  LiveRunStep,
  Thread,
  ConnectionState,
  DeliveryReceipt,
} from "@ryansaxe/pair-protocol/overlay-types";
import { readOptionalTrimmed, toRecord } from "../lib/decode.ts";
import { isOriginRelativeHref } from "../state/notifications.ts";
import type { HostStatusMessage } from "../hostBridge.ts";
import type { WakeRetryRequest } from "../transport.ts";

export const DONE_PILL_DRAIN_MS = 8_000;
const MINUTE_MS = 60_000;
const WAITING_FOR_YOU_RE = /^waiting for (?:you|review)\b/i;
const RUN_STATE_ORDER: Readonly<Record<LiveRun["state"], number>> = {
  running: 0,
  error: 1,
  done: 2,
};
export const RUN_FALLBACK_STEP: Readonly<Record<LiveRun["state"], string>> = {
  done: "Finished",
  error: "Stopped with an error",
  running: "Working",
};
/** Harness names that title-casing their id gets wrong. */
const HARNESS_LABELS: Readonly<Record<string, string>> = {
  opencode: "OpenCode",
  mcp: "MCP",
};

export interface CalmElapsed {
  readonly text: string;
  readonly isJustNow: boolean;
}

export interface CalmRunSummary {
  readonly runId: string;
  readonly label: string;
  readonly state: "running" | "done" | "error";
  readonly startedAt: string;
  readonly updatedAt: string;
  readonly currentStep: string;
  readonly elapsed: CalmElapsed;
  readonly recentSteps: readonly LiveRunStep[];
  readonly threadId?: string;
  readonly href?: string;
}

export function parseTs(iso: string | undefined): number | null {
  if (!iso) return null;
  const ms = Date.parse(iso);
  return Number.isFinite(ms) ? ms : null;
}

function formatCalmElapsed(elapsedMs: number): CalmElapsed {
  const safeMs = Number.isFinite(elapsedMs) && elapsedMs > 0 ? elapsedMs : 0;
  const mins = Math.floor(safeMs / MINUTE_MS);
  if (mins < 1) return { text: "just now", isJustNow: true };
  if (mins < 60) return { text: `${mins} min`, isJustNow: false };
  const hours = Math.floor(mins / 60);
  const rem = mins % 60;
  return {
    text: rem === 0 ? `${hours} h` : `${hours} h ${rem} min`,
    isJustNow: false,
  };
}

export function extractThreadIdFromRunId(
  runId: string,
  threads?: readonly Thread[],
): string | undefined {
  if (!runId.startsWith("thread:")) return undefined;
  const tail = runId.slice("thread:".length).trim();
  if (!tail) return undefined;
  if (threads?.some((t) => t.id === tail)) return tail;
  const lastColon = tail.lastIndexOf(":");
  return lastColon >= 0 && lastColon < tail.length - 1
    ? tail.slice(lastColon + 1)
    : tail;
}

type RunSource = LiveRun & { readonly threadId?: string };

function resolveRunNav(run: RunSource, threads?: readonly Thread[]) {
  const threadId =
    readOptionalTrimmed(run.threadId) ??
    extractThreadIdFromRunId(run.runId, threads);
  const href = readOptionalTrimmed(toRecord(run)?.href);
  return {
    ...(threadId ? { threadId } : {}),
    ...(href && isOriginRelativeHref(href) ? { href } : {}),
  };
}

function summarizeRun(
  run: RunSource,
  nowMs: number,
  threads?: readonly Thread[],
): CalmRunSummary {
  const endMs =
    run.state === "running" ? nowMs : (parseTs(run.updatedAt) ?? nowMs);
  const recentSteps = run.steps.slice(-5);
  return {
    runId: run.runId,
    label: run.label.trim() || "Agent",
    state: run.state,
    startedAt: run.startedAt,
    updatedAt: run.updatedAt,
    currentStep:
      recentSteps.at(-1)?.text.trim() || RUN_FALLBACK_STEP[run.state],
    elapsed: formatCalmElapsed(endMs - (parseTs(run.startedAt) ?? endMs)),
    recentSteps,
    ...resolveRunNav(run, threads),
  };
}

/** The target's single status line, shown as a run when no runs are reported. */
function statusLineAsRun(feedback: FeedbackState): RunSource | null {
  const { status, threads } = feedback;
  if (!status?.text) return null;
  const state = status.state ?? "running";
  return {
    runId: status.targetId,
    label: "Agent",
    state,
    startedAt: status.startedAt ?? status.updatedAt,
    updatedAt: status.updatedAt,
    steps: [{ text: status.text, at: status.updatedAt, status: state }],
    threadId: threads.find((t) => t.id === status.targetId)?.id,
  };
}

const byDrawerOrder = (a: LiveRun, b: LiveRun): number =>
  RUN_STATE_ORDER[a.state] - RUN_STATE_ORDER[b.state] ||
  (a.state === "running"
    ? a.startedAt.localeCompare(b.startedAt)
    : b.updatedAt.localeCompare(a.updatedAt));

export function groupRunsForDrawer(
  feedback: FeedbackState,
  nowMs: number,
): CalmRunSummary[] {
  const live: RunSource[] = Object.values(feedback.runs ?? {}).toSorted(
    byDrawerOrder,
  );
  const fallback = live.length > 0 ? null : statusLineAsRun(feedback);
  return (fallback ? [fallback] : live).map((run) =>
    summarizeRun(run, nowMs, feedback.threads),
  );
}

const readTimestamps = (
  runs: readonly CalmRunSummary[],
  field: "startedAt" | "updatedAt",
): number[] =>
  runs.map((run) => parseTs(run[field])).filter((ms) => ms !== null);

export function elapsedSinceFirstStart(
  runs: readonly CalmRunSummary[],
  endMs: number,
): CalmElapsed {
  return formatCalmElapsed(
    endMs - Math.min(endMs, ...readTimestamps(runs, "startedAt")),
  );
}

export function isWaitingForYouStatus(feedback: FeedbackState): boolean {
  if (feedback.runs && Object.keys(feedback.runs).length > 0) return false;
  const st = feedback.status;
  return Boolean(
    st?.text &&
    st.state !== "done" &&
    st.state !== "error" &&
    WAITING_FOR_YOU_RE.test(st.text.trim()),
  );
}

/** Runs that finished together, while their "Done" pill still drains. */
export function deriveDoneWave(runs: readonly CalmRunSummary[], nowMs: number) {
  const updated = readTimestamps(runs, "updatedAt");
  if (updated.length === 0) return null;
  const completedAtMs = Math.max(...updated);
  const sinceDone = Math.max(0, nowMs - completedAtMs);
  if (sinceDone >= DONE_PILL_DRAIN_MS) return null;
  const wave = runs.filter((run) => {
    const ms = parseTs(run.updatedAt);
    return ms !== null && completedAtMs - ms <= DONE_PILL_DRAIN_MS;
  });
  if (wave.every((run) => Boolean(run.threadId))) return null;
  return {
    wave,
    elapsed: elapsedSinceFirstStart(wave, completedAtMs),
    drainRemainingMs: DONE_PILL_DRAIN_MS - sinceDone,
  };
}

export function nextCalmClockDelayMs(
  feedback: FeedbackState,
  nowMs: number,
): number | null {
  if (isWaitingForYouStatus(feedback)) return null;
  const runs = groupRunsForDrawer(feedback, nowMs);
  const running = runs.filter((run) => run.state === "running");
  if (running.length > 0) {
    return Math.min(
      MINUTE_MS,
      ...readTimestamps(running, "startedAt").map(
        (startMs) => MINUTE_MS - (Math.max(0, nowMs - startMs) % MINUTE_MS),
      ),
    );
  }
  if (runs.some((run) => run.state === "error")) return null;
  return deriveDoneWave(runs, nowMs)?.drainRemainingMs ?? null;
}

export function formatHarness(harness: string): string {
  const trimmed = harness.trim();
  return (
    HARNESS_LABELS[trimmed.toLowerCase()] ??
    trimmed
      .split(/[-_\s]+/)
      .filter(Boolean)
      .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
      .join(" ")
  );
}

export type StatusPillTone = "warn" | "accent" | "ok" | "neutral" | "danger";

export type StatusPillAction =
  | { kind: "open_thread"; threadId: string }
  | { kind: "open_sheet" }
  | { kind: "reload_revision" }
  | { kind: "undo_delete"; noteId: string }
  | { kind: "cancel_pick" }
  | { kind: "cancel_capture" }
  | { kind: "navigate_href"; href: string }
  | { kind: "host_action"; onAction: () => void };

export const UNDO_DELETE_DURATION_MS = 3500;
export const SENT_TOAST_DURATION_MS = 3000;

export interface StatusShelfItem {
  readonly tone: StatusPillTone;
  readonly text: string;
  readonly shortText?: string;
  readonly busy?: boolean;
  readonly copyText?: string;
  readonly copyLabel?: string;
  readonly copyFallback?: boolean;
  readonly retryTarget?: WakeRetryRequest;
  readonly actionLabel?: string;
  readonly actionTone?: "accent" | "ok" | "neutral";
  readonly action?: StatusPillAction;
  readonly dismissKey?: string;
  readonly bypassSuppress?: boolean;
  readonly drainDurationMs?: number;
}

export interface StatusPillModel extends StatusShelfItem {
  calmLabel?: string;
  elapsedText?: string;
  elapsedIsJustNow?: boolean;
  runs?: readonly CalmRunSummary[];
  drawerEnabled?: boolean;
  drawerOfflineHandoff?: boolean;
  idle?: boolean;
  secondaryLabel?: string;
  secondaryAction?: StatusPillAction;
  shelves?: readonly StatusShelfItem[];
}

export type StatusBanner =
  | { kind: "thread_reply"; threadId: string; threadNumber: number }
  | { kind: "revision_ready"; revision: number }
  | { kind: "submission_reply"; summary: string }
  | { kind: "feedback_sent" };

export interface UndoDeleteToast {
  noteId: string;
  noteNumber: number;
}

export interface StatusPillInput {
  connectionState: ConnectionState;
  sending: boolean;
  feedback: FeedbackState;
  openThreadId?: string | null;
  seenThreadReplyKeys?: Readonly<Record<string, string>>;
  revision?: number;
  loadedRevision?: number;
  errorMessage?: string | null;
  banner?: StatusBanner | null;
  undoDelete?: UndoDeleteToast | null;
  dismissedStates?: ReadonlySet<string>;
  liveness?: "live" | "offline" | "archived";
  readOnlyNotes?: boolean;
  handoffText?: string;
  hostStatus?: HostStatusMessage | null;
  nowMs?: number;
}

export interface PendingTarget {
  readonly kind: "submission" | "thread";
  readonly timestamp: string;
  readonly receipt?: DeliveryReceipt;
  readonly retryTarget: WakeRetryRequest;
}

function toPendingThread(thread: Thread): PendingTarget | null {
  const last = thread.messages.at(-1);
  if (
    thread.resolved ||
    last?.author !== "reviewer" ||
    thread.acknowledgedMessageId === last.id
  ) {
    return null;
  }
  return {
    kind: "thread",
    timestamp: last.delivery?.updatedAt ?? last.createdAt,
    receipt: last.delivery,
    retryTarget: {
      targetKind: "thread",
      targetId: thread.id,
      messageId: last.id,
    },
  };
}

export function collectPendingTargets(
  feedback: FeedbackState,
): PendingTarget[] {
  const threads = feedback.threads
    .map(toPendingThread)
    .filter((target) => target !== null);
  const sub = feedback.submissions.findLast((s) => !s.reply);
  if (!sub) return threads;
  return [
    {
      kind: "submission",
      timestamp: sub.delivery?.updatedAt ?? sub.createdAt,
      receipt: sub.delivery,
      retryTarget: { targetKind: "submission", targetId: sub.id },
    },
    ...threads,
  ];
}

/** The newest match. Ties go to the later target, so threads beat reviews. */
function findLatest(
  targets: readonly PendingTarget[],
  matches: (target: PendingTarget) => boolean,
): PendingTarget | null {
  let latest: PendingTarget | null = null;
  for (const target of targets) {
    if (!matches(target)) continue;
    if (!latest || target.timestamp >= latest.timestamp) latest = target;
  }
  return latest;
}

export const latestDeliveryFailure = (targets: readonly PendingTarget[]) =>
  findLatest(
    targets,
    ({ receipt }) =>
      receipt?.state === "wake_unavailable" || receipt?.state === "wake_failed",
  );

export const latestAwaitingReply = (targets: readonly PendingTarget[]) =>
  findLatest(
    targets,
    ({ kind, receipt }) =>
      receipt?.state === "waking" ||
      receipt?.state === "delivered" ||
      (kind === "submission" && receipt === undefined),
  );

export const pendingTargetKey = (target: PendingTarget): string =>
  `${target.kind}:${target.retryTarget.targetId}:${target.timestamp}`;

export function latestWakeFailure(feedback: FeedbackState): {
  readonly key: string;
  readonly receipt: DeliveryReceipt;
  readonly retryTarget: WakeRetryRequest;
} | null {
  const failure = latestDeliveryFailure(collectPendingTargets(feedback));
  if (!failure?.receipt) return null;
  return {
    key: pendingTargetKey(failure),
    receipt: failure.receipt,
    retryTarget: failure.retryTarget,
  };
}
