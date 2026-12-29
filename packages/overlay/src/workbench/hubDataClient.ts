import {
  SearchDocumentSchema,
  ThreadSchema,
  type SearchHit,
  type Thread as HubThread,
  type NotificationItem,
} from "@ryansaxe/pair-protocol";
import type {
  ArtifactIndexEntry,
  DeliveryReceipt,
  LiveRun,
  SnapshotSummary,
  Attachment,
} from "@ryansaxe/pair-protocol/overlay-types";
import {
  createCoalescedTask,
  type CoalescedTaskController,
} from "../hub/hubConnection.ts";
import { readList, readStrings, toRecord } from "../lib/decode.ts";
import {
  isOriginRelativeHref,
  parseNotificationListPayload,
} from "../state/notifications.ts";
import { reconcileMarkedReadNotifications } from "../state/seenStore.ts";
import {
  type RemoteEnrichedThread,
  type WorkbenchMessage,
  type PageVersionEntry,
  type WorkbenchPageItem,
  collectNamespaces,
  patchWhere,
} from "./workbenchModel.ts";
import { fetchConditionalJson, resolveTargetApiBase } from "../transport.ts";
import {
  applyArchivedIds,
  buildSnapshotsUrl,
  buildVersionHref,
  createTopic,
  requestHub,
} from "./hubModel.ts";

type HubAttachment = NonNullable<
  HubThread["messages"][number]["attachments"]
>[number] & {
  readonly width?: number;
  readonly height?: number;
};

type HubMessage = Omit<HubThread["messages"][number], "attachments"> & {
  readonly attachments?: readonly HubAttachment[];
  readonly delivery?: DeliveryReceipt;
};

type EnrichedHubThread = Omit<HubThread, "messages"> & {
  readonly targetTitle: string;
  readonly namespace: string;
  readonly href: string;
  readonly activeStatusText?: string;
  readonly activeRunSteps?: LiveRun["steps"];
  readonly acknowledgedMessageId?: string;
  readonly includeInReview?: boolean;
  readonly totalMessageCount?: number;
  readonly hasOlderMessages?: boolean;
  readonly messages: readonly HubMessage[];
};

function hasFields(
  raw: unknown,
  type: "string" | "number",
  keys: readonly string[],
): boolean {
  const rec = toRecord(raw);
  return rec !== null && keys.every((key) => typeof rec[key] === type);
}

const isEnrichedThread = (raw: unknown): raw is EnrichedHubThread =>
  ThreadSchema.safeParse(raw).success &&
  hasFields(raw, "string", ["targetTitle", "namespace", "href"]);

const isSearchHit = (raw: unknown): raw is SearchHit =>
  SearchDocumentSchema.safeParse(toRecord(raw)?.document).success &&
  hasFields(raw, "string", ["snippet"]);

const isHubEntry = (raw: unknown): raw is ArtifactIndexEntry =>
  hasFields(raw, "string", ["artifactId", "title", "url", "updatedAt"]) &&
  hasFields(raw, "number", ["revision", "unreadCount", "draftCount"]);

const isSnapshotSummary = (raw: unknown): raw is SnapshotSummary =>
  hasFields(raw, "string", ["title", "updatedAt"]) &&
  hasFields(raw, "number", ["revision"]);

export const safeHref = (href: string): string =>
  isOriginRelativeHref(href) ? href : "/";

const toMessage = (msg: HubMessage): WorkbenchMessage => ({
  id: msg.id,
  author: msg.author,
  markdown: msg.text ?? "",
  html: msg.html,
  tsx: msg.tsx,
  ack: msg.ack,
  reactions: msg.reactions,
  selectedOptionId: msg.selectedOptionId,
  delivery: msg.delivery,
  attachments: (msg.attachments ?? []).map((att) => ({
    id: att.id,
    kind: att.kind,
    mimeType: att.mimeType,
    fileName: att.name,
    filePath: att.path,
    bytes: att.bytes,
    width: typeof att.width === "number" ? att.width : 0,
    height: typeof att.height === "number" ? att.height : 0,
  })),
  createdAt: msg.createdAt,
});

