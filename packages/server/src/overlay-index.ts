import {
  deriveLiveness,
  resolveAckMessageId,
  type Artifact,
  type Collection,
  type DeliveryReceipt,
  type OverlaySidecar,
  type Thread,
} from "@ryansaxe/pair-protocol";
import { resolveThreadActiveStatus } from "@ryansaxe/pair-protocol/format";
import { createHash } from "node:crypto";
import type {
  ArtifactIndexDraftSummary,
  ArtifactIndexEntry,
  ArtifactIndexPageSummary,
  ArtifactIndexThreadSummary,
  LiveRun,
} from "@ryansaxe/pair-protocol/overlay-types";
import {
  protocolMessageToOverlay,
  readOverlaySidecar,
  toWireHtmlMarker,
  toWireTsxMarker,
} from "./target-state.ts";
import { resolveAttachmentImageDims } from "./image-dims.ts";
import { windowThreadMessages } from "./overlay-wire.ts";
import { prepareOverlayReplyHtml } from "./reply-media.ts";
import { parsePositiveInt, sendError, sendJson } from "./http-utils.ts";
import type { ServerRouteContext } from "./routes-system.ts";
import type { PairStore } from "./storage.ts";
import {
  createThreadTargetCache,
  enrichThread,
  type EnrichedThread,
  type ThreadTargetCache,
} from "./thread-meta.ts";

const MAX_RECENT_THREADS = 3;
const MAX_EXCERPT_LEN = 120;

function formatProviderKindLabel(
  providerId: string,
  resolveKindLabel?: (providerId: string) => string | undefined,
): string {
  const custom = resolveKindLabel?.(providerId)?.trim();
  if (custom) return custom;
  const trimmed = providerId.trim();
  if (!trimmed || trimmed.toLowerCase() === "collection") return "Collection";
  return trimmed.charAt(0).toUpperCase() + trimmed.slice(1);
}

function formatArtifactKindLabel(kind: "html" | "tsx" | "url"): string {
  if (kind === "tsx") return "TSX";
  if (kind === "url") return "URL";
  return "HTML";
}

function collapseExcerpt(raw: string | undefined): string | undefined {
  if (!raw) return undefined;
  const cleaned = raw.replace(/\s+/g, " ").trim();
  if (!cleaned) return undefined;
  return cleaned.length > MAX_EXCERPT_LEN
    ? `${cleaned.slice(0, MAX_EXCERPT_LEN - 1).trimEnd()}…`
    : cleaned;
}

function resolveThreadTitle(thread: Thread): string {
  const titled = thread.title?.trim();
  if (titled) return titled;
  const quote = collapseExcerpt(thread.anchor.quote);
  if (quote) return quote;
  return collapseExcerpt(thread.messages[0]?.text) ?? "Thread";
}

function summarizeThread(thread: Thread): ArtifactIndexThreadSummary {
  const latest = thread.messages.at(-1);
  const title = resolveThreadTitle(thread);
  const excerpt = collapseExcerpt(latest?.text);
  const summary: ArtifactIndexThreadSummary = {
    id: thread.id,
    title,
    state: thread.state,
    updatedAt: thread.updatedAt,
  };
  if (latest?.author) summary.author = latest.author;
  if (excerpt && excerpt !== title) summary.excerpt = excerpt;
  return summary;
}

function summarizeRecentThreads(
  threads: readonly Thread[],
): ArtifactIndexThreadSummary[] {
  return [...threads]
    .toSorted((a, b) => b.updatedAt.localeCompare(a.updatedAt))
    .slice(0, MAX_RECENT_THREADS)
    .map(summarizeThread);
}

