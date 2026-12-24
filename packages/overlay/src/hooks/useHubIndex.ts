/**
 * Shared Hub index fetcher, payload parser, Live/Offline/Archived grouping,
 * metadata formatters, and archive/restore mutation for the Workbench Hubs tab.
 */
import { useCallback, useEffect, useMemo, useState } from "react";
import type {
  ArtifactIndexDraftSummary,
  ArtifactIndexEntry,
  ArtifactIndexPageSummary,
  ArtifactIndexThreadSummary,
} from "@ryansaxe/pair-protocol/overlay-types";
import {
  readEnum,
  readFiniteNumber,
  readNonEmptyString as strField,
  readOptionalList,
  readOptionalPositiveInt,
  readOptionalTrimmed,
  toRecord,
} from "../lib/decode.ts";
import {
  createCoalescedPoll,
  type CoalescedPollController,
} from "../state/coalescedPoll.ts";
import { readLastVisitedHubId } from "../lib/navigation.ts";
import { isOriginRelativeHref } from "../state/notifications.ts";

export { formatRelativeAge } from "../state/timeFormat.ts";

type HubLiveness = "live" | "offline" | "archived";

export interface HubGroups {
  readonly live: readonly ArtifactIndexEntry[];
  readonly offline: readonly ArtifactIndexEntry[];
  readonly archived: readonly ArtifactIndexEntry[];
  readonly activeOrdered: readonly ArtifactIndexEntry[];
  readonly allOrdered: readonly ArtifactIndexEntry[];
}

const VALID_FORMATS = new Set<ArtifactIndexEntry["format"]>([
  "html",
  "tsx",
  "proxy",
]);
const VALID_TARGET_KINDS = new Set<
  NonNullable<ArtifactIndexEntry["targetKind"]>
>(["collection", "artifact"]);
const VALID_LIVENESS = new Set<HubLiveness>(["live", "offline", "archived"]);
const VALID_THREAD_STATES = new Set<ArtifactIndexThreadSummary["state"]>([
  "unread",
  "replying",
  "waiting",
  "resolved",
]);
const VALID_AUTHORS = new Set<"agent" | "reviewer">(["agent", "reviewer"]);

function parsePageSummary(raw: unknown): ArtifactIndexPageSummary | null {
  const rec = toRecord(raw);
  if (!rec) return null;
  const id = strField(rec, "id");
  const title = strField(rec, "title");
  const href = strField(rec, "href");
  if (!id || !title || !href || !isOriginRelativeHref(href)) return null;
  const latestRevision = readOptionalPositiveInt(rec.latestRevision);
  const updatedAt = strField(rec, "updatedAt");
  return {
    id,
    title,
    href,
    ...(latestRevision ? { latestRevision } : {}),
    ...(updatedAt ? { updatedAt } : {}),
  };
}

function parseThreadSummary(raw: unknown): ArtifactIndexThreadSummary | null {
  const rec = toRecord(raw);
  if (!rec) return null;
  const id = strField(rec, "id");
  const title = strField(rec, "title");
  const state = readEnum(rec.state, VALID_THREAD_STATES);
  const updatedAt = strField(rec, "updatedAt");
  if (!id || !title || !state || !updatedAt) return null;
  const author = readEnum(rec.author, VALID_AUTHORS);
  const excerpt = strField(rec, "excerpt");
  return {
    id,
    title,
    state,
    updatedAt,
    ...(author ? { author } : {}),
    ...(excerpt ? { excerpt } : {}),
  };
}

function parseDraftSummary(raw: unknown): ArtifactIndexDraftSummary | null {
  const rec = toRecord(raw);
  const id = rec ? strField(rec, "id") : null;
  const text = rec ? strField(rec, "text") : null;
  const updatedAt = rec ? strField(rec, "updatedAt") : null;
  return id && text && updatedAt ? { id, text, updatedAt } : null;
}

const HUB_STRING_META_KEYS = [
  "statusText",
  "proxyTarget",
  "revisionSummary",
  "subtitle",
  "contextLabel",
  "roundLabel",
] as const;

