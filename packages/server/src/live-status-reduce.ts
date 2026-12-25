import type { LiveRunState } from "@ryansaxe/pair-protocol";
import type {
  LiveRun,
  LiveRunStep,
  StatusLine,
} from "@ryansaxe/pair-protocol/overlay-types";

const MAX_LIVE_RUN_STEPS = 20;
const MAX_COMPLETED_NON_MAIN_RUNS = 6;
const STALE_COMPLETED_RUN_MS = 10 * 60_000;

export function formatThreadRunId(threadId: string): string {
  return `thread:${threadId}`;
}

function lastStepText(run?: LiveRun): string | undefined {
  if (!run || run.steps.length === 0) return undefined;
  return run.steps[run.steps.length - 1]?.text;
}

function transitionRunningSteps(
  steps: readonly LiveRunStep[],
  nextStatus: LiveRunState,
): LiveRunStep[] {
  return steps.map((step) =>
    step.status === "running"
      ? { text: step.text, at: step.at, status: nextStatus }
      : step,
  );
}

export function appendLiveRunStep(options: {
  readonly baseSteps: readonly LiveRunStep[];
  readonly text: string;
  readonly state: LiveRunState;
  readonly now: string;
}): LiveRunStep[] {
  const { baseSteps, text, state, now } = options;
  if (!text) {
    return transitionRunningSteps(baseSteps, state).slice(-MAX_LIVE_RUN_STEPS);
  }
  const prev = baseSteps[baseSteps.length - 1];
  if (prev && prev.text === text) {
    const updatedLast: LiveRunStep = {
      text: prev.text,
      at: now,
      status: state,
    };
    return [...baseSteps.slice(0, -1), updatedLast].slice(-MAX_LIVE_RUN_STEPS);
  }
  const completed = transitionRunningSteps(baseSteps, "done");
  return [...completed, { text, at: now, status: state }].slice(
    -MAX_LIVE_RUN_STEPS,
  );
}

function isPinnedOrActiveRun(
  id: string,
  run: LiveRun,
  keepRunId?: string,
): boolean {
  return id === keepRunId || run.state === "running";
}

function isStaleCompletedRun(run: LiveRun, nowMs: number): boolean {
  const updatedMs = Date.parse(run.updatedAt);
  return (
    Number.isFinite(updatedMs) && nowMs - updatedMs > STALE_COMPLETED_RUN_MS
  );
}

export function pruneCompletedRuns(
  runs: Readonly<Record<string, LiveRun>>,
  options: {
    readonly keepRunId?: string;
    readonly pruneAllNonMain?: boolean;
    readonly nowMs: number;
  },
): Record<string, LiveRun> {
  const { keepRunId, pruneAllNonMain = false, nowMs } = options;
  const kept: Record<string, LiveRun> = {};
  const completedCandidates: LiveRun[] = [];

  for (const [id, run] of Object.entries(runs)) {
    if (isPinnedOrActiveRun(id, run, keepRunId)) {
      kept[id] = run;
    } else if (!pruneAllNonMain && !isStaleCompletedRun(run, nowMs)) {
      completedCandidates.push(run);
    }
  }

  const recent = completedCandidates
    .toSorted((a, b) => b.updatedAt.localeCompare(a.updatedAt))
    .slice(0, MAX_COMPLETED_NON_MAIN_RUNS);
  for (const run of recent) {
    kept[run.runId] = run;
  }
  return kept;
}

function findEarliestStartedAt(
  runs: readonly LiveRun[],
  fallback: string,
): string {
  let earliest = runs[0]?.startedAt ?? fallback;
  for (const run of runs) {
    if (run.startedAt < earliest) earliest = run.startedAt;
  }
  return earliest;
}

function findLatestActiveRun(
  activeRuns: readonly LiveRun[],
): LiveRun | undefined {
  let latest = activeRuns[0];
  for (const run of activeRuns) {
    if (latest && run.updatedAt >= latest.updatedAt) latest = run;
  }
  return latest;
}

function pickActiveStatusText(
  activeRuns: readonly LiveRun[],
  updatedRun?: LiveRun,
): string {
  if (updatedRun?.state === "running") {
    const own = lastStepText(updatedRun);
    if (own) return own;
  }
  const latest = findLatestActiveRun(activeRuns);
  return lastStepText(latest) || latest?.label || "Working";
}

function computeTerminalStatus(options: {
  readonly statusTargetId: string;
  readonly allRuns: readonly LiveRun[];
  readonly updatedRun?: LiveRun;
  readonly transitionedState?: LiveRunState;
  readonly trimmedText: string;
  readonly now: string;
}): StatusLine | undefined {
  const {
    statusTargetId,
    allRuns,
    updatedRun,
    transitionedState,
    trimmedText,
    now,
  } = options;
  const fallbackText = trimmedText || lastStepText(updatedRun);
  if (
    transitionedState === "done" &&
    allRuns.length > 0 &&
    allRuns.every((r) => r.state === "done")
  ) {
    return {
      targetId: statusTargetId,
      text: fallbackText || "Done",
      updatedAt: now,
      startedAt: findEarliestStartedAt(allRuns, now),
      state: "done",
    };
  }
  if (transitionedState === "error") {
    return {
      targetId: statusTargetId,
      text: fallbackText || "Error",
      updatedAt: now,
      startedAt: updatedRun?.startedAt ?? now,
      state: "error",
    };
  }
  return undefined;
}

function resolveActiveStatusTargetId(options: {
  readonly targetId: string;
  readonly threadId?: string;
  readonly activeRuns: readonly LiveRun[];
  readonly updatedRun?: LiveRun;
}): string {
  const { targetId, threadId, activeRuns, updatedRun } = options;
  if (
    threadId &&
    updatedRun?.state === "running" &&
    updatedRun.runId === formatThreadRunId(threadId)
  ) {
    return threadId;
  }
  const chosen =
    updatedRun?.state === "running"
      ? updatedRun
      : activeRuns[activeRuns.length - 1];
  if (chosen?.runId.startsWith("thread:")) {
    return chosen.runId.slice("thread:".length);
  }
  return targetId;
}

export function computeTopLevelStatus(options: {
  readonly targetId: string;
  readonly threadId?: string;
  readonly runs: Readonly<Record<string, LiveRun>>;
  readonly updatedRun?: LiveRun;
  readonly transitionedState?: LiveRunState;
  readonly trimmedText: string;
  readonly now: string;
}): StatusLine | undefined {
  const { targetId, threadId, runs, updatedRun, now } = options;
  const allRuns = Object.values(runs);
  const activeRuns = allRuns.filter((r) => r.state === "running");
  if (activeRuns.length > 0) {
    return {
      targetId: resolveActiveStatusTargetId({
        targetId,
        threadId,
        activeRuns,
        updatedRun,
      }),
      text: pickActiveStatusText(activeRuns, updatedRun),
      updatedAt: now,
      startedAt: findEarliestStartedAt(activeRuns, now),
      state: "running",
    };
  }
  return computeTerminalStatus({
    statusTargetId: threadId ?? targetId,
    allRuns,
    updatedRun,
    transitionedState: options.transitionedState,
    trimmedText: options.trimmedText,
    now,
  });
}