function extractLiveRunActivity(
  sidecar: OverlaySidecar,
  liveness: "live" | "offline" | "archived",
): { readonly activeRunCount: number; readonly statusText?: string } {
  if (liveness !== "live") return { activeRunCount: 0 };
  const running = Object.values(sidecar.runs ?? {}).filter(
    (run) => run.state === "running",
  );
  const statusRunning = sidecar.status?.state === "running";
  const count = Math.max(running.length, statusRunning ? 1 : 0);
  if (count === 0) return { activeRunCount: 0 };
  const statusText =
    collapseExcerpt(sidecar.status?.text) ??
    collapseExcerpt(running.at(-1)?.label);
  return statusText
    ? { activeRunCount: count, statusText }
    : { activeRunCount: count };
}

function summarizeDrafts(
  notes: OverlaySidecar["notes"],
): ArtifactIndexDraftSummary[] {
  return notes
    .filter((note) => !note.submittedIn)
    .toSorted((a, b) => b.updatedAt.localeCompare(a.updatedAt))
    .slice(0, MAX_RECENT_THREADS)
    .map((note) => ({
      id: note.id,
      text: collapseExcerpt(note.text) ?? "Attachment draft",
      updatedAt: note.updatedAt,
    }));
}

function countTargetActivity(
  store: PairStore,
  target: Pick<Artifact | Collection, "id" | "archived" | "scratch" | "lease">,
): {
  readonly liveness: "live" | "offline" | "archived";
  readonly unreadCount: number;
  readonly openThreadCount: number;
  readonly draftCount: number;
  readonly activeRunCount: number;
  readonly statusText?: string;
  readonly recentThreads: ArtifactIndexThreadSummary[];
  readonly drafts: ArtifactIndexDraftSummary[];
} {
  const sidecar = readOverlaySidecar(store, target.id);
  const threads = store.listThreads(target.id);
  const unsent = sidecar.notes.filter((n) => !n.submittedIn);
  const hasActiveReviewerState =
    unsent.length > 0 ||
    threads.some((t) => t.state === "unread" || t.state === "replying");
  const liveness = deriveLiveness({
    archived: target.archived,
    scratch: target.scratch,
    hasActiveReviewerState,
    lease: target.lease,
  });
  const activity = extractLiveRunActivity(sidecar, liveness);
  return {
    liveness,
    unreadCount: threads.filter((t) => t.state === "unread").length,
    openThreadCount: threads.filter((t) => t.state !== "resolved").length,
    draftCount: unsent.length,
    activeRunCount: activity.activeRunCount,
    statusText: activity.statusText,
    recentThreads: summarizeRecentThreads(threads),
    drafts: summarizeDrafts(unsent),
  };
}

function attachActivityExtras(
  entry: ArtifactIndexEntry,
  meta: ReturnType<typeof countTargetActivity>,
): ArtifactIndexEntry {
  if (meta.activeRunCount > 0) entry.activeRunCount = meta.activeRunCount;
  if (meta.statusText) entry.statusText = meta.statusText;
  if (meta.recentThreads.length > 0) entry.recentThreads = meta.recentThreads;
  if (meta.drafts.length > 0) entry.drafts = meta.drafts;
  return entry;
}

function buildCollectionIndexEntry(
  store: PairStore,
  collection: Collection,
  resolveKindLabel?: (providerId: string) => string | undefined,
): ArtifactIndexEntry {
  const meta = countTargetActivity(store, collection);
  const sidecar = readOverlaySidecar(store, collection.id);
  const publishedPages = collection.pages.filter(
    (page) => page.status === "published",
  );
  const pages: ArtifactIndexPageSummary[] = publishedPages.map((page) => {
    const backing = store.getArtifact(page.artifactId);
    const summary: ArtifactIndexPageSummary = {
      id: page.id,
      title: page.title,
      href: page.href,
    };
    if (backing) {
      summary.latestRevision = backing.currentRevision;
      if (backing.updatedAt) summary.updatedAt = backing.updatedAt;
    }
    if (page.unseen !== undefined) {
      summary.unseen = page.unseen;
    } else if (sidecar.seenPages?.[page.id] !== undefined) {
      summary.unseen =
        (summary.latestRevision ?? 1) > (sidecar.seenPages[page.id] ?? 0);
    }
    return summary;
  });
  const entry: ArtifactIndexEntry = {
    artifactId: collection.id,
    title: collection.title,
    format: "html",
    url: collection.baseHref ?? `/s/${encodeURIComponent(collection.id)}`,
    updatedAt: collection.updatedAt,
    revision: collection.round,
    round: collection.round,
    pageCount: publishedPages.length,
    unreadCount: meta.unreadCount,
    draftCount: meta.draftCount,
    openThreadCount: meta.openThreadCount,
    archived: collection.archived,
    ...(collection.scratch ? { scratch: true } : {}),
    ...(collection.parentTargetId
      ? { parentTargetId: collection.parentTargetId }
      : {}),
    liveness: meta.liveness,
    kindLabel: formatProviderKindLabel(collection.providerId, resolveKindLabel),
    targetKind: "collection",
  };
  if (pages.length > 0) entry.pages = pages;
  return attachActivityExtras(entry, meta);
}

