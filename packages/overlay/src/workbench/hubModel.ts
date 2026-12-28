import type { LivenessState } from "@ryansaxe/pair-protocol";
import type {
  ArtifactIndexEntry,
  ArtifactIndexPageSummary,
} from "@ryansaxe/pair-protocol/overlay-types";
import { useSyncExternalStore } from "react";
export {
  createCoalescedTask as createCoalescedPoll,
  type CoalescedTaskController as CoalescedPollController,
} from "../hub/hubConnection.ts";
import { readPositiveInt, toRecord } from "../lib/decode.ts";
import {
  readStorageJson,
  readStorageString,
  writeStorageJson,
} from "../state/storeUtils.ts";

export type HubStatusFilter = "all" | LivenessState;

export type HubSection = "live" | "offline" | "scratch" | "archived";

/** Sections that start closed; a search or filter opens them. */
export const COLLAPSIBLE_HUB_SECTIONS: ReadonlySet<HubSection> = new Set([
  "scratch",
  "archived",
]);

export interface HubArchiveToast {
  readonly updatedIds: readonly string[];
  readonly cascadedIds: readonly string[];
  readonly archived: boolean;
  readonly label: string;
}

export function resolveHubLiveness(item: ArtifactIndexEntry): LivenessState {
  if (item.archived || item.liveness === "archived") return "archived";
  return item.liveness === "offline" ? "offline" : "live";
}

export function resolveHubSection(item: ArtifactIndexEntry): HubSection {
  const liveness = resolveHubLiveness(item);
  if (liveness === "archived") return "archived";
  return item.scratch ? "scratch" : liveness;
}

/** Bulk archive skips hubs with unread replies, unsent drafts, or the active page. */
export function pickBulkArchivable(
  section: HubSection,
  items: readonly ArtifactIndexEntry[],
  opts: { readonly currentArtifactId: string; readonly isSearching: boolean },
): readonly ArtifactIndexEntry[] {
  if (section === "archived") return [];
  if (section === "live" && !opts.isSearching) return [];
  return items.filter(
    (item) =>
      item.artifactId !== opts.currentArtifactId &&
      item.unreadCount === 0 &&
      item.draftCount === 0,
  );
}

export const isHubWorking = (item: ArtifactIndexEntry): boolean =>
  resolveHubLiveness(item) === "live" && (item.activeRunCount ?? 0) > 0;

export function formatProxyHost(proxyTarget: string | undefined): string {
  if (!proxyTarget) return "";
  try {
    const { host, pathname } = new URL(proxyTarget);
    return `${host}${pathname === "/" ? "" : pathname}`;
  } catch {
    return proxyTarget;
  }
}

export const isHubCollection = (item: ArtifactIndexEntry): boolean =>
  item.targetKind === "collection" ||
  item.url.startsWith("/s/") ||
  item.pageCount !== undefined;

export function formatHubKind(item: ArtifactIndexEntry): string {
  if (item.format === "proxy") return "Proxied app";
  if (item.kindLabel) return item.kindLabel;
  if (isHubCollection(item)) return "Collection";
  return item.format === "tsx" ? "TSX" : "HTML";
}

/** The proxy host, page count, or version that tells two hubs apart. */
export function formatHubContext(item: ArtifactIndexEntry): string {
  if (item.format === "proxy") return formatProxyHost(item.proxyTarget);
  if (!isHubCollection(item)) return `v${item.revision}`;
  if (item.pageCount === undefined) return "";
  return item.pageCount === 1 ? "1 page" : `${item.pageCount} pages`;
}

export function formatHubSubtitle(item: ArtifactIndexEntry): string {
  const context = formatHubContext(item);
  if (!context) return formatHubKind(item);
  const kind = item.format === "proxy" ? "App" : formatHubKind(item);
  return `${kind} · ${context}`;
}

function matchesHubQuery(item: ArtifactIndexEntry, needle: string): boolean {
  if (!needle) return true;
  return [
    item.title,
    item.artifactId,
    item.format === "proxy" ? "App" : formatHubKind(item),
    resolveHubLiveness(item),
    isHubWorking(item) ? "working active" : "",
    item.statusText ?? "",
    formatProxyHost(item.proxyTarget),
  ].some((field) => field.toLowerCase().includes(needle));
}

function pickSelectedHub(
  ordered: readonly ArtifactIndexEntry[],
  opts: {
    readonly selectedHubId: string | null;
    readonly lastVisitedId: string | null;
    readonly currentArtifactId: string;
  },
): ArtifactIndexEntry | null {
  const active = ordered.filter((i) => resolveHubLiveness(i) !== "archived");
  return (
    ordered.find((i) => i.artifactId === opts.selectedHubId) ??
    active.find((i) => i.artifactId === opts.lastVisitedId) ??
    active.find((i) => i.artifactId !== opts.currentArtifactId) ??
    ordered[0] ??
    null
  );
}

