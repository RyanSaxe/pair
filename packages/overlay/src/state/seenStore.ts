/**
 * Single owner for all overlay seen/unread state and persistence:
 *  - Per-artifact reply seen cursors (`sessionStorage`) + unread thread IDs
 *  - Thread read-ack deduplication & retry tracking per transport
 *  - Outline page seen revisions (`localStorage`) + outline badge counts
 *  - Hub seen revisions/pages (`localStorage` + hub `/seen` POST sync)
 *  - Optimistic notification read marks & thread-matching helpers
 */
import { useSyncExternalStore } from "react";
import type {
  NotificationAttention,
  NotificationItem,
} from "@ryansaxe/pair-protocol";
import type {
  ArtifactIndexEntry,
  ArtifactIndexPageSummary,
  FeedbackState,
  OverlayOutlineConfig,
  OverlayOutlinePage,
  Thread,
} from "@ryansaxe/pair-protocol/overlay-types";
import { readPositiveInt, toRecord } from "../lib/decode.ts";
import { anchorMatchesRoute, isExplicitPreviewUrl } from "../route.ts";
import { isOptimisticId } from "./runStatus.ts";
import type { OverlayTransport } from "../transport.ts";
import {
  readStorageJson,
  readStorageString,
  writeStorageJson,
} from "./storeUtils.ts";

function readRevisionMap(raw: unknown): Record<string, number> {
  const out: Record<string, number> = {};
  for (const [k, v] of Object.entries(toRecord(raw) ?? {})) {
    const rev = readPositiveInt(v);
    if (rev) out[k] = rev;
  }
  return out;
}

// ── Per-artifact reply seen state ──

export interface SeenRepliesState {
  threads: Record<string, string>;
  submissionReplyId: string | null;
}

export function threadLatestAgentReplyKey(thread: Thread): string | null {
  const replies = thread.messages.filter((msg) => msg.author === "agent");
  const last = replies.at(-1);
  return last ? `${replies.length}:${last.id}:${last.createdAt}` : null;
}

export const latestSubmissionReplyId = (
  feedback: FeedbackState,
): string | null =>
  feedback.submissions.findLast((s) => s.reply)?.reply?.id ?? null;

export function readSeenState(artifactId: string): SeenRepliesState {
  const rec = toRecord(
    readStorageJson("session", `pair-mcp:seen:${artifactId}`),
  );
  if (!rec) return { threads: {}, submissionReplyId: null };
  const threads: Record<string, string> = {};
  for (const [k, v] of Object.entries(toRecord(rec.threads) ?? {})) {
    if (typeof v === "string") threads[k] = v;
  }
  return {
    threads,
    submissionReplyId:
      typeof rec.submissionReplyId === "string" ? rec.submissionReplyId : null,
  };
}

export const writeSeenState = (
  artifactId: string,
  next: SeenRepliesState,
): void => writeStorageJson("session", `pair-mcp:seen:${artifactId}`, next);

export function computeUnreadThreadIds(
  feedback: FeedbackState,
  seenThreadReplyKeys: Readonly<Record<string, string>>,
  openThreadId?: string | null,
): Set<string> {
  return new Set(
    feedback.threads
      .filter((thread) => {
        if (thread.id === openThreadId || !thread.unread) return false;
        const key = threadLatestAgentReplyKey(thread);
        return key === null || seenThreadReplyKeys[thread.id] !== key;
      })
      .map((thread) => thread.id),
  );
}

// ── Thread read-ack deduplication ──

const ackedByTransport = new WeakMap<OverlayTransport, Map<string, string>>();

export const shouldSendThreadReadAck = (options: {
  readonly threadId: string;
  readonly messageId: string;
  readonly isUnread: boolean;
  readonly ackedByThread: ReadonlyMap<string, string>;
}): boolean =>
  options.isUnread &&
  options.ackedByThread.get(options.threadId) !== options.messageId;