function buildArtifactIndexEntry(
  store: PairStore,
  artifact: Artifact,
): ArtifactIndexEntry {
  const meta = countTargetActivity(store, artifact);
  const sidecar = readOverlaySidecar(store, artifact.id);
  const latestSummary = collapseExcerpt(artifact.revisions.at(-1)?.summary);
  const entry: ArtifactIndexEntry = {
    artifactId: artifact.id,
    title: artifact.title,
    format: artifact.kind === "url" ? "proxy" : artifact.kind,
    url: `/a/${encodeURIComponent(artifact.id)}`,
    updatedAt: artifact.updatedAt,
    revision: artifact.currentRevision,
    ...(sidecar.seenRevision === undefined
      ? {}
      : { seenRevision: sidecar.seenRevision }),
    unreadCount: meta.unreadCount,
    draftCount: meta.draftCount,
    openThreadCount: meta.openThreadCount,
    archived: artifact.archived,
    ...(artifact.scratch ? { scratch: true } : {}),
    ...(artifact.parentTargetId
      ? { parentTargetId: artifact.parentTargetId }
      : {}),
    liveness: meta.liveness,
    kindLabel: formatArtifactKindLabel(artifact.kind),
    targetKind: "artifact",
  };
  if (artifact.upstreamUrl) entry.proxyTarget = artifact.upstreamUrl;
  if (latestSummary) entry.revisionSummary = latestSummary;
  return attachActivityExtras(entry, meta);
}

export interface CollectionBackingIndex {
  readonly backingIds: ReadonlySet<string>;
  readonly prefixes: readonly string[];
  readonly activeBackingIds: ReadonlySet<string>;
  readonly activePrefixes: readonly string[];
}

export function buildCollectionBackingIndex(
  collections: readonly Collection[],
): CollectionBackingIndex {
  const backingIds = new Set<string>();
  const prefixes: string[] = [];
  const activeBackingIds = new Set<string>();
  const activePrefixes: string[] = [];
  for (const collection of collections) {
    const prefix = `${collection.id}--`;
    prefixes.push(prefix);
    if (!collection.archived) activePrefixes.push(prefix);
    for (const page of collection.pages) {
      backingIds.add(page.artifactId);
      backingIds.add(`${collection.id}--${page.id}`);
      if (!collection.archived) {
        activeBackingIds.add(page.artifactId);
        activeBackingIds.add(`${collection.id}--${page.id}`);
      }
    }
  }
  return { backingIds, prefixes, activeBackingIds, activePrefixes };
}

/**
 * True when an artifact is a collection backing page, including orphaned
 * backing pages whose parent collection metadata is no longer on disk.
 */
export function isCollectionBackingArtifact(
  artifact: Pick<Artifact, "id" | "providerId">,
  index: Pick<CollectionBackingIndex, "backingIds" | "prefixes">,
): boolean {
  if (index.backingIds.has(artifact.id)) return true;
  if (index.prefixes.some((prefix) => artifact.id.startsWith(prefix))) {
    return true;
  }
  return artifact.providerId !== "artifact" && artifact.id.includes("--");
}

