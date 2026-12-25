/**
 * One data client per hub: coalesced hub and inbox polling, debounced search,
 * and optimistic cross-target thread mutations. Mounting and refresh triggers
 * live in `hooks/useWorkbenchLifecycle.ts`.
 */
import type { NotificationItem, SearchHit } from "@ryansaxe/pair-protocol";
import type {
  ArtifactIndexEntry,
  Attachment,
} from "@ryansaxe/pair-protocol/overlay-types";
import { toRecord } from "../lib/decode.ts";
import {
  parseNotificationListPayload,
  reconcileMarkedReadNotifications,
} from "../state/notifications.ts";
import { resolveTargetApiBase } from "../transport.ts";
import {
  parseEnrichedThread,
  parseEnrichedThreads,
  parseHubEntries,
  parseSearchResults,
  parseSnapshots,
} from "./hubPayloads.ts";
import {
  createCoalescedPoll,
  createTopic,
  requestHub,
  type CoalescedPollController,
} from "./hubTopic.ts";
import { buildPageVersions, buildSnapshotsUrl } from "./pageVersions.ts";
import {
  collectNamespaces,
  patchWhere,
  type PageVersionEntry,
  type RemoteEnrichedThread,
  type WorkbenchPageItem,
} from "./workbenchModel.ts";

export { createCoalescedPoll } from "./hubTopic.ts";
export {
  computeTotalHubUnseenCount,
  isDocumentVisibleAndFocused,
  markAllHubsSeen,
  recordHubSeen,
  useHubSeenMap,
  type HubUnseenSummary,
} from "./hubSeen.ts";

export interface HubsSnapshot {
  readonly hubs: readonly ArtifactIndexEntry[];
  readonly loaded: boolean;
  readonly busyId: string | null;
}

export interface InboxSnapshot {
  readonly notifications: readonly NotificationItem[];
  readonly remoteThreads: readonly RemoteEnrichedThread[];
}

export interface SearchSnapshot {
  readonly available: boolean;
  readonly hits: readonly SearchHit[];
  readonly namespaces: readonly string[];
  readonly pinnedDocIds: ReadonlySet<string>;
}

export interface NotificationsController extends InboxSnapshot {
  readonly markRead: (id: string) => void;
  readonly upsertRemoteThread: (thread: RemoteEnrichedThread) => void;
  readonly refresh: () => void;
}

interface ThreadRef {
  readonly targetId: string;
  readonly threadId: string;
}

export interface CrossTargetReplyInput extends ThreadRef {
  readonly text: string;
  readonly selectedOptionId?: string;
  readonly attachments?: readonly Attachment[];
}

export interface CrossTargetPatch {
  readonly unread?: boolean;
  readonly toggleReaction?: { messageId: string; emoji: string };
  readonly resolved?: boolean;
}

function createHubsTopic(hubBase: string) {
  const topic = createTopic<HubsSnapshot>({
    hubs: [],
    loaded: false,
    busyId: null,
  });
  const api = `${hubBase}/__pair/api/artifacts`;
  const poll = createCoalescedPoll({
    coalesceMs: 250,
    shouldRun: topic.hasListeners,
    run: async () => {
      const res = await requestHub(api);
      topic.patch({
        hubs: res.ok ? parseHubEntries(res.body) : [],
        loaded: true,
      });
    },
  });
  return {
    useHubs: topic.useSnapshot,
    refreshHubs: poll.schedule,
    setHubArchived: async (
      { artifactId }: ArtifactIndexEntry,
      archived: boolean,
    ): Promise<boolean> => {
      topic.patch({ busyId: artifactId });
      const { ok } = await requestHub(
        `${api}/${encodeURIComponent(artifactId)}/archive`,
        "POST",
        { archived },
      );
      if (!ok) {
        topic.patch({ busyId: null });
        return false;
      }
      topic.patch({
        busyId: null,
        hubs: patchWhere(
          topic.get().hubs,
          (entry) => entry.artifactId === artifactId,
          { archived, liveness: archived ? "archived" : "offline" },
        ),
      });
      poll.schedule(true);
      return true;
    },
  };
}

interface InboxBucket {
  readonly topic: ReturnType<typeof createTopic<InboxSnapshot>>;
  readonly markedReadIds: Set<string>;
  readonly poll: CoalescedPollController;
}

