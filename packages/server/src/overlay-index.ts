import { createHash } from "node:crypto";
import {
  deriveLiveness,
  resolveAckMessageId,
  resolveThreadIncludeInReview,
  type Artifact,
  type Collection,
  type DeliveryReceipt,
  type OverlaySidecar,
  type Thread,
} from "@ryansaxe/pair-protocol";
import { resolveThreadActiveStatus } from "@ryansaxe/pair-protocol/format";
import type {
  ArtifactIndexEntry,
  ArtifactIndexPageSummary,
  ArtifactIndexThreadSummary,
  LiveRun,
} from "@ryansaxe/pair-protocol/overlay-types";
import { parsePositiveInt, sendError, sendJson } from "./http-utils.ts";
import { resolveAttachmentImageDims } from "./image-dims.ts";
import { windowThreadMessages } from "./overlay-wire.ts";
import { prepareOverlayReplyHtml } from "./reply-media.ts";
import type { ServerRouteContext } from "./routes-system.ts";
import type { PairStore } from "./storage.ts";
import {
  protocolMessageToOverlay,
  readOverlaySidecar,
  toWireHtmlMarker,
  toWireTsxMarker,
} from "./target-state.ts";
import {
  createThreadTargetCache,
  enrichThread,
  type EnrichedThread,
  type ThreadTargetCache,
} from "./thread-meta.ts";

const MAX_RECENT_THREADS = 3;
const MAX_EXCERPT_LEN = 120;
const THREAD_PAGE_DEFAULT_LIMIT = 15;
const THREAD_PAGE_MAX_LIMIT = 50;
const OVERLAY_FULL_TAIL_THREAD_LIMIT = 20;
const OVERLAY_SUMMARY_TAIL_LIMIT = 1;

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

function collapseExcerpt(raw: string | undefined): string | undefined {
  const cleaned = raw?.replace(/\s+/g, " ").trim();
  if (!cleaned) return undefined;
  return cleaned.length > MAX_EXCERPT_LEN
    ? `${cleaned.slice(0, MAX_EXCERPT_LEN - 1).trimEnd()}…`
    : cleaned;
}

function resolveThreadSummaryTitle(thread: Thread): string {
  return (
    thread.title?.trim() ||
    collapseExcerpt(thread.anchor.quote) ||
    collapseExcerpt(thread.messages[0]?.text) ||
    "Thread"
  );
}

function summarizeThread(thread: Thread): ArtifactIndexThreadSummary {
  const latest = thread.messages.at(-1);
  const title = resolveThreadSummaryTitle(thread);
  const excerpt = collapseExcerpt(latest?.text);
  return {
    id: thread.id,
    title,
    state: thread.state,
    updatedAt: thread.updatedAt,
    ...(latest?.author ? { author: latest.author } : {}),
    ...(excerpt && excerpt !== title ? { excerpt } : {}),
  };
}

function extractLiveRunActivity(
  sidecar: OverlaySidecar,
  liveness: "live" | "offline" | "archived",
): { readonly activeRunCount: number; readonly statusText?: string } {
  if (liveness !== "live") return { activeRunCount: 0 };
  const running = Object.values(sidecar.runs ?? {}).filter(
    (r) => r.state === "running",
  );
  const count = Math.max(
    running.length,
    sidecar.status?.state === "running" ? 1 : 0,
  );
  if (count === 0) return { activeRunCount: 0 };
  const statusText =
    collapseExcerpt(sidecar.status?.text) ??
    collapseExcerpt(running.at(-1)?.label);
  return statusText
    ? { activeRunCount: count, statusText }
    : { activeRunCount: count };
}

