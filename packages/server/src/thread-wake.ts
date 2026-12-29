import {
  deriveLiveness,
  type AgentLease,
  type FeedbackBatch,
  type Thread,
} from "@ryansaxe/pair-protocol";
import type { DeliveryReceipt } from "@ryansaxe/pair-protocol/overlay-types";
import {
  AgentCliSchema,
  detectCurrentAgent,
  findAgent,
  findAgentInDefaultDirReadOnly,
  isWakeOff,
  wakeAgent,
} from "@ryansaxe/pair-wake";
import type { AgentIdentity, WakeResult } from "@ryansaxe/pair-wake";
import { LruCache } from "./compiler/lru.ts";
import type { PairIndexDb } from "./index-db.ts";
import type { SseBroker } from "./sse.ts";
import type { PairStore } from "./storage.ts";
import { readOverlaySidecar, updateOverlaySidecar } from "./target-state.ts";
import { buildThreadSearchDocument, shouldIndexThread } from "./thread-meta.ts";

interface TargetWakeContext {
  readonly store: PairStore;
  readonly configDir: string;
  readonly env: NodeJS.ProcessEnv;
}

interface ThreadWakeContext extends TargetWakeContext {
  readonly indexDb: PairIndexDb;
  readonly markedReadIds: Set<string>;
  readonly sse?: SseBroker;
}

function notificationMatchesThread(href: string, threadId: string): boolean {
  try {
    const parsed = new URL(href, "http://127.0.0.1");
    if (parsed.searchParams.get("thread") === threadId) return true;
    const enc = encodeURIComponent(threadId);
    return (
      parsed.hash === `#${threadId}` ||
      parsed.hash === `#${enc}` ||
      parsed.hash === `#thread=${threadId}` ||
      parsed.hash === `#thread=${enc}`
    );
  } catch {
    return false;
  }
}

export function markThreadNotificationsRead(
  ctx: ThreadWakeContext,
  targetId: string,
  threadId: string,
): void {
  for (const item of ctx.store.listNotifications()) {
    if (!item.unread || item.targetId !== targetId) continue;
    if (!notificationMatchesThread(item.href, threadId)) continue;
    ctx.markedReadIds.add(item.id);
    ctx.store.markNotificationRead(item.id);
    ctx.indexDb.markRead(item.id);
    ctx.sse?.broadcast("notification:read", { id: item.id });
  }
}

function resolveTargetWakeLease(
  store: PairStore,
  targetId: string,
  thread?: Thread,
): AgentLease | null {
  if (thread?.lease && deriveLiveness({ lease: thread.lease }) === "live") {
    return thread.lease;
  }
  return (
    store.getArtifact(targetId)?.lease ??
    store.getCollection(targetId)?.lease ??
    thread?.lease ??
    null
  );
}

export function resolveReplyText(options: {
  readonly thread: Thread;
  readonly rawText: string;
  readonly selectedOptionId?: string;
}): string {
  const { thread, rawText, selectedOptionId } = options;
  if (rawText.trim().length > 0 || !selectedOptionId) return rawText;
  return (
    thread.options?.find((opt) => opt.id === selectedOptionId)?.label ??
    selectedOptionId
  );
}

function formatStatusReminder(targetId: string, threadId?: string): string {
  const args = threadId
    ? `targetId: ${JSON.stringify(targetId)}, threadId: ${JSON.stringify(threadId)}, text: "<phase>"`
    : `targetId: ${JSON.stringify(targetId)}, text: "<phase>"`;
  return ` If work takes more than a few seconds, report progress with set_status({ ${args} }).`;
}

export function formatPingRunMessage(
  targetId: string,
  runId: string,
  threadId: string | undefined,
): string {
  const statusCall = threadId
    ? `set_status({ targetId: ${JSON.stringify(targetId)}, threadId: ${JSON.stringify(threadId)}, text: "<current phase>" })`
    : `set_status({ targetId: ${JSON.stringify(targetId)}, runId: ${JSON.stringify(runId)}, text: "<current phase>" })`;
  return `Reviewer requested a brief progress update on run ${runId} for target ${targetId}. Do not post in any review thread; call ${statusCall}.`;
}

