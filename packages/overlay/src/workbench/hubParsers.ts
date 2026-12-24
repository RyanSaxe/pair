/**
 * Safe runtime payload parsers, Hub grouping/formatting helpers, and page
 * snapshot version builders for `hubDataClient.ts` and Workbench hubs/detail views.
 */
import type {
  SearchDocument,
  SearchHit,
  SearchTier,
} from "@ryansaxe/pair-protocol";
import type {
  ArtifactIndexDraftSummary,
  ArtifactIndexEntry,
  ArtifactIndexPageSummary,
  ArtifactIndexThreadSummary,
  Attachment,
  DeliveryReceipt,
  SourceRef,
  StepRef,
  ThreadOption,
} from "@ryansaxe/pair-protocol/overlay-types";
import {
  readEnum,
  readFiniteNumber,
  readList,
  readNonEmptyString as str,
  readOptionalList,
  readOptionalPositiveInt,
  readOptionalString as optStr,
  readOptionalTrimmed,
  readString,
  readStringOr,
  readStrings,
  toRecord,
} from "../lib/decode.ts";
import { isOriginRelativeHref } from "../state/notifications.ts";
import {
  parseRevisionFromHref,
  readOptionalRevision,
  type PageVersionEntry,
  type RemoteEnrichedThread,
  type WorkbenchMessage,
  type WorkbenchPageItem,
} from "./workbenchModel.ts";

export type HubLiveness = "live" | "offline" | "archived";
export type HubStatusFilter = "all" | "live" | "offline" | "archived";

export interface HubKindCountOption {
  readonly label: string;
  readonly count: number;
}

export interface HubGroups {
  readonly live: readonly ArtifactIndexEntry[];
  readonly offline: readonly ArtifactIndexEntry[];
  readonly archived: readonly ArtifactIndexEntry[];
  readonly activeOrdered: readonly ArtifactIndexEntry[];
  readonly allOrdered: readonly ArtifactIndexEntry[];
}

export interface HubArchiveToast {
  readonly item: ArtifactIndexEntry;
  readonly archived: boolean;
}

// ── Payload Parsers ──

const VALID_TIERS = new Set<SearchTier>([
  "pinned",
  "live",
  "recent",
  "archived",
  "excluded",
]);
const VALID_FORMATS = new Set<ArtifactIndexEntry["format"]>([
  "html",
  "tsx",
  "proxy",
]);
const VALID_TARGET_KINDS = new Set<
  NonNullable<ArtifactIndexEntry["targetKind"]>
>(["collection", "artifact"]);
const VALID_LIVENESS = new Set<HubLiveness>(["live", "offline", "archived"]);
const VALID_THREAD_STATES = new Set<RemoteEnrichedThread["state"]>([
  "unread",
  "replying",
  "waiting",
  "resolved",
]);
const VALID_ANCHOR_TYPES = new Set<RemoteEnrichedThread["anchorType"]>([
  "text",
  "element",
  "region",
  "page",
  "external",
]);
const VALID_AUTHORS = new Set<"agent" | "reviewer">(["agent", "reviewer"]);
const VALID_ATT_KINDS = new Set<Attachment["kind"]>([
  "image",
  "drawing",
  "file",
]);
const DELIVERY_STATES = new Set<DeliveryReceipt["state"]>([
  "waking",
  "delivered",
  "wake_failed",
  "wake_unavailable",
]);
const VALID_STEP_STATUSES = new Set<StepRef["status"]>([
  "done",
  "running",
  "error",
]);

function parseOption(raw: unknown): ThreadOption | null {
  const rec = toRecord(raw);
  if (!rec) return null;
  const id = str(rec, "id");
  const label = str(rec, "label");
  if (!id || !label) return null;
  const description = str(rec, "description") ?? undefined;
  return { id, label, ...(description ? { description } : {}) };
}

function resolveAttachmentKind(
  rawKind: unknown,
  mimeType: string,
): Attachment["kind"] {
  return (
    readEnum(rawKind, VALID_ATT_KINDS) ??
    (mimeType.startsWith("image/") ? "image" : "file")
  );
}

function parseAttachmentDimensions(rec: Record<string, unknown>) {
  return {
    bytes: readFiniteNumber(rec.bytes) ?? undefined,
    width: readFiniteNumber(rec.width) ?? 0,
    height: readFiniteNumber(rec.height) ?? 0,
  };
}