/** True for backing pages whose parent collection is archived or missing. */
export function isInactiveCollectionBackingArtifact(
  artifact: Pick<Artifact, "id" | "providerId">,
  index: CollectionBackingIndex,
): boolean {
  if (
    index.activeBackingIds.has(artifact.id) ||
    index.activePrefixes.some((prefix) => artifact.id.startsWith(prefix))
  ) {
    return false;
  }
  return isCollectionBackingArtifact(artifact, index);
}

export function buildArtifactIndexEntries(
  store: PairStore,
  options?: {
    readonly resolveKindLabel?: (providerId: string) => string | undefined;
  },
): ArtifactIndexEntry[] {
  const collections = store.listCollections();
  const backingIndex = buildCollectionBackingIndex(collections);
  const entries: ArtifactIndexEntry[] = collections.map((collection) =>
    buildCollectionIndexEntry(store, collection, options?.resolveKindLabel),
  );

  for (const artifact of store.listArtifacts()) {
    if (!isCollectionBackingArtifact(artifact, backingIndex)) {
      entries.push(buildArtifactIndexEntry(store, artifact));
    }
  }

  return entries.toSorted((a, b) => b.updatedAt.localeCompare(a.updatedAt));
}

export type OverlayEnrichedThread = EnrichedThread & {
  readonly activeStatusText?: string;
  readonly activeRunSteps?: LiveRun["steps"];
  readonly acknowledgedMessageId?: string;
  readonly totalMessageCount?: number;
  readonly hasOlderMessages?: boolean;
};

function resolveOverlayThreadActiveRunSteps(
  threadId: string,
  sidecar: OverlaySidecar,
): LiveRun["steps"] | undefined {
  const run = sidecar.runs?.[`thread:${threadId}`] ?? sidecar.runs?.[threadId];
  return run?.state === "running" && run.steps.length > 0
    ? run.steps
    : undefined;
}

const THREAD_PAGE_DEFAULT_LIMIT = 15;
const THREAD_PAGE_MAX_LIMIT = 50;

function resolveOverlayThreadActiveStatus(
  thread: Thread,
  sidecar: OverlaySidecar,
): string | undefined {
  const last = thread.messages.at(-1);
  const lastDeliveryState = last
    ? sidecar.threadExtras[thread.id]?.messageDeliveries?.[last.id]?.state
    : undefined;
  return resolveThreadActiveStatus({
    threadId: thread.id,
    artifactId: thread.targetId,
    lastAuthor: last?.author,
    lastMessageAt: last?.createdAt,
    lastDeliveryState,
    status: sidecar.status,
    runs: sidecar.runs,
  });
}

function readCachedSidecar(
  store: PairStore,
  targetId: string,
  cache?: Map<string, OverlaySidecar>,
): OverlaySidecar {
  const hit = cache?.get(targetId);
  if (hit) return hit;
  const loaded = readOverlaySidecar(store, targetId);
  cache?.set(targetId, loaded);
  return loaded;
}

export interface OverlayThreadEnrichCaches {
  readonly sidecars: Map<string, OverlaySidecar>;
  readonly targets: ThreadTargetCache;
}

function prepareOverlayEnrichedMessage(
  msg: Thread["messages"][number],
  options: {
    readonly store: PairStore;
    readonly targetId: string;
    readonly sidecar: OverlaySidecar;
    readonly delivery?: DeliveryReceipt;
  },
): Thread["messages"][number] & { readonly delivery?: DeliveryReceipt } {
  const htmlWire = prepareOverlayReplyHtml(
    options.store,
    options.targetId,
    msg.html,
  );
  const tsxMarker = toWireTsxMarker(msg.tsx);
  const attachments = [];
  for (const att of msg.attachments ?? []) {
    const dims = resolveAttachmentImageDims(
      options.store.stateDir,
      att,
      options.sidecar.assetMeta[att.id],
    );
    attachments.push(
      dims
        ? Object.assign({}, att, { width: dims.width, height: dims.height })
        : att,
    );
  }
  const { html: _h, tsx: _t, ...rest } = msg;
  return {
    ...rest,
    attachments,
    ...(htmlWire ? { html: htmlWire } : {}),
    ...(tsxMarker ? { tsx: tsxMarker } : {}),
    ...(options.delivery ? { delivery: options.delivery } : {}),
  };
}