export function formatThreadReplyWakeMessage(options: {
  readonly targetId: string;
  readonly thread: Thread;
  readonly text: string;
  readonly selectedOptionId?: string;
}): string {
  const { targetId, thread, text, selectedOptionId } = options;
  const label = thread.title ?? thread.anchor.label ?? thread.id;
  const optionPart = selectedOptionId ? ` [selected: ${selectedOptionId}]` : "";
  const preview = text.trim().slice(0, 160);
  const bodyPart = preview ? ` "${preview}"` : "";
  return `Reviewer replied to thread ${thread.id} on target ${targetId} (${label})${optionPart}:${bodyPart} Read with read_thread({ targetId: "${targetId}", threadId: "${thread.id}" }) and respond with reply_thread.${formatStatusReminder(targetId, thread.id)}`;
}

export function formatNewThreadWakeMessage(options: {
  readonly targetId: string;
  readonly thread: Thread;
  readonly text: string;
}): string {
  const { targetId, thread, text } = options;
  const preview = text.trim().slice(0, 160);
  const bodyPart = preview ? `: "${preview}"` : "";
  return `Reviewer started thread ${thread.id} on target ${targetId}${bodyPart}. Read with read_thread({ targetId: "${targetId}", threadId: "${thread.id}" }) and respond with reply_thread.${formatStatusReminder(targetId, thread.id)}`;
}

export function formatSubmissionWakeMessage(options: {
  readonly targetId: string;
  readonly batch: FeedbackBatch;
}): string {
  const { targetId, batch } = options;
  const intentPart = batch.intent ? ` [${batch.intent}]` : "";
  const preview = batch.summary?.trim().slice(0, 160) ?? "";
  const summaryPart = preview ? `: "${preview}"` : "";
  return `Reviewer sent feedback batch ${batch.id} on target ${targetId} (${batch.items.length} item(s))${intentPart}${summaryPart}. Read with read_feedback({ targetId: "${targetId}" }) and respond with reply_feedback.${formatStatusReminder(targetId)}`;
}

function leaseToFallbackIdentity(lease: AgentLease): AgentIdentity {
  const parsedCli = AgentCliSchema.safeParse(lease.cli);
  const prefix = `${lease.cli}:`;
  const id = lease.holderId.startsWith(prefix)
    ? lease.holderId.slice(prefix.length)
    : lease.holderId;
  return {
    cli: parsedCli.success ? parsedCli.data : "generic",
    id: id || lease.holderId,
    ...(lease.pid === undefined ? {} : { pid: lease.pid }),
  };
}

export function wakeResultToDeliveryReceipt(
  result: WakeResult | null,
  hasLease: boolean,
): DeliveryReceipt {
  const updatedAt = new Date().toISOString();
  if (!hasLease) {
    return {
      state: "wake_unavailable",
      reason: "No active agent connected.",
      updatedAt,
    };
  }
  if (!result) {
    return {
      state: "wake_failed",
      reason: "Couldn't reach the agent.",
      updatedAt,
    };
  }
  const base = result.cli ? { harness: result.cli, updatedAt } : { updatedAt };
  if (result.ok) return { state: "delivered", ...base };
  if (result.mode === "unavailable") {
    return {
      state: "wake_unavailable",
      reason: result.reason ?? "Agent notifications are unavailable.",
      ...base,
    };
  }
  return {
    state: "wake_failed",
    reason: result.reason ?? "Couldn't reach the agent.",
    ...base,
  };
}

function matchCurrentEnvIdentity(
  lease: AgentLease,
  env: NodeJS.ProcessEnv,
): AgentIdentity | null {
  const detected = detectCurrentAgent(env);
  if (!detected || detected.cli !== lease.cli) return null;
  return lease.holderId === detected.id ||
    lease.holderId === `${detected.cli}:${detected.id}`
    ? detected
    : null;
}