function parseAttachment(raw: unknown): Attachment | null {
  const rec = toRecord(raw);
  if (!rec) return null;
  const id = str(rec, "id");
  const fileName = str(rec, "fileName") ?? str(rec, "name");
  if (!id || !fileName) return null;
  const mimeType = str(rec, "mimeType") ?? "application/octet-stream";
  const out: Attachment = {
    id,
    kind: resolveAttachmentKind(rec.kind, mimeType),
    mimeType,
    fileName,
    filePath: str(rec, "filePath") ?? str(rec, "path") ?? "",
    ...parseAttachmentDimensions(rec),
  };
  return rec.scene === undefined ? out : { ...out, scene: rec.scene };
}

function parseDeliveryReceipt(raw: unknown): DeliveryReceipt | undefined {
  const rec = toRecord(raw);
  const state = rec ? readEnum(rec.state, DELIVERY_STATES) : undefined;
  if (!rec || !state) return undefined;
  return {
    state,
    harness: optStr(rec, "harness"),
    reason: optStr(rec, "reason"),
    fallbackPrompt: optStr(rec, "fallbackPrompt"),
    updatedAt: str(rec, "updatedAt") ?? new Date().toISOString(),
  };
}

function parseSourceRef(raw: unknown): SourceRef | null {
  const rec = toRecord(raw);
  if (!rec) return null;
  const label =
    optStr(rec, "label") ??
    optStr(rec, "title") ??
    optStr(rec, "path") ??
    optStr(rec, "url");
  if (!label) return null;
  const url = optStr(rec, "url");
  const path = optStr(rec, "path");
  return { label, ...(url ? { url } : {}), ...(path ? { path } : {}) };
}

function parseStepRef(raw: unknown): StepRef | null {
  const rec = toRecord(raw);
  if (!rec) return null;
  const title =
    optStr(rec, "title") ?? optStr(rec, "label") ?? optStr(rec, "detail");
  if (!title) return null;
  const rawStatus = optStr(rec, "status");
  const status: StepRef["status"] =
    rawStatus === "active"
      ? "running"
      : (readEnum(rawStatus, VALID_STEP_STATUSES) ?? "pending");
  const detail = optStr(rec, "detail");
  return { title, status, ...(detail && detail !== title ? { detail } : {}) };
}

function parseMessageExtras(
  rec: Record<string, unknown>,
): Partial<WorkbenchMessage> {
  const delivery = parseDeliveryReceipt(rec.delivery);
  const sources = readList(rec.sources, parseSourceRef);
  const steps = readList(rec.steps, parseStepRef);
  return {
    ...(rec.ack === true ? { ack: true } : {}),
    ...(rec.agreed === true ? { agreed: true } : {}),
    ...(delivery ? { delivery } : {}),
    ...(sources.length > 0 ? { sources } : {}),
    ...(steps.length > 0 ? { steps } : {}),
  };
}

function parseMessage(raw: unknown): WorkbenchMessage | null {
  const rec = toRecord(raw);
  if (!rec) return null;
  const id = str(rec, "id");
  if (!id) return null;
  return {
    id,
    author: rec.author === "agent" ? "agent" : "reviewer",
    text: str(rec, "text") ?? str(rec, "markdown") ?? "",
    html: optStr(rec, "html"),
    tsx: optStr(rec, "tsx"),
    reactions: readStrings(rec.reactions),
    selectedOptionId: optStr(rec, "selectedOptionId"),
    ...parseMessageExtras(rec),
    attachments: readList(rec.attachments, parseAttachment),
    createdAt: str(rec, "createdAt") ?? new Date().toISOString(),
  };
}

function parseAnchorFields(rawAnchor: unknown) {
  const anchor = toRecord(rawAnchor) ?? {};
  return {
    anchorType: readEnum(anchor.type, VALID_ANCHOR_TYPES) ?? "page",
    anchorRoute: optStr(anchor, "route"),
    anchorQuote: optStr(anchor, "quote"),
    anchorLabel: optStr(anchor, "label"),
    anchorSource: optStr(anchor, "source"),
    anchorBranch: optStr(anchor, "branch"),
    anchorHref: optStr(anchor, "href"),
  };
}

function parseThreadMeta(
  rec: Record<string, unknown>,
  rawHref: string,
  messages: readonly WorkbenchMessage[],
) {
  const now = new Date().toISOString();
  return {
    agreedMessageId:
      optStr(rec, "agreedMessageId") ??
      messages.toReversed().find((m) => m.agreed)?.id,
    activeStatusText: optStr(rec, "activeStatusText"),
    acknowledgedMessageId: optStr(rec, "acknowledgedMessageId"),
    revision: readOptionalRevision(rec) ?? parseRevisionFromHref(rawHref),
    options: readList(rec.options, parseOption),
    createdAt: str(rec, "createdAt") ?? now,
    updatedAt: str(rec, "updatedAt") ?? now,
  };
}

