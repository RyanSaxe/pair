/**
 * Notifications and cross-target thread inbox hook: fetches
 * `${hubBase}/api/notifications?targetId=${artifactId}` and
 * `${hubBase}/__pair/api/threads` together so Dock Bell and Workbench Inbox
 * always read the same unified unread state, using the explicit
 * `createCoalescedPoll` state machine (`idle` | `in_flight` | `rerun_queued`).
 */
import { useCallback, useEffect, useRef, useState } from "react";
import type { NotificationItem } from "@ryansaxe/pair-protocol";
import {
  createCoalescedPoll,
  type CoalescedPollController,
} from "../state/coalescedPoll.ts";
import {
  parseNotificationListPayload,
  reconcileMarkedReadNotifications,
} from "../state/notifications.ts";
import {
  parseEnrichedThreadsPayload,
  type RemoteEnrichedThread,
} from "./workbenchTypes.ts";

const NOTIFICATION_BURST_COALESCE_MS = 200;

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
  const markedReadIdsRef = useRef<Set<string>>(new Set());
  const pollRef = useRef<CoalescedPollController | null>(null);
  const refreshSignalRef = useRef(refreshSignal);

  useEffect(() => {
    refreshSignalRef.current = refreshSignal;
    if (refreshSignal >= 0) pollRef.current?.schedule();
  }, [refreshSignal]);

  useEffect(() => {
    let active = true;
    const poll = createCoalescedPoll({
      coalesceMs: NOTIFICATION_BURST_COALESCE_MS,
      shouldRun: () => active,
      run: async () => {
        const [items, threads] = await Promise.all([
          fetchNotificationsList(hubBase, artifactId),
          fetchRemoteThreadsList(hubBase),
        ]);
        if (!active) return;
        if (items) {
          setNotifications(
            reconcileMarkedReadNotifications(items, markedReadIdsRef.current),
          );
        }
        if (threads) setRemoteThreads(threads);
      },
    });
    pollRef.current = poll;
    if (refreshSignalRef.current >= 0) poll.schedule();
    return (): void => {
      active = false;
      poll.dispose();
      if (pollRef.current === poll) pollRef.current = null;
    };
  }, [hubBase, artifactId]);

  const requestRefresh = useCallback((): void => {
    pollRef.current?.schedule();
  }, []);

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
