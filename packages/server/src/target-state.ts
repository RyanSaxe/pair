import path from "node:path";
import {
  type Anchor as ProtocolAnchor,
  type Artifact,
  type Collection,
  type FeedbackBatch,
  type FeedbackState,
  type LiveRun,
  type OverlayAnchor,
  type OverlaySidecar,
  OverlaySidecarSchema,
  type OverlaySubmission,
  type OverlayThread,
  type ReplyCard,
  type Thread as ProtocolThread,
  type ThreadExtra,
  deriveLiveness,
  isNewlyResolvedThread,
  overlayAnchorToProtocol as protocolizeOverlayAnchor,
  protocolAnchorToOverlay as overlayizeProtocolAnchor,
  resolveAckMessageId,
  resolveThreadIncludeInReview,
} from "@ryansaxe/pair-protocol";
import type {
  ArtifactMeta,
  ArtifactSnapshot,
} from "@ryansaxe/pair-protocol/overlay-types";
import { JsonFileCache, assertSafeId, writeJsonAtomic } from "./fs-utils.ts";
import {
  protocolAttachmentToOverlay,
  protocolMessageToOverlay,
  stripAttachmentScenes,
  toWireHtmlMarker,
  toWireTsxMarker,
  windowThreadMessages,
} from "./overlay-wire.ts";
import type { PairStore } from "./storage.ts";
import { normalizeAnchorRoute } from "./thread-meta.ts";

export {
  protocolAttachmentToOverlay,
  protocolMessageToOverlay,
  stripAttachmentScenes,
  toWireHtmlMarker,
  toWireTsxMarker,
};

interface SidecarStore {
  readonly stateDir: string;
  listThreads(targetId: string): ProtocolThread[];
}

function sidecarPath(stateDir: string, targetId: string): string {
  return path.join(
    stateDir,
    "targets",
    assertSafeId(targetId, "targetId"),
    "overlay.json",
  );
}

