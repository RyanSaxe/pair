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
  updateOverlaySidecar,
} from "./target-state.ts";

const MAX_LIVE_RUN_STEPS = 20;
const MAX_COMPLETED_NON_MAIN_RUNS = 6;
const STALE_COMPLETED_RUN_MS = 10 * 60_000;
const MAX_THREAD_SNIPPET_CHARS = 36;

export const formatThreadRunId = (threadId: string): string =>
  `thread:${threadId}`;

const lastStepText = (run?: LiveRun): string | undefined =>
  run?.steps.at(-1)?.text;

function transitionRunningSteps(
  steps: readonly LiveRunStep[],
  nextStatus: LiveRunState,
): LiveRunStep[] {
  return steps.map((s) =>
    s.status === "running" ? { text: s.text, at: s.at, status: nextStatus } : s,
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
  const prev = baseSteps.at(-1);
  if (prev?.text === text) {
    return [
      ...baseSteps.slice(0, -1),
      { text: prev.text, at: now, status: state },
    ].slice(-MAX_LIVE_RUN_STEPS);
  }
  return [
    ...transitionRunningSteps(baseSteps, "done"),
    { text, at: now, status: state },
  ].slice(-MAX_LIVE_RUN_STEPS);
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
  const completed: LiveRun[] = [];
  for (const [id, run] of Object.entries(runs)) {
    if (id === keepRunId || run.state === "running") kept[id] = run;
    else if (!pruneAllNonMain && !isStaleCompletedRun(run, nowMs)) {
      completed.push(run);
    }
  }
  for (const run of completed
    .toSorted((a, b) => b.updatedAt.localeCompare(a.updatedAt))
    .slice(0, MAX_COMPLETED_NON_MAIN_RUNS)) {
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

function pickActiveStatusText(
  activeRuns: readonly LiveRun[],
  updatedRun?: LiveRun,
): string {
  if (updatedRun?.state === "running") {
    const own = lastStepText(updatedRun);
    if (own) return own;
  }
  let latest = activeRuns[0];
  for (const run of activeRuns) {
    if (latest && run.updatedAt >= latest.updatedAt) latest = run;
  }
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
    updatedRun?.state === "running" ? updatedRun : activeRuns.at(-1);
  return chosen?.runId.startsWith("thread:")
    ? chosen.runId.slice("thread:".length)
    : targetId;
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
  return collapsed.length <= MAX_THREAD_SNIPPET_CHARS
    ? collapsed
    : `${collapsed.slice(0, MAX_THREAD_SNIPPET_CHARS - 1).trimEnd()}…`;
}

function readThreadSnippet(
  store: PairStore,
  targetId: string,
  threadId: string,
): string {
  const thread = store.getThread(targetId, threadId);
  if (!thread) return "";
  const raw = thread.title?.trim() ?? thread.messages[0]?.text?.trim() ?? "";
  return raw ? truncateThreadSnippet(raw) : "";
}

function resolveThreadRunLabel(options: {
  readonly store: PairStore;
  readonly targetId: string;
  readonly threadId: string;
  readonly sidecar?: OverlaySidecar;
}): string {
  const { store, targetId, threadId, sidecar } = options;
  const snippet = readThreadSnippet(store, targetId, threadId);
  if (snippet) return snippet;
  const seq = (sidecar ?? readOverlaySidecar(store, targetId)).threadExtras[
    threadId
  ]?.seq;
  return seq === undefined ? "Thread" : `Thread #${seq}`;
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
  readonly status?: StatusLine;
  readonly runs: Record<string, LiveRun>;
}): TargetStatusUpdateResult {
  const { store, targetId, status, runs } = options;
  updateOverlaySidecar(store, targetId, (sidecar) => {
    const { status: _s, runs: _r, ...rest } = sidecar;
    return {
      ...rest,
      lastEventId: sidecar.lastEventId + 1,
      ...(status ? { status } : {}),
      ...(Object.keys(runs).length > 0 ? { runs } : {}),
    };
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

export function readTargetLiveStatus(
  store: PairStore,
  targetId: string,
): TargetStatusUpdateResult {
  const sidecar = readOverlaySidecar(store, targetId);
  const runs = filterZombieRunningRuns({ store, targetId, runs: sidecar.runs });
  const hasRunning = Object.values(runs).some((r) => r.state === "running");
  const status =
    sidecar.status?.state === "running" && !hasRunning
      ? undefined
      : sidecar.status;
  return { ...(status ? { status } : {}), runs };
}

function clearCompletedThreadRun(
  deps: { readonly store: PairStore; readonly sse: SseBroker },
  targetId: string,
  threadId: string,
): void {
  const runId = formatThreadRunId(threadId);
  if (
    readOverlaySidecar(deps.store, targetId).runs?.[runId]?.state === "done"
  ) {
    updateTargetStatus(deps, targetId, { text: null, runId, threadId });
  }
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

function resolveGuardedThreadId(
  input: z.output<typeof TargetStatusUpdateInputSchema>,
  runId: string,
): string | undefined {
  const explicit = input.threadId?.trim();
  if (explicit) return explicit;
  return runId.startsWith("thread:")
    ? runId.slice("thread:".length).trim() || undefined
    : undefined;
}

function hasUnansweredReviewerMessage(
  store: PairStore,
  targetId: string,
  threadId: string,
): boolean {
  const thread = store.getThread(targetId, threadId);
  return Boolean(
    thread &&
    thread.state !== "resolved" &&
    thread.messages.at(-1)?.author === "reviewer",
  );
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
  const threadId = resolveGuardedThreadId(input, runId);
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

function clearTargetStatus(options: {
  readonly store: PairStore;
  readonly targetId: string;
  readonly sidecar: OverlaySidecar;
  readonly input: z.output<typeof TargetStatusUpdateInputSchema>;
  readonly now: string;
}): TargetStatusUpdateResult {
  const { store, targetId, sidecar, input, now } = options;
  if (!input.runId) return writeStatusSidecar({ store, targetId, runs: {} });
  const nextRuns: Record<string, LiveRun> = { ...sidecar.runs };
  delete nextRuns[input.runId];
  return writeStatusSidecar({
    store,
    targetId,
    status: computeTopLevelStatus({
      targetId,
      ...(input.threadId ? { threadId: input.threadId } : {}),
      runs: nextRuns,
      trimmedText: "",
      now,
    }),
    runs: nextRuns,
  });
}

function isStatusClearInput(
  input: z.output<typeof TargetStatusUpdateInputSchema>,
  trimmedText: string,
): boolean {
  return (
    input.state === undefined &&
    (input.text === null ||
      (typeof input.text === "string" && trimmedText.length === 0))
  );
}

function resolveEffectiveRunId(
  input: z.output<typeof TargetStatusUpdateInputSchema>,
): string {
  return input.threadId && (!input.runId || input.runId === "main")
    ? formatThreadRunId(input.threadId)
    : (input.runId ?? "main");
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
  const startingNewMainRun =
    runId === "main" &&
    nextRun.state === "running" &&
    (currentRuns.main?.state !== "running" || input.pruneCompleted === true);
  const nextRuns = pruneCompletedRuns(
    { ...currentRuns, [runId]: nextRun },
    { keepRunId: runId, pruneAllNonMain: startingNewMainRun, nowMs },
  );
  const persisted = writeStatusSidecar({
    store,
    targetId,
    status: computeTopLevelStatus({
      targetId,
      ...(input.threadId ? { threadId: input.threadId } : {}),
      runs: nextRuns,
      updatedRun: nextRun,
      transitionedState: nextRun.state,
      trimmedText,
      now,
    }),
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
