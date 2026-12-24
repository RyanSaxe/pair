/**
 * Coalesced Hub data client (`createCoalescedPoll`, `getHubDataClient`,
 * `useSyncExternalStore` selectors), persistent `hubSeen` store with Bug 4
 * preview isolation, and shared thread/reply/snapshot network mutations.
 * Zero `useEffect` — lifecycle mounting lives in `hooks/useWorkbenchLifecycle.ts`.
 */
import { useSyncExternalStore } from "react";
import type { NotificationItem, SearchHit } from "@ryansaxe/pair-protocol";
import type { ArtifactIndexEntry } from "@ryansaxe/pair-protocol/overlay-types";
import { readList, toRecord } from "../lib/decode.ts";
import { isReadOnlyPreviewEnvironment } from "../route.ts";
import {
  parseNotificationListPayload,
  reconcileMarkedReadNotifications,
} from "../state/notifications.ts";
import { readStorageJson, writeStorageJson } from "../state/storage.ts";
import { resolveTargetApiBase } from "../transport.ts";
import {
  buildFallbackVersions,
  buildSnapshotsFetchUrl,
  buildVersionEntriesFromSnapshots,
  parseEnrichedThread,
  parseEnrichedThreadsPayload,
  parseHubEntry,
  parsePinnedIdsPayload,
  parseSearchHitsPayload,
  resolveHubLiveness,
} from "./hubParsers.ts";
import {
  applyOptimisticRemotePatch,
  collectNamespaces,
  type PageVersionEntry,
  type RemoteEnrichedThread,
  type WorkbenchPageItem,
} from "./workbenchModel.ts";

export { isReadOnlyPreviewEnvironment };
export * from "./hubParsers.ts";

// ── Coalesced Polling State Machine ──

export type CoalescedPollPhase = "idle" | "in_flight" | "rerun_queued";

export interface CoalescedPollController {
  readonly getPhase: () => CoalescedPollPhase;
  readonly schedule: (immediate?: boolean) => void;
  readonly reset: () => void;
  readonly dispose: () => void;
}

export function createCoalescedPoll(options: {
  readonly coalesceMs: number;
  readonly run: () => Promise<void>;
  readonly shouldRun?: () => boolean;
}): CoalescedPollController {
  let phase: CoalescedPollPhase = "idle";
  let lastStartedAt = 0;
  let timerId: number | null = null;
  let generation = 0;

  const clearTimer = (): void => {
    if (timerId !== null && typeof window !== "undefined") {
      window.clearTimeout(timerId);
    }
    timerId = null;
  };
  const canRun = (): boolean => options.shouldRun?.() ?? true;

  const start = (): void => {
    clearTimer();
    if (!canRun()) {
      phase = "idle";
      return;
    }
    phase = "in_flight";
    lastStartedAt = Date.now();
    const runGen = generation;
    void options.run().finally(() => {
      if (runGen !== generation) return;
      const rerun = phase === "rerun_queued";
      phase = "idle";
      if (rerun && canRun()) schedule(false);
    });
  };

  const schedule = (immediate = false): void => {
    if (phase === "in_flight" || phase === "rerun_queued") {
      phase = "rerun_queued";
      return;
    }
    const elapsed = Date.now() - lastStartedAt;
    if (
      !immediate &&
      lastStartedAt > 0 &&
      elapsed < options.coalesceMs &&
      typeof window !== "undefined"
    ) {
      if (timerId === null) {
        timerId = window.setTimeout(
          () => {
            timerId = null;
            if (canRun()) start();
          },
          Math.max(10, options.coalesceMs - elapsed),
        );
      }
      return;
    }
    start();
  };

  const reset = (): void => {
    generation += 1;
    clearTimer();
    phase = "idle";
    lastStartedAt = 0;
  };

  return { getPhase: () => phase, schedule, reset, dispose: reset };
}

// ── Persistent `hubSeen` Store ──

export const HUB_SEEN_STORAGE_KEY = "pair-overlay:hub-seen";
const HUB_SEEN_CHANGED_EVENT = "pair-overlay:hub-seen-changed";

export interface HubSeenRecord {
  readonly revision: number;
  readonly pages?: Readonly<Record<string, number>>;
}
export type HubSeenMap = Readonly<Record<string, HubSeenRecord>>;