/** Tells the hub a thread was read up to its latest message; retries on failure. */
export function ackThreadRead(
  transport: OverlayTransport,
  read: {
    readonly threadId: string;
    readonly messageId: string;
    readonly isUnread: boolean;
  },
): void {
  const { threadId, messageId } = read;
  let ackedByThread = ackedByTransport.get(transport);
  if (!ackedByThread) {
    ackedByThread = new Map<string, string>();
    ackedByTransport.set(transport, ackedByThread);
  }
  if (
    isExplicitPreviewUrl() ||
    isOptimisticId(threadId) ||
    !shouldSendThreadReadAck({ ...read, ackedByThread })
  ) {
    return;
  }
  ackedByThread.set(threadId, messageId);
  const mapRef = ackedByThread;
  void transport
    .send({ type: "update_thread", threadId, unread: false })
    .catch(() => {
      if (mapRef.get(threadId) === messageId) mapRef.delete(threadId);
    });
}

export const latestMessageKey = (
  thread:
    | {
        readonly messages: readonly { readonly id: string }[];
        readonly updatedAt?: string;
      }
    | undefined,
): string => thread?.messages.at(-1)?.id ?? thread?.updatedAt ?? "unread";

// ── Notification read marks ──

export const NOTIFICATION_ATTENTION_VALUES: ReadonlySet<NotificationAttention> =
  new Set(["review", "quiet"]);

function notifHrefMatchesThreadId(href: string, id: string): boolean {
  try {
    const { searchParams, hash } = new URL(href, "http://127.0.0.1");
    const encoded = encodeURIComponent(id);
    return (
      searchParams.get("thread") === id ||
      [id, encoded, `thread=${id}`, `thread=${encoded}`].includes(hash.slice(1))
    );
  } catch {
    return false;
  }
}

export function reconcileMarkedReadNotifications(
  items: readonly NotificationItem[],
  markedReadIds: Set<string>,
): NotificationItem[] {
  if (markedReadIds.size === 0) return [...items];
  return items.map((item) => {
    if (!markedReadIds.has(item.id)) return item;
    if (!item.unread) {
      markedReadIds.delete(item.id);
      return item;
    }
    return { ...item, unread: false };
  });
}

export const isNotificationActionable = (
  item: Pick<NotificationItem, "attention" | "unread">,
): boolean => item.attention !== "quiet" && item.unread;

export const notificationMatchesThread = (
  notif: Pick<NotificationItem, "id" | "href" | "attention">,
  threadIds: ReadonlySet<string>,
): boolean =>
  notif.attention !== "review" &&
  (threadIds.has(notif.id) ||
    [...threadIds].some((id) => notifHrefMatchesThreadId(notif.href, id)));

// ── Outline page seen revisions ──

const OUTLINE_SEEN_PREFIX = "pair-overlay:outline-seen:";

const readOutlineSeenRevisions = (
  outlineId: string,
): Readonly<Record<string, number>> =>
  outlineId
    ? readRevisionMap(
        readStorageJson("local", `${OUTLINE_SEEN_PREFIX}${outlineId}`),
      )
    : {};

export function markOutlinePageSeen(
  outline: OverlayOutlineConfig | undefined,
): void {
  const current = outline?.pages.find((p) => p.current);
  if (!outline || !current) return;
  const viewedRev = Math.max(
    1,
    current.currentRevision || outline.currentRevision,
  );
  const seen = readOutlineSeenRevisions(outline.id);
  if ((seen[current.id] ?? 0) >= viewedRev) return;
  writeStorageJson("local", `${OUTLINE_SEEN_PREFIX}${outline.id}`, {
    ...seen,
    [current.id]: viewedRev,
  });
}

export function isOutlinePageNew(
  page: OverlayOutlinePage,
  seen: Readonly<Record<string, number>>,
): boolean {
  if (page.current === true) return false;
  const seenRev = seen[page.id];
  return seenRev === undefined || page.latestRevision > seenRev;
}

export function resolveOutlineBadgeState(
  outline: OverlayOutlineConfig | undefined,
): {
  readonly seen: Readonly<Record<string, number>>;
  readonly badgeCount: number;
} {
  if (!outline) return { seen: {}, badgeCount: 0 };
  const seen = readOutlineSeenRevisions(outline.id);
  const badgeCount =
    outline.pages.length <= 1
      ? 0
      : outline.pages.filter((page) => isOutlinePageNew(page, seen)).length;
  return { seen, badgeCount };
}

