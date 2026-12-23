/**
 * Shared Hub index fetcher, rich payload parser, Live/Offline/Archived
 * grouping, metadata formatters (zero raw URL clutter), and archive/restore
 * mutation for the Workbench Hubs tab.
 * (CommandSheet Hubs tab).
 */
import { useCallback, useEffect, useMemo, useState } from "react";
import type {
  ArtifactIndexDraftSummary,
  ArtifactIndexEntry,
  ArtifactIndexPageSummary,
  ArtifactIndexThreadSummary,
} from "@ryansaxe/pair-protocol/overlay-types";
import { readLastVisitedHubId } from "../state/hubHistory.ts";
import { isOriginRelativeHref } from "../state/notifications.ts";

export type HubLiveness = "live" | "offline" | "archived";

export interface HubGroups {
  readonly live: readonly ArtifactIndexEntry[];
  readonly offline: readonly ArtifactIndexEntry[];
  readonly archived: readonly ArtifactIndexEntry[];
  readonly activeOrdered: readonly ArtifactIndexEntry[];
  readonly allOrdered: readonly ArtifactIndexEntry[];
}

export interface UseHubIndexResult {
  readonly hubs: readonly ArtifactIndexEntry[];
  readonly loaded: boolean;
  readonly busyId: string | null;
  readonly lastVisitedId: string | null;
  readonly liveCount: number;
  readonly activeCount: number;
  readonly offlineCount: number;
  readonly archivedCount: number;
  readonly setArchived: (
    item: ArtifactIndexEntry,
    archived: boolean,
  ) => Promise<boolean>;
  readonly refresh: () => void;
}

function toRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? { ...value }
    : null;
}

function strField(rec: Record<string, unknown>, key: string): string | null {
  const val = rec[key];
  return typeof val === "string" && val.length > 0 ? val : null;
}

function numField(rec: Record<string, unknown>, key: string): number | null {
  const val = rec[key];
  return typeof val === "number" && Number.isFinite(val) ? val : null;
}

function parseHubFormat(raw: unknown): ArtifactIndexEntry["format"] {
  if (raw === "tsx" || raw === "proxy") return raw;
  return "html";
}

function parseHubTargetKind(raw: unknown): ArtifactIndexEntry["targetKind"] {
  return raw === "collection" || raw === "artifact" ? raw : undefined;
}

function parseHubLiveness(
  raw: unknown,
  archived: boolean,
): HubLiveness | undefined {
  if (archived) return "archived";
  if (raw === "live" || raw === "offline" || raw === "archived") return raw;
  return undefined;
}

function parsePageSummary(raw: unknown): ArtifactIndexPageSummary | null {
  const rec = toRecord(raw);
  if (!rec) return null;
  const id = strField(rec, "id");
  const title = strField(rec, "title");
  const href = strField(rec, "href");
  if (!id || !title || !href || !isOriginRelativeHref(href)) return null;
  const out: ArtifactIndexPageSummary = { id, title, href };
  const latestRevision = numField(rec, "latestRevision");
  if (latestRevision !== null && latestRevision > 0) {
    out.latestRevision = Math.floor(latestRevision);
  }
  const updatedAt = strField(rec, "updatedAt");
  if (updatedAt) out.updatedAt = updatedAt;
  return out;
}

function parseThreadState(
  raw: unknown,
): ArtifactIndexThreadSummary["state"] | null {
  if (
    raw === "unread" ||
    raw === "replying" ||
    raw === "waiting" ||
    raw === "resolved"
  ) {
    return raw;
  }
  return null;
}

function parseThreadSummary(raw: unknown): ArtifactIndexThreadSummary | null {
  const rec = toRecord(raw);
  if (!rec) return null;
  const id = strField(rec, "id");
  const title = strField(rec, "title");
  const state = parseThreadState(rec.state);
  const updatedAt = strField(rec, "updatedAt");
  if (!id || !title || !state || !updatedAt) return null;
  const out: ArtifactIndexThreadSummary = { id, title, state, updatedAt };
  if (rec.author === "agent" || rec.author === "reviewer") {
    out.author = rec.author;
  }
  const excerpt = strField(rec, "excerpt");
  if (excerpt) out.excerpt = excerpt;
  return out;
}

function parseList<T>(
  raw: unknown,
  parser: (item: unknown) => T | null,
): T[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const parsed = raw.map(parser).filter((item): item is T => item !== null);
  return parsed.length > 0 ? parsed : undefined;
}

function parseDraftSummary(raw: unknown): ArtifactIndexDraftSummary | null {
  const rec = toRecord(raw);
  if (!rec) return null;
  const id = strField(rec, "id");
  const text = strField(rec, "text");
  const updatedAt = strField(rec, "updatedAt");
  if (!id || !text || !updatedAt) return null;
  return { id, text, updatedAt };
}

