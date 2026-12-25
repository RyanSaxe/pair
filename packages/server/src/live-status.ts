import {
  TargetStatusUpdateInputSchema,
  type LiveRunState,
  type OverlaySidecar,
  type TargetStatusUpdateInput,
  type TargetStatusUpdateResult,
} from "@ryansaxe/pair-protocol";
import type {
  LiveRun,
  StatusLine,
} from "@ryansaxe/pair-protocol/overlay-types";
import type { z } from "zod";
import {
  appendLiveRunStep,
  computeTopLevelStatus,
  formatThreadRunId,
  pruneCompletedRuns,
} from "./live-status-reduce.ts";
import type { SseBroker } from "./sse.ts";
import type { PairStore } from "./storage.ts";
import { readOverlaySidecar, writeOverlaySidecar } from "./target-state.ts";

export { formatThreadRunId } from "./live-status-reduce.ts";

const MAX_THREAD_SNIPPET_CHARS = 36;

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

function persistAndBroadcastStatus(options: {
  readonly deps: { readonly store: PairStore; readonly sse: SseBroker };
  readonly targetId: string;
  readonly sidecar: OverlaySidecar;
  readonly status?: StatusLine;
  readonly runs: Record<string, LiveRun>;
}): TargetStatusUpdateResult {
  const { deps, targetId, sidecar, status, runs } = options;
  const { status: _prevStatus, runs: _prevRuns, ...rest } = sidecar;
  writeOverlaySidecar(deps.store, targetId, {
    ...rest,
    lastEventId: sidecar.lastEventId + 1,
    ...(status ? { status } : {}),
    ...(Object.keys(runs).length > 0 ? { runs } : {}),
  });
  deps.sse.broadcast("progress:updated", {
    targetId,
    ...(status ? { status } : {}),
    runs,
  });
  return status ? { status, runs } : { runs };
}

function isStatusClearInput(
  input: z.output<typeof TargetStatusUpdateInputSchema>,
  trimmedText: string,
): boolean {
  if (input.state !== undefined) return false;
  if (input.text === null) return true;
  return typeof input.text === "string" && trimmedText.length === 0;
}

function clearTargetStatus(options: {
  readonly deps: { readonly store: PairStore; readonly sse: SseBroker };
  readonly targetId: string;
  readonly sidecar: OverlaySidecar;
  readonly input: z.output<typeof TargetStatusUpdateInputSchema>;
  readonly now: string;
}): TargetStatusUpdateResult {
  const { deps, targetId, sidecar, input, now } = options;
  if (!input.runId) {
    return persistAndBroadcastStatus({ deps, targetId, sidecar, runs: {} });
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
  return persistAndBroadcastStatus({
    deps,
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
  return {
    ...(sidecar.status ? { status: sidecar.status } : {}),
    runs: sidecar.runs ?? {},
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

export function updateTargetStatus(
  deps: { readonly store: PairStore; readonly sse: SseBroker },
  targetId: string,
  rawInput: TargetStatusUpdateInput,
): TargetStatusUpdateResult {
  const parsedInput = TargetStatusUpdateInputSchema.parse(rawInput);
  const sidecar = readOverlaySidecar(deps.store, targetId);
  const now = new Date().toISOString();
  const rawTrimmedText =
    typeof parsedInput.text === "string" ? parsedInput.text.trim() : "";

  if (isStatusClearInput(parsedInput, rawTrimmedText)) {
    return clearTargetStatus({
      deps,
      targetId,
      sidecar,
      input: parsedInput,
      now,
    });
  }

  const runId = resolveEffectiveRunId(parsedInput);
  const { input, trimmedText, warning } = guardUnansweredThreadDone({
    store: deps.store,
    targetId,
    runId,
    input: parsedInput,
    trimmedText: rawTrimmedText,
  });
  const currentRuns = sidecar.runs ?? {};
  const nextRun = buildUpdatedLiveRun({
    store: deps.store,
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
      nowMs: Date.parse(now),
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
  const persisted = persistAndBroadcastStatus({
    deps,
    targetId,
    sidecar,
    status,
    runs: nextRuns,
  });
  return warning ? { ...persisted, warning } : persisted;
}