function parseEnrichedThread(raw: unknown): RemoteEnrichedThread | null {
  if (!isEnrichedThread(raw)) return null;
  return {
    id: raw.id,
    targetId: raw.targetId,
    targetTitle: raw.targetTitle,
    namespace: raw.namespace,
    href: safeHref(raw.href),
    title: raw.title,
    state: raw.state,
    anchorType: raw.anchor.type,
    anchorRoute: raw.anchor.route,
    anchorQuote: raw.anchor.quote,
    anchorLabel: raw.anchor.label,
    anchorHref: raw.anchor.href,
    activeStatusText: raw.activeStatusText,
    ...(Array.isArray(raw.activeRunSteps) && raw.activeRunSteps.length > 0
      ? { activeRunSteps: raw.activeRunSteps }
      : {}),
    acknowledgedMessageId: raw.acknowledgedMessageId,
    ...(typeof raw.includeInReview === "boolean"
      ? { includeInReview: raw.includeInReview }
      : {}),
    options: raw.options ?? [],
    messages: raw.messages.map(toMessage),
    ...(typeof raw.totalMessageCount === "number"
      ? { totalMessageCount: raw.totalMessageCount }
      : {}),
    ...(raw.hasOlderMessages === true ? { hasOlderMessages: true } : {}),
    updatedAt: raw.updatedAt,
  };
}

const parseEnrichedThreads = (raw: unknown): RemoteEnrichedThread[] =>
  readList(toRecord(raw)?.threads, parseEnrichedThread);

function parseSearchResults(raw: unknown): {
  readonly hits: readonly SearchHit[];
  readonly pinnedIds: readonly string[];
} {
  const rec = toRecord(raw);
  return {
    hits: readList(rec?.hits, (hit) => (isSearchHit(hit) ? hit : null)),
    pinnedIds: readStrings(rec?.pinnedIds),
  };
}

const parseHubEntries = (raw: unknown): ArtifactIndexEntry[] =>
  readList(toRecord(raw)?.artifacts, (entry) =>
    isHubEntry(entry) ? { ...entry, url: safeHref(entry.url) } : null,
  );

const parseSnapshots = (raw: unknown): SnapshotSummary[] | null => {
  const list = toRecord(raw)?.snapshots;
  return Array.isArray(list)
    ? readList(list, (row) => (isSnapshotSummary(row) ? row : null))
    : null;
};

type VersionRow = Pick<SnapshotSummary, "revision" | "updatedAt"> & {
  readonly summary?: string;
  readonly href?: string;
};

/** Newest first, one row per revision, topped up to a newer live revision. */
function toVersionRows(
  snapshots: readonly SnapshotSummary[],
  item: WorkbenchPageItem,
  latestRev: number,
): VersionRow[] {
  const byRevision = new Map<number, VersionRow>();
  for (const { revision, updatedAt, summary, title, href } of snapshots) {
    if (byRevision.has(revision)) continue;
    const renamed =
      title.trim().toLowerCase() !== item.title.trim().toLowerCase();
    byRevision.set(revision, {
      revision,
      updatedAt,
      summary: summary?.trim() || (renamed ? title.trim() : ""),
      href,
    });
  }
  const rows = Array.from(byRevision.values()).toSorted(
    (a, b) => b.revision - a.revision,
  );
  const top = rows[0]?.revision;
  return item.isCurrent && top !== undefined && latestRev > top
    ? [{ revision: latestRev, updatedAt: item.updatedAt }, ...rows]
    : rows;
}

