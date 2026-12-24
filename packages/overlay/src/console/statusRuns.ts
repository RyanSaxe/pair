/**
 * Pure calm run summarizers, elapsed clock scheduling, and harness label
 * formatting shared by TopEdgeConsole status selection.
 */
import type {
  FeedbackState,
  LiveRun,
  LiveRunStep,
  StatusLine,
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
const HARNESS_LABELS: Readonly<Record<string, string>> = {
  codex: "Codex",
  "claude-code": "Claude Code",
  antigravity: "Antigravity",
  copilot: "Copilot",
  opencode: "OpenCode",
  pi: "Pi",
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

export function formatCalmElapsed(elapsedMs: number): CalmElapsed {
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

function elapsedFromIso(
  startedAt: string | undefined,
  endMs: number,
): CalmElapsed {
  const startMs = parseTs(startedAt);
  return startMs === null || !Number.isFinite(endMs)
    ? formatCalmElapsed(0)
    : formatCalmElapsed(Math.max(0, endMs - startMs));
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

function resolveRunNav(run: LiveRun, threads?: readonly Thread[]) {
  const rec = toRecord(run);
  const threadId =
    readOptionalTrimmed(rec?.threadId) ??
    extractThreadIdFromRunId(run.runId, threads);
  const rawHref = readOptionalTrimmed(rec?.href);
  const href = rawHref && isOriginRelativeHref(rawHref) ? rawHref : undefined;
  return { ...(threadId ? { threadId } : {}), ...(href ? { href } : {}) };
}

function summarizeLiveRun(
  run: LiveRun,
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
    elapsed: elapsedFromIso(run.startedAt, endMs),
    recentSteps,
    ...resolveRunNav(run, threads),
  };
}

function summarizeStatusLine(
  status: StatusLine,
  nowMs: number,
  threads?: readonly Thread[],
): CalmRunSummary {
  const state = status.state ?? "running";
  const startedAt = status.startedAt ?? status.updatedAt;
  const endMs =
    state === "running" ? nowMs : (parseTs(status.updatedAt) ?? nowMs);
  const runId = status.targetId || "agent";
  const threadId =
    extractThreadIdFromRunId(runId, threads) ??
    (threads?.some((t) => t.id === runId) ? runId : undefined);
  return {
    runId,
    label: "Agent",
    state,
    startedAt,
    updatedAt: status.updatedAt,
    currentStep: status.text,
    elapsed: elapsedFromIso(startedAt, endMs),
    recentSteps: [{ text: status.text, at: status.updatedAt, status: state }],
    ...(threadId ? { threadId } : {}),
  };
}

export function groupRunsForDrawer(
  feedback: FeedbackState,
  nowMs: number,
): CalmRunSummary[] {
  const entries = feedback.runs ? Object.values(feedback.runs) : [];
  if (entries.length > 0) {
    return entries
      .toSorted(
        (a, b) =>
          RUN_STATE_ORDER[a.state] - RUN_STATE_ORDER[b.state] ||
          (a.state === "running"
            ? a.startedAt.localeCompare(b.startedAt)
            : b.updatedAt.localeCompare(a.updatedAt)),
      )
      .map((run) => summarizeLiveRun(run, nowMs, feedback.threads));
  }
  return feedback.status?.text
    ? [summarizeStatusLine(feedback.status, nowMs, feedback.threads)]
    : [];
}

export function extremaTimestamp(
  runs: readonly CalmRunSummary[],
  field: "startedAt" | "updatedAt",
  mode: "min" | "max",
): number | null {
  let acc: number | null = null;
  for (const run of runs) {
    const ms = parseTs(run[field]);
    if (
      ms !== null &&
      (acc === null || (mode === "min" ? ms < acc : ms > acc))
    ) {
      acc = ms;
    }
  }
  return acc;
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

export function deriveDoneWave(runs: readonly CalmRunSummary[], nowMs: number) {
  const completedAtMs = extremaTimestamp(runs, "updatedAt", "max");
  if (completedAtMs === null) return null;
  const sinceDone = Math.max(0, nowMs - completedAtMs);
  if (sinceDone >= DONE_PILL_DRAIN_MS) return null;
  const recent = runs.filter((r) => {
    const updated = parseTs(r.updatedAt);
    return updated !== null && completedAtMs - updated <= DONE_PILL_DRAIN_MS;
  });
  const wave = recent.length > 0 ? recent : runs.slice(0, 1);
  if (wave.every((run) => Boolean(run.threadId))) return null;
  const startMs = extremaTimestamp(wave, "startedAt", "min") ?? completedAtMs;
  return {
    wave,
    elapsed: formatCalmElapsed(Math.max(0, completedAtMs - startMs)),
    drainRemainingMs: DONE_PILL_DRAIN_MS - sinceDone,
  };
}

function runningStatusStartMs(feedback: FeedbackState): number | null {
  if (isWaitingForYouStatus(feedback)) return null;
  const st = feedback.status;
  if (!st?.text || (st.state ?? "running") !== "running") return null;
  return parseTs(st.startedAt ?? st.updatedAt);
}

function collectRunningStartMs(feedback: FeedbackState): number[] {
  const starts: number[] = [];
  for (const run of Object.values(feedback.runs ?? {})) {
    const ms = run.state === "running" ? parseTs(run.startedAt) : null;
    if (ms !== null) starts.push(ms);
  }
  if (starts.length > 0) return starts;
  const fallback = runningStatusStartMs(feedback);
  return fallback === null ? [] : [fallback];
}

export function nextCalmClockDelayMs(
  feedback: FeedbackState,
  nowMs: number,
): number | null {
  const starts = collectRunningStartMs(feedback);
  if (starts.length > 0) {
    return starts.reduce((min, startMs) => {
      if (!Number.isFinite(startMs) || !Number.isFinite(nowMs)) return min;
      const rem = Math.max(0, nowMs - startMs) % MINUTE_MS;
      return Math.min(min, rem === 0 ? MINUTE_MS : MINUTE_MS - rem);
    }, MINUTE_MS);
  }
  if (isWaitingForYouStatus(feedback)) return null;
  const runs = groupRunsForDrawer(feedback, nowMs);
  if (runs.length === 0 || runs.some((r) => r.state === "error")) return null;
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