export function parseEnrichedThread(raw: unknown): RemoteEnrichedThread | null {
  const rec = toRecord(raw);
  if (!rec) return null;
  const id = str(rec, "id");
  const targetId = str(rec, "targetId");
  if (!id || !targetId) return null;
  const rawHref = str(rec, "href") ?? "/";
  const messages = readList(rec.messages, parseMessage);
  return {
    id,
    targetId,
    targetTitle: str(rec, "targetTitle") ?? targetId,
    namespace: str(rec, "namespace") ?? "default",
    href: isOriginRelativeHref(rawHref) ? rawHref : "/",
    title: optStr(rec, "title"),
    state: readEnum(rec.state, VALID_THREAD_STATES) ?? "waiting",
    ...parseAnchorFields(rec.anchor),
    ...parseThreadMeta(rec, rawHref, messages),
    messages,
  };
}

export function parseEnrichedThreadsPayload(
  raw: unknown,
): RemoteEnrichedThread[] | null {
  const list = Array.isArray(raw) ? raw : toRecord(raw)?.threads;
  return Array.isArray(list) ? readList(list, parseEnrichedThread) : null;
}

function parseSearchDocument(raw: unknown): SearchDocument | null {
  const rec = toRecord(raw);
  if (!rec) return null;
  const id = readString(rec, "id");
  const title = readString(rec, "title");
  const href = readString(rec, "href");
  if (!id || !title || !href) return null;
  return {
    id,
    providerId: readStringOr(rec, "providerId", "hub"),
    namespace: readStringOr(rec, "namespace", "default"),
    targetId: readStringOr(rec, "targetId", id),
    title,
    subtitle: readString(rec, "subtitle") ?? undefined,
    body: readStringOr(rec, "body", ""),
    href,
    tier: readEnum(rec.tier, VALID_TIERS) ?? "live",
    tags: readStrings(rec.tags),
    updatedAt: readStringOr(rec, "updatedAt", ""),
  };
}

function parseSearchHit(raw: unknown): SearchHit | null {
  const rec = toRecord(raw);
  const document = rec ? parseSearchDocument(rec.document) : null;
  if (!rec || !document) return null;
  return {
    document,
    snippet: readStringOr(rec, "snippet", ""),
    score: typeof rec.score === "number" ? rec.score : 0,
  };
}

export function parseSearchHitsPayload(raw: unknown): SearchHit[] | null {
  const list = Array.isArray(raw) ? raw : toRecord(raw)?.hits;
  return Array.isArray(list) ? readList(list, parseSearchHit) : null;
}

export function parsePinnedIdsPayload(raw: unknown): string[] | null {
  const rec = toRecord(raw);
  return rec && Array.isArray(rec.pinnedIds)
    ? readStrings(rec.pinnedIds)
    : null;
}