/** `snapshots` is null when the hub could not answer. */
function buildPageVersions(opts: {
  readonly snapshots: readonly SnapshotSummary[] | null;
  readonly item: WorkbenchPageItem;
  readonly latestRev: number;
  readonly hasPrevious: boolean;
}): PageVersionEntry[] {
  const { snapshots, item, latestRev } = opts;
  let rows: VersionRow[] = [];
  if (snapshots) rows = toVersionRows(snapshots, item, latestRev);
  else if (item.isCurrent && opts.hasPrevious && latestRev > 1) {
    rows = Array.from({ length: latestRev }, (_, idx) => ({
      revision: latestRev - idx,
      updatedAt: idx === 0 ? item.updatedAt : "",
    }));
  }
  return rows.map(({ revision, updatedAt, summary = "", href }, idx) => ({
    revision,
    updatedAt,
    summary,
    href:
      href && isOriginRelativeHref(href)
        ? href
        : buildVersionHref(item.href, revision, idx === 0),
    isLatest: idx === 0,
  }));
}

interface HubsSnapshot {
  readonly hubs: readonly ArtifactIndexEntry[];
  readonly loaded: boolean;
  readonly busyIds: ReadonlySet<string>;
}

export interface HubArchiveBatchResult {
  readonly ok: boolean;
  readonly updatedIds: readonly string[];
  readonly skippedIds: readonly string[];
  readonly cascadedIds: readonly string[];
}