function attachHubDetails(
  entry: ArtifactIndexEntry,
  rec: Record<string, unknown>,
): void {
  const proxyTarget = strField(rec, "proxyTarget");
  const revisionSummary = strField(rec, "revisionSummary");
  const subtitle = strField(rec, "subtitle");
  const contextLabel = strField(rec, "contextLabel");
  const roundLabel = strField(rec, "roundLabel");
  const pages = parseList(rec.pages, parsePageSummary);
  const recentThreads = parseList(rec.recentThreads, parseThreadSummary);
  const drafts = parseList(rec.drafts, parseDraftSummary);
  if (proxyTarget) entry.proxyTarget = proxyTarget;
  if (revisionSummary) entry.revisionSummary = revisionSummary;
  if (subtitle) Reflect.set(entry, "subtitle", subtitle);
  if (contextLabel) Reflect.set(entry, "contextLabel", contextLabel);
  if (roundLabel) Reflect.set(entry, "roundLabel", roundLabel);
  if (pages) entry.pages = pages;
  if (recentThreads) entry.recentThreads = recentThreads;
  if (drafts) entry.drafts = drafts;
}

function attachHubOptionalFields(
  entry: ArtifactIndexEntry,
  rec: Record<string, unknown>,
  archived: boolean,
): ArtifactIndexEntry {
  const liveness = parseHubLiveness(rec.liveness, archived);
  const round = numField(rec, "round");
  const pageCount = numField(rec, "pageCount");
  const openThreadCount = numField(rec, "openThreadCount");
  const activeRunCount = numField(rec, "activeRunCount");
  const statusText = strField(rec, "statusText");
  if (liveness) entry.liveness = liveness;
  if (round !== null) entry.round = round;
  if (pageCount !== null) entry.pageCount = pageCount;
  if (openThreadCount !== null) entry.openThreadCount = openThreadCount;
  if (activeRunCount !== null && activeRunCount > 0) {
    entry.activeRunCount = activeRunCount;
  }
  if (statusText) entry.statusText = statusText;
  attachHubDetails(entry, rec);
  return entry;
}

function parseRequiredHubFields(rec: Record<string, unknown>): {
  artifactId: string;
  title: string;
  url: string;
  updatedAt: string;
} | null {
  const artifactId = strField(rec, "artifactId");
  const title = strField(rec, "title");
  const url = strField(rec, "url");
  const updatedAt = strField(rec, "updatedAt");
  if (!artifactId || !title || !url || !updatedAt) return null;
  return { artifactId, title, url, updatedAt };
}

export function parseHubEntry(raw: unknown): ArtifactIndexEntry | null {
  const rec = toRecord(raw);
  const req = rec ? parseRequiredHubFields(rec) : null;
  if (!rec || !req) return null;
  const archived = rec.archived === true;
  const entry: ArtifactIndexEntry = {
    artifactId: req.artifactId,
    title: req.title,
    format: parseHubFormat(rec.format),
    url: isOriginRelativeHref(req.url) ? req.url : "/",
    updatedAt: req.updatedAt,
    revision: numField(rec, "revision") ?? 1,
    unreadCount: numField(rec, "unreadCount") ?? 0,
    draftCount: numField(rec, "draftCount") ?? 0,
    archived,
    kindLabel: strField(rec, "kindLabel") ?? undefined,
    targetKind: parseHubTargetKind(rec.targetKind),
  };
  return attachHubOptionalFields(entry, rec, archived);
}

export function resolveHubLiveness(item: ArtifactIndexEntry): HubLiveness {
  if (item.archived || item.liveness === "archived") return "archived";
  if (item.liveness === "offline") return "offline";
  return "live";
}

export function isHubWorking(item: ArtifactIndexEntry): boolean {
  return resolveHubLiveness(item) === "live" && (item.activeRunCount ?? 0) > 0;
}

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

export function formatHubKindLabel(item: ArtifactIndexEntry): string {
  if (item.format === "proxy") return "App";
  if (item.kindLabel) return item.kindLabel;
  if (item.targetKind === "collection" || item.url.startsWith("/s/")) {
    return "Collection";
  }
  if (item.format === "tsx") return "TSX";
  return "HTML";
}

export function formatHubPaneKindLabel(item: ArtifactIndexEntry): string {
  if (item.format === "proxy") return "Proxied app";
  return formatHubKindLabel(item);
}

function readOptionalStringProp(
  item: ArtifactIndexEntry,
  key: string,
): string | null {
  const val: unknown = Reflect.get(item, key);
  if (typeof val !== "string") return null;
  const trimmed = val.trim();
  return trimmed.length > 0 ? trimmed : null;
}