function copyOptionalHubLists(
  entry: ArtifactIndexEntry,
  rec: Record<string, unknown>,
): void {
  for (const key of HUB_STRING_META_KEYS) {
    const val = strField(rec, key);
    if (val) Reflect.set(entry, key, val);
  }
  const pages = readOptionalList(rec.pages, parsePageSummary);
  const recentThreads = readOptionalList(rec.recentThreads, parseThreadSummary);
  const drafts = readOptionalList(rec.drafts, parseDraftSummary);
  if (pages) entry.pages = pages;
  if (recentThreads) entry.recentThreads = recentThreads;
  if (drafts) entry.drafts = drafts;
}

function copyOptionalHubMeta(
  entry: ArtifactIndexEntry,
  rec: Record<string, unknown>,
  archived: boolean,
): ArtifactIndexEntry {
  const liveness = archived
    ? "archived"
    : readEnum(rec.liveness, VALID_LIVENESS);
  if (liveness) entry.liveness = liveness;
  for (const key of ["round", "pageCount", "openThreadCount"] as const) {
    const val = readFiniteNumber(rec[key]);
    if (val !== null) entry[key] = val;
  }
  const activeRunCount = readFiniteNumber(rec.activeRunCount);
  if (activeRunCount !== null && activeRunCount > 0) {
    entry.activeRunCount = activeRunCount;
  }
  copyOptionalHubLists(entry, rec);
  return entry;
}

function parseRequiredHubBase(rec: Record<string, unknown>) {
  const artifactId = strField(rec, "artifactId");
  const title = strField(rec, "title");
  const url = strField(rec, "url");
  const updatedAt = strField(rec, "updatedAt");
  return artifactId && title && url && updatedAt
    ? { artifactId, title, url, updatedAt }
    : null;
}

function parseHubEntry(raw: unknown): ArtifactIndexEntry | null {
  const rec = toRecord(raw);
  const req = rec ? parseRequiredHubBase(rec) : null;
  if (!rec || !req) return null;
  const archived = rec.archived === true;
  return copyOptionalHubMeta(
    {
      artifactId: req.artifactId,
      title: req.title,
      format: readEnum(rec.format, VALID_FORMATS) ?? "html",
      url: isOriginRelativeHref(req.url) ? req.url : "/",
      updatedAt: req.updatedAt,
      revision: readFiniteNumber(rec.revision) ?? 1,
      unreadCount: readFiniteNumber(rec.unreadCount) ?? 0,
      draftCount: readFiniteNumber(rec.draftCount) ?? 0,
      archived,
      kindLabel: strField(rec, "kindLabel") ?? undefined,
      targetKind: readEnum(rec.targetKind, VALID_TARGET_KINDS),
    },
    rec,
    archived,
  );
}

export function resolveHubLiveness(item: ArtifactIndexEntry): HubLiveness {
  if (item.archived || item.liveness === "archived") return "archived";
  return item.liveness === "offline" ? "offline" : "live";
}

export const isHubWorking = (item: ArtifactIndexEntry): boolean =>
  resolveHubLiveness(item) === "live" && (item.activeRunCount ?? 0) > 0;

export function formatProxyHost(
  proxyTarget: string | undefined,
): string | null {
  if (!proxyTarget) return null;
  try {
    const parsed = new URL(proxyTarget);
    const pathPart =
      parsed.pathname && parsed.pathname !== "/" ? parsed.pathname : "";
    return `${parsed.host}${pathPart}`;
  } catch {
    return proxyTarget;
  }
}

function formatHubKindLabel(item: ArtifactIndexEntry): string {
  if (item.format === "proxy") return "App";
  if (item.kindLabel) return item.kindLabel;
  if (item.targetKind === "collection" || item.url.startsWith("/s/")) {
    return "Collection";
  }
  return item.format === "tsx" ? "TSX" : "HTML";
}

export const formatHubPaneKindLabel = (item: ArtifactIndexEntry): string =>
  item.format === "proxy" ? "Proxied app" : formatHubKindLabel(item);

