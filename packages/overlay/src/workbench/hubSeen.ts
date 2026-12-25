/**
 * Which hub revisions and pages this browser has already seen, persisted in
 * `localStorage` and shared across tabs, plus the unseen deltas derived from it.
 */
import { useSyncExternalStore } from "react";
import type {
  ArtifactIndexEntry,
  ArtifactIndexPageSummary,
} from "@ryansaxe/pair-protocol/overlay-types";
import { readPositiveInt, toRecord } from "../lib/decode.ts";
import {
  readStorageJson,
  readStorageString,
  writeStorageJson,
} from "../state/storage.ts";
import { resolveHubLiveness } from "./hubModel.ts";

const HUB_SEEN_STORAGE_KEY = "pair-overlay:hub-seen";
const HUB_SEEN_CHANGED_EVENT = "pair-overlay:hub-seen-changed";

interface HubSeenRecord {
  readonly revision: number;
  readonly pages: Readonly<Record<string, number>>;
}
export type HubSeenMap = Readonly<Record<string, HubSeenRecord>>;

export interface HubUnseenDelta {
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
  if (!changed) return;
  writeStorageJson("local", HUB_SEEN_STORAGE_KEY, next);
  cachedRaw = readStorageString("local", HUB_SEEN_STORAGE_KEY);
  cachedMap = next;
  window.dispatchEvent(new CustomEvent(HUB_SEEN_CHANGED_EVENT));
}

export const recordHubSeen = (entry: ArtifactIndexEntry): void =>
  markAllHubsSeen([entry]);

const NOTHING_UNSEEN: HubUnseenDelta = {
  unseenPageIds: new Set(),
  deltaCount: 0,
  deltaLabel: null,
};

export function computeHubUnseenDelta(
  entry: ArtifactIndexEntry,
  seenMap: HubSeenMap,
  currentArtifactId: string,
): HubUnseenDelta {
  const { artifactId, revision, pages = [] } = entry;
  const isArchived = resolveHubLiveness(entry) === "archived";
  if (artifactId === currentArtifactId || isArchived) return NOTHING_UNSEEN;
  // A hub never opened here counts only what changed after its first revision.
  const seen = seenMap[artifactId];
  const isUnseen = (page: ArtifactIndexPageSummary): boolean =>
    latestRevision(page) > (seen ? (seen.pages[page.id] ?? 0) : 1);
  const unseenPageIds = new Set(pages.filter(isUnseen).map((page) => page.id));
  const count = unseenPageIds.size;
  if (count > 0) {
    const deltaLabel = count === 1 ? "1 new page" : `${count} new pages`;
    return { unseenPageIds, deltaCount: count, deltaLabel };
  }
  return pages.length === 0 && revision > (seen?.revision ?? 1)
    ? { unseenPageIds, deltaCount: 1, deltaLabel: `Updated v${revision}` }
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
