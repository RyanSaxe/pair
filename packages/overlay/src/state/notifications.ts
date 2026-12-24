/**
 * Pure Bell inbox helpers: unified unread counting, substantive-reply
 * detection, and safe notification payload parsing.
 */
import type {
  NotificationCategory,
  NotificationItem,
} from "@ryansaxe/pair-protocol";
import type { OverlayConfig } from "@ryansaxe/pair-protocol/overlay-types";
import {
  readEnum,
  readList,
  readNonEmptyString,
  readStringOr,
  toRecord,
} from "../lib/decode.ts";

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
    const parsed = new URL(href, "http://127.0.0.1");
    if (parsed.searchParams.get("thread") === id) return true;
    const encoded = encodeURIComponent(id);
    return (
      parsed.hash === `#${id}` ||
      parsed.hash === `#${encoded}` ||
      parsed.hash === `#thread=${id}` ||
      parsed.hash === `#thread=${encoded}`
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

export function notificationMatchesThread(
  notif: Pick<NotificationItem, "id" | "href">,
  threadIds: ReadonlySet<string>,
): boolean {
  if (threadIds.has(notif.id)) return true;
  for (const id of threadIds) {
    if (notifHrefMatchesThreadId(notif.href, id)) return true;
  }
  return false;
}

export function countUnifiedInboxItems(options: {
  readonly threads: readonly UnifiedInboxThreadInput[];
  readonly notifications: readonly NotificationItem[];
}): number {
  const threadIds = new Set<string>();
  let count = 0;
  for (const thread of options.threads) {
    threadIds.add(thread.id);
    if (!thread.resolved && thread.unread) count += 1;
  }
  for (const notif of options.notifications) {
    if (notif.unread && !notificationMatchesThread(notif, threadIds)) {
      count += 1;
    }
  }
  return count;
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
    [msg.markdown, msg.html, msg.tsx].some(
      (p) => typeof p === "string" && p.trim().length > 0,
    ) ||
    [msg.attachments, msg.sources, msg.steps].some(
      (list) => Array.isArray(list) && list.length > 0,
    )
  );
}

const VALID_CATEGORIES = new Set<NotificationCategory>([
  "reply",
  "feedback",
  "round",
  "proposal",
  "progress",
  "status",
]);

function parseNotificationRequired(rec: Record<string, unknown>) {
  const id = readNonEmptyString(rec, "id");
  const targetId = readNonEmptyString(rec, "targetId");
  const title = readNonEmptyString(rec, "title");
  const rawHref = readNonEmptyString(rec, "href");
  return id && targetId && title && rawHref
    ? { id, targetId, title, rawHref }
    : null;
}

function parseNotificationItem(raw: unknown): NotificationItem | null {
  const rec = toRecord(raw);
  const req = rec ? parseNotificationRequired(rec) : null;
  if (!rec || !req) return null;
  const rawFallback = readStringOr(rec, "fallbackHref", req.rawHref);
  const safeFallback = isOriginRelativeHref(rawFallback) ? rawFallback : "/";
  return {
    id: req.id,
    providerId: readStringOr(rec, "providerId", "hub"),
    namespace: readStringOr(rec, "namespace", "default"),
    targetId: req.targetId,
    title: req.title,
    summary: readStringOr(rec, "summary", req.title),
    category: readEnum(rec.category, VALID_CATEGORIES) ?? "status",
    href: isOriginRelativeHref(req.rawHref) ? req.rawHref : safeFallback,
    fallbackHref: safeFallback,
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