function stripWireMessageBody(
  msg: Thread["messages"][number],
  delivery?: DeliveryReceipt,
): Thread["messages"][number] & { readonly delivery?: DeliveryReceipt } {
  const htmlMarker = toWireHtmlMarker(msg.html);
  const tsxMarker = toWireTsxMarker(msg.tsx);
  const { html: _h, tsx: _t, ...rest } = msg;
  return {
    ...rest,
    ...(htmlMarker ? { html: htmlMarker } : {}),
    ...(tsxMarker ? { tsx: tsxMarker } : {}),
    ...(delivery ? { delivery } : {}),
  };
}

const OVERLAY_FULL_TAIL_THREAD_LIMIT = 20;
const OVERLAY_SUMMARY_TAIL_LIMIT = 1;

export function enrichOverlayThread(
  store: PairStore,
  thread: Thread,
  caches?: OverlayThreadEnrichCaches & { readonly tailLimit?: number },
): OverlayEnrichedThread {
  const base = enrichThread(store, thread, caches?.targets);
  const sidecar = readCachedSidecar(store, thread.targetId, caches?.sidecars);
  const activeStatusText = resolveOverlayThreadActiveStatus(thread, sidecar);
  const activeRunSteps = resolveOverlayThreadActiveRunSteps(thread.id, sidecar);
  const extra = sidecar.threadExtras[thread.id];
  const acknowledgedMessageId = resolveAckMessageId(thread, extra);
  const deliveries = extra?.messageDeliveries;
  const windowed = windowThreadMessages(base.messages, caches?.tailLimit);
  return {
    ...base,
    messages: windowed.messages.map((msg) =>
      prepareOverlayEnrichedMessage(msg, {
        store,
        targetId: thread.targetId,
        sidecar,
        delivery: deliveries?.[msg.id],
      }),
    ),
    ...(windowed.totalMessageCount === undefined
      ? {}
      : { totalMessageCount: windowed.totalMessageCount }),
    ...(windowed.hasOlderMessages ? { hasOlderMessages: true } : {}),
    ...(activeStatusText ? { activeStatusText } : {}),
    ...(activeRunSteps ? { activeRunSteps } : {}),
    ...(acknowledgedMessageId ? { acknowledgedMessageId } : {}),
  };
}