function parsePageSummary(raw: unknown): ArtifactIndexPageSummary | null {
  const rec = toRecord(raw);
  if (!rec) return null;
  const id = str(rec, "id");
  const title = str(rec, "title");
  const href = str(rec, "href");
  if (!id || !title || !href || !isOriginRelativeHref(href)) return null;
  const latestRevision = readOptionalPositiveInt(rec.latestRevision);
  const updatedAt = str(rec, "updatedAt");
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
  const id = str(rec, "id");
  const title = str(rec, "title");
  const state = readEnum(rec.state, VALID_THREAD_STATES);
  const updatedAt = str(rec, "updatedAt");
  if (!id || !title || !state || !updatedAt) return null;
  const author = readEnum(rec.author, VALID_AUTHORS);
  const excerpt = str(rec, "excerpt");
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
  if (!rec) return null;
  const id = str(rec, "id");
  const text = str(rec, "text");
  const updatedAt = str(rec, "updatedAt");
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

function copyHubLists(
  entry: ArtifactIndexEntry,
  rec: Record<string, unknown>,
): void {
  for (const key of HUB_STRING_META_KEYS) {
    const val = str(rec, key);
    if (val) Reflect.set(entry, key, val);
  }
  const pages = readOptionalList(rec.pages, parsePageSummary);
  const recentThreads = readOptionalList(rec.recentThreads, parseThreadSummary);
  const drafts = readOptionalList(rec.drafts, parseDraftSummary);
  if (pages) entry.pages = pages;
  if (recentThreads) entry.recentThreads = recentThreads;
  if (drafts) entry.drafts = drafts;
}

function copyHubMeta(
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
  copyHubLists(entry, rec);
  return entry;
}

function parseRequiredHubFields(rec: Record<string, unknown>) {
  const artifactId = str(rec, "artifactId");
  const title = str(rec, "title");
  const url = str(rec, "url");
  const updatedAt = str(rec, "updatedAt");
  return artifactId && title && url && updatedAt
    ? { artifactId, title, url, updatedAt }
    : null;
}

export function parseHubEntry(raw: unknown): ArtifactIndexEntry | null {
  const rec = toRecord(raw);
  const base = rec ? parseRequiredHubFields(rec) : null;
  if (!rec || !base) return null;
  const archived = rec.archived === true;
  return copyHubMeta(
    {
      artifactId: base.artifactId,
      title: base.title,
      format: readEnum(rec.format, VALID_FORMATS) ?? "html",
      url: isOriginRelativeHref(base.url) ? base.url : "/",
      updatedAt: base.updatedAt,
      revision: readFiniteNumber(rec.revision) ?? 1,
      unreadCount: readFiniteNumber(rec.unreadCount) ?? 0,
      draftCount: readFiniteNumber(rec.draftCount) ?? 0,
      archived,
      kindLabel: str(rec, "kindLabel") ?? undefined,
      targetKind: readEnum(rec.targetKind, VALID_TARGET_KINDS),
    },
    rec,
    archived,
  );
}

// ── Hub Formatting, Grouping & Filtering ──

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

export function collectHubKindCounts(
  hubs: readonly ArtifactIndexEntry[],
): HubKindCountOption[] {
  const counts = new Map<string, number>();
  for (const item of hubs) {
    const label = formatHubPaneKindLabel(item);
    counts.set(label, (counts.get(label) ?? 0) + 1);
  }
  return Array.from(counts.entries())
    .map(([label, count]) => ({ label, count }))
    .toSorted((a, b) => a.label.localeCompare(b.label));
}

export function filterHubEntries(
  hubs: readonly ArtifactIndexEntry[],
  statusFilter: HubStatusFilter,
  selectedKind: string | null,
): ArtifactIndexEntry[] {
  return hubs.filter((item) => {
    if (statusFilter !== "all" && resolveHubLiveness(item) !== statusFilter) {
      return false;
    }
    return !selectedKind || formatHubPaneKindLabel(item) === selectedKind;
  });
}

export function buildHubsDerived(opts: {
  readonly hubs: readonly ArtifactIndexEntry[];
  readonly currentArtifactId: string;
  readonly lastVisitedId: string | null;
  readonly query: string;
  readonly statusFilter: HubStatusFilter;
  readonly selectedKind: string | null;
  readonly selectedHubId: string | null;
}) {
  const needle = opts.query.trim().toLowerCase();
  const baseGroups = groupHubEntries(opts.hubs, {
    needle,
    lastVisitedId: opts.lastVisitedId,
  });
  const filtered = filterHubEntries(
    opts.hubs,
    opts.statusFilter,
    opts.selectedKind,
  );
  const groups = groupHubEntries(filtered, {
    needle,
    lastVisitedId: opts.lastVisitedId,
  });
  const activeId =
    opts.selectedHubId &&
    groups.allOrdered.some((item) => item.artifactId === opts.selectedHubId)
      ? opts.selectedHubId
      : pickInitialHubSelection(
          groups.allOrdered,
          opts.currentArtifactId,
          opts.lastVisitedId,
        );
  let activeCount = 0;
  for (const item of opts.hubs) {
    if (!item.archived && item.liveness !== "archived") activeCount += 1;
  }
  return {
    groups,
    activeCount,
    statusCounts: {
      all: baseGroups.allOrdered.length,
      live: baseGroups.live.length,
      offline: baseGroups.offline.length,
      archived: baseGroups.archived.length,
    },
    kindCounts: collectHubKindCounts(baseGroups.allOrdered),
    activeId,
    selectedHub:
      groups.allOrdered.find((item) => item.artifactId === activeId) ?? null,
  };
}

// ── Page Snapshot Version Builders ──

function stripHrefFragment(href: string): { pathname: string; search: string } {
  const [rawPath = href] = href.split("#", 2);
  const [pathname = rawPath, search = ""] = rawPath.split("?", 2);
  return { pathname, search };
}

export function buildSnapshotsFetchUrl(
  targetBase: string,
  item: WorkbenchPageItem,
): string {
  const { pathname } = stripHrefFragment(item.href);
  const match =
    /^\/s\/[^/]+(?:\/r\/\d+)?\/p\/([^/]+)/.exec(pathname) ??
    /^\/p\/([^/]+)/.exec(pathname);
  if (match?.[1]) {
    let pageId = match[1];
    try {
      pageId = decodeURIComponent(match[1]);
    } catch {
      // keep raw
    }
    return `${targetBase}/snapshots?pageId=${encodeURIComponent(pageId)}`;
  }
  if (pathname.startsWith("/s/")) {
    return `${targetBase}/snapshots?route=${encodeURIComponent(pathname)}`;
  }
  return `${targetBase}/snapshots`;
}

export function buildCanonicalPageVersionHref(
  item: WorkbenchPageItem,
  rev: number,
  isLatest: boolean,
): string {
  if (item.href.startsWith("/")) {
    const { pathname, search } = stripHrefFragment(item.href);
    const roundMatch = /^(\/s\/[^/]+)\/r\/\d+(\/.*)?$/.exec(pathname);
    if (roundMatch?.[1]) {
      const rest = roundMatch[2] ?? "";
      return isLatest
        ? `${roundMatch[1]}${rest}`
        : `${roundMatch[1]}/r/${rev}${rest}`;
    }
    const params = new URLSearchParams(search);
    if (isLatest) params.delete("rev");
    else params.set("rev", String(rev));
    const qs = params.toString();
    return qs ? `${pathname}?${qs}` : pathname;
  }
  const base = `/a/${encodeURIComponent(item.targetId)}`;
  return isLatest ? base : `${base}?rev=${rev}`;
}

interface RawSnapshotRow {
  readonly revision: number;
  readonly updatedAt: string;
  readonly summary: string;
  readonly href: string | null;
}

function resolveSnapshotSummary(
  rec: Record<string, unknown>,
  pageTitle: string,
): string {
  const direct =
    readOptionalTrimmed(rec.summary) ??
    readOptionalTrimmed(rec.revisionSummary);
  if (direct) return direct;
  const title = readOptionalTrimmed(rec.title);
  return title && title.toLowerCase() !== pageTitle.trim().toLowerCase()
    ? title
    : "";
}

function parseRawSnapshotRow(
  raw: unknown,
  pageTitle: string,
): RawSnapshotRow | null {
  const rec = toRecord(raw);
  const rev = rec ? readOptionalPositiveInt(rec.revision) : undefined;
  if (!rec || !rev) return null;
  const rawHref = readOptionalTrimmed(rec.href);
  return {
    revision: rev,
    updatedAt:
      readOptionalTrimmed(rec.updatedAt) ??
      readOptionalTrimmed(rec.createdAt) ??
      "",
    summary: resolveSnapshotSummary(rec, pageTitle),
    href: rawHref && isOriginRelativeHref(rawHref) ? rawHref : null,
  };
}

function collectUniqueSnapshots(
  rawList: readonly unknown[],
  pageTitle: string,
): RawSnapshotRow[] {
  const byRev = new Map<number, RawSnapshotRow>();
  for (const raw of rawList) {
    const row = parseRawSnapshotRow(raw, pageTitle);
    if (row && !byRev.has(row.revision)) byRev.set(row.revision, row);
  }
  return Array.from(byRev.values()).toSorted((a, b) => b.revision - a.revision);
}

export function buildVersionEntriesFromSnapshots(
  rawList: readonly unknown[],
  item: WorkbenchPageItem,
  latestHint: number,
): PageVersionEntry[] {
  const sorted = collectUniqueSnapshots(rawList, item.title);
  if (sorted.length === 0) return [];
  const topRev = sorted[0]?.revision ?? 1;
  if (item.isCurrent && latestHint > topRev) {
    sorted.unshift({
      revision: latestHint,
      updatedAt: item.updatedAt,
      summary: "",
      href: null,
    });
  }
  const highestRev = sorted[0]?.revision ?? 1;
  return sorted.map((row) => {
    const isLatest = row.revision === highestRev;
    return {
      revision: row.revision,
      updatedAt: row.updatedAt,
      summary: row.summary,
      href:
        row.href ?? buildCanonicalPageVersionHref(item, row.revision, isLatest),
      isLatest,
    };
  });
}

export function buildFallbackVersions(
  item: WorkbenchPageItem,
  latestRev: number,
): PageVersionEntry[] {
  const entries: PageVersionEntry[] = [];
  for (let rev = latestRev; rev >= 1; rev -= 1) {
    const isLatest = rev === latestRev;
    entries.push({
      revision: rev,
      updatedAt: isLatest ? item.updatedAt : "",
      summary: "",
      href: buildCanonicalPageVersionHref(item, rev, isLatest),
      isLatest,
    });
  }
  return entries;
}
