import { readStorageString, writeStorageString } from "./storeUtils.ts";
import type { NotificationItem } from "@ryansaxe/pair-protocol";
import type {
  DeliveryReceipt,
  FeedbackState,
  OverlayConfig,
  Thread,
} from "@ryansaxe/pair-protocol/overlay-types";
import {
  readEnum,
  readList,
  readNonEmptyString,
  readOptionalString,
  readStringOr,
  toRecord,
} from "../lib/decode.ts";
import type { WakeRetryRequest } from "../transport.ts";
import {
  isNotificationActionable,
  NOTIFICATION_ATTENTION_VALUES,
  notificationMatchesThread,
} from "./seenStore.ts";

const NOTIF_DESKTOP_KEY = "pair:notif-desktop";
const NOTIF_SOUND_KEY = "pair:notif-sound";

type DesktopNotifPermission = NotificationPermission | "unsupported";

const isEnabledRaw = (raw: string | null): boolean =>
  raw === "on" || raw === "true" || raw === "1";

export const readDesktopNotifEnabled = (): boolean =>
  isEnabledRaw(readStorageString("local", NOTIF_DESKTOP_KEY));
export const writeDesktopNotifEnabled = (enabled: boolean): void =>
  writeStorageString("local", NOTIF_DESKTOP_KEY, enabled ? "on" : "off");
export const readNotifSoundEnabled = (): boolean =>
  isEnabledRaw(readStorageString("local", NOTIF_SOUND_KEY));
export const writeNotifSoundEnabled = (enabled: boolean): void =>
  writeStorageString("local", NOTIF_SOUND_KEY, enabled ? "on" : "off");

export function getDesktopNotifPermission(): DesktopNotifPermission {
  return typeof window === "undefined" ||
    typeof window.Notification === "undefined"
    ? "unsupported"
    : window.Notification.permission;
}

export async function requestDesktopNotifPermission(): Promise<DesktopNotifPermission> {
  if (getDesktopNotifPermission() === "unsupported") return "unsupported";
  try {
    return (
      (await window.Notification.requestPermission()) ||
      window.Notification.permission
    );
  } catch {
    return window.Notification.permission;
  }
}

function scheduleChimeTones(ctx: AudioContext): void {
  const now = ctx.currentTime;
  const osc = ctx.createOscillator();
  const gain = ctx.createGain();
  osc.type = "sine";
  osc.frequency.setValueAtTime(660, now);
  osc.frequency.setValueAtTime(880, now + 0.085);
  gain.gain.setValueAtTime(0.0001, now);
  gain.gain.exponentialRampToValueAtTime(0.06, now + 0.015);
  gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.24);
  osc.connect(gain).connect(ctx.destination);
  osc.addEventListener("ended", () => void ctx.close(), { once: true });
  osc.start(now);
  osc.stop(now + 0.25);
}

function playNotificationChime(): void {
  const ctx = new AudioContext();
  void ctx
    .resume()
    .then(() => scheduleChimeTones(ctx))
    .catch(() => ctx.close());
}

export function notifyBackgroundAgentReply(options: {
  title: string;
  body: string;
  tag: string;
}): void {
  if (typeof document === "undefined" || !document.hidden) return;
  if (readDesktopNotifEnabled() && getDesktopNotifPermission() === "granted") {
    try {
      const notif = new window.Notification(options.title, {
        body: options.body,
        tag: options.tag,
      });
      notif.addEventListener(
        "click",
        () => {
          window.focus();
          notif.close();
        },
        { once: true },
      );
    } catch {
      // Ignore restricted Notification constructor errors.
    }
  }
  if (readNotifSoundEnabled()) playNotificationChime();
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

export const isOriginRelativeHref = (href: string): boolean =>
  href.startsWith("/") && !href.startsWith("//");

export interface UnifiedInboxThreadInput {
  readonly id: string;
  readonly targetId: string;
  readonly resolved: boolean;
  readonly unread: boolean;
  readonly hasDeliveryFailure?: boolean;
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

function parseNotificationMeta(rec: Record<string, unknown>) {
  const attention = readEnum(rec.attention, NOTIFICATION_ATTENTION_VALUES);
  const groupKey = readOptionalString(rec, "groupKey");
  const threadId = readOptionalString(rec, "threadId");
  const statusLabel = readOptionalString(rec, "statusLabel");
  return {
    ...(attention ? { attention } : {}),
    ...(groupKey ? { groupKey } : {}),
    ...(threadId ? { threadId } : {}),
    ...(statusLabel ? { statusLabel } : {}),
  };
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
    ...parseNotificationMeta(rec),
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

// ── Explicit-link notification coalescing & actionable activity counts ──

interface ThreadActivity<T extends UnifiedInboxThreadInput> {
  readonly thread: T;
  readonly updates: readonly NotificationItem[];
}

export interface UpdateActivity {
  readonly latest: NotificationItem;
  readonly updates: readonly NotificationItem[];
}

interface CoalescedActivity<T extends UnifiedInboxThreadInput> {
  readonly threads: readonly ThreadActivity<T>[];
  readonly standalone: readonly UpdateActivity[];
}

const subjectKey = ({ targetId, groupKey }: NotificationItem): string | null =>
  groupKey ? `${targetId}\0${groupKey}` : null;

const newestFirst = (items: readonly NotificationItem[]): NotificationItem[] =>
  items.toSorted((a, b) => b.createdAt.localeCompare(a.createdAt));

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

export const hasDeliveryFailureActivity = (
  threads: readonly UnifiedInboxThreadInput[],
): boolean =>
  threads.some(
    (thread) => !thread.resolved && thread.hasDeliveryFailure === true,
  );