function isDefaultAgentsFallbackEnabled(env: NodeJS.ProcessEnv): boolean {
  if (isWakeOff(env)) return false;
  const disabled =
    env.PAIR_DISABLE_DEFAULT_AGENTS_FALLBACK?.trim().toLowerCase();
  return disabled !== "1" && disabled !== "true";
}

async function lookupAgentWithBareId(
  lease: AgentLease,
  lookup: (query: string) => ReturnType<typeof findAgent>,
): ReturnType<typeof findAgent> {
  const direct = await lookup(lease.holderId);
  if (direct) return direct;
  const prefix = `${lease.cli}:`;
  return lease.holderId.startsWith(prefix)
    ? lookup(lease.holderId.slice(prefix.length))
    : null;
}

async function resolveWakeTarget(
  lease: AgentLease,
  wakeOpts: {
    readonly stateDir: string;
    readonly configDir: string;
    readonly env: NodeJS.ProcessEnv;
  },
): Promise<AgentIdentity | NonNullable<Awaited<ReturnType<typeof findAgent>>>> {
  try {
    const primary = await lookupAgentWithBareId(lease, (q) =>
      findAgent(q, wakeOpts),
    );
    if (primary) return primary;
    if (isDefaultAgentsFallbackEnabled(wakeOpts.env)) {
      const fallback = await lookupAgentWithBareId(lease, (q) =>
        findAgentInDefaultDirReadOnly(q, wakeOpts),
      );
      if (fallback) return fallback;
    }
  } catch {
    // Fall through to env or bare lease fallback.
  }
  return (
    matchCurrentEnvIdentity(lease, wakeOpts.env) ??
    leaseToFallbackIdentity(lease)
  );
}

export async function wakeTargetWithMessage(
  ctx: TargetWakeContext,
  options: {
    readonly targetId: string;
    readonly message: string;
    readonly thread?: Thread;
    readonly lease?: AgentLease | null;
  },
): Promise<{ readonly result: WakeResult | null; readonly hasLease: boolean }> {
  const lease =
    options.lease ??
    resolveTargetWakeLease(ctx.store, options.targetId, options.thread);
  if (!lease) return { result: null, hasLease: false };
  const wakeOpts = {
    stateDir: ctx.store.stateDir,
    configDir: ctx.configDir,
    env: ctx.env,
  };
  const resolvedTarget = await resolveWakeTarget(lease, wakeOpts);
  try {
    return {
      result: await wakeAgent(resolvedTarget, options.message, wakeOpts),
      hasLease: true,
    };
  } catch {
    return { result: null, hasLease: true };
  }
}

function findThreadDeliveryMessageId(
  thread: Thread | null | undefined,
  requestedId?: string,
): string | undefined {
  if (requestedId) return requestedId;
  if (!thread) return undefined;
  for (let i = thread.messages.length - 1; i >= 0; i -= 1) {
    if (thread.messages[i]?.author === "reviewer") {
      return thread.messages[i]?.id;
    }
  }
  return thread.messages.at(-1)?.id;
}

export function persistCreatedThreadExtra(
  store: PairStore,
  options: {
    readonly targetId: string;
    readonly threadId: string;
    readonly includeInReview: boolean;
    readonly anchor: NonNullable<
      ReturnType<typeof readOverlaySidecar>["threadExtras"][string]
    >["anchor"];
    readonly firstMsgId?: string;
    readonly delivery: DeliveryReceipt;
  },
): void {
  const { targetId, threadId, includeInReview, anchor, firstMsgId, delivery } =
    options;
  updateOverlaySidecar(store, targetId, (sidecar) => {
    const prev = sidecar.threadExtras[threadId] ?? {};
    const seq = prev.seq ?? sidecar.nextSeq;
    const nextSeq =
      prev.seq === undefined
        ? Math.max(sidecar.nextSeq, seq + 1)
        : sidecar.nextSeq;
    return {
      ...sidecar,
      lastEventId: sidecar.lastEventId + 1,
      nextSeq,
      threadExtras: {
        ...sidecar.threadExtras,
        [threadId]: {
          ...prev,
          seq,
          includeInReview,
          anchor,
          ...(firstMsgId
            ? { messageDeliveries: { [firstMsgId]: delivery } }
            : {}),
        },
      },
    };
  });
}

