/**
 * Pure calm minute-step status formatter, minute-boundary scheduler, and
 * Option C per-agent run grouping. Formats elapsed times strictly on whole
 * minutes ("just now", "1 min".."59 min", "1 h 5 min") with zero per-second
 * jitter, protects narrow mobile viewports (<= 420px) from bare "just now",
 * and auto-drains completed "Done" status after 8 seconds.
 */
import type {
  FeedbackState,
  LiveRun,
  LiveRunStep,
  StatusLine,
  Thread,
} from "@ryansaxe/pair-protocol/overlay-types";
import { isOriginRelativeHref } from "./notifications.ts";

export const MINUTE_MS = 60_000;
export const DONE_PILL_DRAIN_MS = 8_000;
export const MAX_DRAWER_STEPS = 5;

export interface CalmElapsedFormat {
  readonly text: string;
  readonly isJustNow: boolean;
  readonly isHourScale: boolean;
  readonly minutes: number;
}

export type CalmStatusKind =
  | "working"
  | "multi_working"
  | "waiting_for_you"
  | "done"
  | "error";

export interface CalmRunSummary {
  readonly runId: string;
  readonly label: string;
  readonly state: "running" | "done" | "error";
  readonly startedAt: string;
  readonly updatedAt: string;
  readonly currentStep: string;
  readonly elapsed: CalmElapsedFormat;
  readonly recentSteps: readonly LiveRunStep[];
  readonly threadId?: string;
  readonly href?: string;
  readonly stale?: boolean;
}

export interface CalmStatusSummary {
  readonly kind: CalmStatusKind;
  readonly label: string;
  readonly mobileLabel: string;
  readonly elapsed?: CalmElapsedFormat;
  readonly tickAnchorMs?: number;
  readonly drainRemainingMs?: number;
  readonly runs: readonly CalmRunSummary[];
  readonly hasDrawer: boolean;
}

const RUN_STATE_ORDER: Readonly<Record<LiveRun["state"], number>> = {
  running: 0,
  error: 1,
  done: 2,
};

const WAITING_FOR_YOU_PATTERN = /^waiting for (?:you|review)\b/i;

export function formatCalmElapsed(elapsedMs: number): CalmElapsedFormat {
  const safeMs = Number.isFinite(elapsedMs) && elapsedMs > 0 ? elapsedMs : 0;
  const minutes = Math.floor(safeMs / MINUTE_MS);
  if (minutes < 1) {
    return {
      text: "just now",
      isJustNow: true,
      isHourScale: false,
      minutes: 0,
    };
  }
  if (minutes < 60) {
    return {
      text: `${minutes} min`,
      isJustNow: false,
      isHourScale: false,
      minutes,
    };
  }
  const hours = Math.floor(minutes / 60);
  const remMinutes = minutes % 60;
  const text = remMinutes === 0 ? `${hours} h` : `${hours} h ${remMinutes} min`;
  return { text, isJustNow: false, isHourScale: true, minutes };
}

export function formatCalmPillText(
  label: string,
  elapsed?: CalmElapsedFormat,
): string {
  if (!elapsed) return label;
  return `${label} · ${elapsed.text}`;
}

export function formatCalmMobileText(
  mobileLabel: string,
  elapsed?: CalmElapsedFormat,
): string {
  if (!elapsed || elapsed.isJustNow) return mobileLabel;
  return `${mobileLabel} · ${elapsed.text}`;
}

export function msUntilNextMinuteBoundary(
  startedAtMs: number,
  nowMs: number,
): number {
  if (!Number.isFinite(startedAtMs) || !Number.isFinite(nowMs)) {
    return MINUTE_MS;
  }
  const elapsed = Math.max(0, nowMs - startedAtMs);
  const rem = elapsed % MINUTE_MS;
  return rem === 0 ? MINUTE_MS : MINUTE_MS - rem;
}

function parseTimestampMs(iso: string | undefined): number | null {
  if (!iso) return null;
  const ms = Date.parse(iso);
  return Number.isFinite(ms) ? ms : null;
}

function computeElapsedFromIso(
  startedAt: string | undefined,
  endMs: number,
): CalmElapsedFormat {
  const startMs = parseTimestampMs(startedAt);
  if (startMs === null || !Number.isFinite(endMs)) {
    return formatCalmElapsed(0);
  }
  return formatCalmElapsed(Math.max(0, endMs - startMs));
}

function fallbackStepText(state: LiveRun["state"]): string {
  if (state === "done") return "Finished";
  if (state === "error") return "Stopped with an error";
  return "Working";
}

function readOptionalStringProp(obj: object, key: string): string | undefined {
  const raw: unknown = Reflect.get(obj, key);
  return typeof raw === "string" && raw.trim().length > 0
    ? raw.trim()
    : undefined;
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
  if (lastColon >= 0 && lastColon < tail.length - 1) {
    return tail.slice(lastColon + 1);
  }
  return tail;
}