export interface HubUnseenDelta {
  readonly newPages: number;
  readonly newRevision: boolean;
  readonly unseenPageIds: ReadonlySet<string>;
  readonly deltaCount: number;
  readonly deltaLabel: string | null;
}

export interface HubUnseenSummary {
  readonly hubs: readonly ArtifactIndexEntry[];
  readonly seenMap: HubSeenMap;
  readonly updateCount: number;
  readonly markAllSeen: () => void;
  readonly refresh: () => void;
}

const EMPTY_DELTA: HubUnseenDelta = {
  newPages: 0,
  newRevision: false,
  unseenPageIds: new Set<string>(),
  deltaCount: 0,
  deltaLabel: null,
};

const parsePositiveRev = (raw: unknown): number | null =>
  typeof raw === "number" && Number.isFinite(raw) && raw > 0
    ? Math.floor(raw)
    : null;

function parseSeenRecord(raw: unknown): HubSeenRecord | null {
  const rec = toRecord(raw);
  const revision = rec ? parsePositiveRev(rec.revision) : null;
  if (!rec || revision === null) return null;
  const rawPages = toRecord(rec.pages);
  if (!rawPages) return { revision };
  const pages: Record<string, number> = {};
  let hasAny = false;
  for (const [pageId, val] of Object.entries(rawPages)) {
    const rev = parsePositiveRev(val);
    if (rev !== null) {
      pages[pageId] = rev;
      hasAny = true;
    }
  }
  return hasAny ? { revision, pages } : { revision };
}

export function readHubSeenMap(): HubSeenMap {
  const parsed = toRecord(readStorageJson("local", HUB_SEEN_STORAGE_KEY));
  if (!parsed) return {};
  const out: Record<string, HubSeenRecord> = {};
  for (const [hubId, val] of Object.entries(parsed)) {
    const rec = parseSeenRecord(val);
    if (rec) out[hubId] = rec;
  }
  return out;
}

let cachedSeenRaw: string | null | undefined;
let cachedSeenMap: HubSeenMap = {};

export function getHubSeenSnapshot(): HubSeenMap {
  if (typeof window === "undefined") return cachedSeenMap;
  try {
    const raw = window.localStorage.getItem(HUB_SEEN_STORAGE_KEY);
    if (raw === cachedSeenRaw) return cachedSeenMap;
    cachedSeenRaw = raw;
    cachedSeenMap = readHubSeenMap();
  } catch {
    // Ignore storage failures
  }
  return cachedSeenMap;
}

function writeHubSeenMap(next: HubSeenMap): void {
  if (typeof window === "undefined") return;
  writeStorageJson("local", HUB_SEEN_STORAGE_KEY, next);
  try {
    cachedSeenRaw = window.localStorage.getItem(HUB_SEEN_STORAGE_KEY);
  } catch {
    cachedSeenRaw = undefined;
  }
  cachedSeenMap = next;
  window.dispatchEvent(new CustomEvent(HUB_SEEN_CHANGED_EVENT));
}

function mergeSeenPages(
  prevPages: Readonly<Record<string, number>> | undefined,
  entry: ArtifactIndexEntry,
): { readonly pages?: Record<string, number>; readonly changed: boolean } {
  if (!entry.pages || entry.pages.length === 0) {
    return { pages: prevPages ? { ...prevPages } : undefined, changed: false };
  }
  const merged: Record<string, number> = { ...prevPages };
  let changed = false;
  for (const page of entry.pages) {
    const latest = Math.max(1, page.latestRevision ?? 1);
    if (merged[page.id] === undefined || latest > (merged[page.id] ?? 0)) {
      merged[page.id] = latest;
      changed = true;
    }
  }
  return { pages: merged, changed };
}

function mergeHubSeenRecord(
  prev: HubSeenRecord | undefined,
  entry: ArtifactIndexEntry,
): HubSeenRecord | null {
  const nextRevision = Math.max(
    prev?.revision ?? 0,
    Math.max(1, entry.revision),
  );
  const revChanged = prev === undefined || nextRevision > prev.revision;
  const { pages, changed: pagesChanged } = mergeSeenPages(prev?.pages, entry);
  if (!revChanged && !pagesChanged) return null;
  return pages ? { revision: nextRevision, pages } : { revision: nextRevision };
}

