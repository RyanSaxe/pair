/**
 * Pure Bell inbox helpers: unified unread counting, substantive-reply
 * detection, and safe notification payload parsing.
 */
import type { NotificationItem } from "@ryansaxe/pair-protocol";
import type {
  DeliveryReceipt,
  FeedbackState,
  OverlayConfig,
  Thread,
} from "@ryansaxe/pair-protocol/overlay-types";
import {
  readList,
  readNonEmptyString,
  readStringOr,
  toRecord,
} from "../lib/decode.ts";
import type { WakeRetryRequest } from "../transport.ts";
import { readStorageJson, writeStorageJson } from "./storage.ts";

export function resolveHubBase(
  config: Pick<OverlayConfig, "hubBase" | "apiBase">,
): string {
  if (config.hubBase) return config.hubBase.replace(/\/+$/, "");
  if (/^https?:\/\//i.test(config.apiBase)) {
    try {
      return new URL(config.apiBase).origin;
    } catch {
      return "";
    }
  }
  return "";
}

export const isOriginRelativeHref = (href: string): boolean =>
  href.startsWith("/") && !href.startsWith("//");

export interface UnifiedInboxThreadInput {
  readonly id: string;
  readonly targetId: string;
  readonly resolved: boolean;
  readonly unread: boolean;
}

function notifHrefMatchesThreadId(href: string, id: string): boolean {
  try {
    const { searchParams, hash } = new URL(href, "http://127.0.0.1");
    const encoded = encodeURIComponent(id);
    return (
      searchParams.get("thread") === id ||
      [id, encoded, `thread=${id}`, `thread=${encoded}`].includes(hash.slice(1))
    );
  } catch {
    return false;
  }
}

export function reconcileMarkedReadNotifications(
  items: readonly NotificationItem[],
  markedReadIds: Set<string>,
): NotificationItem[] {
  if (markedReadIds.size === 0) return [...items];
  return items.map((item) => {
    if (!markedReadIds.has(item.id)) return item;
    if (!item.unread) {
      markedReadIds.delete(item.id);
      return item;
    }
    return { ...item, unread: false };
  });
}

export const notificationMatchesThread = (
  notif: Pick<NotificationItem, "id" | "href">,
  threadIds: ReadonlySet<string>,
): boolean =>
  threadIds.has(notif.id) ||
  [...threadIds].some((id) => notifHrefMatchesThreadId(notif.href, id));

/** Unread threads, plus unread notifications that aren't about one of them. */
export function countUnifiedInboxItems(options: {
  readonly threads: readonly UnifiedInboxThreadInput[];
  readonly notifications: readonly NotificationItem[];
}): number {
  const { threads, notifications } = options;
  const threadIds = new Set(threads.map((t) => t.id));
  return (
    threads.filter((t) => !t.resolved && t.unread).length +
    notifications.filter(
      (n) => n.unread && !notificationMatchesThread(n, threadIds),
    ).length
  );
}

export function hasSubstantiveContent(
  msg:
    | {
        readonly markdown?: string;
        readonly html?: string;
        readonly tsx?: string;
        readonly attachments?: readonly unknown[];
        readonly sources?: readonly unknown[];
        readonly steps?: readonly unknown[];
      }
    | undefined,
): boolean {
  if (!msg) return false;
  return (
    [msg.markdown, msg.html, msg.tsx].some((part) => part?.trim()) ||
    [msg.attachments, msg.sources, msg.steps].some((list) => list?.length)
  );
}

