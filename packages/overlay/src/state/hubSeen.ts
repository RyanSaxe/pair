/**
 * Persistent cross-hub unseen-update tracker (`pair-overlay:hub-seen`) and
 * lightweight background summary hook so the Dock `LayoutGrid` badge,
 * Workbench `Hubs` tab dot, and hub list rows stay live even while
 * `CommandSheet` is closed.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { ArtifactIndexEntry } from "@ryansaxe/pair-protocol/overlay-types";
import { resolveHubLiveness, useSharedHubIndex } from "../hooks/useHubIndex.ts";
import { isReadOnlyPreviewEnvironment } from "../route.ts";
import { readStorageJson, writeStorageJson } from "./storage.ts";

export { isReadOnlyPreviewEnvironment };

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

function isPlainRecord(raw: unknown): raw is Record<string, unknown> {
  return typeof raw === "object" && raw !== null && !Array.isArray(raw);
}

function parsePositiveRevision(raw: unknown): number | null {
  return typeof raw === "number" && Number.isFinite(raw) && raw > 0
    ? Math.floor(raw)
    : null;
}

function parseSeenPages(raw: unknown): Record<string, number> | undefined {
  if (!isPlainRecord(raw)) return undefined;
  const pages: Record<string, number> = {};
  let hasAny = false;
  for (const [pageId, val] of Object.entries(raw)) {
    const rev = parsePositiveRevision(val);
    if (rev !== null) {
      pages[pageId] = rev;
      hasAny = true;
    }
  }
  return hasAny ? pages : undefined;
}

function parseSeenRecord(raw: unknown): HubSeenRecord | null {
  if (!isPlainRecord(raw)) return null;
  const revision = parsePositiveRevision(raw.revision);
  if (revision === null) return null;
  const pages = parseSeenPages(raw.pages);
  return pages ? { revision, pages } : { revision };
}

export function readHubSeenMap(): HubSeenMap {
  const parsed = readStorageJson("local", HUB_SEEN_STORAGE_KEY);
  if (!isPlainRecord(parsed)) return {};
  const out: Record<string, HubSeenRecord> = {};
  for (const [hubId, val] of Object.entries(parsed)) {
    const rec = parseSeenRecord(val);
    if (rec) out[hubId] = rec;
  }
  return out;
}

function writeHubSeenMap(next: HubSeenMap): void {
  if (typeof window === "undefined") return;
  writeStorageJson("local", HUB_SEEN_STORAGE_KEY, next);
  window.dispatchEvent(new CustomEvent(HUB_SEEN_CHANGED_EVENT));
}

function mergeSeenPages(
  prevPages: Readonly<Record<string, number>> | undefined,
  entry: ArtifactIndexEntry,
): { readonly pages?: Record<string, number>; readonly changed: boolean } {
  if (!entry.pages || entry.pages.length === 0) {
    return {
      pages: prevPages ? { ...prevPages } : undefined,
      changed: false,
    };
  }
  const merged: Record<string, number> = { ...prevPages };
  let changed = false;
  for (const page of entry.pages) {
    const latest = Math.max(1, page.latestRevision ?? 1);
    const prevVal = merged[page.id];
    if (prevVal === undefined || latest > prevVal) {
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

function isPageUnseen(
  page: NonNullable<ArtifactIndexEntry["pages"]>[number],
  seen: HubSeenRecord | undefined,
): boolean {
  const latest = page.latestRevision ?? 1;
  if (!seen) return latest > 1;
  const seenPages = seen.pages ?? {};
  return !(page.id in seenPages) || latest > (seenPages[page.id] ?? 0);
}

function collectUnseenPageIds(
  entry: ArtifactIndexEntry,
  seen: HubSeenRecord | undefined,
): Set<string> {
  const unseen = new Set<string>();
  for (const page of entry.pages ?? []) {
    if (isPageUnseen(page, seen)) unseen.add(page.id);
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

function resolveDeltaCount(newPages: number, newRevision: boolean): number {
  if (newPages > 0) return newPages;
  return newRevision ? 1 : 0;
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
  const unseenPageIds = hasPages
    ? collectUnseenPageIds(entry, seen)
    : new Set<string>();
  const newPages = unseenPageIds.size;
  const newRevision = hasPages
    ? false
    : entry.revision > (seen ? seen.revision : 1);
  const deltaCount = resolveDeltaCount(newPages, newRevision);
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

export function useHubSeenMap(): HubSeenMap {
  const [seenMap, setSeenMap] = useState<HubSeenMap>(readHubSeenMap);
  useEffect(() => subscribeHubSeen(() => setSeenMap(readHubSeenMap())), []);
  return seenMap;
}

const HUB_ENGAGEMENT_EVENTS = [
  "pointerdown",
  "keydown",
  "wheel",
  "touchstart",
] as const;

function isDocumentVisibleAndFocused(): boolean {
  if (typeof document === "undefined") return false;
  return (
    document.visibilityState === "visible" &&
    (typeof document.hasFocus !== "function" || document.hasFocus())
  );
}

export function useRecordCurrentHubSeen(
  current: ArtifactIndexEntry | undefined,
): void {
  const currentRef = useRef(current);
  const engagedRef = useRef(false);

  useEffect(() => {
    currentRef.current = current;
  });

  useEffect(() => {
    if (typeof window === "undefined" || typeof document === "undefined") {
      return undefined;
    }
    if (isReadOnlyPreviewEnvironment()) return undefined;

    const maybeRecord = (): void => {
      const entry = currentRef.current;
      if (!entry || !engagedRef.current || !isDocumentVisibleAndFocused()) {
        return;
      }
      recordHubSeen(entry);
    };

    const onTrustedInteraction = (event: Event): void => {
      if (!event.isTrusted || !isDocumentVisibleAndFocused()) return;
      engagedRef.current = true;
      maybeRecord();
    };

    const onVisibilityChange = (): void => {
      if (document.visibilityState !== "visible") {
        engagedRef.current = false;
        return;
      }
      maybeRecord();
    };

    for (const type of HUB_ENGAGEMENT_EVENTS) {
      window.addEventListener(type, onTrustedInteraction, {
        capture: true,
        passive: true,
      });
    }
    document.addEventListener("visibilitychange", onVisibilityChange);
    window.addEventListener("focus", maybeRecord);

    return (): void => {
      for (const type of HUB_ENGAGEMENT_EVENTS) {
        window.removeEventListener(type, onTrustedInteraction, true);
      }
      document.removeEventListener("visibilitychange", onVisibilityChange);
      window.removeEventListener("focus", maybeRecord);
    };
  }, []);

  useEffect(() => {
    if (!current || !engagedRef.current) return;
    if (isReadOnlyPreviewEnvironment() || !isDocumentVisibleAndFocused()) {
      return;
    }
    recordHubSeen(current);
  }, [current]);
}

export function useHubUnseenSummary(opts: {
  readonly hubBase: string;
  readonly currentArtifactId: string;
  readonly refreshSignal: number;
}): HubUnseenSummary {
  const { hubBase, currentArtifactId, refreshSignal } = opts;
  const { hubs, refresh } = useSharedHubIndex(hubBase, refreshSignal >= 0);
  const seenMap = useHubSeenMap();

  useEffect(() => {
    if (refreshSignal <= 0) return;
    refresh();
  }, [refreshSignal, refresh]);

  const currentHub = useMemo(
    () => hubs.find((e) => e.artifactId === currentArtifactId),
    [hubs, currentArtifactId],
  );
  useRecordCurrentHubSeen(currentHub);

  useEffect(() => {
    const onFocus = (): void => refresh();
    window.addEventListener("focus", onFocus);
    return (): void => window.removeEventListener("focus", onFocus);
  }, [refresh]);

  const updateCount = useMemo(
    () => computeTotalHubUnseenCount(hubs, seenMap, currentArtifactId),
    [hubs, seenMap, currentArtifactId],
  );

  const markAllSeen = useCallback((): void => {
    markAllHubsSeen(hubs);
  }, [hubs]);

  return {
    hubs,
    seenMap,
    updateCount,
    markAllSeen,
    refresh,
  };
}