export function formatHubContextLabel(item: ArtifactIndexEntry): string | null {
  return (
    readOptionalStringProp(item, "subtitle") ??
    readOptionalStringProp(item, "contextLabel") ??
    readOptionalStringProp(item, "roundLabel")
  );
}

export function isHubCollectionEntry(item: ArtifactIndexEntry): boolean {
  return (
    item.targetKind === "collection" ||
    item.url.startsWith("/s/") ||
    typeof item.pageCount === "number"
  );
}

export function formatHubMetaParts(item: ArtifactIndexEntry): string[] {
  if (item.format === "proxy") {
    const host = formatProxyHost(item.proxyTarget);
    return host ? ["App", host] : ["Proxied app"];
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
  return parts;
}

export function formatHubSubtitle(item: ArtifactIndexEntry): string {
  return formatHubMetaParts(item).join(" · ");
}

export function formatRelativeAge(iso: string, nowMs = Date.now()): string {
  const parsed = Date.parse(iso);
  if (!Number.isFinite(parsed)) return "";
  const diffSec = Math.max(0, Math.floor((nowMs - parsed) / 1000));
  if (diffSec < 45) return "just now";
  const mins = Math.floor(diffSec / 60);
  if (mins < 60) return `${mins}m ago`;
  const hrs = Math.floor(mins / 60);
  if (hrs < 24) return `${hrs}h ago`;
  const days = Math.floor(hrs / 24);
  if (days < 30) return `${days}d ago`;
  const months = Math.floor(days / 30);
  return `${months}mo ago`;
}

export function matchesHubQuery(
  item: ArtifactIndexEntry,
  needle: string,
): boolean {
  if (!needle) return true;
  const fields = [
    item.title,
    item.artifactId,
    formatHubKindLabel(item),
    resolveHubLiveness(item),
    isHubWorking(item) ? "working active" : "",
    item.statusText ?? "",
    formatProxyHost(item.proxyTarget) ?? "",
  ];
  return fields.some((field) => field.toLowerCase().includes(needle));
}

function promoteLastVisited(
  items: readonly ArtifactIndexEntry[],
  lastVisitedId: string | null,
): ArtifactIndexEntry[] {
  if (!lastVisitedId) return [...items];
  const last = items.find((item) => item.artifactId === lastVisitedId);
  if (!last) return [...items];
  return [last, ...items.filter((item) => item.artifactId !== lastVisitedId)];
}

export function groupHubEntries(
  hubs: readonly ArtifactIndexEntry[],
  opts: {
    readonly needle: string;
    readonly lastVisitedId: string | null;
  },
): HubGroups {
  const matched = hubs.filter((item) => matchesHubQuery(item, opts.needle));
  const rawLive = matched.filter((item) => resolveHubLiveness(item) === "live");
  const rawOffline = matched.filter(
    (item) => resolveHubLiveness(item) === "offline",
  );
  const archived = matched.filter(
    (item) => resolveHubLiveness(item) === "archived",
  );

  const promoteId = opts.needle ? null : opts.lastVisitedId;
  const live = promoteLastVisited(rawLive, promoteId);
  const offline = promoteLastVisited(rawOffline, promoteId);
  const activeOrdered = [...live, ...offline];
  const allOrdered = [...activeOrdered, ...archived];
  return { live, offline, archived, activeOrdered, allOrdered };
}

export function pickInitialHubSelection(
  orderedItems: readonly ArtifactIndexEntry[],
  currentArtifactId: string,
  lastVisitedId: string | null,
): string | null {
  if (lastVisitedId) {
    const last = orderedItems.find(
      (item) =>
        item.artifactId === lastVisitedId &&
        resolveHubLiveness(item) !== "archived",
    );
    if (last) return last.artifactId;
  }
  const otherActive = orderedItems.find(
    (item) =>
      item.artifactId !== currentArtifactId &&
      resolveHubLiveness(item) !== "archived",
  );
  if (otherActive) return otherActive.artifactId;
  return orderedItems[0]?.artifactId ?? null;
}

function extractArtifactList(parsed: unknown): unknown[] {
  if (Array.isArray(parsed)) return parsed;
  const rec = toRecord(parsed);
  return rec && Array.isArray(rec.artifacts) ? rec.artifacts : [];
}

export async function fetchHubIndex(
  hubBase: string,
): Promise<ArtifactIndexEntry[]> {
  try {
    const res = await fetch(`${hubBase}/__pair/api/artifacts`, {
      cache: "no-store",
    });
    if (!res.ok) return [];
    const parsed: unknown = await res.json();
    return extractArtifactList(parsed)
      .map(parseHubEntry)
      .filter((entry): entry is ArtifactIndexEntry => entry !== null);
  } catch {
    return [];
  }
}

export async function postHubArchive(
  hubBase: string,
  artifactId: string,
  archived: boolean,
): Promise<boolean> {
  try {
    const res = await fetch(
      `${hubBase}/__pair/api/artifacts/${encodeURIComponent(artifactId)}/archive`,
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ archived }),
      },
    );
    return res.ok;
  } catch {
    return false;
  }
}