export function persistThreadMessageDelivery(
  store: PairStore,
  targetId: string,
  options: {
    readonly threadId: string;
    readonly thread?: Thread | null;
    readonly messageId?: string;
    readonly receipt: DeliveryReceipt;
  },
): void {
  const messageId = findThreadDeliveryMessageId(
    options.thread,
    options.messageId,
  );
  updateOverlaySidecar(store, targetId, (sidecar) => {
    const prev = sidecar.threadExtras[options.threadId] ?? {};
    return {
      ...sidecar,
      lastEventId: sidecar.lastEventId + 1,
      threadExtras: messageId
        ? {
            ...sidecar.threadExtras,
            [options.threadId]: {
              ...prev,
              messageDeliveries: {
                ...prev.messageDeliveries,
                [messageId]: options.receipt,
              },
            },
          }
        : sidecar.threadExtras,
    };
  });
}

export function persistSubmissionDelivery(
  store: PairStore,
  targetId: string,
  options: { readonly submissionId: string; readonly receipt: DeliveryReceipt },
): void {
  updateOverlaySidecar(store, targetId, (sidecar) => {
    const prev = sidecar.submissionExtras[options.submissionId];
    if (!prev) return null;
    return {
      ...sidecar,
      lastEventId: sidecar.lastEventId + 1,
      submissionExtras: {
        ...sidecar.submissionExtras,
        [options.submissionId]: { ...prev, delivery: options.receipt },
      },
    };
  });
}

const FAST_WAKE_WAIT_MS = 500;
const FAST_WAKE_PENDING = Symbol("fast-wake-pending");
const wasWakeDelivered = (result: WakeResult | null): boolean =>
  result?.ok === true && result.mode === "delivered";

export async function dispatchThreadWakeWithFastWait(
  ctx: ThreadWakeContext,
  options: {
    readonly targetId: string;
    readonly thread: Thread;
    readonly message: string;
    readonly messageId?: string;
    readonly onBackgroundSettled?: (settled: {
      readonly woke: boolean;
      readonly receipt: DeliveryReceipt;
    }) => void;
  },
): Promise<{
  readonly immediateReceipt: DeliveryReceipt;
  readonly woke: boolean;
}> {
  const lease = resolveTargetWakeLease(
    ctx.store,
    options.targetId,
    options.thread,
  );
  if (!lease) {
    return {
      immediateReceipt: wakeResultToDeliveryReceipt(null, false),
      woke: false,
    };
  }
  const wakePromise = wakeTargetWithMessage(ctx, {
    targetId: options.targetId,
    thread: options.thread,
    message: options.message,
    lease,
  });
  let timer: ReturnType<typeof setTimeout> | undefined;
  const raced = await Promise.race([
    wakePromise,
    new Promise<typeof FAST_WAKE_PENDING>((resolve) => {
      timer = setTimeout(() => resolve(FAST_WAKE_PENDING), FAST_WAKE_WAIT_MS);
    }),
  ]);
  if (timer !== undefined) clearTimeout(timer);
  if (raced !== FAST_WAKE_PENDING) {
    return {
      immediateReceipt: wakeResultToDeliveryReceipt(
        raced.result,
        raced.hasLease,
      ),
      woke: wasWakeDelivered(raced.result),
    };
  }
  void wakePromise.then(({ result, hasLease }) => {
    const receipt = wakeResultToDeliveryReceipt(result, hasLease);
    persistThreadMessageDelivery(ctx.store, options.targetId, {
      threadId: options.thread.id,
      thread: options.thread,
      messageId: options.messageId,
      receipt,
    });
    const latest = ctx.store.getThread(options.targetId, options.thread.id);
    options.onBackgroundSettled?.({ woke: wasWakeDelivered(result), receipt });
    if (latest) {
      ctx.sse?.broadcast("thread:updated", {
        targetId: options.targetId,
        thread: latest,
      });
    }
  });
  return {
    immediateReceipt: { state: "waking", updatedAt: new Date().toISOString() },
    woke: false,
  };
}