const COLLECTION_PAGE_ROUTE_RE = /^\/s\/[^/]+(?:\/r\/\d+)?\/p\/([^/?#]+)/;

export function extractCollectionRoutePageId(
  route: string | undefined,
): string | undefined {
  if (!route) return undefined;
  const match = COLLECTION_PAGE_ROUTE_RE.exec(route);
  if (!match?.[1]) return undefined;
  try {
    return decodeURIComponent(match[1]);
  } catch {
    return match[1];
  }
}

export function normalizeOverlayAnchor(anchor: OverlayAnchor): OverlayAnchor {
  const normalizedRoute = normalizeAnchorRoute(anchor.route);
  const derivedPageId = anchor.pageId
    ? undefined
    : extractCollectionRoutePageId(normalizedRoute);
  if (normalizedRoute === anchor.route && !derivedPageId) return anchor;
  if (normalizedRoute === undefined) {
    const { route: _dropped, ...rest } = anchor;
    return rest;
  }
  return {
    ...anchor,
    route: normalizedRoute,
    ...(derivedPageId ? { pageId: derivedPageId } : {}),
  };
}

function normalizeSidecarAnchors(sidecar: OverlaySidecar): OverlaySidecar {
  const threadExtras: OverlaySidecar["threadExtras"] = {};
  for (const [id, extra] of Object.entries(sidecar.threadExtras)) {
    threadExtras[id] = extra.anchor
      ? { ...extra, anchor: normalizeOverlayAnchor(extra.anchor) }
      : extra;
  }
  return {
    ...sidecar,
    notes: sidecar.notes.map((n) => ({
      ...n,
      anchor: normalizeOverlayAnchor(n.anchor),
    })),
    threadExtras,
  };
}

function parseOverlaySidecar(raw: unknown): OverlaySidecar {
  const parsed = OverlaySidecarSchema.safeParse(raw);
  if (!parsed.success) return OverlaySidecarSchema.parse({});
  return normalizeSidecarAnchors(parsed.data);
}

const sidecarCache = new JsonFileCache<OverlaySidecar>(
  (raw) => parseOverlaySidecar(raw),
  512,
);

export function readOverlaySidecar(
  store: Pick<SidecarStore, "stateDir">,
  targetId: string,
): OverlaySidecar {
  return (
    sidecarCache.read(sidecarPath(store.stateDir, targetId)) ??
    OverlaySidecarSchema.parse({})
  );
}

export function writeOverlaySidecar(
  store: Pick<SidecarStore, "stateDir">,
  targetId: string,
  sidecar: OverlaySidecar,
): OverlaySidecar {
  const validated = OverlaySidecarSchema.parse(sidecar);
  const filePath = sidecarPath(store.stateDir, targetId);
  writeJsonAtomic(filePath, validated);
  sidecarCache.invalidate(filePath);
  return validated;
}

function isPositiveSeq(value: number | undefined): value is number {
  return typeof value === "number" && Number.isInteger(value) && value > 0;
}

function computeNextFreeSeq(sidecar: OverlaySidecar): number {
  let maxSeq = sidecar.nextSeq - 1;
  for (const note of sidecar.notes) {
    if (isPositiveSeq(note.seq) && note.seq > maxSeq) maxSeq = note.seq;
  }
  for (const extra of Object.values(sidecar.threadExtras)) {
    if (isPositiveSeq(extra.seq) && extra.seq > maxSeq) maxSeq = extra.seq;
  }
  return Math.max(1, maxSeq + 1);
}

interface UnnumberedSeqItem {
  readonly kind: "note" | "thread";
  readonly id: string;
  readonly createdAt: string;
  readonly index: number;
}

function compareUnnumberedItems(
  a: UnnumberedSeqItem,
  b: UnnumberedSeqItem,
): number {
  const byTime = a.createdAt.localeCompare(b.createdAt);
  if (byTime !== 0) return byTime;
  if (a.kind === b.kind) return a.index - b.index;
  return a.kind === "note" ? -1 : 1;
}

function collectUnnumberedItems(
  sidecar: OverlaySidecar,
  threads: readonly ProtocolThread[],
): UnnumberedSeqItem[] {
  const missing: UnnumberedSeqItem[] = [];
  sidecar.notes.forEach((note, index) => {
    if (!isPositiveSeq(note.seq)) {
      missing.push({
        kind: "note",
        id: note.id,
        createdAt: note.createdAt,
        index,
      });
    }
  });
  threads.forEach((thread, index) => {
    if (!isPositiveSeq(sidecar.threadExtras[thread.id]?.seq)) {
      missing.push({
        kind: "thread",
        id: thread.id,
        createdAt: thread.createdAt,
        index,
      });
    }
  });
  missing.sort(compareUnnumberedItems);
  return missing;
}

/**
 * Ensures every note and thread on a target has a persistent monotonic `seq`
 * in `overlay.json` and that `nextSeq` stays strictly above all assigned values.
 * Performs no disk write when all items already have valid `seq` numbers.
 */
export function ensureTargetItemSeqs(
  stateDir: string,
  targetId: string,
  threads: readonly ProtocolThread[],
): OverlaySidecar {
  const filePath = sidecarPath(stateDir, targetId);
  const sidecar = readOverlaySidecar({ stateDir }, targetId);
  let nextSeq = computeNextFreeSeq(sidecar);
  const missing = collectUnnumberedItems(sidecar, threads);
  if (missing.length === 0 && sidecar.nextSeq >= nextSeq) {
    return sidecar;
  }
  const noteSeqs = new Map<string, number>();
  const threadExtras: OverlaySidecar["threadExtras"] = {
    ...sidecar.threadExtras,
  };
  for (const item of missing) {
    const assigned = nextSeq;
    nextSeq += 1;
    if (item.kind === "note") {
      noteSeqs.set(item.id, assigned);
    } else {
      threadExtras[item.id] = { ...threadExtras[item.id], seq: assigned };
    }
  }
  const notes =
    noteSeqs.size > 0
      ? sidecar.notes.map((note) => {
          const assigned = noteSeqs.get(note.id);
          return assigned === undefined ? note : { ...note, seq: assigned };
        })
      : sidecar.notes;
  const updated = OverlaySidecarSchema.parse({
    ...sidecar,
    nextSeq,
    notes,
    threadExtras,
  });
  writeJsonAtomic(filePath, updated);
  sidecarCache.invalidate(filePath);
  return updated;
}

export function ensureOverlayItemSeqs(
  store: SidecarStore,
  targetId: string,
  threads?: readonly ProtocolThread[],
): OverlaySidecar {
  return ensureTargetItemSeqs(
    store.stateDir,
    targetId,
    threads ?? store.listThreads(targetId),
  );
}

export function markThreadActiveForReview(
  store: Pick<SidecarStore, "stateDir">,
  targetId: string,
  thread: ProtocolThread,
): void {
  if (thread.state === "resolved") return;
  const sidecar = readOverlaySidecar(store, targetId);
  writeOverlaySidecar(store, targetId, {
    ...sidecar,
    threadExtras: {
      ...sidecar.threadExtras,
      [thread.id]: {
        ...sidecar.threadExtras[thread.id],
        includeInReview: true,
      },
    },
  });
}

function buildThreadLastSentMap(
  batches: readonly FeedbackBatch[],
  sidecar: OverlaySidecar,
): Map<string, string> {
  const map = new Map<string, string>();
  for (const batch of batches) {
    for (const threadId of sidecar.submissionExtras[batch.id]?.threadIds ??
      []) {
      const prev = map.get(threadId);
      if (!prev || batch.createdAt > prev) map.set(threadId, batch.createdAt);
    }
  }
  return map;
}

export function overlayAnchorToProtocol(anchor: OverlayAnchor): ProtocolAnchor {
  return protocolizeOverlayAnchor(anchor, normalizeAnchorRoute);
}

export function protocolAnchorToOverlay(
  anchor: ProtocolAnchor,
  fallback?: { route?: string; pageId?: string },
): OverlayAnchor {
  return overlayizeProtocolAnchor(anchor, fallback, normalizeAnchorRoute);
}

function attachAnchorRouteAndPage(
  anchor: OverlayAnchor,
  derivedRoute: string | undefined,
  pageId: string | undefined,
): OverlayAnchor {
  const nextRoute = anchor.route ?? derivedRoute;
  const nextPageId = anchor.pageId ?? pageId;
  return {
    ...anchor,
    ...(nextRoute ? { route: nextRoute } : {}),
    ...(nextPageId ? { pageId: nextPageId } : {}),
  };
}

function resolveOverlayThreadAnchor(
  thread: ProtocolThread,
  extra: ThreadExtra | undefined,
  isCollection: boolean,
): OverlayAnchor {
  const pageId = thread.anchor.pageId ?? thread.pageId;
  const derivedRoute =
    !thread.anchor.route && pageId && isCollection
      ? `/s/${encodeURIComponent(thread.targetId)}/p/${encodeURIComponent(pageId)}`
      : undefined;
  const raw =
    extra?.anchor ??
    protocolAnchorToOverlay(thread.anchor, { route: derivedRoute, pageId });
  return attachAnchorRouteAndPage(
    normalizeOverlayAnchor(raw),
    derivedRoute,
    pageId,
  );
}

function applyThreadIdentityFields(
  result: OverlayThread,
  thread: ProtocolThread,
  extra: ThreadExtra | undefined,
): void {
  if (extra?.seq) result.seq = extra.seq;
  if (thread.revision !== undefined) result.revision = thread.revision;
  if (thread.title) result.title = thread.title;
  if (thread.options) result.options = thread.options;
}

function applyThreadTimestamps(
  result: OverlayThread,
  extra: ThreadExtra | undefined,
  lastSentAt: string | undefined,
): void {
  if (lastSentAt) result.lastSentAt = lastSentAt;
  if (extra?.resolvedAt) result.resolvedAt = extra.resolvedAt;
  if (extra?.acknowledgedAt) result.acknowledgedAt = extra.acknowledgedAt;
}

function applyThreadMarkerIds(
  result: OverlayThread,
  thread: ProtocolThread,
  extra: ThreadExtra | undefined,
): OverlayThread {
  const ackMsgId = resolveAckMessageId(thread, extra);
  if (ackMsgId) result.acknowledgedMessageId = ackMsgId;
  return result;
}

export function protocolThreadToOverlay(
  thread: ProtocolThread,
  sidecar: OverlaySidecar,
  options:
    | boolean
    | {
        readonly isCollection?: boolean;
        readonly legacyLastSentAt?: string;
        readonly store?: PairStore;
      } = false,
): OverlayThread {
  const isCollection =
    typeof options === "boolean" ? options : (options.isCollection ?? false);
  const legacyLastSentAt =
    typeof options === "boolean" ? undefined : options.legacyLastSentAt;
  const store = typeof options === "boolean" ? undefined : options.store;
  const extra = sidecar.threadExtras[thread.id];
  const windowed = windowThreadMessages(
    thread.messages.map((m) =>
      protocolMessageToOverlay(m, sidecar.assetMeta, {
        delivery: extra?.messageDeliveries?.[m.id],
        store,
        targetId: thread.targetId,
      }),
    ),
  );
  const base: OverlayThread = {
    id: thread.id,
    anchor: resolveOverlayThreadAnchor(thread, extra, isCollection),
    messages: windowed.messages,
    ...(windowed.totalMessageCount === undefined
      ? {}
      : { totalMessageCount: windowed.totalMessageCount }),
    ...(windowed.hasOlderMessages ? { hasOlderMessages: true } : {}),
    includeInReview: resolveThreadIncludeInReview(
      thread,
      extra,
      legacyLastSentAt,
    ),
    resolved: thread.state === "resolved",
    unread: thread.state === "unread",
    createdAt: thread.createdAt,
    updatedAt: thread.updatedAt,
  };
  applyThreadIdentityFields(base, thread, extra);
  applyThreadTimestamps(base, extra, extra?.lastSentAt ?? legacyLastSentAt);
  return applyThreadMarkerIds(base, thread, extra);
}

export function collectSubmissionThreads(options: {
  readonly threads: readonly ProtocolThread[];
  readonly sidecar: OverlaySidecar;
  readonly batches: readonly FeedbackBatch[];
  readonly requestedThreadIds?: readonly string[];
}): {
  readonly activeThreadIds: string[];
  readonly newlyResolvedIds: string[];
  readonly batchThreads: Array<{
    id: string;
    messages: ProtocolThread["messages"];
    resolved?: boolean;
  }>;
} {
  const lastSent = buildThreadLastSentMap(options.batches, options.sidecar);
  const activeThreadIds = options.threads
    .filter((t) =>
      options.requestedThreadIds
        ? t.state !== "resolved" && options.requestedThreadIds.includes(t.id)
        : resolveThreadIncludeInReview(
            t,
            options.sidecar.threadExtras[t.id],
            lastSent.get(t.id),
          ),
    )
    .map((t) => t.id);
  const newlyResolvedIds = options.threads
    .filter((t) => isNewlyResolvedThread(t, options.sidecar.threadExtras[t.id]))
    .map((t) => t.id);
  const activeSet = new Set(activeThreadIds);
  const resolvedSet = new Set(newlyResolvedIds);
  const batchThreads: Array<{
    id: string;
    messages: ProtocolThread["messages"];
    resolved?: boolean;
  }> = [];
  for (const thread of options.threads) {
    const reacted = thread.messages.filter((m) => m.reactions?.length);
    if (resolvedSet.has(thread.id)) {
      batchThreads.push({ id: thread.id, messages: reacted, resolved: true });
    } else if (activeSet.has(thread.id) && reacted.length > 0) {
      batchThreads.push({ id: thread.id, messages: reacted });
    }
  }
  return { activeThreadIds, newlyResolvedIds, batchThreads };
}

function buildReplyCard(
  store: PairStore,
  batch: FeedbackBatch,
): ReplyCard | undefined {
  if (!batch.outcome) return undefined;
  const replyMeta = store.getFeedbackReplyMeta(batch.targetId, batch.id);
  return {
    id: `reply-${batch.id}`,
    submissionId: batch.id,
    outcome: batch.outcome === "updated" ? "updated" : "replied",
    summary: replyMeta?.summary ?? replyMeta?.text ?? batch.outcome,
    createdAt: batch.repliedAt ?? batch.createdAt,
  };
}

function batchToSubmission(options: {
  readonly store: PairStore;
  readonly batch: FeedbackBatch;
  readonly sidecar: OverlaySidecar;
  readonly fallbackInputs: Readonly<Record<string, unknown>>;
}): OverlaySubmission {
  const { store, batch, sidecar, fallbackInputs } = options;
  const extra = sidecar.submissionExtras[batch.id];
  const reply = buildReplyCard(store, batch);
  return {
    id: batch.id,
    eventId: extra ? extra.eventId : batch.id,
    summary: batch.summary ?? "",
    intent: batch.intent,
    noteIds: extra ? extra.noteIds : [],
    threadIds: extra ? extra.threadIds : [],
    inputs: extra ? extra.inputs : { ...fallbackInputs },
    attachments: batch.attachments.map((att) =>
      protocolAttachmentToOverlay(att, sidecar.assetMeta[att.id], {
        includeScene: false,
        stateDir: store.stateDir,
      }),
    ),
    ...(extra?.delivery ? { delivery: extra.delivery } : {}),
    createdAt: batch.createdAt,
    ...(reply ? { reply } : {}),
  };
}

const ZOMBIE_RUNNING_RUN_MS = 4 * 60 * 60_000;

function isAncientRunningRun(run: LiveRun, nowMs: number): boolean {
  if (run.state !== "running") return false;
  const updatedMs = Date.parse(run.updatedAt);
  return (
    Number.isFinite(updatedMs) && nowMs - updatedMs > ZOMBIE_RUNNING_RUN_MS
  );
}

export function filterZombieRunningRuns(options: {
  readonly store: PairStore;
  readonly targetId: string;
  readonly runs: Readonly<Record<string, LiveRun>> | undefined;
  readonly nowMs?: number;
}): Record<string, LiveRun> {
  const { store, targetId, runs, nowMs = Date.now() } = options;
  if (!runs) return {};
  const entries = Object.entries(runs);
  if (!entries.some(([, run]) => isAncientRunningRun(run, nowMs))) {
    return { ...runs };
  }
  if (store.getTargetLiveness(targetId, { nowMs }) === "live") {
    return { ...runs };
  }
  const kept: Record<string, LiveRun> = {};
  for (const [id, run] of entries) {
    if (!isAncientRunningRun(run, nowMs)) kept[id] = run;
  }
  return kept;
}

export function buildFeedbackState(
  store: PairStore,
  targetId: string,
): FeedbackState {
  const rawThreads = store.listThreads(targetId);
  const sidecar = ensureOverlayItemSeqs(store, targetId, rawThreads);
  const isCollection = store.getCollection(targetId) !== null;
  const batches = store.listFeedback(targetId);
  const lastSent = buildThreadLastSentMap(batches, sidecar);
  const threads = rawThreads.map((thread) =>
    protocolThreadToOverlay(thread, sidecar, {
      isCollection,
      legacyLastSentAt: lastSent.get(thread.id),
      store,
    }),
  );
  let lastInputs: Record<string, unknown> = {};
  const submissions = batches.map((batch) => {
    const sub = batchToSubmission({
      store,
      batch,
      sidecar,
      fallbackInputs: lastInputs,
    });
    const extra = sidecar.submissionExtras[batch.id];
    if (extra) lastInputs = extra.inputs;
    return sub;
  });
  const liveRuns = filterZombieRunningRuns({
    store,
    targetId,
    runs: sidecar.runs,
  });
  const hasRunning = Object.values(liveRuns).some((r) => r.state === "running");
  const status =
    sidecar.status?.state === "running" && !hasRunning
      ? undefined
      : sidecar.status;
  const notes = sidecar.notes.map((note) =>
    note.submittedIn && note.attachments.some((att) => att.scene !== undefined)
      ? { ...note, attachments: stripAttachmentScenes(note.attachments) }
      : note,
  );
  return {
    artifactId: targetId,
    lastEventId: sidecar.lastEventId,
    nextSeq: sidecar.nextSeq,
    notes,
    threads,
    submissions,
    inputs: sidecar.inputs,
    ...(Object.keys(sidecar.inputMeta).length > 0
      ? { inputMeta: sidecar.inputMeta }
      : {}),
    ...(status ? { status } : {}),
    ...(Object.keys(liveRuns).length > 0 ? { runs: liveRuns } : {}),
  };
}

function artifactToMeta(artifact: Artifact): ArtifactMeta {
  const prevRev =
    artifact.revisions.length > 1
      ? artifact.revisions[artifact.revisions.length - 2]
      : undefined;
  const prevFormat =
    prevRev && prevRev.kind !== "url" ? prevRev.kind : undefined;
  return {
    artifactId: artifact.id,
    title: artifact.title,
    format: artifact.kind === "url" ? "proxy" : artifact.kind,
    ...(prevFormat ? { previousFormat: prevFormat } : {}),
    ...(artifact.upstreamUrl ? { proxyTarget: artifact.upstreamUrl } : {}),
    hasPrevious: artifact.revisions.length > 1,
    revision: artifact.currentRevision,
    createdAt: artifact.createdAt,
    updatedAt: artifact.updatedAt,
  };
}

function collectionOrFallbackMeta(
  targetId: string,
  collection: Collection | null,
): { meta: ArtifactMeta; url: string } {
  if (collection) {
    return {
      meta: {
        artifactId: collection.id,
        title: collection.title,
        format: "html",
        hasPrevious: collection.round > 1,
        revision: collection.round,
        createdAt: collection.createdAt,
        updatedAt: collection.updatedAt,
      },
      url: collection.baseHref ?? `/s/${encodeURIComponent(collection.id)}`,
    };
  }
  const now = new Date().toISOString();
  return {
    meta: {
      artifactId: targetId,
      title: targetId,
      format: "html",
      hasPrevious: false,
      revision: 1,
      createdAt: now,
      updatedAt: now,
    },
    url: `/a/${encodeURIComponent(targetId)}`,
  };
}

export function buildArtifactSnapshot(
  store: PairStore,
  targetId: string,
): ArtifactSnapshot {
  const feedback = buildFeedbackState(store, targetId);
  const artifact = store.getArtifact(targetId);
  if (artifact) {
    return {
      meta: artifactToMeta(artifact),
      feedback,
      url: `/a/${encodeURIComponent(artifact.id)}`,
      liveness: deriveLiveness({
        archived: artifact.archived,
        scratch: artifact.scratch,
        hasActiveReviewerState:
          feedback.notes.some((n) => !n.submittedIn) ||
          feedback.threads.some((t) => !t.resolved && t.unread),
        lease: artifact.lease,
      }),
    };
  }
  const collection = store.getCollection(targetId);
  const resolved = collectionOrFallbackMeta(targetId, collection);
  return {
    meta: resolved.meta,
    feedback,
    url: resolved.url,
    ...(collection
      ? {
          liveness: deriveLiveness({
            archived: collection.archived,
            scratch: collection.scratch,
            hasActiveReviewerState:
              feedback.notes.some((n) => !n.submittedIn) ||
              feedback.threads.some((t) => !t.resolved && t.unread),
            lease: collection.lease,
          }),
        }
      : {}),
  };
}
