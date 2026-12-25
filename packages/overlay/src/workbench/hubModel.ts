import type { LivenessState } from "@ryansaxe/pair-protocol";
import type {
  ArtifactIndexEntry,
  ArtifactIndexPageSummary,
} from "@ryansaxe/pair-protocol/overlay-types";
import { useSyncExternalStore } from "react";
import { readPositiveInt, toRecord } from "../lib/decode.ts";
import {
  readStorageJson,
  readStorageString,
  writeStorageJson,
} from "../state/storeUtils.ts";

export type HubStatusFilter = "all" | LivenessState;

export interface HubArchiveToast {
  readonly item: ArtifactIndexEntry;
  readonly archived: boolean;
}

export function resolveHubLiveness(item: ArtifactIndexEntry): LivenessState {
  if (item.archived || item.liveness === "archived") return "archived";
  return item.liveness === "offline" ? "offline" : "live";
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

export function deriveHubs(opts: {
  readonly hubs: readonly ArtifactIndexEntry[];
  readonly currentArtifactId: string;
  readonly lastVisitedId: string | null;
  readonly query: string;
  readonly statusFilter: HubStatusFilter;
  readonly selectedKind: string | null;
  readonly selectedHubId: string | null;
}) {
  const needle = opts.query.trim().toLowerCase();
  const promotedId = needle ? null : opts.lastVisitedId;
  const statusCounts = { all: 0, live: 0, offline: 0, archived: 0 };
  const kinds = new Map<string, number>();
  const isShown = (liveness: LivenessState, kind: string): boolean =>
    ["all", liveness].includes(opts.statusFilter) &&
    [null, kind].includes(opts.selectedKind);
  const groups: Record<LivenessState, ArtifactIndexEntry[]> = {
    live: [],
    offline: [],
    archived: [],
  };
  for (const item of opts.hubs) {
    if (!matchesHubQuery(item, needle)) continue;
    const liveness = resolveHubLiveness(item);
    const kind = formatHubKind(item);
    statusCounts.all += 1;
    statusCounts[liveness] += 1;
    kinds.set(kind, (kinds.get(kind) ?? 0) + 1);
    if (!isShown(liveness, kind)) continue;
    if (item.artifactId === promotedId && liveness !== "archived") {
      groups[liveness].unshift(item);
    } else groups[liveness].push(item);
  }
  const ordered = [...groups.live, ...groups.offline, ...groups.archived];
  return {
    groups,
    ordered,
    statusCounts,
    kindCounts: Array.from(kinds, ([label, count]) => ({
      label,
      count,
    })).toSorted((a, b) => a.label.localeCompare(b.label)),
    isFiltered:
      needle !== "" ||
      opts.statusFilter !== "all" ||
      opts.selectedKind !== null,
    activeCount: opts.hubs.filter((i) => resolveHubLiveness(i) !== "archived")
      .length,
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

// ── Coalesced polling: runs never overlap, and at most one rerun is queued ──

type CoalescedPollPhase = "idle" | "in_flight" | "rerun_queued";

export interface CoalescedPollController {
  readonly getPhase: () => CoalescedPollPhase;
  readonly schedule: (immediate?: boolean) => void;
  readonly dispose: () => void;
}

const BURST_COALESCE_MS = 40;

export function createCoalescedPoll(options: {
  readonly coalesceMs: number;
  readonly run: () => Promise<void>;
  readonly shouldRun?: () => boolean;
}): CoalescedPollController {
  let phase: CoalescedPollPhase = "idle";
  let lastStartedAt = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let generation = 0;

  const clearTimer = (): void => {
    clearTimeout(timer);
    timer = undefined;
  };
  const start = (): void => {
    clearTimer();
    if (!(options.shouldRun?.() ?? true)) return;
    phase = "in_flight";
    lastStartedAt = Date.now();
    const runGeneration = generation;
    void options.run().finally(() => {
      if (runGeneration !== generation) return;
      const rerun = phase === "rerun_queued";
      phase = "idle";
      if (rerun) schedule();
    });
  };
  const schedule = (immediate = false): void => {
    const now = Date.now();
    if (phase !== "idle") {
      if (
        immediate ||
        options.coalesceMs <= 0 ||
        now - lastStartedAt >= BURST_COALESCE_MS
      ) {
        phase = "rerun_queued";
      }
      return;
    }
    const waitMs = lastStartedAt + options.coalesceMs - now;
    if (immediate || options.coalesceMs <= 0 || lastStartedAt === 0) {
      start();
      return;
    }
    timer ??= setTimeout(start, Math.max(BURST_COALESCE_MS, waitMs));
  };

  return {
    getPhase: () => phase,
    schedule,
    dispose: (): void => {
      generation += 1;
      clearTimer();
      phase = "idle";
      lastStartedAt = 0;
    },
  };
}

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

export function markAllHubsSeen(entries: readonly ArtifactIndexEntry[]): void {
  if (typeof window === "undefined") return;
  const next: Record<string, HubSeenRecord> = { ...getHubSeenSnapshot() };
  let changed = false;
  for (const entry of entries) {
    const merged = mergeSeen(next[entry.artifactId], entry);
    if (merged === next[entry.artifactId]) continue;
    next[entry.artifactId] = merged;
    changed = true;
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

export function computeHubUnseenDelta(
  entry: ArtifactIndexEntry,
  seenMap: HubSeenMap,
  currentArtifactId: string,
): HubUnseenDelta {
  const { artifactId, revision, pages = [] } = entry;
  if (resolveHubLiveness(entry) === "archived") return NOTHING_UNSEEN;
  const seen = seenMap[artifactId];
  const isCurrent = artifactId === currentArtifactId;
  if (pages.length > 0) return computePagesDelta(entry, seen, isCurrent);
  if (isCurrent) return NOTHING_UNSEEN;
  return revision > (seen?.revision ?? 1)
    ? {
        unseenPageIds: new Set(),
        deltaCount: 1,
        deltaLabel: `Updated v${revision}`,
      }
    : NOTHING_UNSEEN;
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