export function recordHubSeen(entry: ArtifactIndexEntry): HubSeenMap {
  const prevMap = readHubSeenMap();
  const merged = mergeHubSeenRecord(prevMap[entry.artifactId], entry);
  if (!merged) return prevMap;
  const nextMap: Record<string, HubSeenRecord> = {
    ...prevMap,
    [entry.artifactId]: merged,
  };
  writeHubSeenMap(nextMap);
  return nextMap;
}

export function markAllHubsSeen(
  entries: readonly ArtifactIndexEntry[],
): HubSeenMap {
  const prevMap = readHubSeenMap();
  const nextMap: Record<string, HubSeenRecord> = { ...prevMap };
  let changed = false;
  for (const entry of entries) {
    const merged = mergeHubSeenRecord(nextMap[entry.artifactId], entry);
    if (merged) {
      nextMap[entry.artifactId] = merged;
      changed = true;
    }
  }
  if (!changed) return prevMap;
  writeHubSeenMap(nextMap);
  return nextMap;
}

function isHubPageUnseen(
  page: NonNullable<ArtifactIndexEntry["pages"]>[number],
  seen: HubSeenRecord | undefined,
): boolean {
  const latest = page.latestRevision ?? 1;
  if (!seen) return latest > 1;
  const seenPages = seen.pages ?? {};
  return !(page.id in seenPages) || latest > (seenPages[page.id] ?? 0);
}

function collectUnseenPageIds(
  pages: NonNullable<ArtifactIndexEntry["pages"]>,
  seen: HubSeenRecord | undefined,
): Set<string> {
  const unseen = new Set<string>();
  for (const page of pages) {
    if (isHubPageUnseen(page, seen)) unseen.add(page.id);
  }
  return unseen;
}

function formatHubDeltaLabel(
  newPages: number,
  newRevision: boolean,
  revision: number,
): string | null {
  if (newPages === 1) return "1 new page";
  if (newPages > 1) return `${newPages} new pages`;
  return newRevision ? `Updated v${revision}` : null;
}

export function computeHubUnseenDelta(
  entry: ArtifactIndexEntry,
  seenMap: HubSeenMap,
  currentArtifactId: string,
): HubUnseenDelta {
  if (
    entry.artifactId === currentArtifactId ||
    resolveHubLiveness(entry) === "archived"
  ) {
    return EMPTY_DELTA;
  }
  const seen = seenMap[entry.artifactId];
  const hasPages = Boolean(entry.pages && entry.pages.length > 0);
  const unseenPageIds = entry.pages?.length
    ? collectUnseenPageIds(entry.pages, seen)
    : new Set<string>();
  const newPages = unseenPageIds.size;
  const newRevision = !hasPages && entry.revision > (seen?.revision ?? 1);
  const deltaCount = newPages > 0 ? newPages : Number(newRevision);
  return {
    newPages,
    newRevision,
    unseenPageIds,
    deltaCount,
    deltaLabel: formatHubDeltaLabel(newPages, newRevision, entry.revision),
  };
}

export function computeTotalHubUnseenCount(
  entries: readonly ArtifactIndexEntry[],
  seenMap: HubSeenMap,
  currentArtifactId: string,
): number {
  let total = 0;
  for (const entry of entries) {
    total += computeHubUnseenDelta(
      entry,
      seenMap,
      currentArtifactId,
    ).deltaCount;
  }
  return total;
}

export function subscribeHubSeen(listener: () => void): () => void {
  if (typeof window === "undefined") return () => undefined;
  const onStorage = (ev: StorageEvent): void => {
    if (ev.key === null || ev.key === HUB_SEEN_STORAGE_KEY) listener();
  };
  window.addEventListener(HUB_SEEN_CHANGED_EVENT, listener);
  window.addEventListener("storage", onStorage);
  return (): void => {
    window.removeEventListener(HUB_SEEN_CHANGED_EVENT, listener);
    window.removeEventListener("storage", onStorage);
  };
}

export function isDocumentVisibleAndFocused(): boolean {
  if (typeof document === "undefined") return false;
  return (
    document.visibilityState === "visible" &&
    (typeof document.hasFocus !== "function" || document.hasFocus())
  );
}