function resolveRunNavigation(
  run: LiveRun,
  threads?: readonly Thread[],
): { threadId?: string; href?: string } {
  const threadId =
    readOptionalStringProp(run, "threadId") ??
    extractThreadIdFromRunId(run.runId, threads);
  const rawHref = readOptionalStringProp(run, "href");
  const href = rawHref && isOriginRelativeHref(rawHref) ? rawHref : undefined;
  return {
    ...(threadId ? { threadId } : {}),
    ...(href ? { href } : {}),
  };
}

function resolveStaleDoneCutoffMs(feedback: FeedbackState): number | null {
  const activeStarts = Object.values(feedback.runs ?? {})
    .filter((run) => run.state === "running")
    .map((run) => parseTimestampMs(run.startedAt))
    .filter((ms): ms is number => ms !== null);
  if (activeStarts.length === 0) return null;
  const earliestActive = Math.min(...activeStarts);
  const lastSubMs = parseTimestampMs(feedback.submissions.at(-1)?.createdAt);
  return lastSubMs === null
    ? earliestActive
    : Math.max(earliestActive, lastSubMs);
}

function isStaleDoneRun(run: LiveRun, cutoffMs: number | null): boolean {
  if (run.state !== "done" || cutoffMs === null) return false;
  const doneMs = parseTimestampMs(run.updatedAt);
  return doneMs !== null && doneMs < cutoffMs;
}

function summarizeLiveRun(
  run: LiveRun,
  nowMs: number,
  ctx?: { threads?: readonly Thread[]; staleCutoffMs?: number | null },
): CalmRunSummary {
  const endMs =
    run.state === "running"
      ? nowMs
      : (parseTimestampMs(run.updatedAt) ?? nowMs);
  const recentSteps = run.steps.slice(-MAX_DRAWER_STEPS);
  const lastStep = recentSteps.at(-1)?.text.trim();
  const nav = resolveRunNavigation(run, ctx?.threads);
  const stale = isStaleDoneRun(run, ctx?.staleCutoffMs ?? null);
  return {
    runId: run.runId,
    label: run.label.trim() || "Agent",
    state: run.state,
    startedAt: run.startedAt,
    updatedAt: run.updatedAt,
    currentStep: lastStep || fallbackStepText(run.state),
    elapsed: computeElapsedFromIso(run.startedAt, endMs),
    recentSteps,
    ...nav,
    ...(stale ? { stale: true } : {}),
  };
}

function summarizeStatusLineRun(
  status: StatusLine,
  nowMs: number,
  threads?: readonly Thread[],
): CalmRunSummary {
  const state = status.state ?? "running";
  const startedAt = status.startedAt ?? status.updatedAt;
  const endMs =
    state === "running" ? nowMs : (parseTimestampMs(status.updatedAt) ?? nowMs);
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
    elapsed: computeElapsedFromIso(startedAt, endMs),
    recentSteps: [{ text: status.text, at: status.updatedAt, status: state }],
    ...(threadId ? { threadId } : {}),
  };
}

function compareRuns(a: LiveRun, b: LiveRun): number {
  const orderDiff = RUN_STATE_ORDER[a.state] - RUN_STATE_ORDER[b.state];
  if (orderDiff !== 0) return orderDiff;
  if (a.state === "running") {
    return a.startedAt.localeCompare(b.startedAt);
  }
  return b.updatedAt.localeCompare(a.updatedAt);
}

export function groupRunsForDrawer(
  feedback: FeedbackState,
  nowMs: number,
): CalmRunSummary[] {
  const runEntries = feedback.runs ? Object.values(feedback.runs) : [];
  if (runEntries.length > 0) {
    const staleCutoffMs = resolveStaleDoneCutoffMs(feedback);
    return runEntries.toSorted(compareRuns).map((run) =>
      summarizeLiveRun(run, nowMs, {
        threads: feedback.threads,
        staleCutoffMs,
      }),
    );
  }
  if (feedback.status?.text) {
    return [summarizeStatusLineRun(feedback.status, nowMs, feedback.threads)];
  }
  return [];
}

function earliestStartMs(runs: readonly CalmRunSummary[]): number | null {
  let earliest: number | null = null;
  for (const run of runs) {
    const ms = parseTimestampMs(run.startedAt);
    if (ms !== null && (earliest === null || ms < earliest)) {
      earliest = ms;
    }
  }
  return earliest;
}

function latestUpdateMs(runs: readonly CalmRunSummary[]): number | null {
  let latest: number | null = null;
  for (const run of runs) {
    const ms = parseTimestampMs(run.updatedAt);
    if (ms !== null && (latest === null || ms > latest)) {
      latest = ms;
    }
  }
  return latest;
}