const HUB_SECTION_ORDER: readonly HubSection[] = [
  "live",
  "offline",
  "scratch",
  "archived",
];

function isTopLevelActiveHub(item: ArtifactIndexEntry): boolean {
  return (
    !item.parentTargetId &&
    !item.scratch &&
    resolveHubLiveness(item) !== "archived"
  );
}

function resolveOpenHubSections(
  isFiltered: boolean,
  expandedSections: readonly HubSection[],
): HubSection[] {
  return HUB_SECTION_ORDER.filter(
    (section) =>
      isFiltered ||
      !COLLAPSIBLE_HUB_SECTIONS.has(section) ||
      expandedSections.includes(section),
  );
}

function appendHubToGroup(
  groups: Record<HubSection, ArtifactIndexEntry[]>,
  item: ArtifactIndexEntry,
  promotedId: string | null,
): void {
  const section = resolveHubSection(item);
  if (item.artifactId === promotedId && section !== "archived") {
    groups[section].unshift(item);
  } else {
    groups[section].push(item);
  }
}

export function deriveHubs(opts: {
  readonly hubs: readonly ArtifactIndexEntry[];
  readonly currentArtifactId: string;
  readonly lastVisitedId: string | null;
  readonly query: string;
  readonly statusFilter: HubStatusFilter;
  readonly selectedKind: string | null;
  readonly selectedHubId: string | null;
  readonly expandedSections: readonly HubSection[];
}) {
  const needle = opts.query.trim().toLowerCase();
  const isSearching = needle !== "";
  const promotedId = isSearching ? null : opts.lastVisitedId;
  const statusCounts = { all: 0, live: 0, offline: 0, archived: 0 };
  const kinds = new Map<string, number>();
  const groups: Record<HubSection, ArtifactIndexEntry[]> = {
    live: [],
    offline: [],
    scratch: [],
    archived: [],
  };
  const visiblePool = isSearching
    ? opts.hubs
    : opts.hubs.filter((item) => !item.parentTargetId);
  for (const item of visiblePool) {
    if (!matchesHubQuery(item, needle)) continue;
    const liveness = resolveHubLiveness(item);
    const kind = formatHubKind(item);
    statusCounts.all += 1;
    statusCounts[liveness] += 1;
    kinds.set(kind, (kinds.get(kind) ?? 0) + 1);
    const shown =
      ["all", liveness].includes(opts.statusFilter) &&
      [null, kind].includes(opts.selectedKind);
    if (shown) appendHubToGroup(groups, item, promotedId);
  }
  const isFiltered =
    isSearching || opts.statusFilter !== "all" || opts.selectedKind !== null;
  const openSections = resolveOpenHubSections(
    isFiltered,
    opts.expandedSections,
  );
  const ordered = openSections.flatMap((section) => groups[section]);
  return {
    groups,
    openSections,
    ordered,
    statusCounts,
    kindCounts: Array.from(kinds, ([label, count]) => ({
      label,
      count,
    })).toSorted((a, b) => a.label.localeCompare(b.label)),
    isFiltered,
    isSearching,
    activeCount: opts.hubs.filter(isTopLevelActiveHub).length,
    selectedHub: pickSelectedHub(ordered, opts),
  };
}

export function createTopic<T>(initial: T) {
  let snapshot = initial;
  const listeners = new Set<() => void>();
  const get = (): T => snapshot;
  const subscribe = (listener: () => void): (() => void) => {
    listeners.add(listener);
    return (): void => {
      listeners.delete(listener);
    };
  };
  return {
    get,
    hasListeners: (): boolean => listeners.size > 0,
    patch: (partial: Partial<T>): void => {
      snapshot = { ...snapshot, ...partial };
      for (const listener of listeners) listener();
    },
    useSnapshot: (): T => useSyncExternalStore(subscribe, get, get),
  };
}

interface HubResponse {
  readonly ok: boolean;
  readonly status: number;
  readonly body: unknown;
}

export async function requestHub(
  url: string,
  method: "GET" | "POST" | "PATCH" = "GET",
  payload?: object,
): Promise<HubResponse> {
  try {
    const res = await fetch(url, {
      method,
      cache: "no-store",
      ...(payload && {
        headers: { "content-type": "application/json" },
        body: JSON.stringify(payload),
      }),
    });
    const body: unknown = await res.json().catch(() => null);
    return { ok: res.ok, status: res.status, body };
  } catch {
    return { ok: false, status: 0, body: null };
  }
}