function buildTargetIndexBase(
  store: PairStore,
  target: Pick<
    Artifact | Collection,
    | "id"
    | "title"
    | "updatedAt"
    | "archived"
    | "scratch"
    | "parentTargetId"
    | "lease"
  >,
  extra: Pick<
    ArtifactIndexEntry,
    "format" | "url" | "revision" | "kindLabel" | "targetKind"
  >,
): { readonly entry: ArtifactIndexEntry; readonly sidecar: OverlaySidecar } {
  const sidecar = readOverlaySidecar(store, target.id);
  const threads = store.listThreads(target.id);
  const unsent = sidecar.notes.filter((n) => !n.submittedIn);
  const liveness = deriveLiveness({
    archived: target.archived,
    scratch: target.scratch,
    hasActiveReviewerState:
      unsent.length > 0 ||
      threads.some((t) => t.state === "unread" || t.state === "replying"),
    lease: target.lease,
  });
  const activity = extractLiveRunActivity(sidecar, liveness);
  const recentThreads = threads
    .toSorted((a, b) => b.updatedAt.localeCompare(a.updatedAt))
    .slice(0, MAX_RECENT_THREADS)
    .map(summarizeThread);
  const drafts = unsent
    .toSorted((a, b) => b.updatedAt.localeCompare(a.updatedAt))
    .slice(0, MAX_RECENT_THREADS)
    .map((n) => ({
      id: n.id,
      text: collapseExcerpt(n.text) ?? "Attachment draft",
      updatedAt: n.updatedAt,
    }));
  const entry: ArtifactIndexEntry = {
    artifactId: target.id,
    title: target.title,
    updatedAt: target.updatedAt,
    unreadCount: threads.filter((t) => t.state === "unread").length,
    draftCount: unsent.length,
    openThreadCount: threads.filter((t) => t.state !== "resolved").length,
    archived: target.archived,
    ...(target.scratch ? { scratch: true } : {}),
    ...(target.parentTargetId ? { parentTargetId: target.parentTargetId } : {}),
    liveness,
    ...(activity.activeRunCount > 0
      ? { activeRunCount: activity.activeRunCount }
      : {}),
    ...(activity.statusText ? { statusText: activity.statusText } : {}),
    ...(recentThreads.length > 0 ? { recentThreads } : {}),
    ...(drafts.length > 0 ? { drafts } : {}),
    ...extra,
  };
  return { entry, sidecar };
}

function buildCollectionIndexEntry(
  store: PairStore,
  collection: Collection,
  resolveKindLabel?: (providerId: string) => string | undefined,
): ArtifactIndexEntry {
  const published = collection.pages.filter((p) => p.status === "published");
  const { entry, sidecar } = buildTargetIndexBase(store, collection, {
    format: "html",
    url: collection.baseHref ?? `/s/${encodeURIComponent(collection.id)}`,
    revision: collection.round,
    kindLabel: formatProviderKindLabel(collection.providerId, resolveKindLabel),
    targetKind: "collection",
  });
  entry.round = collection.round;
  entry.pageCount = published.length;
  const pages: ArtifactIndexPageSummary[] = published.map((page) => {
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
    if (page.unseen !== undefined) summary.unseen = page.unseen;
    else if (sidecar.seenPages?.[page.id] !== undefined) {
      summary.unseen =
        (summary.latestRevision ?? 1) > (sidecar.seenPages[page.id] ?? 0);
    }
    return summary;
  });
  if (pages.length > 0) entry.pages = pages;
  return entry;
}

const ARTIFACT_KIND_LABELS: Record<Artifact["kind"], string> = {
  tsx: "TSX",
  url: "URL",
  html: "HTML",
};

function buildArtifactIndexEntry(
  store: PairStore,
  artifact: Artifact,
): ArtifactIndexEntry {
  const { entry, sidecar } = buildTargetIndexBase(store, artifact, {
    format: artifact.kind === "url" ? "proxy" : artifact.kind,
    url: `/a/${encodeURIComponent(artifact.id)}`,
    revision: artifact.currentRevision,
    kindLabel: ARTIFACT_KIND_LABELS[artifact.kind],
    targetKind: "artifact",
  });
  if (sidecar.seenRevision !== undefined) {
    entry.seenRevision = sidecar.seenRevision;
  }
  if (artifact.upstreamUrl) entry.proxyTarget = artifact.upstreamUrl;
  const summary = collapseExcerpt(artifact.revisions.at(-1)?.summary);
  if (summary) entry.revisionSummary = summary;
  return entry;
}

