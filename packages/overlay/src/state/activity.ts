/**
 * Explicit-link notification coalescing and attention-aware activity counts.
 *
 * A thread leads its activity because it is where the reviewer can answer.
 * Notifications with `attention: "review"` always stay standalone and counted
 * until settled by their provider or action. Notifications with
 * `attention: "quiet"` never count on the Bell or mark an activity unread.
 * Coalescing uses only explicit `groupKey` or `threadId` links — never time
 * windows.
 */
import type { NotificationItem } from "@ryansaxe/pair-protocol";
import {
  isNotificationActionable,
  notificationMatchesThread,
  type UnifiedInboxThreadInput,
} from "./notifications.ts";

export interface ThreadActivity<T extends UnifiedInboxThreadInput> {
  readonly thread: T;
  readonly updates: readonly NotificationItem[];
}

export interface UpdateActivity {
  readonly latest: NotificationItem;
  readonly updates: readonly NotificationItem[];
}

export interface CoalescedActivity<T extends UnifiedInboxThreadInput> {
  readonly threads: readonly ThreadActivity<T>[];
  readonly standalone: readonly UpdateActivity[];
}

const subjectKey = ({ targetId, groupKey }: NotificationItem): string | null =>
  groupKey ? `${targetId}\0${groupKey}` : null;

/** Newest first, so the first member of every activity is its latest news. */
const newestFirst = (items: readonly NotificationItem[]): NotificationItem[] =>
  items.toSorted((a, b) => b.createdAt.localeCompare(a.createdAt));

/** Drops older settled status rows superseded by a newer status for the same group. */
function dropSupersededStatuses(
  newest: readonly NotificationItem[],
): NotificationItem[] {
  const reported = new Set<string>();
  return newest.filter((item) => {
    const key = subjectKey(item);
    if (!key || !item.statusLabel) return true;
    const superseded = reported.has(key) && !isNotificationActionable(item);
    reported.add(key);
    return !superseded;
  });
}

function buildThreadByGroupMap(
  items: readonly NotificationItem[],
  openThreadIds: ReadonlySet<string>,
): Map<string, string> {
  const map = new Map<string, string>();
  for (const item of items) {
    if (item.attention === "review") continue;
    const key = subjectKey(item);
    if (key && item.threadId && openThreadIds.has(item.threadId)) {
      map.set(key, item.threadId);
    }
  }
  return map;
}

function resolveLinkedThreadId(
  item: NotificationItem,
  openThreadIds: ReadonlySet<string>,
  threadByGroup: ReadonlyMap<string, string>,
): string | undefined {
  if (item.threadId && openThreadIds.has(item.threadId)) return item.threadId;
  const key = subjectKey(item);
  return key ? threadByGroup.get(key) : undefined;
}

export function coalesceActivity<T extends UnifiedInboxThreadInput>(options: {
  readonly threads: readonly T[];
  readonly notifications: readonly NotificationItem[];
}): CoalescedActivity<T> {
  const { threads } = options;
  const allThreadIds = new Set(threads.map((t) => t.id));
  // A resolved thread leaves the inbox, so linked updates must not disappear with it.
  const openIds = new Set(threads.filter((t) => !t.resolved).map((t) => t.id));
  const items = dropSupersededStatuses(
    newestFirst(
      options.notifications.filter(
        (n) =>
          n.attention === "review" ||
          Boolean(n.groupKey) ||
          !notificationMatchesThread(n, allThreadIds),
      ),
    ),
  );
  const threadByGroup = buildThreadByGroupMap(items, openIds);
  const byThread = new Map<string, NotificationItem[]>();
  const standalone: NotificationItem[][] = [];
  const groupBySubject = new Map<string, NotificationItem[]>();

  const addStandalone = (item: NotificationItem): void => {
    const key = subjectKey(item);
    const existing = key ? groupBySubject.get(key) : undefined;
    if (existing) {
      existing.push(item);
      return;
    }
    const created = [item];
    standalone.push(created);
    if (key) groupBySubject.set(key, created);
  };

  for (const item of items) {
    // Review-attention items always stay standalone and never fold into other rows.
    if (item.attention === "review") {
      standalone.push([item]);
      continue;
    }
    const threadId = resolveLinkedThreadId(item, openIds, threadByGroup);
    if (threadId) {
      byThread.set(threadId, [...(byThread.get(threadId) ?? []), item]);
    } else {
      addStandalone(item);
    }
  }

  return {
    threads: threads.map((thread) => ({
      thread,
      updates: byThread.get(thread.id) ?? [],
    })),
    standalone: standalone.flatMap((updates) =>
      updates[0] ? [{ latest: updates[0], updates }] : [],
    ),
  };
}

export const hasActionableUpdate = (
  updates: readonly NotificationItem[],
): boolean => updates.some(isNotificationActionable);

/** One unified "needs you" count across Bell badge, Inbox tab, and dock. */
export function countActionableActivity(options: {
  readonly threads: readonly UnifiedInboxThreadInput[];
  readonly notifications: readonly NotificationItem[];
}): number {
  const { threads, standalone } = coalesceActivity(options);
  return (
    threads.filter(
      ({ thread, updates }) =>
        !thread.resolved &&
        (thread.unread ||
          thread.hasDeliveryFailure === true ||
          hasActionableUpdate(updates)),
    ).length +
    standalone.filter(({ updates }) => hasActionableUpdate(updates)).length
  );
}

export function hasDeliveryFailureActivity(
  threads: readonly UnifiedInboxThreadInput[],
): boolean {
  return threads.some(
    (thread) => !thread.resolved && thread.hasDeliveryFailure === true,
  );
}
