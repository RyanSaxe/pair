/**
 * Notifications and cross-target thread inbox hook: fetches
 * `${hubBase}/api/notifications?targetId=${artifactId}` and
 * `${hubBase}/__pair/api/threads` together so Dock Bell and Workbench Inbox
 * always read the same unified unread state, while deduplicating concurrent
 * in-flight fetches and coalescing rapid bursts within 200ms.
 */
import { useCallback, useEffect, useRef, useState } from "react";
import type { NotificationItem } from "@ryansaxe/pair-protocol";
import {
  parseNotificationListPayload,
  reconcileMarkedReadNotifications,
} from "../state/notifications.ts";
import {
  parseEnrichedThreadsPayload,
  type RemoteEnrichedThread,
} from "./workbenchTypes.ts";

const NOTIFICATION_BURST_COALESCE_MS = 200;

interface PollDedupState {
  key: string;
  inFlight: Promise<void> | null;
  queued: boolean;
  lastStartedAt: number;
  timerId: number | null;
}

export interface NotificationsController {
  readonly notifications: readonly NotificationItem[];
  readonly remoteThreads: readonly RemoteEnrichedThread[];
  readonly markRead: (id: string) => void;
  readonly upsertRemoteThread: (thread: RemoteEnrichedThread) => void;
  readonly refresh: () => void;
}

async function fetchNotificationsList(
  hubBase: string,
  artifactId: string,
): Promise<NotificationItem[] | null> {
  const url = `${hubBase}/api/notifications?targetId=${encodeURIComponent(artifactId)}`;
  try {
    const res = await fetch(url, { cache: "no-store" });
    if (!res.ok) return null;
    const raw: unknown = await res.json();
    return parseNotificationListPayload(raw);
  } catch {
    return null;
  }
}

async function fetchRemoteThreadsList(
  hubBase: string,
): Promise<RemoteEnrichedThread[] | null> {
  try {
    const res = await fetch(`${hubBase}/__pair/api/threads`, {
      cache: "no-store",
    });
    if (!res.ok) return null;
    const raw: unknown = await res.json();
    return parseEnrichedThreadsPayload(raw);
  } catch {
    return null;
  }
}

function clearPollTimer(state: PollDedupState): void {
  if (state.timerId !== null) {
    window.clearTimeout(state.timerId);
    state.timerId = null;
  }
}

function resetPollStateForKey(state: PollDedupState, nextKey: string): void {
  if (state.key === nextKey) return;
  clearPollTimer(state);
  state.key = nextKey;
  state.inFlight = null;
  state.queued = false;
  state.lastStartedAt = 0;
}

function runCoalescedFetch(
  state: PollDedupState,
  ctx: {
    readonly hubBase: string;
    readonly artifactId: string;
    readonly key: string;
    readonly isMounted: () => boolean;
    readonly onItems: (items: NotificationItem[]) => void;
    readonly onThreads: (threads: RemoteEnrichedThread[]) => void;
  },
): void {
  clearPollTimer(state);
  state.lastStartedAt = Date.now();
  state.queued = false;
  const task = Promise.all([
    fetchNotificationsList(ctx.hubBase, ctx.artifactId),
    fetchRemoteThreadsList(ctx.hubBase),
  ])
    .then(([items, threads]) => {
      if (!ctx.isMounted() || state.key !== ctx.key) return;
      if (items) ctx.onItems(items);
      if (threads) ctx.onThreads(threads);
    })
    .finally(() => {
      if (state.inFlight === task) state.inFlight = null;
      if (!ctx.isMounted() || state.key !== ctx.key) return;
      if (state.queued) {
        state.queued = false;
        scheduleCoalescedFetch(state, ctx);
      }
    });
  state.inFlight = task;
}

function scheduleCoalescedFetch(
  state: PollDedupState,
  ctx: {
    readonly hubBase: string;
    readonly artifactId: string;
    readonly key: string;
    readonly isMounted: () => boolean;
    readonly onItems: (items: NotificationItem[]) => void;
    readonly onThreads: (threads: RemoteEnrichedThread[]) => void;
  },
): void {
  resetPollStateForKey(state, ctx.key);
  if (state.inFlight !== null) {
    state.queued = true;
    return;
  }
  const elapsed = Date.now() - state.lastStartedAt;
  if (state.lastStartedAt > 0 && elapsed < NOTIFICATION_BURST_COALESCE_MS) {
    if (state.timerId === null) {
      const waitMs = Math.max(10, NOTIFICATION_BURST_COALESCE_MS - elapsed);
      state.timerId = window.setTimeout(() => {
        state.timerId = null;
        if (ctx.isMounted() && state.key === ctx.key) {
          runCoalescedFetch(state, ctx);
        }
      }, waitMs);
    }
    return;
  }
  runCoalescedFetch(state, ctx);
}

export function useNotifications(options: {
  hubBase: string;
  artifactId: string;
  refreshSignal: number;
}): NotificationsController {
  const { hubBase, artifactId, refreshSignal } = options;
  const [notifications, setNotifications] = useState<NotificationItem[]>([]);
  const [remoteThreads, setRemoteThreads] = useState<RemoteEnrichedThread[]>(
    [],
  );
  const mountedRef = useRef(true);
  const markedReadIdsRef = useRef<Set<string>>(new Set());
  const pollRef = useRef<PollDedupState>({
    key: `${hubBase}\0${artifactId}`,
    inFlight: null,
    queued: false,
    lastStartedAt: 0,
    timerId: null,
  });

  useEffect(() => {
    mountedRef.current = true;
    const state = pollRef.current;
    return (): void => {
      mountedRef.current = false;
      clearPollTimer(state);
    };
  }, []);

  const requestRefresh = useCallback((): void => {
    scheduleCoalescedFetch(pollRef.current, {
      hubBase,
      artifactId,
      key: `${hubBase}\0${artifactId}`,
      isMounted: () => mountedRef.current,
      onItems: (items) => {
        setNotifications(
          reconcileMarkedReadNotifications(items, markedReadIdsRef.current),
        );
      },
      onThreads: setRemoteThreads,
    });
  }, [hubBase, artifactId]);

  useEffect(() => {
    if (refreshSignal < 0) return;
    requestRefresh();
  }, [refreshSignal, requestRefresh]);

  const markRead = useCallback(
    (id: string): void => {
      markedReadIdsRef.current.add(id);
      setNotifications((prev) =>
        prev.map((item) =>
          item.id === id && item.unread ? { ...item, unread: false } : item,
        ),
      );
      const url = `${hubBase}/api/notifications/${encodeURIComponent(id)}/read`;
      void fetch(url, { method: "POST" })
        .then((res) => {
          if (!res.ok) markedReadIdsRef.current.delete(id);
        })
        .catch(() => {
          markedReadIdsRef.current.delete(id);
        });
    },
    [hubBase],
  );

  const upsertRemoteThread = useCallback(
    (thread: RemoteEnrichedThread): void => {
      setRemoteThreads((prev) => {
        const exists = prev.some(
          (t) => t.id === thread.id && t.targetId === thread.targetId,
        );
        return exists
          ? prev.map((t) =>
              t.id === thread.id && t.targetId === thread.targetId ? thread : t,
            )
          : [thread, ...prev];
      });
    },
    [],
  );

  return {
    notifications,
    remoteThreads,
    markRead,
    upsertRemoteThread,
    refresh: requestRefresh,
  };
}