function createInboxBucket(hubBase: string, artifactId: string): InboxBucket {
  const topic = createTopic<InboxSnapshot>({
    notifications: [],
    remoteThreads: [],
  });
  const markedReadIds = new Set<string>();
  const poll = createCoalescedPoll({
    coalesceMs: 200,
    shouldRun: topic.hasListeners,
    run: async () => {
      const [notifs, threads] = await Promise.all([
        requestHub(
          `${hubBase}/api/notifications?targetId=${encodeURIComponent(artifactId)}`,
        ),
        requestHub(`${hubBase}/__pair/api/threads`),
      ]);
      const items = notifs.ok
        ? parseNotificationListPayload(notifs.body)
        : null;
      if (!items && !threads.ok) return;
      topic.patch({
        ...(items && {
          notifications: reconcileMarkedReadNotifications(items, markedReadIds),
        }),
        ...(threads.ok && {
          remoteThreads: parseEnrichedThreads(threads.body),
        }),
      });
    },
  });
  return { topic, markedReadIds, poll };
}

function applyOptimisticPatch(
  thread: RemoteEnrichedThread,
  patch: CrossTargetPatch,
): RemoteEnrichedThread {
  if (patch.resolved !== undefined) {
    return { ...thread, state: patch.resolved ? "resolved" : "waiting" };
  }
  return patch.unread === false && thread.state === "unread"
    ? { ...thread, state: "waiting" }
    : thread;
}

function createInboxTopics(hubBase: string) {
  const buckets = new Map<string, InboxBucket>();
  const getBucket = (artifactId: string): InboxBucket => {
    const existing = buckets.get(artifactId);
    if (existing) return existing;
    const bucket = createInboxBucket(hubBase, artifactId);
    buckets.set(artifactId, bucket);
    return bucket;
  };
  const upsertRemoteThread = (
    artifactId: string,
    thread: RemoteEnrichedThread,
  ): void => {
    const { topic } = getBucket(artifactId);
    const { remoteThreads } = topic.get();
    const isSame = (t: RemoteEnrichedThread): boolean =>
      t.id === thread.id && t.targetId === thread.targetId;
    topic.patch({
      remoteThreads: remoteThreads.some(isSame)
        ? remoteThreads.map((t) => (isSame(t) ? thread : t))
        : [thread, ...remoteThreads],
    });
  };
  return {
    useInbox: (artifactId: string): InboxSnapshot =>
      getBucket(artifactId).topic.useSnapshot(),
    refreshInbox: (artifactId: string, immediate = false): void =>
      getBucket(artifactId).poll.schedule(immediate),
    upsertRemoteThread,
    markNotificationRead: (artifactId: string, id: string): void => {
      const { topic, markedReadIds } = getBucket(artifactId);
      markedReadIds.add(id);
      topic.patch({
        notifications: patchWhere(
          topic.get().notifications,
          (item) => item.id === id,
          { unread: false },
        ),
      });
      void requestHub(
        `${hubBase}/api/notifications/${encodeURIComponent(id)}/read`,
        "POST",
      ).then((res) => {
        if (!res.ok) markedReadIds.delete(id);
      });
    },
    sendCrossTargetReply: async (
      artifactId: string,
      { targetId, threadId, ...payload }: CrossTargetReplyInput,
    ): Promise<{ readonly ok: boolean; readonly notFound: boolean }> => {
      const res = await requestHub(
        `${hubBase}/__pair/api/threads/${encodeURIComponent(targetId)}/${encodeURIComponent(threadId)}/reply`,
        "POST",
        payload,
      );
      if (res.ok) {
        const thread = parseEnrichedThread(toRecord(res.body)?.thread);
        if (thread) upsertRemoteThread(artifactId, thread);
        else getBucket(artifactId).poll.schedule(true);
      }
      return { ok: res.ok, notFound: res.status === 404 };
    },
    patchCrossTargetThread: async (
      artifactId: string,
      apiBase: string,
      { targetId, threadId, ...patch }: ThreadRef & CrossTargetPatch,
    ): Promise<void> => {
      const { topic, poll } = getBucket(artifactId);
      const existing = topic
        .get()
        .remoteThreads.find(
          (t) => t.id === threadId && t.targetId === targetId,
        );
      if (existing) {
        upsertRemoteThread(artifactId, applyOptimisticPatch(existing, patch));
      }
      const res = await requestHub(
        `${resolveTargetApiBase(apiBase, targetId)}/threads/${encodeURIComponent(threadId)}`,
        "PATCH",
        patch,
      );
      const saved = res.ok
        ? parseEnrichedThread(toRecord(res.body)?.enrichedThread)
        : existing;
      if (saved) upsertRemoteThread(artifactId, saved);
      if (res.ok) poll.schedule();
    },
  };
}