export function listEnrichedOverlayThreads(
  store: PairStore,
): OverlayEnrichedThread[] {
  const caches: OverlayThreadEnrichCaches = {
    sidecars: new Map<string, OverlaySidecar>(),
    targets: createThreadTargetCache(),
  };
  const threads = store
    .listAllThreads()
    .toSorted((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  let unreadFullCount = 0;
  return threads.map((thread, idx) => {
    const sidecar = readCachedSidecar(store, thread.targetId, caches.sidecars);
    const isUnreadHot =
      thread.state === "unread" &&
      unreadFullCount < OVERLAY_FULL_TAIL_THREAD_LIMIT;
    if (isUnreadHot) unreadFullCount += 1;
    const isHot =
      idx < OVERLAY_FULL_TAIL_THREAD_LIMIT ||
      isUnreadHot ||
      Boolean(resolveOverlayThreadActiveStatus(thread, sidecar));
    return enrichOverlayThread(store, thread, {
      ...caches,
      ...(isHot ? {} : { tailLimit: OVERLAY_SUMMARY_TAIL_LIMIT }),
    });
  });
}

export interface CompactEnrichedThread extends EnrichedThread {
  readonly totalMessageCount?: number;
  readonly hasOlderMessages?: boolean;
}

export function listCompactEnrichedThreads(
  store: PairStore,
): CompactEnrichedThread[] {
  const cache = createThreadTargetCache();
  const out: CompactEnrichedThread[] = [];
  for (const thread of store.listAllThreads()) {
    const enriched = enrichThread(store, thread, cache);
    const windowed = windowThreadMessages(enriched.messages);
    out.push({
      ...enriched,
      messages: windowed.messages.map((msg) => stripWireMessageBody(msg)),
      ...(windowed.totalMessageCount === undefined
        ? {}
        : { totalMessageCount: windowed.totalMessageCount }),
      ...(windowed.hasOlderMessages ? { hasOlderMessages: true } : {}),
    });
  }
  return out;
}

function resolveMessageSliceBounds(
  all: readonly Thread["messages"][number][],
  before: string | undefined,
  limit: number,
): { readonly startIdx: number; readonly endIdx: number } {
  const idx = before ? all.findIndex((m) => m.id === before) : all.length;
  const endIdx = idx < 0 ? all.length : idx;
  return { startIdx: Math.max(0, endIdx - limit), endIdx };
}

export function handleGetThreadMessages(
  ctx: ServerRouteContext,
  targetId: string,
  threadId: string,
): void {
  const thread = ctx.store.getThread(targetId, threadId);
  if (!thread) {
    sendError(ctx.res, 404, "Thread not found.");
    return;
  }
  const limit = Math.min(
    THREAD_PAGE_MAX_LIMIT,
    parsePositiveInt(ctx.url.searchParams.get("limit")) ??
      THREAD_PAGE_DEFAULT_LIMIT,
  );
  const before = ctx.url.searchParams.get("before")?.trim() || undefined;
  const { startIdx, endIdx } = resolveMessageSliceBounds(
    thread.messages,
    before,
    limit,
  );
  const slice = thread.messages.slice(startIdx, endIdx);
  const sidecar = readOverlaySidecar(ctx.store, targetId);
  const deliveries = sidecar.threadExtras[threadId]?.messageDeliveries;
  const isOverlay = ctx.url.searchParams.get("format") === "overlay";
  const messages = slice.map((msg) =>
    isOverlay
      ? protocolMessageToOverlay(msg, sidecar.assetMeta, {
          delivery: deliveries?.[msg.id],
          store: ctx.store,
          targetId,
        })
      : stripWireMessageBody(msg, deliveries?.[msg.id]),
  );
  sendJson(ctx.res, 200, {
    messages,
    totalCount: thread.messages.length,
    hasOlder: startIdx > 0,
    oldestMessageId: slice[0]?.id ?? null,
  });
}

export function handleGlobalOverlayGet(ctx: ServerRouteContext): boolean {
  if (ctx.method !== "GET") return false;
  if (ctx.pathname === "/__pair/api/artifacts") {
    sendJson(ctx.res, 200, {
      artifacts: buildArtifactIndexEntries(ctx.store, {
        resolveKindLabel: (id) => ctx.plugins.getPlugin(id)?.kindLabel,
      }),
    });
    return true;
  }
  if (ctx.pathname === "/__pair/api/threads") {
    const body = Buffer.from(
      JSON.stringify({ threads: listEnrichedOverlayThreads(ctx.store) }),
    );
    const etag = `W/"${createHash("sha256").update(body).digest("hex").slice(0, 16)}"`;
    ctx.res.setHeader("Cache-Control", "no-cache");
    ctx.res.setHeader("ETag", etag);
    if (ctx.req.headers["if-none-match"] === etag) {
      ctx.res.statusCode = 304;
      ctx.res.end();
      return true;
    }
    ctx.res.statusCode = 200;
    ctx.res.setHeader("Content-Type", "application/json; charset=utf-8");
    ctx.res.end(body);
    return true;
  }
  return false;
}