export function formatHubContextLabel(item: ArtifactIndexEntry): string | null {
  const rec = toRecord(item);
  if (!rec) return null;
  return (
    readOptionalTrimmed(rec.subtitle) ??
    readOptionalTrimmed(rec.contextLabel) ??
    readOptionalTrimmed(rec.roundLabel) ??
    null
  );
}

export const isHubCollectionEntry = (item: ArtifactIndexEntry): boolean =>
  item.targetKind === "collection" ||
  item.url.startsWith("/s/") ||
  typeof item.pageCount === "number";

export function formatHubSubtitle(item: ArtifactIndexEntry): string {
  if (item.format === "proxy") {
    const host = formatProxyHost(item.proxyTarget);
    return host ? `App · ${host}` : "Proxied app";
  }
  const parts: string[] = [formatHubKindLabel(item)];
  if (isHubCollectionEntry(item)) {
    const contextLabel = formatHubContextLabel(item);
    if (contextLabel) parts.push(contextLabel);
    if (typeof item.pageCount === "number") {
      parts.push(item.pageCount === 1 ? "1 page" : `${item.pageCount} pages`);
    }
  } else {
    parts.push(`v${item.revision}`);
  }
  return parts.join(" · ");
}

function matchesHubQuery(item: ArtifactIndexEntry, needle: string): boolean {
  if (!needle) return true;
  return [
    item.title,
    item.artifactId,
    formatHubKindLabel(item),
    resolveHubLiveness(item),
    isHubWorking(item) ? "working active" : "",
    item.statusText ?? "",
    formatProxyHost(item.proxyTarget) ?? "",
  ].some((field) => field.toLowerCase().includes(needle));
}

function promoteLastVisited(
  items: readonly ArtifactIndexEntry[],
  lastVisitedId: string | null,
): ArtifactIndexEntry[] {
  const last = lastVisitedId
    ? items.find((item) => item.artifactId === lastVisitedId)
    : undefined;
  return last
    ? [last, ...items.filter((item) => item.artifactId !== lastVisitedId)]
    : [...items];
}

export function groupHubEntries(
  hubs: readonly ArtifactIndexEntry[],
  opts: { readonly needle: string; readonly lastVisitedId: string | null },
): HubGroups {
  const matched = hubs.filter((item) => matchesHubQuery(item, opts.needle));
  const promoteId = opts.needle ? null : opts.lastVisitedId;
  const live = promoteLastVisited(
    matched.filter((item) => resolveHubLiveness(item) === "live"),
    promoteId,
  );
  const offline = promoteLastVisited(
    matched.filter((item) => resolveHubLiveness(item) === "offline"),
    promoteId,
  );
  const archived = matched.filter(
    (item) => resolveHubLiveness(item) === "archived",
  );
  const activeOrdered = [...live, ...offline];
  return {
    live,
    offline,
    archived,
    activeOrdered,
    allOrdered: [...activeOrdered, ...archived],
  };
}

const isHubActive = (item: ArtifactIndexEntry): boolean =>
  resolveHubLiveness(item) !== "archived";

export function pickInitialHubSelection(
  orderedItems: readonly ArtifactIndexEntry[],
  currentArtifactId: string,
  lastVisitedId: string | null,
): string | null {
  const last = lastVisitedId
    ? orderedItems.find((i) => i.artifactId === lastVisitedId && isHubActive(i))
    : undefined;
  if (last) return last.artifactId;
  const other = orderedItems.find(
    (i) => i.artifactId !== currentArtifactId && isHubActive(i),
  );
  return other?.artifactId ?? orderedItems[0]?.artifactId ?? null;
}

async function fetchHubIndex(hubBase: string): Promise<ArtifactIndexEntry[]> {
  try {
    const res = await fetch(`${hubBase}/__pair/api/artifacts`, {
      cache: "no-store",
    });
    if (!res.ok) return [];
    const parsed: unknown = await res.json();
    const list = Array.isArray(parsed)
      ? parsed
      : (toRecord(parsed)?.artifacts ?? []);
    return Array.isArray(list)
      ? list
          .map(parseHubEntry)
          .filter((e): e is ArtifactIndexEntry => e !== null)
      : [];
  } catch {
    return [];
  }
}