const HUB_FETCH_COALESCE_MS = 250;

export interface HubIndexSnapshot {
  readonly hubs: readonly ArtifactIndexEntry[];
  readonly loaded: boolean;
}

interface HubIndexBucket {
  snapshot: HubIndexSnapshot;
  listeners: Set<() => void>;
  inFlight: boolean;
  queued: boolean;
  lastStartedAt: number;
  timer: number | null;
}

const hubBuckets = new Map<string, HubIndexBucket>();

function getHubBucket(hubBase: string): HubIndexBucket {
  let bucket = hubBuckets.get(hubBase);
  if (!bucket) {
    bucket = {
      snapshot: { hubs: [], loaded: false },
      listeners: new Set(),
      inFlight: false,
      queued: false,
      lastStartedAt: 0,
      timer: null,
    };
    hubBuckets.set(hubBase, bucket);
  }
  return bucket;
}

function emitHubBucket(bucket: HubIndexBucket): void {
  for (const listener of bucket.listeners) listener();
}

function runHubBucketFetch(hubBase: string, bucket: HubIndexBucket): void {
  if (bucket.timer !== null && typeof window !== "undefined") {
    window.clearTimeout(bucket.timer);
    bucket.timer = null;
  }
  bucket.inFlight = true;
  bucket.queued = false;
  bucket.lastStartedAt = Date.now();
  void fetchHubIndex(hubBase)
    .then((entries) => {
      bucket.snapshot = { hubs: entries, loaded: true };
      emitHubBucket(bucket);
    })
    .finally(() => {
      bucket.inFlight = false;
      if (bucket.queued && bucket.listeners.size > 0) {
        bucket.queued = false;
        requestHubIndexRefresh(hubBase);
      }
    });
}

export function requestHubIndexRefresh(
  hubBase: string,
  immediate = false,
): void {
  const bucket = getHubBucket(hubBase);
  if (bucket.inFlight) {
    bucket.queued = true;
    return;
  }
  const elapsed = Date.now() - bucket.lastStartedAt;
  if (
    !immediate &&
    bucket.lastStartedAt > 0 &&
    elapsed < HUB_FETCH_COALESCE_MS &&
    typeof window !== "undefined"
  ) {
    if (bucket.timer === null) {
      bucket.timer = window.setTimeout(
        () => {
          bucket.timer = null;
          if (bucket.listeners.size > 0) runHubBucketFetch(hubBase, bucket);
        },
        Math.max(10, HUB_FETCH_COALESCE_MS - elapsed),
      );
    }
    return;
  }
  runHubBucketFetch(hubBase, bucket);
}

export function useSharedHubIndex(
  hubBase: string,
  enabled = true,
): {
  readonly hubs: readonly ArtifactIndexEntry[];
  readonly loaded: boolean;
  readonly refresh: (immediate?: boolean) => void;
} {
  const [snapshot, setSnapshot] = useState<HubIndexSnapshot>(
    () => getHubBucket(hubBase).snapshot,
  );

  useEffect(() => {
    const bucket = getHubBucket(hubBase);
    const onChange = (): void => setSnapshot(bucket.snapshot);
    bucket.listeners.add(onChange);
    onChange();
    if (enabled) requestHubIndexRefresh(hubBase);
    return (): void => {
      bucket.listeners.delete(onChange);
    };
  }, [hubBase, enabled]);

  const refresh = useCallback(
    (immediate = false): void => {
      if (enabled) requestHubIndexRefresh(hubBase, immediate);
    },
    [hubBase, enabled],
  );

  return { hubs: snapshot.hubs, loaded: snapshot.loaded, refresh };
}

export function useHubIndex(
  hubBase: string,
  currentArtifactId: string,
  enabled = true,
): UseHubIndexResult {
  const { hubs, loaded, refresh } = useSharedHubIndex(hubBase, enabled);
  const [busyId, setBusyId] = useState<string | null>(null);

  const lastVisitedId = useMemo(
    () => readLastVisitedHubId(currentArtifactId),
    [currentArtifactId],
  );

  const setArchived = useCallback(
    async (item: ArtifactIndexEntry, archived: boolean): Promise<boolean> => {
      setBusyId(item.artifactId);
      const ok = await postHubArchive(hubBase, item.artifactId, archived);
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
      requestHubIndexRefresh(hubBase, true);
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