function parseNotificationItem(raw: unknown): NotificationItem | null {
  const rec = toRecord(raw);
  if (!rec) return null;
  const id = readNonEmptyString(rec, "id");
  const targetId = readNonEmptyString(rec, "targetId");
  const title = readNonEmptyString(rec, "title");
  const href = readNonEmptyString(rec, "href");
  if (!id || !targetId || !title || !href) return null;
  const rawFallback = readStringOr(rec, "fallbackHref", href);
  const fallbackHref = isOriginRelativeHref(rawFallback) ? rawFallback : "/";
  return {
    id,
    providerId: readStringOr(rec, "providerId", "hub"),
    namespace: readStringOr(rec, "namespace", "default"),
    targetId,
    title,
    summary: readStringOr(rec, "summary", title),
    category: readNonEmptyString(rec, "category") ?? "status",
    href: isOriginRelativeHref(href) ? href : fallbackHref,
    fallbackHref,
    unread: rec.unread !== false,
    createdAt: readStringOr(rec, "createdAt", new Date().toISOString()),
  };
}

export function parseNotificationListPayload(
  raw: unknown,
): NotificationItem[] | null {
  const list = Array.isArray(raw) ? raw : toRecord(raw)?.items;
  return Array.isArray(list) ? readList(list, parseNotificationItem) : null;
}

// ── Seen replies & delivery receipts ──

export interface SeenRepliesState {
  threads: Record<string, string>;
  submissionReplyId: string | null;
}

export function threadLatestAgentReplyKey(thread: Thread): string | null {
  const replies = thread.messages.filter((msg) => msg.author === "agent");
  const last = replies.at(-1);
  return last ? `${replies.length}:${last.id}:${last.createdAt}` : null;
}

export const latestSubmissionReplyId = (
  feedback: FeedbackState,
): string | null =>
  feedback.submissions.findLast((s) => s.reply)?.reply?.id ?? null;

export function readSeenState(artifactId: string): SeenRepliesState {
  const rec = toRecord(
    readStorageJson("session", `pair-mcp:seen:${artifactId}`),
  );
  if (!rec) return { threads: {}, submissionReplyId: null };
  const threads: Record<string, string> = {};
  for (const [k, v] of Object.entries(toRecord(rec.threads) ?? {})) {
    if (typeof v === "string") threads[k] = v;
  }
  return {
    threads,
    submissionReplyId:
      typeof rec.submissionReplyId === "string" ? rec.submissionReplyId : null,
  };
}

export function writeSeenState(
  artifactId: string,
  next: SeenRepliesState,
): void {
  writeStorageJson("session", `pair-mcp:seen:${artifactId}`, next);
}

function patchThreadDelivery(
  thread: Thread,
  receipt: DeliveryReceipt,
  messageId?: string,
): Thread {
  const idx = messageId
    ? thread.messages.findIndex((m) => m.id === messageId)
    : thread.messages.findLastIndex((m) => m.author === "reviewer");
  if (idx === -1) return thread;
  return {
    ...thread,
    messages: thread.messages.map((m, i) =>
      i === idx ? { ...m, delivery: receipt } : m,
    ),
  };
}

export function applyDeliveryEvent(
  prev: FeedbackState,
  target: WakeRetryRequest,
  receipt: DeliveryReceipt,
): FeedbackState {
  const patched: FeedbackState =
    target.targetKind === "submission"
      ? {
          ...prev,
          submissions: prev.submissions.map((sub) =>
            sub.id === target.targetId ? { ...sub, delivery: receipt } : sub,
          ),
        }
      : {
          ...prev,
          threads: prev.threads.map((thread) =>
            thread.id === target.targetId
              ? patchThreadDelivery(thread, receipt, target.messageId)
              : thread,
          ),
        };
  const failed =
    receipt.state === "wake_failed" || receipt.state === "wake_unavailable";
  return failed &&
    patched.status?.targetId === target.targetId &&
    patched.status.text === "Waiting for agent…"
    ? { ...patched, status: undefined }
    : patched;
}

export function computeUnreadThreadIds(
  feedback: FeedbackState,
  seenThreadReplyKeys: Readonly<Record<string, string>>,
  openThreadId?: string | null,
): Set<string> {
  const unread = feedback.threads.filter((thread) => {
    if (thread.id === openThreadId || !thread.unread) return false;
    const key = threadLatestAgentReplyKey(thread);
    return key === null || seenThreadReplyKeys[thread.id] !== key;
  });
  return new Set(unread.map((thread) => thread.id));
}