const threadTargetsPage = (
  thread: Thread,
  page: OverlayOutlinePage,
  outlineId: string,
): boolean =>
  thread.anchor.pageId
    ? thread.anchor.pageId === page.id
    : Boolean(
        thread.anchor.route &&
        anchorMatchesRoute(thread.anchor, page.href, outlineId),
      );

export function countUnreadRepliesForPage(opts: {
  readonly page: OverlayOutlinePage;
  readonly outlineId: string;
  readonly threads: readonly Thread[];
  readonly unreadThreadIds: ReadonlySet<string>;
}): number {
  let localCount = 0;
  for (const thread of opts.threads) {
    if (
      !thread.resolved &&
      opts.unreadThreadIds.has(thread.id) &&
      thread.messages.at(-1)?.author === "agent" &&
      threadTargetsPage(thread, opts.page, opts.outlineId)
    ) {
      localCount += 1;
    }
  }
  return Math.max(
    localCount,
    readPositiveInt(toRecord(opts.page)?.unreadCount) ?? 0,
  );
}

// ── Hub seen map & server sync ──

const HUB_SEEN_STORAGE_KEY = "pair-overlay:hub-seen";
const HUB_SEEN_CHANGED_EVENT = "pair-overlay:hub-seen-changed";

interface HubSeenRecord {
  readonly revision: number;
  readonly pages: Readonly<Record<string, number>>;
}
type HubSeenMap = Readonly<Record<string, HubSeenRecord>>;

