/**
 * Pure calm run summarizers, elapsed clock scheduling, and harness label
 * formatting shared by TopEdgeConsole status selection.
 */
import type {
  FeedbackState,
  LiveRun,
  LiveRunStep,
  Thread,
} from "@ryansaxe/pair-protocol/overlay-types";
import { readOptionalTrimmed, toRecord } from "../lib/decode.ts";
import { isOriginRelativeHref } from "../state/notifications.ts";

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
