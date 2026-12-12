/**
 * Notifications and cross-target thread inbox hook: fetches
 * `${hubBase}/api/notifications?targetId=${artifactId}` and
 * `${hubBase}/__pair/api/threads` together so Dock Bell and Workbench Inbox
 * always read the same unified unread state.
 */
import { useCallback, useEffect, useState } from "react";
import type { NotificationItem } from "@ryansaxe/pair-protocol";
import {
  parseNotificationListPayload,
  partitionNotifications,
} from "../state/notifications.ts";
import {
  parseEnrichedThreadsPayload,
  type RemoteEnrichedThread,
} from "./workbenchTypes.ts";

export interface NotificationsController {
  readonly notifications: readonly NotificationItem[];
  readonly remoteThreads: readonly RemoteEnrichedThread[];
  readonly here: readonly NotificationItem[];
  readonly elsewhere: readonly NotificationItem[];
  readonly loaded: boolean;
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
  const [loaded, setLoaded] = useState(false);

  const refresh = useCallback((): void => {
    void Promise.all([
      fetchNotificationsList(hubBase, artifactId),
      fetchRemoteThreadsList(hubBase),
    ]).then(([items, threads]) => {
      if (items) setNotifications(items);
      if (threads) setRemoteThreads(threads);
      setLoaded(true);
    });
  }, [hubBase, artifactId]);

  useEffect(() => {
    if (refreshSignal < 0) return undefined;
    let active = true;
    void Promise.all([
      fetchNotificationsList(hubBase, artifactId),
      fetchRemoteThreadsList(hubBase),
    ]).then(([items, threads]) => {
      if (!active) return;
      if (items) setNotifications(items);
      if (threads) setRemoteThreads(threads);
      setLoaded(true);
    });
    return (): void => {
      active = false;
    };
  }, [hubBase, artifactId, refreshSignal]);

  const markRead = useCallback(
    (id: string): void => {
      setNotifications((prev) =>
        prev.map((item) =>
          item.id === id && item.unread ? { ...item, unread: false } : item,
        ),
      );
      const url = `${hubBase}/api/notifications/${encodeURIComponent(id)}/read`;
      void fetch(url, { method: "POST" }).catch(() => undefined);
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

  const partitioned = partitionNotifications(notifications, artifactId);
  return {
    notifications,
    remoteThreads,
    here: partitioned.here,
    elsewhere: partitioned.elsewhere,
    loaded,
    markRead,
    upsertRemoteThread,
    refresh,
  };
}