interface InboxSnapshot {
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

interface CrossTargetReplyInput extends ThreadRef {
  readonly text: string;
  readonly selectedOptionId?: string;
  readonly attachments?: readonly Attachment[];
  readonly clientRequestId?: string;
}

export interface CrossTargetPatch {
  readonly unread?: boolean;
  readonly toggleReaction?: { messageId: string; emoji: string };
  readonly resolved?: boolean;
  readonly includeInReview?: boolean;
}

function createHubsTopic(hubBase: string) {
  const topic = createTopic<HubsSnapshot>({
    hubs: [],
    loaded: false,
    busyIds: new Set(),
  });
  const api = `${hubBase}/__pair/api/artifacts`;
  const batchApi = `${hubBase}/__pair/api/targets/archive-batch`;
  const poll = createCoalescedTask({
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
  const commitArchive = (
    changedIds: ReadonlySet<string>,
    archived: boolean,
  ): void => {
    topic.patch({
      busyIds: new Set(),
      hubs: applyArchivedIds(topic.get().hubs, changedIds, archived),
    });
    poll.schedule(true);
  };
  return {
    useHubs: topic.useSnapshot,
    refreshHubs: poll.schedule,
    setHubArchived: async (
      { artifactId }: ArtifactIndexEntry,
      archived: boolean,
    ): Promise<HubArchiveBatchResult> => {
      topic.patch({ busyIds: new Set([artifactId]) });
      const res = await requestHub(
        `${api}/${encodeURIComponent(artifactId)}/archive`,
        "POST",
        { archived },
      );
      if (!res.ok) {
        topic.patch({ busyIds: new Set() });
        return { ok: false, updatedIds: [], skippedIds: [], cascadedIds: [] };
      }
      const cascadedIds = readStrings(toRecord(res.body)?.cascadedIds);
      const updatedIds = [artifactId];
      commitArchive(new Set([...updatedIds, ...cascadedIds]), archived);
      return { ok: true, updatedIds, skippedIds: [], cascadedIds };
    },
    archiveHubsBatch: async (
      targetIds: readonly string[],
      archived: boolean,
      opts?: { readonly skipActive?: boolean },
    ): Promise<HubArchiveBatchResult> => {
      if (targetIds.length === 0) {
        return { ok: false, updatedIds: [], skippedIds: [], cascadedIds: [] };
      }
      topic.patch({ busyIds: new Set(targetIds) });
      const res = await requestHub(batchApi, "POST", {
        targetIds,
        archived,
        ...(opts?.skipActive ? { skipActive: true } : {}),
      });
      if (!res.ok) {
        topic.patch({ busyIds: new Set() });
        return { ok: false, updatedIds: [], skippedIds: [], cascadedIds: [] };
      }
      const rec = toRecord(res.body);
      const updatedIds = readStrings(rec?.updatedIds);
      const skippedIds = readStrings(rec?.skippedIds);
      const cascadedIds = readStrings(rec?.cascadedIds);
      commitArchive(new Set([...updatedIds, ...cascadedIds]), archived);
      return { ok: true, updatedIds, skippedIds, cascadedIds };
    },
  };
}

interface InboxBucket {
  readonly topic: ReturnType<typeof createTopic<InboxSnapshot>>;
  readonly markedReadIds: Set<string>;
  readonly poll: CoalescedTaskController;
  readonly isActive: () => boolean;
  readonly syncNow: () => Promise<boolean>;
}

function createInboxBucket(hubBase: string, artifactId: string): InboxBucket {
  const topic = createTopic<InboxSnapshot>({
    notifications: [],
    remoteThreads: [],
  });
  const markedReadIds = new Set<string>();
  let threadsEtag: string | undefined;
  let loaded = false;
  let inFlightSync: Promise<boolean> | null = null;

  const patchInboxData = (
    items: ReturnType<typeof parseNotificationListPayload> | null,
    nextThreads: RemoteEnrichedThread[] | null,
  ): void => {
    if (!items && !nextThreads) return;
    topic.patch({
      ...(items && {
        notifications: reconcileMarkedReadNotifications(items, markedReadIds),
      }),
      ...(nextThreads && { remoteThreads: nextThreads }),
    });
  };

  const applyInboxResult = (
    notifs: Awaited<ReturnType<typeof requestHub>>,
    threads: Awaited<ReturnType<typeof fetchConditionalJson>>,
  ): boolean => {
    if (threads.etag) threadsEtag = threads.etag;
    if (threads.ok) loaded = true;
    const items = notifs.ok ? parseNotificationListPayload(notifs.body) : null;
    const nextThreads =
      threads.ok && threads.status !== 304
        ? parseEnrichedThreads(threads.body)
        : null;
    patchInboxData(items, nextThreads);
    return threads.ok && (notifs.ok || notifs.status === 404);
  };

  const fetchInboxOnce = (): Promise<boolean> => {
    if (inFlightSync) return inFlightSync;
    inFlightSync = Promise.all([
      requestHub(
        `${hubBase}/__pair/api/notifications?targetId=${encodeURIComponent(artifactId)}&compact=1`,
      ),
      fetchConditionalJson(`${hubBase}/__pair/api/threads`, threadsEtag),
    ])
      .then(([notifs, threads]) => applyInboxResult(notifs, threads))
      .finally(() => {
        inFlightSync = null;
      });
    return inFlightSync;
  };

  const poll = createCoalescedTask({
    coalesceMs: 200,
    shouldRun: topic.hasListeners,
    run: async () => {
      await fetchInboxOnce();
    },
  });
  return {
    topic,
    markedReadIds,
    poll,
    isActive: () => loaded || topic.hasListeners(),
    syncNow: () =>
      loaded || topic.hasListeners() ? fetchInboxOnce() : Promise.resolve(true),
  };
}

function applyOptimisticPatch(
  thread: RemoteEnrichedThread,
  patch: CrossTargetPatch,
): RemoteEnrichedThread {
  if (patch.resolved !== undefined) {
    return {
      ...thread,
      state: patch.resolved ? "resolved" : "waiting",
      includeInReview: patch.includeInReview ?? true,
    };
  }
  if (patch.includeInReview !== undefined) {
    return { ...thread, includeInReview: patch.includeInReview };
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
    hasActiveInbox: (artifactId: string): boolean =>
      buckets.get(artifactId)?.isActive() ?? false,
    syncInboxNow: (artifactId: string): Promise<boolean> => {
      const bucket = buckets.get(artifactId);
      return bucket ? bucket.syncNow() : Promise.resolve(true);
    },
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
        `${hubBase}/__pair/api/notifications/${encodeURIComponent(id)}/read`,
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
      else if (res.ok) poll.schedule();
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
    const res = await requestHub(
      `${hubBase}/__pair/api/search?${params.toString()}`,
    );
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
        `${hubBase}/__pair/api/search/${encodeURIComponent(docId)}/curation`,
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

type HubDataClient = ReturnType<typeof createHubDataClient>;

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
