/**
 * Pure Bell inbox helpers: Here/Elsewhere notification partitioning, unified
 * unread counting, U/Shift+U unread cycling with Focus mute filtering,
 * substantive-reply detection, and safe notification payload parsing.
 */
import type {
  NotificationCategory,
  NotificationItem,
} from "@ryansaxe/pair-protocol";
import type {
  OverlayConfig,
  Thread,
} from "@ryansaxe/pair-protocol/overlay-types";

export interface PartitionedNotifications {
  readonly here: NotificationItem[];
  readonly elsewhere: NotificationItem[];
}

export interface CycleNotificationOptions {
  readonly direction: "next" | "prev";
  readonly currentTargetId?: string;
  readonly focusMute?: boolean;
}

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

export function isOriginRelativeHref(href: string): boolean {
  return href.startsWith("/") && !href.startsWith("//");
}

export function partitionNotifications(
  items: readonly NotificationItem[],
  currentTargetId: string,
): PartitionedNotifications {
  const here: NotificationItem[] = [];
  const elsewhere: NotificationItem[] = [];
  for (const item of items) {
    if (item.targetId === currentTargetId) {
      here.push(item);
    } else {
      elsewhere.push(item);
    }
  }
  return { here, elsewhere };
}

function isIncludedNotification(
  item: NotificationItem,
  currentTargetId?: string,
  focusMute?: boolean,
): boolean {
  if (!item.unread) return false;
  if (focusMute && currentTargetId) {
    return item.targetId === currentTargetId;
  }
  return true;
}

export interface UnifiedInboxThreadInput {
  readonly id: string;
  readonly targetId: string;
  readonly resolved: boolean;
  readonly unread: boolean;
}

function notifHrefMatchesThreadId(href: string, id: string): boolean {
  const encoded = encodeURIComponent(id);
  return (
    href.endsWith(`#${id}`) ||
    href.endsWith(`#${encoded}`) ||
    href.includes(`#thread=${id}`) ||
    href.includes(`#thread=${encoded}`) ||
    href.includes(`thread=${id}`) ||
    href.includes(`thread=${encoded}`)
  );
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
    if (!notif.unread) continue;
    if (notificationMatchesThread(notif, threadIds)) continue;
    count += 1;
  }
  return count;
}

function pickEdgeItem(
  items: readonly NotificationItem[],
  direction: "next" | "prev",
): NotificationItem | null {
  return direction === "prev" ? (items.at(-1) ?? null) : (items[0] ?? null);
}

export function cycleUnreadNotification(
  notifications: readonly NotificationItem[],
  currentId: string | null,
  directionOrOptions: "next" | "prev" | CycleNotificationOptions,
): NotificationItem | null {
  const opts: CycleNotificationOptions =
    typeof directionOrOptions === "string"
      ? { direction: directionOrOptions }
      : directionOrOptions;
  const unread = notifications.filter((item) =>
    isIncludedNotification(item, opts.currentTargetId, opts.focusMute),
  );
  if (unread.length === 0) return null;
  const idx = currentId
    ? unread.findIndex((item) => item.id === currentId)
    : -1;
  if (idx === -1) return pickEdgeItem(unread, opts.direction);
  const delta = opts.direction === "prev" ? -1 : 1;
  const nextIdx = (idx + delta + unread.length) % unread.length;
  return unread[nextIdx] ?? null;
}

function hasTextBody(msg: Thread["messages"][number]): boolean {
  return [msg.markdown, msg.html, msg.tsx].some(
    (part) => typeof part === "string" && part.trim().length > 0,
  );
}

export function hasSubstantiveContent(
  msg: Thread["messages"][number] | undefined,
): boolean {
  if (!msg) return false;
  if (hasTextBody(msg)) return true;
  return [msg.attachments, msg.sources, msg.steps].some(
    (list) => Array.isArray(list) && list.length > 0,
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

function parseCategory(raw: unknown): NotificationCategory {
  if (typeof raw === "string") {
    for (const valid of VALID_CATEGORIES) {
      if (valid === raw) return valid;
    }
  }
  return "status";
}

function toRecord(raw: unknown): Record<string, unknown> | null {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    return null;
  }
  return { ...raw };
}

function strField(rec: Record<string, unknown>, key: string): string | null {
  const value = rec[key];
  return typeof value === "string" && value.length > 0 ? value : null;
}

function strOrDefault(
  rec: Record<string, unknown>,
  key: string,
  fallback: string,
): string {
  return strField(rec, key) ?? fallback;
}

function parseNotificationItem(raw: unknown): NotificationItem | null {
  const rec = toRecord(raw);
  if (!rec) return null;
  const id = strField(rec, "id");
  const targetId = strField(rec, "targetId");
  const title = strField(rec, "title");
  const rawHref = strField(rec, "href");
  if (!id || !targetId || !title || !rawHref) return null;
  const rawFallback = strOrDefault(rec, "fallbackHref", rawHref);
  const safeFallback = isOriginRelativeHref(rawFallback) ? rawFallback : "/";
  const safeHref = isOriginRelativeHref(rawHref) ? rawHref : safeFallback;
  return {
    id,
    providerId: strOrDefault(rec, "providerId", "hub"),
    namespace: strOrDefault(rec, "namespace", "default"),
    targetId,
    title,
    summary: strOrDefault(rec, "summary", title),
    category: parseCategory(rec.category),
    href: safeHref,
    fallbackHref: safeFallback,
    unread: rec.unread !== false,
    createdAt: strOrDefault(rec, "createdAt", new Date().toISOString()),
  };
}

export function parseNotificationListPayload(
  raw: unknown,
): NotificationItem[] | null {
  if (Array.isArray(raw)) {
    return raw
      .map(parseNotificationItem)
      .filter((item): item is NotificationItem => item !== null);
  }
  const rec = toRecord(raw);
  if (!rec || !Array.isArray(rec.items)) return null;
  return rec.items
    .map(parseNotificationItem)
    .filter((item): item is NotificationItem => item !== null);
}