export const useHubSeenMap = (): HubSeenMap =>
  useSyncExternalStore(
    subscribeHubSeen,
    getHubSeenSnapshot,
    getHubSeenSnapshot,
  );

// ── Coalesced HubDataClient ──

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

export interface NotificationsController {
  readonly notifications: readonly NotificationItem[];
  readonly remoteThreads: readonly RemoteEnrichedThread[];
  readonly markRead: (id: string) => void;
  readonly upsertRemoteThread: (thread: RemoteEnrichedThread) => void;
  readonly refresh: () => void;
}

export interface CrossTargetReplyResult {
  readonly ok: boolean;
  readonly notFound?: boolean;
}

export interface CrossTargetReplyInput {
  readonly targetId: string;
  readonly threadId: string;
  readonly text: string;
  readonly selectedOptionId?: string;
  readonly attachments?: readonly import("@ryansaxe/pair-protocol/overlay-types").Attachment[];
  readonly keepalive?: boolean;
}

export interface CrossTargetPatchInput {
  readonly targetId: string;
  readonly threadId: string;
  readonly unread?: boolean;
  readonly toggleReaction?: { messageId: string; emoji: string };
  readonly resolved?: boolean;
}

function createTopic<T>(initial: T) {
  let snapshot = initial;
  const listeners = new Set<() => void>();
  return {
    get: (): T => snapshot,
    hasListeners: (): boolean => listeners.size > 0,
    set: (next: T): void => {
      snapshot = next;
      for (const listener of listeners) listener();
    },
    subscribe: (listener: () => void): (() => void) => {
      listeners.add(listener);
      return (): void => {
        listeners.delete(listener);
      };
    },
  };
}

async function fetchJson(url: string): Promise<unknown> {
  try {
    const res = await fetch(url, { cache: "no-store" });
    return res.ok ? await res.json() : null;
  } catch {
    return null;
  }
}

function mergePinnedIds(
  prev: ReadonlySet<string>,
  hits: readonly SearchHit[],
  pinnedIds: readonly string[] | null,
): Set<string> {
  const next = new Set(pinnedIds ?? prev);
  for (const hit of hits) {
    if (hit.document.tier === "pinned") next.add(hit.document.id);
    else if (pinnedIds === null) next.delete(hit.document.id);
  }
  return next;
}

function updateSearchHitTier(
  hits: readonly SearchHit[],
  docId: string,
  tier: "pinned" | "live",
): SearchHit[] {
  const next: SearchHit[] = [];
  for (const item of hits) {
    next.push(
      item.document.id === docId
        ? { ...item, document: { ...item.document, tier } }
        : item,
    );
  }
  return next;
}

function markNotificationListRead(
  items: readonly NotificationItem[],
  id: string,
): NotificationItem[] {
  const next: NotificationItem[] = [];
  for (const item of items) {
    next.push(
      item.id === id && item.unread ? { ...item, unread: false } : item,
    );
  }
  return next;
}

function updateHubArchivedFlag(
  hubs: readonly ArtifactIndexEntry[],
  artifactId: string,
  archived: boolean,
): ArtifactIndexEntry[] {
  const next: ArtifactIndexEntry[] = [];
  for (const entry of hubs) {
    next.push(
      entry.artifactId === artifactId
        ? { ...entry, archived, liveness: archived ? "archived" : "offline" }
        : entry,
    );
  }
  return next;
}

function buildThreadPatchPayload(
  input: CrossTargetPatchInput,
): Record<string, unknown> {
  const payload: Record<string, unknown> = {};
  if (input.unread !== undefined) payload.unread = input.unread;
  if (input.toggleReaction) payload.toggleReaction = input.toggleReaction;
  if (input.resolved !== undefined) payload.resolved = input.resolved;
  return payload;
}