interface HubIndexBucket {
  snapshot: {
    readonly hubs: readonly ArtifactIndexEntry[];
    readonly loaded: boolean;
  };
  listeners: Set<() => void>;
  poll: CoalescedPollController;
}

const hubBuckets = new Map<string, HubIndexBucket>();

function emitHubBucket(bucket: HubIndexBucket): void {
  for (const listener of bucket.listeners) listener();
}

function getHubBucket(hubBase: string): HubIndexBucket {
  let bucket = hubBuckets.get(hubBase);
  if (!bucket) {
    const created: HubIndexBucket = {
      snapshot: { hubs: [], loaded: false },
      listeners: new Set(),
      poll: createCoalescedPoll({
        coalesceMs: 250,
        shouldRun: () => created.listeners.size > 0,
        run: async () => {
          created.snapshot = {
            hubs: await fetchHubIndex(hubBase),
            loaded: true,
          };
          emitHubBucket(created);
        },
      }),
    };
    bucket = created;
    hubBuckets.set(hubBase, bucket);
  }
  return bucket;
}

export function useSharedHubIndex(hubBase: string, enabled = true) {
  const [snapshot, setSnapshot] = useState(
    () => getHubBucket(hubBase).snapshot,
  );
  useEffect(() => {
    const bucket = getHubBucket(hubBase);
    const onChange = (): void => setSnapshot(bucket.snapshot);
    bucket.listeners.add(onChange);
    onChange();
    if (enabled) bucket.poll.schedule(false);
    return (): void => {
      bucket.listeners.delete(onChange);
    };
  }, [hubBase, enabled]);
  const refresh = useCallback(
    (immediate = false): void => {
      if (enabled) getHubBucket(hubBase).poll.schedule(immediate);
    },
    [hubBase, enabled],
  );
  return { hubs: snapshot.hubs, loaded: snapshot.loaded, refresh };
}

export function useHubIndex(
  hubBase: string,
  currentArtifactId: string,
  enabled = true,
) {
  const { hubs, loaded, refresh } = useSharedHubIndex(hubBase, enabled);
  const [busyId, setBusyId] = useState<string | null>(null);
  const lastVisitedId = useMemo(
    () => readLastVisitedHubId(currentArtifactId),
    [currentArtifactId],
  );
  const setArchived = useCallback(
    async (item: ArtifactIndexEntry, archived: boolean): Promise<boolean> => {
      setBusyId(item.artifactId);
      let ok = false;
      try {
        const res = await fetch(
          `${hubBase}/__pair/api/artifacts/${encodeURIComponent(item.artifactId)}/archive`,
          {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ archived }),
          },
        );
        ok = res.ok;
      } catch {
        ok = false;
      }
      setBusyId(null);
      if (!ok) return false;
      const bucket = getHubBucket(hubBase);
      bucket.snapshot = {
        loaded: true,
        hubs: bucket.snapshot.hubs.map((entry) =>
          entry.artifactId === item.artifactId
            ? {
                ...entry,
                archived,
                liveness: archived ? "archived" : "offline",
              }
            : entry,
        ),
      };
      emitHubBucket(bucket);
      bucket.poll.schedule(true);
      return true;
    },
    [hubBase],
  );
  const counts = useMemo(() => {
    let liveCount = 0;
    let offlineCount = 0;
    let archivedCount = 0;
    for (const item of hubs) {
      const state = resolveHubLiveness(item);
      if (state === "live") liveCount += 1;
      else if (state === "offline") offlineCount += 1;
      else archivedCount += 1;
    }
    return { liveCount, offlineCount, archivedCount };
  }, [hubs]);
  return {
    hubs,
    loaded,
    busyId,
    lastVisitedId,
    liveCount: counts.liveCount,
    activeCount: counts.liveCount + counts.offlineCount,
    offlineCount: counts.offlineCount,
    archivedCount: counts.archivedCount,
    setArchived,
    refresh: () => refresh(true),
  };
}
