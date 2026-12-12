import type { AgentLease, Thread } from "@ryansaxe/pair-protocol";
import { AgentCliSchema, findAgent, wakeAgent } from "@ryansaxe/pair-wake";
import type { AgentIdentity, WakeResult } from "@ryansaxe/pair-wake";
import type { PairIndexDb } from "./index-db.ts";
import type { PairStore } from "./storage.ts";
import { buildThreadSearchDocument, shouldIndexThread } from "./thread-meta.ts";

export interface ThreadWakeContext {
  readonly store: PairStore;
  readonly indexDb: PairIndexDb;
  readonly configDir: string;
  readonly env: NodeJS.ProcessEnv;
  readonly markedReadIds: Set<string>;
}

function notificationMatchesThread(href: string, threadId: string): boolean {
  try {
    const parsed = new URL(href, "http://127.0.0.1");
    if (parsed.searchParams.get("thread") === threadId) return true;
    const hash = parsed.hash;
    const encoded = encodeURIComponent(threadId);
    return (
      hash === `#${threadId}` ||
      hash === `#${encoded}` ||
      hash === `#thread=${threadId}` ||
      hash === `#thread=${encoded}`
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
  const notifications = ctx.store.listNotifications();
  for (const item of notifications) {
    if (!item.unread || item.targetId !== targetId) continue;
    if (!notificationMatchesThread(item.href, threadId)) continue;
    ctx.markedReadIds.add(item.id);
    ctx.store.markNotificationRead(item.id);
    ctx.indexDb.markRead(item.id);
  }
}

export function resolveThreadWakeLease(
  store: PairStore,
  targetId: string,
  thread: Thread,
): AgentLease | null {
  if (thread.lease) return thread.lease;
  const artifactLease = store.getArtifact(targetId)?.lease;
  if (artifactLease) return artifactLease;
  return store.getCollection(targetId)?.lease ?? null;
}

export function resolveReplyText(options: {
  readonly thread: Thread;
  readonly rawText: string;
  readonly selectedOptionId?: string;
}): string {
  const { thread, rawText, selectedOptionId } = options;
  if (rawText.trim().length > 0) return rawText;
  if (!selectedOptionId) return rawText;
  const matched = thread.options?.find((opt) => opt.id === selectedOptionId);
  return matched?.label ?? selectedOptionId;
}

function formatThreadReplyWakeMessage(options: {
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
  return `Reviewer replied to thread ${thread.id} on target ${targetId} (${label})${optionPart}:${bodyPart} Read with read_thread({ targetId: "${targetId}", threadId: "${thread.id}" }) and respond with reply_thread.`;
}

function leaseToFallbackIdentity(lease: AgentLease): AgentIdentity {
  const parsedCli = AgentCliSchema.safeParse(lease.cli);
  return {
    cli: parsedCli.success ? parsedCli.data : "generic",
    id: lease.holderId,
    ...(lease.pid === undefined ? {} : { pid: lease.pid }),
  };
}

export async function wakeTargetAgent(
  ctx: ThreadWakeContext,
  options: {
    readonly targetId: string;
    readonly thread: Thread;
    readonly text: string;
    readonly selectedOptionId?: string;
  },
): Promise<WakeResult | null> {
  const lease = resolveThreadWakeLease(
    ctx.store,
    options.targetId,
    options.thread,
  );
  if (!lease) return null;

  const wakeOpts = {
    stateDir: ctx.store.stateDir,
    configDir: ctx.configDir,
    env: ctx.env,
  };
  let target: AgentIdentity | Awaited<ReturnType<typeof findAgent>> = null;
  try {
    target = await findAgent(lease.holderId, wakeOpts);
  } catch {
    target = null;
  }
  const resolvedTarget = target ?? leaseToFallbackIdentity(lease);
  const message = formatThreadReplyWakeMessage(options);
  try {
    return await wakeAgent(resolvedTarget, message, wakeOpts);
  } catch {
    return null;
  }
}

export async function handleReviewerThreadReplyEffects(
  ctx: ThreadWakeContext,
  options: {
    readonly targetId: string;
    readonly thread: Thread;
    readonly text: string;
    readonly selectedOptionId?: string;
  },
): Promise<WakeResult | null> {
  if (shouldIndexThread(options.thread)) {
    ctx.indexDb.upsertDocument(
      buildThreadSearchDocument(ctx.store, options.thread),
    );
  }
  markThreadNotificationsRead(ctx, options.targetId, options.thread.id);
  return wakeTargetAgent(ctx, options);
}