async function postJson(
  url: string,
  body?: Record<string, unknown>,
  keepalive?: boolean,
): Promise<Response | null> {
  try {
    return await fetch(url, {
      method: "POST",
      ...(body ? { headers: { "content-type": "application/json" } } : {}),
      ...(keepalive ? { keepalive: true } : {}),
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
  } catch {
    return null;
  }
}

async function sendThreadPatch(
  url: string,
  payload: Record<string, unknown>,
): Promise<{
  readonly ok: boolean;
  readonly thread: RemoteEnrichedThread | null;
}> {
  try {
    const res = await fetch(url, {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(payload),
    });
    if (!res.ok) return { ok: false, thread: null };
    return {
      ok: true,
      thread: parseEnrichedThread(toRecord(await res.json())?.enrichedThread),
    };
  } catch {
    return { ok: false, thread: null };
  }
}

function createHubDataClient(hubBase: string) {
  const hubs = createTopic<HubsSnapshot>({
    hubs: [],
    loaded: false,
    busyId: null,
  });
  const hubsPoll = createCoalescedPoll({
    coalesceMs: 250,
    shouldRun: hubs.hasListeners,
    run: async () => {
      const parsed = await fetchJson(`${hubBase}/__pair/api/artifacts`);
      const list = Array.isArray(parsed) ? parsed : toRecord(parsed)?.artifacts;
      hubs.set({
        ...hubs.get(),
        hubs: Array.isArray(list) ? readList(list, parseHubEntry) : [],
        loaded: true,
      });
    },
  });

  const inboxBuckets = new Map<
    string,
    {
      readonly topic: ReturnType<typeof createTopic<InboxSnapshot>>;
      readonly markedReadIds: Set<string>;
      readonly poll: CoalescedPollController;
    }
  >();
  const getInbox = (artifactId: string) => {
    let bucket = inboxBuckets.get(artifactId);
    if (!bucket) {
      const topic = createTopic<InboxSnapshot>({
        notifications: [],
        remoteThreads: [],
      });
      const markedReadIds = new Set<string>();
      const poll = createCoalescedPoll({
        coalesceMs: 200,
        shouldRun: topic.hasListeners,
        run: async () => {
          const [rawNotifs, rawThreads] = await Promise.all([
            fetchJson(
              `${hubBase}/api/notifications?targetId=${encodeURIComponent(artifactId)}`,
            ),
            fetchJson(`${hubBase}/__pair/api/threads`),
          ]);
          const notifs = rawNotifs
            ? parseNotificationListPayload(rawNotifs)
            : null;
          const threads = rawThreads
            ? parseEnrichedThreadsPayload(rawThreads)
            : null;
          if (!notifs && !threads) return;
          const prev = topic.get();
          topic.set({
            notifications: notifs
              ? reconcileMarkedReadNotifications(notifs, markedReadIds)
              : prev.notifications,
            remoteThreads: threads ?? prev.remoteThreads,
          });
        },
      });
      bucket = { topic, markedReadIds, poll };
      inboxBuckets.set(artifactId, bucket);
    }
    return bucket;
  };

  const searchTopic = createTopic<SearchSnapshot>({
    available: false,
    hits: [],
    namespaces: [],
    pinnedDocIds: new Set(),
  });
  let searchQuery = "";
  let searchNs: string | null = null;
  let knownNamespaces: string[] = [];
  let searchTimer: number | null = null;
  let searchSeq = 0;

  const runSearchNow = (
    query: string,
    namespace: string | null,
    seq: number,
  ): void => {
    const params = new URLSearchParams();
    if (query.trim()) params.set("q", query.trim());
    if (namespace) params.set("namespace", namespace);
    void fetchJson(`${hubBase}/api/search?${params.toString()}`).then((raw) => {
      if (seq !== searchSeq || !raw) return;
      const hits = parseSearchHitsPayload(raw);
      if (!hits) return;
      const pinnedDocIds = mergePinnedIds(
        searchTopic.get().pinnedDocIds,
        hits,
        parsePinnedIdsPayload(raw),
      );
      knownNamespaces = collectNamespaces({
        hits,
        activeNamespace: null,
        knownNamespaces,
      });
      searchTopic.set({
        available: true,
        hits,
        namespaces: knownNamespaces,
        pinnedDocIds,
      });
    });
  };

  const upsertRemoteThread = (
    artifactId: string,
    thread: RemoteEnrichedThread,
  ): void => {
    const bucket = getInbox(artifactId);
    const prev = bucket.topic.get();
    const exists = prev.remoteThreads.some(
      (t) => t.id === thread.id && t.targetId === thread.targetId,
    );
    bucket.topic.set({
      ...prev,
      remoteThreads: exists
        ? prev.remoteThreads.map((t) =>
            t.id === thread.id && t.targetId === thread.targetId ? thread : t,
          )
        : [thread, ...prev.remoteThreads],
    });
  };

  const togglePinByDocId = (docId: string, currentlyPinned: boolean): void => {
    const nextPinned = !currentlyPinned;
    const nextTier = nextPinned ? "pinned" : null;
    const cur = searchTopic.get();
    const nextSet = new Set(cur.pinnedDocIds);
    if (nextPinned) nextSet.add(docId);
    else nextSet.delete(docId);
    searchTopic.set({
      ...cur,
      pinnedDocIds: nextSet,
      hits: updateSearchHitTier(cur.hits, docId, nextTier ?? "live"),
    });
    void postJson(
      `${hubBase}/api/search/${encodeURIComponent(docId)}/curation`,
      {
        tier: nextTier,
      },
    ).then(() => {
      searchSeq += 1;
      runSearchNow(searchQuery, searchNs, searchSeq);
    });
  };

  return {
    subscribeHubs: hubs.subscribe,
    getHubsSnapshot: hubs.get,
    refreshHubs: (immediate = false): void => hubsPoll.schedule(immediate),
    setHubArchived: async (
      item: ArtifactIndexEntry,
      archived: boolean,
    ): Promise<boolean> => {
      hubs.set({ ...hubs.get(), busyId: item.artifactId });
      const res = await postJson(
        `${hubBase}/__pair/api/artifacts/${encodeURIComponent(item.artifactId)}/archive`,
        { archived },
      );
      const ok = Boolean(res?.ok);
      const cur = hubs.get();
      hubs.set({
        ...cur,
        busyId: null,
        ...(ok
          ? {
              loaded: true,
              hubs: updateHubArchivedFlag(cur.hubs, item.artifactId, archived),
            }
          : {}),
      });
      if (ok) hubsPoll.schedule(true);
      return ok;
    },
    subscribeInbox: (artifactId: string, listener: () => void): (() => void) =>
      getInbox(artifactId).topic.subscribe(listener),
    getInboxSnapshot: (artifactId: string): InboxSnapshot =>
      getInbox(artifactId).topic.get(),
    refreshInbox: (artifactId: string, immediate = false): void =>
      getInbox(artifactId).poll.schedule(immediate),
    markNotificationRead: (artifactId: string, id: string): void => {
      const bucket = getInbox(artifactId);
      bucket.markedReadIds.add(id);
      const prev = bucket.topic.get();
      bucket.topic.set({
        ...prev,
        notifications: markNotificationListRead(prev.notifications, id),
      });
      void postJson(
        `${hubBase}/api/notifications/${encodeURIComponent(id)}/read`,
      ).then((res) => {
        if (!res?.ok) bucket.markedReadIds.delete(id);
      });
    },
    upsertRemoteThread,
    sendCrossTargetReply: async (
      artifactId: string,
      input: CrossTargetReplyInput,
    ): Promise<CrossTargetReplyResult> => {
      const payload: Record<string, unknown> = { text: input.text };
      if (input.selectedOptionId) {
        payload.selectedOptionId = input.selectedOptionId;
      }
      if (input.attachments?.length) payload.attachments = input.attachments;
      const res = await postJson(
        `${hubBase}/__pair/api/threads/${encodeURIComponent(input.targetId)}/${encodeURIComponent(input.threadId)}/reply`,
        payload,
        input.keepalive,
      );
      if (!res) return { ok: false };
      if (res.status === 404) return { ok: false, notFound: true };
      if (!res.ok) return { ok: false };
      const parsed = parseEnrichedThread(
        toRecord(await res.json().catch(() => null))?.thread,
      );
      if (parsed) upsertRemoteThread(artifactId, parsed);
      else getInbox(artifactId).poll.schedule(true);
      return { ok: true };
    },
    patchCrossTargetThread: async (
      artifactId: string,
      apiBase: string,
      input: CrossTargetPatchInput,
    ): Promise<boolean> => {
      const bucket = getInbox(artifactId);
      const existing = bucket.topic
        .get()
        .remoteThreads.find(
          (t) => t.id === input.threadId && t.targetId === input.targetId,
        );
      if (existing) {
        upsertRemoteThread(
          artifactId,
          applyOptimisticRemotePatch(existing, input),
        );
      }
      const url = `${resolveTargetApiBase(apiBase, input.targetId)}/threads/${encodeURIComponent(input.threadId)}`;
      const result = await sendThreadPatch(url, buildThreadPatchPayload(input));
      if (!result.ok) {
        if (existing) upsertRemoteThread(artifactId, existing);
        return false;
      }
      if (result.thread) upsertRemoteThread(artifactId, result.thread);
      bucket.poll.schedule(false);
      return true;
    },
    subscribeSearch: searchTopic.subscribe,
    getSearchSnapshot: searchTopic.get,
    querySearch: (opts: {
      readonly query: string;
      readonly namespace: string | null;
      readonly defaultNamespace?: string;
    }): void => {
      if (
        opts.defaultNamespace &&
        !knownNamespaces.includes(opts.defaultNamespace)
      ) {
        knownNamespaces = collectNamespaces({
          hits: searchTopic.get().hits,
          activeNamespace: null,
          knownNamespaces: [...knownNamespaces, opts.defaultNamespace],
        });
      }
      searchQuery = opts.query;
      searchNs = opts.namespace;
      if (searchTimer !== null && typeof window !== "undefined") {
        window.clearTimeout(searchTimer);
        searchTimer = null;
      }
      searchSeq += 1;
      const seq = searchSeq;
      const delay = opts.query.trim().length > 0 ? 100 : 0;
      if (delay > 0 && typeof window !== "undefined") {
        searchTimer = window.setTimeout(() => {
          searchTimer = null;
          runSearchNow(opts.query, opts.namespace, seq);
        }, delay);
      } else {
        runSearchNow(opts.query, opts.namespace, seq);
      }
    },
    togglePin: (hit: SearchHit): void => {
      const pinned =
        hit.document.tier === "pinned" ||
        searchTopic.get().pinnedDocIds.has(hit.document.id);
      togglePinByDocId(hit.document.id, pinned);
    },
    togglePinByDocId,
  };
}

export type HubDataClient = ReturnType<typeof createHubDataClient>;

const clients = new Map<string, HubDataClient>();

export function getHubDataClient(hubBase: string): HubDataClient {
  let client = clients.get(hubBase);
  if (!client) {
    client = createHubDataClient(hubBase);
    clients.set(hubBase, client);
  }
  return client;
}

export function useHubsSnapshot(hubBase: string): HubsSnapshot {
  const client = getHubDataClient(hubBase);
  return useSyncExternalStore(
    client.subscribeHubs,
    client.getHubsSnapshot,
    client.getHubsSnapshot,
  );
}

export function useInboxSnapshot(
  hubBase: string,
  artifactId: string,
): InboxSnapshot {
  const client = getHubDataClient(hubBase);
  return useSyncExternalStore(
    (listener) => client.subscribeInbox(artifactId, listener),
    () => client.getInboxSnapshot(artifactId),
    () => client.getInboxSnapshot(artifactId),
  );
}

export function useSearchSnapshot(hubBase: string): SearchSnapshot {
  const client = getHubDataClient(hubBase);
  return useSyncExternalStore(
    client.subscribeSearch,
    client.getSearchSnapshot,
    client.getSearchSnapshot,
  );
}

export async function fetchPageVersions(opts: {
  readonly item: WorkbenchPageItem;
  readonly targetBase: string;
  readonly latestRev: number;
  readonly hasPrevious: boolean;
}): Promise<PageVersionEntry[]> {
  const parsed = await fetchJson(
    buildSnapshotsFetchUrl(opts.targetBase, opts.item),
  );
  const list = Array.isArray(parsed) ? parsed : toRecord(parsed)?.snapshots;
  if (Array.isArray(list)) {
    return buildVersionEntriesFromSnapshots(list, opts.item, opts.latestRev);
  }
  return opts.item.isCurrent && opts.hasPrevious && opts.latestRev > 1
    ? buildFallbackVersions(opts.item, opts.latestRev)
    : [];
}