function createSearchTopic(hubBase: string) {
  const topic = createTopic<SearchSnapshot>({
    available: false,
    hits: [],
    namespaces: [],
    pinnedDocIds: new Set(),
  });
  let current: { query: string; namespace: string | null } = {
    query: "",
    namespace: null,
  };
  let knownNamespaces: string[] = [];
  let timer: ReturnType<typeof setTimeout> | undefined;
  let requestSeq = 0;

  const runSearch = async (): Promise<void> => {
    requestSeq += 1;
    const seq = requestSeq;
    const params = new URLSearchParams();
    if (current.query.trim()) params.set("q", current.query.trim());
    if (current.namespace) params.set("namespace", current.namespace);
    const res = await requestHub(`${hubBase}/api/search?${params.toString()}`);
    if (seq !== requestSeq || !res.ok) return;
    const { hits, pinnedIds } = parseSearchResults(res.body);
    knownNamespaces = collectNamespaces({
      hits,
      activeNamespace: null,
      knownNamespaces,
    });
    const pinnedDocIds = new Set(pinnedIds);
    for (const { document: doc } of hits) {
      if (doc.tier === "pinned") pinnedDocIds.add(doc.id);
    }
    topic.patch({
      available: true,
      hits,
      namespaces: knownNamespaces,
      pinnedDocIds,
    });
  };

  return {
    useSearch: topic.useSnapshot,
    querySearch: (opts: {
      readonly query: string;
      readonly namespace: string | null;
      readonly defaultNamespace?: string;
    }): void => {
      if (opts.defaultNamespace) {
        knownNamespaces = collectNamespaces({
          hits: [],
          activeNamespace: opts.defaultNamespace,
          knownNamespaces,
        });
      }
      current = { query: opts.query, namespace: opts.namespace };
      // Outdates any request in flight before the debounce elapses.
      requestSeq += 1;
      clearTimeout(timer);
      if (opts.query.trim()) timer = setTimeout(() => void runSearch(), 100);
      else void runSearch();
    },
    togglePinByDocId: (docId: string, currentlyPinned: boolean): void => {
      const { hits, pinnedDocIds } = topic.get();
      const toggled = hits.find((hit) => hit.document.id === docId);
      const next = new Set(pinnedDocIds);
      if (currentlyPinned) next.delete(docId);
      else next.add(docId);
      const tier = currentlyPinned ? "live" : "pinned";
      topic.patch({
        pinnedDocIds: next,
        ...(toggled && {
          hits: patchWhere(hits, (hit) => hit === toggled, {
            document: { ...toggled.document, tier },
          }),
        }),
      });
      void requestHub(
        `${hubBase}/api/search/${encodeURIComponent(docId)}/curation`,
        "POST",
        { tier: currentlyPinned ? null : "pinned" },
      ).then(runSearch);
    },
  };
}

const createHubDataClient = (hubBase: string) => ({
  ...createHubsTopic(hubBase),
  ...createInboxTopics(hubBase),
  ...createSearchTopic(hubBase),
});

export type HubDataClient = ReturnType<typeof createHubDataClient>;

const clients = new Map<string, HubDataClient>();

export function getHubDataClient(hubBase: string): HubDataClient {
  const existing = clients.get(hubBase);
  if (existing) return existing;
  const client = createHubDataClient(hubBase);
  clients.set(hubBase, client);
  return client;
}

export const useHubsSnapshot = (hubBase: string): HubsSnapshot =>
  getHubDataClient(hubBase).useHubs();

export const useInboxSnapshot = (
  hubBase: string,
  artifactId: string,
): InboxSnapshot => getHubDataClient(hubBase).useInbox(artifactId);

export const useSearchSnapshot = (hubBase: string): SearchSnapshot =>
  getHubDataClient(hubBase).useSearch();

export async function fetchPageVersions(opts: {
  readonly item: WorkbenchPageItem;
  readonly targetBase: string;
  readonly latestRev: number;
  readonly hasPrevious: boolean;
}): Promise<PageVersionEntry[]> {
  const res = await requestHub(
    buildSnapshotsUrl(opts.targetBase, opts.item.href),
  );
  return buildPageVersions({
    ...opts,
    snapshots: res.ok ? parseSnapshots(res.body) : null,
  });
}
