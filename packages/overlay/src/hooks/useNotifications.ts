/**
 * Notifications hook for the Bell inbox and U/Shift+U cycling: fetches
 * `${hubBase}/api/notifications?targetId=${artifactId}`, partitions Here vs
 * Elsewhere, persists Focus mute state, and marks notifications read cleanly.
 */
import { useCallback, useEffect, useState } from "react";
import type { NotificationItem } from "@pair/protocol";
import {
  parseNotificationListPayload,
  partitionNotifications,
} from "../state/notifications.ts";

export interface NotificationsController {
  readonly notifications: readonly NotificationItem[];
  readonly here: readonly NotificationItem[];
  readonly elsewhere: readonly NotificationItem[];
  readonly loaded: boolean;
  readonly focusMute: boolean;
  readonly setFocusMute: (muted: boolean) => void;
  readonly markRead: (id: string) => void;
  readonly refresh: () => void;
}

function readStoredFocusMute(artifactId: string): boolean {
  try {
    return (
      window.sessionStorage.getItem(`pair:focus-mute:${artifactId}`) === "1"
    );
  } catch {
    return false;
  }
}

function writeStoredFocusMute(artifactId: string, muted: boolean): void {
  try {
    window.sessionStorage.setItem(
      `pair:focus-mute:${artifactId}`,
      muted ? "1" : "0",
    );
  } catch {
    // Ignore restricted storage frames
  }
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
  const [focusMute, setFocusMuteState] = useState(() =>
    readStoredFocusMute(artifactId),
  );
  const loadNotifications = useCallback((): void => {
    void fetchNotificationsList(hubBase, artifactId).then((items) => {
      if (items) setNotifications(items);
      setLoaded(true);
    });
  }, [hubBase, artifactId]);

  const refresh = useCallback((): void => {
    loadNotifications();
  }, [loadNotifications]);

  const setFocusMute = useCallback(
    (muted: boolean): void => {
      setFocusMuteState(muted);
      writeStoredFocusMute(artifactId, muted);
    },
    [artifactId],
  );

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
      setNotifications((prev) => {
        const next: NotificationItem[] = [];
        for (const item of prev) {
          if (item.id === id && item.unread) {
            next.push({ ...item, unread: false });
          } else {
            next.push(item);
          }
        }
        return next;
      });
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
    focusMute,
    setFocusMute,
    markRead,
    refresh,
  };
}