interface CollectionBackingIndex {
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
  for (const col of collections) {
    const prefix = `${col.id}--`;
    prefixes.push(prefix);
    if (!col.archived) activePrefixes.push(prefix);
    for (const page of col.pages) {
      backingIds.add(page.artifactId);
      backingIds.add(`${col.id}--${page.id}`);
      if (!col.archived) {
        activeBackingIds.add(page.artifactId);
        activeBackingIds.add(`${col.id}--${page.id}`);
      }
    }
  }
  return { backingIds, prefixes, activeBackingIds, activePrefixes };
}

export function isCollectionBackingArtifact(
  artifact: Pick<Artifact, "id" | "providerId">,
  index: Pick<CollectionBackingIndex, "backingIds" | "prefixes">,
): boolean {
  return (
    index.backingIds.has(artifact.id) ||
    index.prefixes.some((p) => artifact.id.startsWith(p)) ||
    (artifact.providerId !== "artifact" && artifact.id.includes("--"))
  );
}

export function isInactiveCollectionBackingArtifact(
  artifact: Pick<Artifact, "id" | "providerId">,
  index: CollectionBackingIndex,
): boolean {
  if (
    index.activeBackingIds.has(artifact.id) ||
    index.activePrefixes.some((p) => artifact.id.startsWith(p))
  ) {
    return false;
  }
  return isCollectionBackingArtifact(artifact, index);
}

function buildArtifactIndexEntries(
  store: PairStore,
  resolveKindLabel?: (providerId: string) => string | undefined,
): ArtifactIndexEntry[] {
  const collections = store.listCollections();
  const backingIndex = buildCollectionBackingIndex(collections);
  const entries = collections.map((c) =>
    buildCollectionIndexEntry(store, c, resolveKindLabel),
  );
  for (const art of store.listArtifacts()) {
    if (!isCollectionBackingArtifact(art, backingIndex)) {
      entries.push(buildArtifactIndexEntry(store, art));
    }
  }
  return entries.toSorted((a, b) => b.updatedAt.localeCompare(a.updatedAt));
}

type OverlayEnrichedThread = EnrichedThread & {
  readonly activeStatusText?: string;
  readonly activeRunSteps?: LiveRun["steps"];
  readonly acknowledgedMessageId?: string;
  readonly includeInReview?: boolean;
  readonly totalMessageCount?: number;
  readonly hasOlderMessages?: boolean;
};

interface OverlayThreadEnrichCaches {
  readonly sidecars: Map<string, OverlaySidecar>;
  readonly targets: ThreadTargetCache;
}

