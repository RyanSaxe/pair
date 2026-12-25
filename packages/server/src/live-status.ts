import {
  TargetStatusUpdateInputSchema,
  type LiveRunState,
  type OverlaySidecar,
  type TargetStatusUpdateInput,
  type TargetStatusUpdateResult,
} from "@ryansaxe/pair-protocol";
import type {
  LiveRun,
  LiveRunStep,
  StatusLine,
} from "@ryansaxe/pair-protocol/overlay-types";
import type { z } from "zod";
import type { PairIndexDb } from "./index-db.ts";
import type { SseBroker } from "./sse.ts";
import { syncStoppedRunNotifications } from "./stopped-run-notifications.ts";
import type { PairStore } from "./storage.ts";
import {
  filterZombieRunningRuns,
  readOverlaySidecar,
  writeOverlaySidecar,
} from "./target-state.ts";

const MAX_LIVE_RUN_STEPS = 20;
const MAX_COMPLETED_NON_MAIN_RUNS = 6;
const STALE_COMPLETED_RUN_MS = 10 * 60_000;
const MAX_THREAD_SNIPPET_CHARS = 36;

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

function appendLiveRunStep(options: {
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

function pruneCompletedRuns(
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

function computeTopLevelStatus(options: {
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

function truncateThreadSnippet(raw: string): string {
  const collapsed = raw.replace(/\s+/g, " ").trim();
  if (collapsed.length <= MAX_THREAD_SNIPPET_CHARS) return collapsed;
  return `${collapsed.slice(0, MAX_THREAD_SNIPPET_CHARS - 1).trimEnd()}…`;
}

function extractThreadSnippet(
  store: PairStore,
  targetId: string,
  threadId: string,
): string {
  const thread = store.getThread(targetId, threadId);
  if (!thread) return "";
  const raw = thread.title?.trim() ?? thread.messages[0]?.text?.trim() ?? "";
  return raw ? truncateThreadSnippet(raw) : "";
}

export function resolveThreadRunLabel(options: {
  readonly store: PairStore;
  readonly targetId: string;
  readonly threadId: string;
  readonly sidecar?: OverlaySidecar;
}): string {
  const { store, targetId, threadId, sidecar } = options;
  const snippet = extractThreadSnippet(store, targetId, threadId);
  if (snippet) return snippet;
  const effectiveSidecar = sidecar ?? readOverlaySidecar(store, targetId);
  const seq = effectiveSidecar.threadExtras[threadId]?.seq;
  if (seq !== undefined) return `Thread #${seq}`;
  return "Thread";
}

function resolveRunLabel(options: {
  readonly store: PairStore;
  readonly targetId: string;
  readonly sidecar: OverlaySidecar;
  readonly runId: string;
  readonly threadId?: string;
  readonly requested?: string;
  readonly existing?: LiveRun;
}): string {
  const { store, targetId, sidecar, runId, threadId, requested, existing } =
    options;
  const trimmed = requested?.trim();
  if (trimmed) return trimmed;
  if (existing?.label) return existing.label;
  if (threadId && runId === formatThreadRunId(threadId)) {
    return resolveThreadRunLabel({ store, targetId, threadId, sidecar });
  }
  return runId === "main" ? "Agent" : runId;
}

function buildUpdatedLiveRun(options: {
  readonly store: PairStore;
  readonly targetId: string;
  readonly sidecar: OverlaySidecar;
  readonly existing?: LiveRun;
  readonly runId: string;
  readonly input: z.output<typeof TargetStatusUpdateInputSchema>;
  readonly now: string;
}): LiveRun {
  const { store, targetId, sidecar, existing, runId, input, now } = options;
  const nextState: LiveRunState = input.state ?? "running";
  const text = typeof input.text === "string" ? input.text.trim() : "";
  const preserveRun =
    existing !== undefined &&
    (existing.state === "running" || nextState !== "running");
  return {
    runId,
    label: resolveRunLabel({
      store,
      targetId,
      sidecar,
      runId,
      threadId: input.threadId,
      requested: input.label,
      existing: preserveRun ? existing : undefined,
    }),
    state: nextState,
    startedAt: preserveRun ? existing.startedAt : now,
    updatedAt: now,
    steps: appendLiveRunStep({
      baseSteps: preserveRun ? existing.steps : [],
      text,
      state: nextState,
      now,
    }),
  };
}

function writeStatusSidecar(options: {
  readonly store: PairStore;
  readonly targetId: string;
  readonly sidecar: OverlaySidecar;
  readonly status?: StatusLine;
  readonly runs: Record<string, LiveRun>;
}): TargetStatusUpdateResult {
  const { store, targetId, sidecar, status, runs } = options;
  const { status: _prevStatus, runs: _prevRuns, ...rest } = sidecar;
  writeOverlaySidecar(store, targetId, {
    ...rest,
    lastEventId: sidecar.lastEventId + 1,
    ...(status ? { status } : {}),
    ...(Object.keys(runs).length > 0 ? { runs } : {}),
  });
  return status ? { status, runs } : { runs };
}

export function broadcastTargetStatus(
  sse: SseBroker,
  targetId: string,
  result: TargetStatusUpdateResult,
): void {
  sse.broadcast("progress:updated", {
    targetId,
    ...(result.status ? { status: result.status } : {}),
    runs: result.runs,
  });
}

function clearTargetStatus(options: {
  readonly store: PairStore;
  readonly targetId: string;
  readonly sidecar: OverlaySidecar;
  readonly input: z.output<typeof TargetStatusUpdateInputSchema>;
  readonly now: string;
}): TargetStatusUpdateResult {
  const { store, targetId, sidecar, input, now } = options;
  if (!input.runId) {
    return writeStatusSidecar({ store, targetId, sidecar, runs: {} });
  }
  const nextRuns: Record<string, LiveRun> = { ...sidecar.runs };
  delete nextRuns[input.runId];
  const status = computeTopLevelStatus({
    targetId,
    ...(input.threadId ? { threadId: input.threadId } : {}),
    runs: nextRuns,
    trimmedText: "",
    now,
  });
  return writeStatusSidecar({
    store,
    targetId,
    sidecar,
    status,
    runs: nextRuns,
  });
}

export function readTargetLiveStatus(
  store: PairStore,
  targetId: string,
): TargetStatusUpdateResult {
  const sidecar = readOverlaySidecar(store, targetId);
  const runs = filterZombieRunningRuns({
    store,
    targetId,
    runs: sidecar.runs,
  });
  const hasRunning = Object.values(runs).some((r) => r.state === "running");
  const status =
    sidecar.status?.state === "running" && !hasRunning
      ? undefined
      : sidecar.status;
  return {
    ...(status ? { status } : {}),
    runs,
  };
}

function resolveEffectiveRunId(
  input: z.output<typeof TargetStatusUpdateInputSchema>,
): string {
  if (input.threadId && (!input.runId || input.runId === "main")) {
    return formatThreadRunId(input.threadId);
  }
  return input.runId ?? "main";
}

function clearCompletedThreadRun(
  deps: { readonly store: PairStore; readonly sse: SseBroker },
  targetId: string,
  threadId: string,
): void {
  const runId = formatThreadRunId(threadId);
  const sidecar = readOverlaySidecar(deps.store, targetId);
  const existing = sidecar.runs?.[runId];
  if (!existing || existing.state !== "done") return;
  updateTargetStatus(deps, targetId, { text: null, runId, threadId });
}

export function recordWakeMilestoneIfLive(
  deps: { readonly store: PairStore; readonly sse: SseBroker },
  targetId: string,
  options?: {
    readonly woke?: boolean;
    readonly threadId?: string;
    readonly pruneCompleted?: boolean;
  },
): void {
  const threadId = options?.threadId;
  if (
    options?.woke === false ||
    deps.store.getTargetLiveness(targetId) !== "live"
  ) {
    if (threadId) clearCompletedThreadRun(deps, targetId, threadId);
    return;
  }
  updateTargetStatus(deps, targetId, {
    text: "Sent to agent",
    state: "running",
    runId: threadId ? formatThreadRunId(threadId) : "main",
    ...(threadId ? { threadId } : {}),
    ...(options?.pruneCompleted ? { pruneCompleted: true } : {}),
  });
}

function extractGuardedThreadId(
  input: z.output<typeof TargetStatusUpdateInputSchema>,
  runId: string,
): string | undefined {
  const explicit = input.threadId?.trim();
  if (explicit) return explicit;
  if (runId.startsWith("thread:")) {
    const tail = runId.slice("thread:".length).trim();
    if (tail) return tail;
  }
  return undefined;
}

function hasUnansweredReviewerMessage(
  store: PairStore,
  targetId: string,
  threadId: string,
): boolean {
  const thread = store.getThread(targetId, threadId);
  if (!thread || thread.state === "resolved") return false;
  return thread.messages.at(-1)?.author === "reviewer";
}

function guardUnansweredThreadDone(options: {
  readonly store: PairStore;
  readonly targetId: string;
  readonly runId: string;
  readonly input: z.output<typeof TargetStatusUpdateInputSchema>;
  readonly trimmedText: string;
}): {
  readonly input: z.output<typeof TargetStatusUpdateInputSchema>;
  readonly trimmedText: string;
  readonly warning?: string;
} {
  const { store, targetId, runId, input, trimmedText } = options;
  if (!input.guardUnansweredThread || input.state !== "done") {
    return { input, trimmedText };
  }
  const threadId = extractGuardedThreadId(input, runId);
  if (!threadId || !hasUnansweredReviewerMessage(store, targetId, threadId)) {
    return { input, trimmedText };
  }
  const nextText = trimmedText || "Preparing reply";
  return {
    input: { ...input, state: "running", text: nextText },
    trimmedText: nextText,
    warning: `Thread ${threadId} still has an unanswered reviewer message. Kept run running because reply_thread marks it done automatically.`,
  };
}

function isStatusClearInput(
  input: z.output<typeof TargetStatusUpdateInputSchema>,
  trimmedText: string,
): boolean {
  if (input.state !== undefined) return false;
  if (input.text === null) return true;
  return typeof input.text === "string" && trimmedText.length === 0;
}

export function persistTargetStatus(
  store: PairStore,
  targetId: string,
  rawInput: TargetStatusUpdateInput,
): TargetStatusUpdateResult {
  const parsedInput = TargetStatusUpdateInputSchema.parse(rawInput);
  const sidecar = readOverlaySidecar(store, targetId);
  const now = new Date().toISOString();
  const rawTrimmedText =
    typeof parsedInput.text === "string" ? parsedInput.text.trim() : "";

  if (isStatusClearInput(parsedInput, rawTrimmedText)) {
    return clearTargetStatus({
      store,
      targetId,
      sidecar,
      input: parsedInput,
      now,
    });
  }

  const runId = resolveEffectiveRunId(parsedInput);
  const { input, trimmedText, warning } = guardUnansweredThreadDone({
    store,
    targetId,
    runId,
    input: parsedInput,
    trimmedText: rawTrimmedText,
  });
  const nowMs = Date.parse(now);
  const currentRuns = filterZombieRunningRuns({
    store,
    targetId,
    runs: sidecar.runs,
    nowMs,
  });
  const nextRun = buildUpdatedLiveRun({
    store,
    targetId,
    sidecar,
    existing: currentRuns[runId],
    runId,
    input,
    now,
  });
  const startingNewMainRound =
    runId === "main" &&
    nextRun.state === "running" &&
    (currentRuns.main?.state !== "running" || input.pruneCompleted === true);
  const nextRuns = pruneCompletedRuns(
    { ...currentRuns, [runId]: nextRun },
    {
      keepRunId: runId,
      pruneAllNonMain: startingNewMainRound,
      nowMs,
    },
  );
  const status = computeTopLevelStatus({
    targetId,
    ...(input.threadId ? { threadId: input.threadId } : {}),
    runs: nextRuns,
    updatedRun: nextRun,
    transitionedState: nextRun.state,
    trimmedText,
    now,
  });
  const persisted = writeStatusSidecar({
    store,
    targetId,
    sidecar,
    status,
    runs: nextRuns,
  });
  return warning ? { ...persisted, warning } : persisted;
}

export function updateTargetStatus(
  deps: {
    readonly store: PairStore;
    readonly sse: SseBroker;
    readonly indexDb?: PairIndexDb;
  },
  targetId: string,
  rawInput: TargetStatusUpdateInput,
): TargetStatusUpdateResult {
  const before = deps.indexDb
    ? readTargetLiveStatus(deps.store, targetId).runs
    : undefined;
  const persisted = persistTargetStatus(deps.store, targetId, rawInput);
  broadcastTargetStatus(deps.sse, targetId, persisted);
  if (deps.indexDb && before) {
    syncStoppedRunNotifications(
      { store: deps.store, indexDb: deps.indexDb, sse: deps.sse },
      targetId,
      { before, after: persisted.runs },
    );
  }
  return persisted;
}
