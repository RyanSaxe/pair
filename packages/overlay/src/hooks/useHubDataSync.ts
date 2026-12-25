/** Refresh triggers and seen-tracking around the shared HubDataClient. */
import { useEffect, useEffectEvent, useMemo, useRef } from "react";
import type { ArtifactIndexEntry } from "@ryansaxe/pair-protocol/overlay-types";
import { isReadOnlyPreviewEnvironment } from "../route.ts";
import {
  computeTotalHubUnseenCount,
  getHubDataClient,
  isDocumentVisibleAndFocused,
  markAllHubsSeen,
  recordHubSeen,
  useHubSeenMap,
  useHubsSnapshot,
  useInboxSnapshot,
  type HubUnseenSummary,
  type NotificationsController,
} from "../workbench/hubDataClient.ts";

export function useInboxDataSync(options: {
  readonly hubBase: string;
  readonly artifactId: string;
  readonly refreshSignal: number;
}): NotificationsController {
  const { hubBase, artifactId, refreshSignal } = options;
  const client = getHubDataClient(hubBase);
  const { notifications, remoteThreads } = useInboxSnapshot(
    hubBase,
    artifactId,
  );
  useEffect(() => {
    if (refreshSignal >= 0) client.refreshInbox(artifactId, false);
  }, [client, artifactId, refreshSignal]);
  return useMemo(
    () => ({
      notifications,
      remoteThreads,
      markRead: (id) => client.markNotificationRead(artifactId, id),
      upsertRemoteThread: (thread) =>
        client.upsertRemoteThread(artifactId, thread),
      refresh: () => client.refreshInbox(artifactId, false),
    }),
    [client, artifactId, notifications, remoteThreads],
  );
}

const HUB_ENGAGEMENT_EVENTS = [
  "pointerdown",
  "keydown",
  "wheel",
  "touchstart",
] as const;

export function useRecordCurrentHubSeen(
  current: ArtifactIndexEntry | undefined,
): void {
  const engagedRef = useRef(false);
  const maybeRecord = useEffectEvent((): void => {
    if (current && engagedRef.current && isDocumentVisibleAndFocused()) {
      recordHubSeen(current);
    }
  });

  useEffect(() => {
    if (isReadOnlyPreviewEnvironment()) return undefined;
    const listeners = new AbortController();
    const { signal } = listeners;
    const onTrusted = (event: Event): void => {
      if (!event.isTrusted || !isDocumentVisibleAndFocused()) return;
      engagedRef.current = true;
      maybeRecord();
    };
    for (const type of HUB_ENGAGEMENT_EVENTS) {
      window.addEventListener(type, onTrusted, {
        capture: true,
        passive: true,
        signal,
      });
    }
    document.addEventListener(
      "visibilitychange",
      () => {
        if (document.visibilityState !== "visible") engagedRef.current = false;
        maybeRecord();
      },
      { signal },
    );
    window.addEventListener("focus", () => maybeRecord(), { signal });
    return (): void => listeners.abort();
  }, []);

  useEffect(() => {
    if (current && !isReadOnlyPreviewEnvironment()) maybeRecord();
  }, [current]);
}

export function useHubUnseenSummary(opts: {
  readonly hubBase: string;
  readonly currentArtifactId: string;
  readonly refreshSignal: number;
}): HubUnseenSummary {
  const { hubBase, currentArtifactId, refreshSignal } = opts;
  const client = getHubDataClient(hubBase);
  const { hubs } = useHubsSnapshot(hubBase);
  const seenMap = useHubSeenMap();

  useEffect(() => {
    if (refreshSignal >= 0) client.refreshHubs(false);
  }, [client, refreshSignal]);

  useEffect(() => {
    const onFocus = (): void => client.refreshHubs(false);
    window.addEventListener("focus", onFocus);
    return (): void => window.removeEventListener("focus", onFocus);
  }, [client]);

  useRecordCurrentHubSeen(
    useMemo(
      () => hubs.find((e) => e.artifactId === currentArtifactId),
      [hubs, currentArtifactId],
    ),
  );
  const updateCount = useMemo(
    () => computeTotalHubUnseenCount(hubs, seenMap, currentArtifactId),
    [hubs, seenMap, currentArtifactId],
  );
  return {
    hubs,
    seenMap,
    updateCount,
    markAllSeen: () => markAllHubsSeen(hubs),
    refresh: () => client.refreshHubs(false),
  };
}

export function useHubSearchSync(opts: {
  readonly hubBase: string;
  readonly query: string;
  readonly namespace: string | null;
  readonly defaultNamespace?: string;
}): void {
  const { hubBase, query, namespace, defaultNamespace } = opts;
  useEffect(() => {
    getHubDataClient(hubBase).querySearch({
      query,
      namespace,
      defaultNamespace,
    });
  }, [hubBase, query, namespace, defaultNamespace]);
}

export function useHubsRefreshSignal(
  hubBase: string,
  refreshSignal: number | undefined,
): void {
  const prevRef = useRef(refreshSignal ?? 0);
  useEffect(() => {
    const client = getHubDataClient(hubBase);
    client.refreshHubs(false);
  }, [hubBase]);
  useEffect(() => {
    const next = refreshSignal ?? 0;
    if (next === prevRef.current) return;
    prevRef.current = next;
    getHubDataClient(hubBase).refreshHubs(true);
  }, [hubBase, refreshSignal]);
}