function resolveOverlayThreadActiveStatus(
  thread: Thread,
  sidecar: OverlaySidecar,
): string | undefined {
  const last = thread.messages.at(-1);
  return resolveThreadActiveStatus({
    threadId: thread.id,
    artifactId: thread.targetId,
    lastAuthor: last?.author,
    lastMessageAt: last?.createdAt,
    lastDeliveryState: last
      ? sidecar.threadExtras[thread.id]?.messageDeliveries?.[last.id]?.state
      : undefined,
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

function prepareOverlayEnrichedMessage(
  msg: Thread["messages"][number],
  opts: {
    readonly store: PairStore;
    readonly targetId: string;
    readonly sidecar: OverlaySidecar;
    readonly delivery?: DeliveryReceipt;
  },
) {
  const htmlWire = prepareOverlayReplyHtml(opts.store, opts.targetId, msg.html);
  const tsxMarker = toWireTsxMarker(msg.tsx);
  const attachments = [];
  for (const att of msg.attachments ?? []) {
    const dims = resolveAttachmentImageDims(
      opts.store.stateDir,
      att,
      opts.sidecar.assetMeta[att.id],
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
    ...(opts.delivery ? { delivery: opts.delivery } : {}),
  };
}

function stripWireMessageBody(
  msg: Thread["messages"][number],
  delivery?: DeliveryReceipt,
) {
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

function resolveOverlayThreadExtras(
  thread: Thread,
  sidecar: OverlaySidecar,
): Pick<
  OverlayEnrichedThread,
  | "activeStatusText"
  | "activeRunSteps"
  | "acknowledgedMessageId"
  | "includeInReview"
> {
  const activeStatusText = resolveOverlayThreadActiveStatus(thread, sidecar);
  const run =
    sidecar.runs?.[`thread:${thread.id}`] ?? sidecar.runs?.[thread.id];
  const activeRunSteps =
    run?.state === "running" && run.steps.length > 0 ? run.steps : undefined;
  const extra = sidecar.threadExtras[thread.id];
  const ackId = resolveAckMessageId(thread, extra);
  return {
    ...(activeStatusText ? { activeStatusText } : {}),
    ...(activeRunSteps ? { activeRunSteps } : {}),
    ...(ackId ? { acknowledgedMessageId: ackId } : {}),
    includeInReview: resolveThreadIncludeInReview(thread, extra),
  };
}

export function enrichOverlayThread(
  store: PairStore,
  thread: Thread,
  caches?: OverlayThreadEnrichCaches & { readonly tailLimit?: number },
): OverlayEnrichedThread {
  const base = enrichThread(store, thread, caches?.targets);
  const sidecar = readCachedSidecar(store, thread.targetId, caches?.sidecars);
  const extra = sidecar.threadExtras[thread.id];
  const windowed = windowThreadMessages(base.messages, caches?.tailLimit);
  return {
    ...base,
    messages: windowed.messages.map((msg) =>
      prepareOverlayEnrichedMessage(msg, {
        store,
        targetId: thread.targetId,
        sidecar,
        delivery: extra?.messageDeliveries?.[msg.id],
      }),
    ),
    ...(windowed.totalMessageCount === undefined
      ? {}
      : { totalMessageCount: windowed.totalMessageCount }),
    ...(windowed.hasOlderMessages ? { hasOlderMessages: true } : {}),
    ...resolveOverlayThreadExtras(thread, sidecar),
  };
}

function listEnrichedOverlayThreads(store: PairStore): OverlayEnrichedThread[] {
  const caches: OverlayThreadEnrichCaches = {
    sidecars: new Map(),
    targets: createThreadTargetCache(),
  };
  let unreadFullCount = 0;
  return store
    .listAllThreads()
    .toSorted((a, b) => b.updatedAt.localeCompare(a.updatedAt))
    .map((thread, idx) => {
      const sidecar = readCachedSidecar(
        store,
        thread.targetId,
        caches.sidecars,
      );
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

export function listCompactEnrichedThreads(store: PairStore) {
  const cache = createThreadTargetCache();
  const out = [];
  for (const thread of store.listAllThreads()) {
    const enriched = enrichThread(store, thread, cache);
    const windowed = windowThreadMessages(enriched.messages);
    out.push({
      ...enriched,
      messages: windowed.messages.map((m) => stripWireMessageBody(m)),
      ...(windowed.totalMessageCount === undefined
        ? {}
        : { totalMessageCount: windowed.totalMessageCount }),
      ...(windowed.hasOlderMessages ? { hasOlderMessages: true } : {}),
    });
  }
  return out;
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
  const idx = before ? thread.messages.findIndex((m) => m.id === before) : -1;
  const endIdx = idx < 0 ? thread.messages.length : idx;
  const startIdx = Math.max(0, endIdx - limit);
  const slice = thread.messages.slice(startIdx, endIdx);
  const sidecar = readOverlaySidecar(ctx.store, targetId);
  const deliveries = sidecar.threadExtras[threadId]?.messageDeliveries;
  const isOverlay = ctx.url.searchParams.get("format") === "overlay";
  sendJson(ctx.res, 200, {
    messages: slice.map((msg) =>
      isOverlay
        ? protocolMessageToOverlay(msg, sidecar.assetMeta, {
            delivery: deliveries?.[msg.id],
            store: ctx.store,
            targetId,
          })
        : stripWireMessageBody(msg, deliveries?.[msg.id]),
    ),
    totalCount: thread.messages.length,
    hasOlder: startIdx > 0,
    oldestMessageId: slice[0]?.id ?? null,
  });
}

export function handleGlobalOverlayGet(ctx: ServerRouteContext): boolean {
  if (ctx.method !== "GET") return false;
  if (ctx.pathname === "/__pair/api/artifacts") {
    sendJson(ctx.res, 200, {
      artifacts: buildArtifactIndexEntries(
        ctx.store,
        (id) => ctx.plugins.getPlugin(id)?.kindLabel,
      ),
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