// Coalesced polling lives in `hub/hubConnection.ts` (`createCoalescedTask`).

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

function readSeenPages(raw: unknown): Record<string, number> {
  const pages: Record<string, number> = {};
  for (const [pageId, val] of Object.entries(toRecord(raw) ?? {})) {
    const revision = readPositiveInt(val);
    if (revision) pages[pageId] = revision;
  }
  return pages;
}

function readHubSeenMap(): HubSeenMap {
  const seen: Record<string, HubSeenRecord> = {};
  const stored = toRecord(readStorageJson("local", HUB_SEEN_STORAGE_KEY));
  for (const [hubId, val] of Object.entries(stored ?? {})) {
    const rec = toRecord(val);
    const revision = readPositiveInt(rec?.revision);
    if (revision) seen[hubId] = { revision, pages: readSeenPages(rec?.pages) };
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

const latestRevision = (page: ArtifactIndexPageSummary): number =>
  Math.max(1, page.latestRevision ?? 1);

/** Returns `prev` itself when the hub shows nothing newer than what was seen. */
function mergeSeen(
  prev: HubSeenRecord = { revision: 0, pages: {} },
  { revision, pages = [] }: ArtifactIndexEntry,
): HubSeenRecord {
  const newer = pages.filter(
    (page) => latestRevision(page) > (prev.pages[page.id] ?? 0),
  );
  if (newer.length === 0 && revision <= prev.revision) return prev;
  return {
    revision: Math.max(prev.revision, revision, 1),
    pages: {
      ...prev.pages,
      ...Object.fromEntries(newer.map((p) => [p.id, latestRevision(p)])),
    },
  };
}

function resolveCurrentPageId(entry: ArtifactIndexEntry): string | null {
  const pages = entry.pages ?? [];
  if (pages.length === 0 || typeof window === "undefined") return null;
  const path = window.location.pathname.replace(/\/+$/, "") || "/";
  const matched = pages.find((page) => {
    try {
      const url = new URL(page.href, window.location.origin);
      return (url.pathname.replace(/\/+$/, "") || "/") === path;
    } catch {
      return false;
    }
  });
  return matched?.id ?? null;
}

function readViewedRevision(fallback: number): number {
  const safeFallback = Math.max(1, fallback);
  if (typeof window === "undefined") return safeFallback;
  const raw = new URLSearchParams(window.location.search).get("rev");
  const parsed = raw ? Number.parseInt(raw, 10) : Number.NaN;
  return Number.isFinite(parsed) && parsed > 0 ? parsed : safeFallback;
}

function commitHubSeenMap(next: Record<string, HubSeenRecord>): void {
  writeStorageJson("local", HUB_SEEN_STORAGE_KEY, next);
  cachedRaw = readStorageString("local", HUB_SEEN_STORAGE_KEY);
  cachedMap = next;
  window.dispatchEvent(new CustomEvent(HUB_SEEN_CHANGED_EVENT));
}

const syncedServerSeen = new Map<string, number>();

interface ServerSeenPost {
  readonly hubBase: string;
  readonly artifactId: string;
  readonly payload: Record<string, unknown>;
  readonly dedupeKey: string;
  readonly rev: number;
}

function postHubSeenToServer(opts: ServerSeenPost): void {
  if ((syncedServerSeen.get(opts.dedupeKey) ?? 0) >= opts.rev) return;
  syncedServerSeen.set(opts.dedupeKey, opts.rev);
  const url = `${opts.hubBase}/__pair/api/artifacts/${encodeURIComponent(opts.artifactId)}/seen`;
  void requestHub(url, "POST", opts.payload);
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
    const viewedRev = readViewedRevision(entry.revision);
    if ((entry.seenRevision ?? 0) >= viewedRev) return;
    postHubSeenToServer({
      hubBase,
      artifactId: entry.artifactId,
      payload: { revision: viewedRev },
      dedupeKey: `${hubBase}::${entry.artifactId}`,
      rev: viewedRev,
    });
    return;
  }
  const activeId = pageId ?? resolveCurrentPageId(entry);
  const activePage = activeId ? pages.find((p) => p.id === activeId) : null;
  if (!activePage || activePage.unseen === false) return;
  const viewedRev = readViewedRevision(latestRevision(activePage));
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
    const rev = Math.max(1, entry.revision);
    if ((entry.seenRevision ?? 0) >= rev) return;
    postHubSeenToServer({
      hubBase,
      artifactId: entry.artifactId,
      payload: { revision: rev },
      dedupeKey: `${hubBase}::${entry.artifactId}`,
      rev,
    });
    return;
  }
  const unseenPages: Record<string, number> = {};
  for (const page of pages) {
    if (page.unseen === false) continue;
    unseenPages[page.id] = latestRevision(page);
  }
  if (Object.keys(unseenPages).length === 0) return;
  postHubSeenToServer({
    hubBase,
    artifactId: entry.artifactId,
    payload: { pages: unseenPages },
    dedupeKey: `${hubBase}::${entry.artifactId}::all`,
    rev: Math.max(...Object.values(unseenPages)),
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
    const merged = mergeSeen(next[entry.artifactId], entry);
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
  const viewedRev = readViewedRevision(latestRevision(activePage));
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
  if (!nextRecord) return;
  commitHubSeenMap({ ...snapshot, [entry.artifactId]: nextRecord });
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
  if (page.unseen !== undefined) {
    return page.unseen && seenRev < latestRevision(page);
  }
  return latestRevision(page) > seenRev;
}

function computePagesDelta(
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
  if (count === 0) return NOTHING_UNSEEN;
  return {
    unseenPageIds,
    deltaCount: count,
    deltaLabel: count === 1 ? "1 new page" : `${count} new pages`,
  };
}

function computeStandaloneDelta(
  entry: ArtifactIndexEntry,
  seen: HubSeenRecord | undefined,
): HubUnseenDelta {
  const seenRev = Math.max(seen?.revision ?? 1, entry.seenRevision ?? 1);
  if (entry.revision <= seenRev) return NOTHING_UNSEEN;
  return {
    unseenPageIds: new Set(),
    deltaCount: 1,
    deltaLabel: `Updated v${entry.revision}`,
  };
}

export function computeHubUnseenDelta(
  entry: ArtifactIndexEntry,
  seenMap: HubSeenMap,
  currentArtifactId: string,
): HubUnseenDelta {
  const { artifactId, pages = [] } = entry;
  if (
    entry.scratch ||
    entry.parentTargetId ||
    resolveHubLiveness(entry) === "archived"
  ) {
    return NOTHING_UNSEEN;
  }
  const seen = seenMap[artifactId];
  const isCurrent = artifactId === currentArtifactId;
  if (pages.length > 0) return computePagesDelta(entry, seen, isCurrent);
  if (isCurrent) return NOTHING_UNSEEN;
  return computeStandaloneDelta(entry, seen);
}

export function computeTotalHubUnseenCount(
  entries: readonly ArtifactIndexEntry[],
  seenMap: HubSeenMap,
  currentArtifactId: string,
): number {
  let total = 0;
  for (const entry of entries) {
    // The current hub's unseen pages already appear on the Sidebar/Outline badge.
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

function safeDecode(raw: string): string {
  try {
    return decodeURIComponent(raw);
  } catch {
    return raw;
  }
}

export function buildSnapshotsUrl(targetBase: string, href: string): string {
  const pathname = href.split(/[?#]/, 1)[0] ?? "";
  const pageId = /^(?:\/s\/[^/]+(?:\/r\/\d+)?)?\/p\/([^/]+)/.exec(
    pathname,
  )?.[1];
  if (pageId) {
    return `${targetBase}/snapshots?pageId=${encodeURIComponent(safeDecode(pageId))}`;
  }
  return pathname.startsWith("/s/")
    ? `${targetBase}/snapshots?route=${encodeURIComponent(pathname)}`
    : `${targetBase}/snapshots`;
}

export function buildVersionHref(
  href: string,
  revision: number,
  isLatest: boolean,
): string {
  const [pathname = "", search = ""] = (href.split("#", 1)[0] ?? "").split("?");
  const round = /^(\/s\/[^/]+)\/r\/\d+(\/.*)?$/.exec(pathname);
  if (round) {
    return `${round[1]}${isLatest ? "" : `/r/${revision}`}${round[2] ?? ""}`;
  }
  const params = new URLSearchParams(search);
  if (isLatest) params.delete("rev");
  else params.set("rev", String(revision));
  const query = params.toString();
  return query ? `${pathname}?${query}` : pathname;
}

export function applyArchivedIds(
  hubs: readonly ArtifactIndexEntry[],
  changedIds: ReadonlySet<string>,
  archived: boolean,
): ArtifactIndexEntry[] {
  return hubs.map((entry) => {
    if (!changedIds.has(entry.artifactId)) return entry;
    const restored =
      entry.liveness === "archived" ? "offline" : (entry.liveness ?? "offline");
    return {
      ...entry,
      archived,
      liveness: archived ? "archived" : restored,
      ...(!archived && entry.scratch ? { scratch: false } : {}),
    };
  });
}
