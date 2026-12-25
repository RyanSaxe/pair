import { randomUUID } from "node:crypto";
import {
  NotificationItemSchema,
  resolveNamespace,
} from "@ryansaxe/pair-protocol";
import type {
  NotificationAttention,
  NotificationCategory,
  NotificationItem,
  Thread,
} from "@ryansaxe/pair-protocol";
import type { LiveRun } from "@ryansaxe/pair-protocol/overlay-types";
import type { PairIndexDb } from "./index-db.ts";
import type { SseBroker } from "./sse.ts";
import type { PairStore } from "./storage.ts";
import { resolveThreadMeta } from "./thread-meta.ts";

export interface TargetNotificationHub {
  readonly store: PairStore;
  readonly indexDb: PairIndexDb;
  readonly sse: SseBroker;
}

export interface CreateTargetNotificationOptions {
  readonly targetId: string;
  readonly title: string;
  readonly summary: string;
  readonly category: NotificationCategory;
  readonly attention?: NotificationAttention;
  readonly groupKey?: string;
  readonly threadId?: string;
  readonly statusLabel?: string;
  readonly unread?: boolean;
  readonly fragment?: string;
  readonly thread?: Thread;
  readonly href?: string;
  readonly fallbackHref?: string;
  readonly namespace?: string;
  readonly providerId?: string;
}

function resolveTargetMeta(
  hub: TargetNotificationHub,
  targetId: string,
): {
  readonly baseHref: string;
  readonly providerId: string;
  readonly namespace: string;
} {
  const artifact = hub.store.getArtifact(targetId);
  if (artifact) {
    return {
      baseHref: `/a/${targetId}`,
      providerId: artifact.providerId,
      namespace: resolveNamespace(artifact.namespace, artifact.providerId),
    };
  }
  const collection = hub.store.getCollection(targetId);
  if (collection) {
    return {
      baseHref: collection.baseHref ?? `/s/${targetId}`,
      providerId: collection.providerId,
      namespace: resolveNamespace(collection.namespace, collection.providerId),
    };
  }
  return {
    baseHref: `/a/${targetId}`,
    providerId: "artifact",
    namespace: "artifact",
  };
}

function resolveTargetNotificationDefaults(
  hub: TargetNotificationHub,
  options: CreateTargetNotificationOptions,
): {
  readonly href: string;
  readonly fallbackHref: string;
  readonly providerId: string;
  readonly namespace: string;
} {
  if (options.thread) {
    const meta = resolveThreadMeta(hub.store, options.thread);
    return {
      href: meta.href,
      fallbackHref: meta.fallbackHref,
      providerId: meta.providerId,
      namespace: meta.namespace,
    };
  }
  const meta = resolveTargetMeta(hub, options.targetId);
  return {
    href: options.fragment
      ? `${meta.baseHref}#${options.fragment}`
      : meta.baseHref,
    fallbackHref: meta.baseHref,
    providerId: meta.providerId,
    namespace: meta.namespace,
  };
}

export function createTargetNotification(
  hub: TargetNotificationHub,
  options: CreateTargetNotificationOptions,
): NotificationItem {
  const defaults = resolveTargetNotificationDefaults(hub, options);
  const item = NotificationItemSchema.parse({
    id: `notif-${randomUUID().slice(0, 12)}`,
    providerId: options.providerId ?? defaults.providerId,
    namespace: options.namespace ?? defaults.namespace,
    targetId: options.targetId,
    title: options.title,
    summary: options.summary.trim() || options.title,
    category: options.category,
    attention: options.attention,
    groupKey: options.groupKey,
    threadId: options.threadId,
    statusLabel: options.statusLabel,
    href: options.href ?? defaults.href,
    fallbackHref: options.fallbackHref ?? defaults.fallbackHref,
    unread: options.unread ?? true,
    createdAt: new Date().toISOString(),
  });
  hub.store.saveNotification(item);
  hub.indexDb.upsertNotification(item);
  hub.sse.broadcast("notification:created", item);
  return item;
}

const STOPPED_RUN_CATEGORY = "stopped-run";

export function formatRunGroupKey(runId: string): string {
  return `run:${runId}`;
}

function extractRunThreadId(runId: string): string | undefined {
  if (!runId.startsWith("thread:")) return undefined;
  const tail = runId.slice("thread:".length).trim();
  return tail || undefined;
}

function settleStoppedRun(options: {
  readonly hub: TargetNotificationHub;
  readonly targetId: string;
  readonly groupKey: string;
  readonly statusLabel: string;
}): void {
  const { hub, targetId, groupKey, statusLabel } = options;
  const open = hub.store
    .listNotifications()
    .filter(
      (item) =>
        item.category === STOPPED_RUN_CATEGORY &&
        item.targetId === targetId &&
        item.groupKey === groupKey &&
        (item.attention === "review" || item.unread),
    );
  for (const item of open) {
    const settled: NotificationItem = {
      ...item,
      attention: "quiet",
      statusLabel,
      unread: false,
    };
    hub.store.saveNotification(settled);
    hub.indexDb.upsertNotification(settled);
    hub.sse.broadcast("notification:read", { id: item.id, targetId });
  }
}

function notifyStoppedRun(options: {
  readonly hub: TargetNotificationHub;
  readonly targetId: string;
  readonly runId: string;
  readonly run: LiveRun;
}): void {
  const { hub, targetId, runId, run } = options;
  const groupKey = formatRunGroupKey(runId);
  settleStoppedRun({ hub, targetId, groupKey, statusLabel: "Replaced" });
  const threadId = extractRunThreadId(runId);
  createTargetNotification(hub, {
    targetId,
    title: `Stopped: ${run.label}`,
    summary: run.steps.at(-1)?.text ?? "Stopped with an error",
    category: STOPPED_RUN_CATEGORY,
    attention: "review",
    groupKey,
    ...(threadId ? { threadId } : {}),
    statusLabel: "Stopped",
    fragment: `run=${encodeURIComponent(runId)}`,
  });
}

/**
 * Surfaces a review-attention notification when a run enters error/stopped
 * state, and settles it once that run resumes, completes, or is cleared.
 */
export function syncStoppedRunNotifications(
  hub: TargetNotificationHub,
  targetId: string,
  runs: {
    readonly before: Readonly<Record<string, LiveRun>>;
    readonly after: Readonly<Record<string, LiveRun>>;
  },
): void {
  const allRunIds = new Set([
    ...Object.keys(runs.before),
    ...Object.keys(runs.after),
  ]);
  for (const runId of allRunIds) {
    const wasStopped = runs.before[runId]?.state === "error";
    const afterRun = runs.after[runId];
    const isStopped = afterRun?.state === "error";
    if (wasStopped === isStopped) continue;
    if (isStopped && afterRun) {
      notifyStoppedRun({ hub, targetId, runId, run: afterRun });
    } else {
      settleStoppedRun({
        hub,
        targetId,
        groupKey: formatRunGroupKey(runId),
        statusLabel: afterRun?.state === "done" ? "Done" : "Cleared",
      });
    }
  }
}