export function indexAndMarkReplyRead(
  ctx: ThreadWakeContext,
  options: { readonly targetId: string; readonly thread: Thread },
): void {
  if (shouldIndexThread(options.thread)) {
    ctx.indexDb.upsertDocument(
      buildThreadSearchDocument(ctx.store, options.thread),
    );
  }
  markThreadNotificationsRead(ctx, options.targetId, options.thread.id);
}

const clientRequestIds = new LruCache<
  string,
  { readonly threadId: string; readonly messageId?: string }
>(500);

const QUIET_NUDGE_INTERVAL_MS = 60_000;
const QUIET_NUDGE_THRESHOLD_MS = 4 * 60_000;

function sendQuietRunNudge(
  ctx: TargetWakeContext,
  targetId: string,
  runId: string,
): void {
  const threadId = runId.startsWith("thread:")
    ? runId.slice("thread:".length).trim() || undefined
    : undefined;
  const thread = threadId
    ? (ctx.store.getThread(targetId, threadId) ?? undefined)
    : undefined;
  void wakeTargetWithMessage(ctx, {
    targetId,
    thread,
    message: formatPingRunMessage(targetId, runId, threadId),
  });
}

function nudgeQuietRunsForTarget(
  ctx: TargetWakeContext,
  targetId: string,
  nudgedAtByRun: Map<string, string>,
): void {
  const runs = readOverlaySidecar(ctx.store, targetId).runs;
  if (!runs) return;
  const now = Date.now();
  for (const [runId, run] of Object.entries(runs)) {
    if (run.state !== "running") continue;
    const key = `${targetId}\0${runId}`;
    if (nudgedAtByRun.get(key) === run.updatedAt) continue;
    const updatedMs = Date.parse(run.updatedAt);
    if (
      !Number.isFinite(updatedMs) ||
      now - updatedMs < QUIET_NUDGE_THRESHOLD_MS
    ) {
      continue;
    }
    nudgedAtByRun.set(key, run.updatedAt);
    sendQuietRunNudge(ctx, targetId, runId);
  }
}

export function startQuietRunNudgeLoop(ctx: TargetWakeContext): () => void {
  if (isWakeOff(ctx.env)) return () => undefined;
  const nudgedAtByRun = new Map<string, string>();
  const timer = setInterval(() => {
    const ids = new Set<string>();
    for (const col of ctx.store.listCollections()) {
      if (ctx.store.getTargetLiveness(col.id) === "live") ids.add(col.id);
    }
    for (const art of ctx.store.listArtifacts()) {
      if (ctx.store.getTargetLiveness(art.id) === "live") ids.add(art.id);
    }
    for (const targetId of ids) {
      nudgeQuietRunsForTarget(ctx, targetId, nudgedAtByRun);
    }
  }, QUIET_NUDGE_INTERVAL_MS);
  timer.unref();
  return () => clearInterval(timer);
}

export function lookupClientRequest(
  key: string | null,
): { readonly threadId: string; readonly messageId?: string } | undefined {
  return key ? clientRequestIds.get(key) : undefined;
}

export function findCachedThreadMessage(
  thread: Thread,
  reqKey: string | null,
): Thread["messages"][number] | undefined {
  const cachedId = lookupClientRequest(reqKey)?.messageId;
  return cachedId ? thread.messages.find((m) => m.id === cachedId) : undefined;
}

export function rememberClientRequest(
  key: string | null,
  entry: { readonly threadId: string; readonly messageId?: string },
): void {
  if (key) clientRequestIds.set(key, entry);
}