interface HubUnseenDelta {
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

function readHubSeenMap(): HubSeenMap {
  const seen: Record<string, HubSeenRecord> = {};
  const stored = toRecord(readStorageJson("local", HUB_SEEN_STORAGE_KEY));
  for (const [hubId, val] of Object.entries(stored ?? {})) {
    const rec = toRecord(val);
    const revision = readPositiveInt(rec?.revision);
    if (revision) {
      seen[hubId] = { revision, pages: readRevisionMap(rec?.pages) };
    }
  }
  return seen;
}

let cachedRaw: string | null = null;
let cachedMap: HubSeenMap = {};

function getHubSeenSnapshot(): HubSeenMap {
  const raw = readStorageString("local", HUB_SEEN_STORAGE_KEY);
  if (raw !== cachedRaw) {
    cachedRaw = raw;
    cachedMap = readHubSeenMap();
  }
  return cachedMap;
}

const latestPageRevision = (page: ArtifactIndexPageSummary): number =>
  Math.max(1, page.latestRevision ?? 1);

function mergeHubSeenRecord(
  prev: HubSeenRecord = { revision: 0, pages: {} },
  { revision, pages = [] }: ArtifactIndexEntry,
): HubSeenRecord {
  const newer = pages.filter(
    (page) => latestPageRevision(page) > (prev.pages[page.id] ?? 0),
  );
  if (newer.length === 0 && revision <= prev.revision) return prev;
  return {
    revision: Math.max(prev.revision, revision, 1),
    pages: {
      ...prev.pages,
      ...Object.fromEntries(newer.map((p) => [p.id, latestPageRevision(p)])),
    },
  };
}

function resolveCurrentPageId(entry: ArtifactIndexEntry): string | null {
  const pages = entry.pages ?? [];
  if (pages.length === 0 || typeof window === "undefined") return null;
  const path = window.location.pathname.replace(/\/+$/, "") || "/";
  return (
    pages.find((page) => {
      try {
        const { pathname } = new URL(page.href, window.location.origin);
        return (pathname.replace(/\/+$/, "") || "/") === path;
      } catch {
        return false;
      }
    })?.id ?? null
  );
}

function readViewedRevision(fallback: number): number {
  const safeFallback = Math.max(1, fallback);
  if (typeof window === "undefined") return safeFallback;
  const parsed = Number.parseInt(
    new URLSearchParams(window.location.search).get("rev") ?? "",
    10,
  );
  return Number.isFinite(parsed) && parsed > 0 ? parsed : safeFallback;
}

function commitHubSeenMap(next: Record<string, HubSeenRecord>): void {
  writeStorageJson("local", HUB_SEEN_STORAGE_KEY, next);
  cachedRaw = readStorageString("local", HUB_SEEN_STORAGE_KEY);
  cachedMap = next;
  window.dispatchEvent(new CustomEvent(HUB_SEEN_CHANGED_EVENT));
}

const syncedServerSeen = new Map<string, number>();

function postHubSeenToServer(opts: {
  readonly hubBase: string;
  readonly artifactId: string;
  readonly payload: Record<string, unknown>;
  readonly dedupeKey: string;
  readonly rev: number;
}): void {
  if ((syncedServerSeen.get(opts.dedupeKey) ?? 0) >= opts.rev) return;
  syncedServerSeen.set(opts.dedupeKey, opts.rev);
  void fetch(
    `${opts.hubBase}/__pair/api/artifacts/${encodeURIComponent(opts.artifactId)}/seen`,
    {
      method: "POST",
      cache: "no-store",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(opts.payload),
    },
  ).catch(() => undefined);
}

function syncStandaloneSeen(
  hubBase: string,
  entry: ArtifactIndexEntry,
  rev: number,
): void {
  if ((entry.seenRevision ?? 0) >= rev) return;
  postHubSeenToServer({
    hubBase,
    artifactId: entry.artifactId,
    payload: { revision: rev },
    dedupeKey: `${hubBase}::${entry.artifactId}`,
    rev,
  });
}

/** Syncs a viewed standalone artifact or generic collection page to the hub. */
export function syncHubSeenToServer(
  hubBase: string,
  entry: ArtifactIndexEntry,
  pageId?: string,
): void {
  if (typeof window === "undefined") return;
  const pages = entry.pages ?? [];
  if (pages.length === 0) {
    syncStandaloneSeen(hubBase, entry, readViewedRevision(entry.revision));
    return;
  }
  const activeId = pageId ?? resolveCurrentPageId(entry);
  const activePage = activeId ? pages.find((p) => p.id === activeId) : null;
  if (!activePage || activePage.unseen === false) return;
  const viewedRev = readViewedRevision(latestPageRevision(activePage));
  postHubSeenToServer({
    hubBase,
    artifactId: entry.artifactId,
    payload: { pageId: activePage.id, pageRevision: viewedRev },
    dedupeKey: `${hubBase}::${entry.artifactId}::${activePage.id}`,
    rev: viewedRev,
  });
}

function syncEntryAllSeenToServer(
  hubBase: string,
  entry: ArtifactIndexEntry,
): void {
  const pages = entry.pages ?? [];
  if (pages.length === 0) {
    syncStandaloneSeen(hubBase, entry, Math.max(1, entry.revision));
    return;
  }
  const unseenPages: Record<string, number> = {};
  for (const page of pages) {
    if (page.unseen !== false) unseenPages[page.id] = latestPageRevision(page);
  }
  const revs = Object.values(unseenPages);
  if (revs.length === 0) return;
  postHubSeenToServer({
    hubBase,
    artifactId: entry.artifactId,
    payload: { pages: unseenPages },
    dedupeKey: `${hubBase}::${entry.artifactId}::all`,
    rev: Math.max(...revs),
  });
}

export function markAllHubsSeen(
  entries: readonly ArtifactIndexEntry[],
  hubBase?: string,
): void {
  if (typeof window === "undefined") return;
  const next: Record<string, HubSeenRecord> = { ...getHubSeenSnapshot() };
  let changed = false;
  for (const entry of entries) {
    const merged = mergeHubSeenRecord(next[entry.artifactId], entry);
    if (merged !== next[entry.artifactId]) {
      next[entry.artifactId] = merged;
      changed = true;
    }
    if (hubBase !== undefined) syncEntryAllSeenToServer(hubBase, entry);
  }
  if (changed) commitHubSeenMap(next);
}

function nextHubSeenRecord(
  prev: HubSeenRecord,
  entry: ArtifactIndexEntry,
  pageId?: string,
): HubSeenRecord | null {
  const pages = entry.pages ?? [];
  if (pages.length === 0) {
    const viewedRev = readViewedRevision(entry.revision);
    return prev.revision >= viewedRev
      ? null
      : { revision: viewedRev, pages: prev.pages };
  }
  const activeId = pageId ?? resolveCurrentPageId(entry);
  const activePage = activeId ? pages.find((p) => p.id === activeId) : null;
  if (!activePage) return null;
  const viewedRev = readViewedRevision(latestPageRevision(activePage));
  if ((prev.pages[activePage.id] ?? 0) >= viewedRev) return null;
  return {
    revision: Math.max(prev.revision, 1),
    pages: { ...prev.pages, [activePage.id]: viewedRev },
  };
}

/** Records only the currently viewed page/revision (never bulk-marking sibling pages). */
export function recordHubSeen(
  entry: ArtifactIndexEntry,
  pageId?: string,
): void {
  if (typeof window === "undefined") return;
  const snapshot = getHubSeenSnapshot();
  const prev = snapshot[entry.artifactId] ?? { revision: 0, pages: {} };
  const nextRecord = nextHubSeenRecord(prev, entry, pageId);
  if (nextRecord) {
    commitHubSeenMap({ ...snapshot, [entry.artifactId]: nextRecord });
  }
}

const NOTHING_UNSEEN: HubUnseenDelta = {
  unseenPageIds: new Set(),
  deltaCount: 0,
  deltaLabel: null,
};

function isHubPageUnseen(
  page: ArtifactIndexPageSummary,
  seen: HubSeenRecord | undefined,
): boolean {
  const seenRev = seen?.pages[page.id] ?? 0;
  const latest = latestPageRevision(page);
  return page.unseen === undefined
    ? latest > seenRev
    : page.unseen && seenRev < latest;
}

function computeHubPagesDelta(
  entry: ArtifactIndexEntry,
  seen: HubSeenRecord | undefined,
  isCurrent: boolean,
): HubUnseenDelta {
  const activeId = isCurrent ? resolveCurrentPageId(entry) : null;
  const unseenPageIds = new Set(
    (entry.pages ?? [])
      .filter((page) => page.id !== activeId && isHubPageUnseen(page, seen))
      .map((page) => page.id),
  );
  const count = unseenPageIds.size;
  return count === 0
    ? NOTHING_UNSEEN
    : {
        unseenPageIds,
        deltaCount: count,
        deltaLabel: count === 1 ? "1 new page" : `${count} new pages`,
      };
}

const isUnseenEligibleHub = (entry: ArtifactIndexEntry): boolean =>
  !entry.scratch &&
  !entry.parentTargetId &&
  !entry.archived &&
  entry.liveness !== "archived";

export function computeHubUnseenDelta(
  entry: ArtifactIndexEntry,
  seenMap: HubSeenMap,
  currentArtifactId: string,
): HubUnseenDelta {
  if (!isUnseenEligibleHub(entry)) return NOTHING_UNSEEN;
  const seen = seenMap[entry.artifactId];
  const isCurrent = entry.artifactId === currentArtifactId;
  if ((entry.pages?.length ?? 0) > 0) {
    return computeHubPagesDelta(entry, seen, isCurrent);
  }
  if (isCurrent) return NOTHING_UNSEEN;
  const seenRev = Math.max(seen?.revision ?? 1, entry.seenRevision ?? 1);
  return entry.revision <= seenRev
    ? NOTHING_UNSEEN
    : {
        unseenPageIds: new Set(),
        deltaCount: 1,
        deltaLabel: `Updated v${entry.revision}`,
      };
}

export function computeTotalHubUnseenCount(
  entries: readonly ArtifactIndexEntry[],
  seenMap: HubSeenMap,
  currentArtifactId: string,
): number {
  let total = 0;
  for (const entry of entries) {
    if (entry.artifactId === currentArtifactId) continue;
    total += computeHubUnseenDelta(
      entry,
      seenMap,
      currentArtifactId,
    ).deltaCount;
  }
  return total;
}

function subscribeHubSeen(listener: () => void): () => void {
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

export const useHubSeenMap = (): HubSeenMap =>
  useSyncExternalStore(
    subscribeHubSeen,
    getHubSeenSnapshot,
    getHubSeenSnapshot,
  );

export const isDocumentVisibleAndFocused = (): boolean =>
  typeof document !== "undefined" &&
  document.visibilityState === "visible" &&
  document.hasFocus();
