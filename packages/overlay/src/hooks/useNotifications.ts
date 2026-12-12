/**
 * Notifications hook for the unified inbox sheet and U/Shift+U cycling:
 * fetches `${hubBase}/api/notifications?targetId=${artifactId}`, partitions
 * Here vs Elsewhere, and marks notifications read cleanly.
 */
import { useCallback, useEffect, useState } from "react";
import type { NotificationItem } from "@ryansaxe/pair-protocol";
import {
  parseNotificationListPayload,
  partitionNotifications,
} from "../state/notifications.ts";

export interface NotificationsController {
  readonly notifications: readonly NotificationItem[];
  readonly here: readonly NotificationItem[];
  readonly elsewhere: readonly NotificationItem[];
  readonly loaded: boolean;
  readonly markRead: (id: string) => void;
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

export function useNotifications(options: {
  hubBase: string;
  artifactId: string;
  refreshSignal: number;
}): NotificationsController {
  const { hubBase, artifactId, refreshSignal } = options;
  const [notifications, setNotifications] = useState<NotificationItem[]>([]);
  const [loaded, setLoaded] = useState(false);

  const refresh = useCallback((): void => {
    void fetchNotificationsList(hubBase, artifactId).then((items) => {
      if (items) setNotifications(items);
      setLoaded(true);
    });
  }, [hubBase, artifactId]);

  useEffect(() => {
    if (refreshSignal < 0) return undefined;
    let active = true;
    void fetchNotificationsList(hubBase, artifactId).then((items) => {
      if (!active) return;
      if (items) setNotifications(items);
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

  const partitioned = partitionNotifications(notifications, artifactId);
  return {
    notifications,
    here: partitioned.here,
    elsewhere: partitioned.elsewhere,
    loaded,
    markRead,
    refresh,
  };
}