function deriveDoneSummary(
  runs: readonly CalmRunSummary[],
  nowMs: number,
): CalmStatusSummary | null {
  const completedAtMs = latestUpdateMs(runs);
  if (completedAtMs === null) return null;
  const sinceDone = Math.max(0, nowMs - completedAtMs);
  if (sinceDone >= DONE_PILL_DRAIN_MS) return null;
  const recentRuns = runs.filter((run) => {
    const updated = parseTimestampMs(run.updatedAt);
    return updated !== null && completedAtMs - updated <= DONE_PILL_DRAIN_MS;
  });
  const activeWave = recentRuns.length > 0 ? recentRuns : runs.slice(0, 1);
  if (activeWave.every((run) => Boolean(run.threadId))) return null;
  const startMs = earliestStartMs(activeWave) ?? completedAtMs;
  const elapsed = formatCalmElapsed(Math.max(0, completedAtMs - startMs));
  return {
    kind: "done",
    label: "Done",
    mobileLabel: "Done",
    elapsed,
    drainRemainingMs: DONE_PILL_DRAIN_MS - sinceDone,
    runs: activeWave,
    hasDrawer: activeWave.length > 0,
  };
}

function deriveRunningSummary(
  running: readonly CalmRunSummary[],
  allRuns: readonly CalmRunSummary[],
  nowMs: number,
): CalmStatusSummary {
  if (running.length > 1) {
    const startMs = earliestStartMs(running);
    const elapsed =
      startMs === null
        ? formatCalmElapsed(0)
        : formatCalmElapsed(Math.max(0, nowMs - startMs));
    return {
      kind: "multi_working",
      label: `${running.length} agents working`,
      mobileLabel: `${running.length} working`,
      elapsed,
      tickAnchorMs: startMs ?? nowMs,
      runs: allRuns,
      hasDrawer: true,
    };
  }
  const single = running[0];
  const startMs = single ? parseTimestampMs(single.startedAt) : null;
  return {
    kind: "working",
    label: "Working",
    mobileLabel: "Working",
    elapsed: single?.elapsed ?? formatCalmElapsed(0),
    tickAnchorMs: startMs ?? nowMs,
    runs: allRuns,
    hasDrawer: true,
  };
}

function isWaitingForYouStatus(feedback: FeedbackState): boolean {
  if (feedback.runs && Object.keys(feedback.runs).length > 0) return false;
  const status = feedback.status;
  if (!status?.text) return false;
  if (status.state === "done" || status.state === "error") return false;
  return WAITING_FOR_YOU_PATTERN.test(status.text.trim());
}

export function deriveCalmLiveStatus(
  feedback: FeedbackState,
  nowMs: number = Date.now(),
): CalmStatusSummary | null {
  if (isWaitingForYouStatus(feedback)) {
    return {
      kind: "waiting_for_you",
      label: "Waiting for you",
      mobileLabel: "Waiting",
      runs: [],
      hasDrawer: false,
    };
  }
  const runs = groupRunsForDrawer(feedback, nowMs);
  if (runs.length === 0) return null;
  const running = runs.filter((run) => run.state === "running");
  if (running.length > 0) {
    return deriveRunningSummary(running, runs, nowMs);
  }
  if (runs.some((run) => run.state === "error")) {
    return {
      kind: "error",
      label: "Agent stopped",
      mobileLabel: "Stopped",
      runs,
      hasDrawer: true,
    };
  }
  return deriveDoneSummary(runs, nowMs);
}

function runningStatusStartMs(feedback: FeedbackState): number | null {
  if (isWaitingForYouStatus(feedback)) return null;
  const status = feedback.status;
  if (!status?.text || (status.state ?? "running") !== "running") return null;
  return parseTimestampMs(status.startedAt ?? status.updatedAt);
}

function collectRunningStartTimestamps(feedback: FeedbackState): number[] {
  const startTimestamps: number[] = [];
  for (const run of Object.values(feedback.runs ?? {})) {
    if (run.state !== "running") continue;
    const ms = parseTimestampMs(run.startedAt);
    if (ms !== null) startTimestamps.push(ms);
  }
  if (startTimestamps.length > 0) return startTimestamps;
  const fallbackMs = runningStatusStartMs(feedback);
  return fallbackMs === null ? [] : [fallbackMs];
}

export function nextRunsMinuteBoundaryMs(
  feedback: FeedbackState,
  nowMs: number,
): number | null {
  const startTimestamps = collectRunningStartTimestamps(feedback);
  if (startTimestamps.length === 0) return null;
  let minDelay = MINUTE_MS;
  for (const startMs of startTimestamps) {
    const delay = msUntilNextMinuteBoundary(startMs, nowMs);
    if (delay < minDelay) minDelay = delay;
  }
  return minDelay;
}
