import path from "node:path";
import {
  type Anchor as ProtocolAnchor,
  type Artifact,
  type FeedbackBatch,
  type FeedbackState,
  type LiveRun,
  type OverlayAnchor,
  type OverlaySidecar,
  OverlaySidecarSchema,
  type OverlaySubmission,
  type OverlayThread,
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
import { JsonFileCache, assertSafeId } from "./fs-utils.ts";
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

const COLLECTION_PAGE_ROUTE_RE = /^\/s\/[^/]+(?:\/r\/\d+)?\/p\/([^/?#]+)/;
const ZOMBIE_RUNNING_RUN_MS = 4 * 60 * 60_000;

const sidecarPath = (stateDir: string, targetId: string): string =>
  path.join(
    stateDir,
    "targets",
    assertSafeId(targetId, "targetId"),
    "overlay.json",
  );

function extractCollectionRoutePageId(
  route: string | undefined,
): string | undefined {
  const raw = route ? COLLECTION_PAGE_ROUTE_RE.exec(route)?.[1] : undefined;
  if (!raw) return undefined;
  try {
    return decodeURIComponent(raw);
  } catch {
    return raw;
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

function parseOverlaySidecar(raw: unknown): OverlaySidecar {
  const parsed = OverlaySidecarSchema.safeParse(raw);
  if (!parsed.success) return OverlaySidecarSchema.parse({});
  const sidecar = parsed.data;
  const threadExtras: OverlaySidecar["threadExtras"] = {};
  for (const [id, extra] of Object.entries(sidecar.threadExtras)) {
    threadExtras[id] = extra.anchor
      ? { ...extra, anchor: normalizeOverlayAnchor(extra.anchor) }
      : extra;
  }
  return {
    ...sidecar,
    notes: sidecar.notes.map((n) =>
      Object.assign({}, n, { anchor: normalizeOverlayAnchor(n.anchor) }),
    ),
    threadExtras,
  };
}

const sidecarCache = new JsonFileCache<OverlaySidecar>(
  parseOverlaySidecar,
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

/** Atomic read-modify-write helper for a target's overlay sidecar. Return `null` to skip writing. */
export function updateOverlaySidecar(
  store: Pick<SidecarStore, "stateDir">,
  targetId: string,
  updater: (sidecar: OverlaySidecar) => OverlaySidecar | null,
): OverlaySidecar {
  const current = readOverlaySidecar(store, targetId);
  const next = updater(current);
  if (next === null || next === current) return current;
  return sidecarCache.write(
    sidecarPath(store.stateDir, targetId),
    OverlaySidecarSchema.parse(next),
  );
}

const isPositiveSeq = (v: number | undefined): v is number =>
  typeof v === "number" && Number.isInteger(v) && v > 0;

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

function collectUnnumberedItems(
  sidecar: OverlaySidecar,
  threads: readonly ProtocolThread[],
) {
  const missing: Array<{
    readonly kind: "note" | "thread";
    readonly id: string;
    readonly createdAt: string;
    readonly index: number;
  }> = [];
  sidecar.notes.forEach((n, index) => {
    if (!isPositiveSeq(n.seq)) {
      missing.push({ kind: "note", id: n.id, createdAt: n.createdAt, index });
    }
  });
  threads.forEach((t, index) => {
    if (!isPositiveSeq(sidecar.threadExtras[t.id]?.seq)) {
      missing.push({ kind: "thread", id: t.id, createdAt: t.createdAt, index });
    }
  });
  return missing.toSorted((a, b) => {
    const byTime = a.createdAt.localeCompare(b.createdAt);
    if (byTime !== 0) return byTime;
    if (a.kind === b.kind) return a.index - b.index;
    return a.kind === "note" ? -1 : 1;
  });
}

export function ensureTargetItemSeqs(
  stateDir: string,
  targetId: string,
  threads: readonly ProtocolThread[],
): OverlaySidecar {
  return updateOverlaySidecar({ stateDir }, targetId, (sidecar) => {
    let nextSeq = computeNextFreeSeq(sidecar);
    const missing = collectUnnumberedItems(sidecar, threads);
    if (missing.length === 0 && sidecar.nextSeq >= nextSeq) return null;
    const noteSeqs = new Map<string, number>();
    const threadExtras: OverlaySidecar["threadExtras"] = {
      ...sidecar.threadExtras,
    };
    for (const item of missing) {
      const assigned = nextSeq;
      nextSeq += 1;
      if (item.kind === "note") noteSeqs.set(item.id, assigned);
      else threadExtras[item.id] = { ...threadExtras[item.id], seq: assigned };
    }
    const notes =
      noteSeqs.size > 0
        ? sidecar.notes.map((n) => {
            const assigned = noteSeqs.get(n.id);
            return assigned === undefined
              ? n
              : Object.assign({}, n, { seq: assigned });
          })
        : sidecar.notes;
    return { ...sidecar, nextSeq, notes, threadExtras };
  });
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
  updateOverlaySidecar(store, targetId, (s) => ({
    ...s,
    threadExtras: {
      ...s.threadExtras,
      [thread.id]: { ...s.threadExtras[thread.id], includeInReview: true },
    },
  }));
}

function buildThreadLastSentMap(
  batches: readonly FeedbackBatch[],
  sidecar: OverlaySidecar,
): Map<string, string> {
  const map = new Map<string, string>();
  for (const batch of batches) {
    for (const id of sidecar.submissionExtras[batch.id]?.threadIds ?? []) {
      const prev = map.get(id);
      if (!prev || batch.createdAt > prev) map.set(id, batch.createdAt);
    }
  }
  return map;
}

export function overlayAnchorToProtocol(anchor: OverlayAnchor): ProtocolAnchor {
  return protocolizeOverlayAnchor(anchor, normalizeAnchorRoute);
}

function attachAnchorDefaults(
  normalized: OverlayAnchor,
  derivedRoute: string | undefined,
  pageId: string | undefined,
): OverlayAnchor {
  const nextRoute = normalized.route ?? derivedRoute;
  const nextPageId = normalized.pageId ?? pageId;
  return {
    ...normalized,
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
  const normalized = normalizeOverlayAnchor(
    extra?.anchor ??
      overlayizeProtocolAnchor(
        thread.anchor,
        { route: derivedRoute, pageId },
        normalizeAnchorRoute,
      ),
  );
  return attachAnchorDefaults(normalized, derivedRoute, pageId);
}

function buildThreadExtraMeta(
  extra: ThreadExtra | undefined,
  lastSentAt: string | undefined,
  ackMsgId: string | undefined,
): Partial<OverlayThread> {
  const patch: Partial<OverlayThread> = {};
  if (lastSentAt) patch.lastSentAt = lastSentAt;
  if (extra?.seq) patch.seq = extra.seq;
  if (extra?.resolvedAt) patch.resolvedAt = extra.resolvedAt;
  if (extra?.acknowledgedAt) patch.acknowledgedAt = extra.acknowledgedAt;
  if (ackMsgId) patch.acknowledgedMessageId = ackMsgId;
  return patch;
}

function buildThreadOptionalMeta(
  thread: ProtocolThread,
  extra: ThreadExtra | undefined,
  lastSentAt: string | undefined,
): Partial<OverlayThread> {
  const patch = buildThreadExtraMeta(
    extra,
    lastSentAt,
    resolveAckMessageId(thread, extra),
  );
  if (thread.revision !== undefined) patch.revision = thread.revision;
  if (thread.title) patch.title = thread.title;
  if (thread.options) patch.options = thread.options;
  return patch;
}

function protocolThreadToOverlay(opts: {
  readonly thread: ProtocolThread;
  readonly sidecar: OverlaySidecar;
  readonly isCollection: boolean;
  readonly legacyLastSentAt?: string;
  readonly store: PairStore;
}): OverlayThread {
  const { thread, sidecar, isCollection, legacyLastSentAt, store } = opts;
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
  return {
    id: thread.id,
    anchor: resolveOverlayThreadAnchor(thread, extra, isCollection),
    messages: windowed.messages,
    includeInReview: resolveThreadIncludeInReview(
      thread,
      extra,
      legacyLastSentAt,
    ),
    resolved: thread.state === "resolved",
    unread: thread.state === "unread",
    createdAt: thread.createdAt,
    updatedAt: thread.updatedAt,
    ...(windowed.totalMessageCount === undefined
      ? {}
      : { totalMessageCount: windowed.totalMessageCount }),
    ...(windowed.hasOlderMessages ? { hasOlderMessages: true } : {}),
    ...buildThreadOptionalMeta(
      thread,
      extra,
      extra?.lastSentAt ?? legacyLastSentAt,
    ),
  };
}

export function collectSubmissionThreads(opts: {
  readonly threads: readonly ProtocolThread[];
  readonly sidecar: OverlaySidecar;
  readonly batches: readonly FeedbackBatch[];
  readonly requestedThreadIds?: readonly string[];
}) {
  const lastSent = buildThreadLastSentMap(opts.batches, opts.sidecar);
  const activeThreadIds = opts.threads
    .filter(
      (t) =>
        t.state !== "resolved" &&
        (opts.requestedThreadIds
          ? opts.requestedThreadIds.includes(t.id)
          : resolveThreadIncludeInReview(
              t,
              opts.sidecar.threadExtras[t.id],
              lastSent.get(t.id),
            )),
    )
    .map((t) => t.id);
  const newlyResolvedIds = opts.threads
    .filter(
      (t) =>
        t.state === "resolved" &&
        (opts.requestedThreadIds
          ? opts.requestedThreadIds.includes(t.id)
          : isNewlyResolvedThread(t, opts.sidecar.threadExtras[t.id])),
    )
    .map((t) => t.id);
  const activeSet = new Set(activeThreadIds);
  const resolvedSet = new Set(newlyResolvedIds);
  const batchThreads: Array<{
    id: string;
    messages: ProtocolThread["messages"];
    resolved?: boolean;
  }> = [];
  for (const thread of opts.threads) {
    const reacted = thread.messages.filter((m) => m.reactions?.length);
    if (resolvedSet.has(thread.id)) {
      batchThreads.push({ id: thread.id, messages: reacted, resolved: true });
    } else if (activeSet.has(thread.id) && reacted.length > 0) {
      batchThreads.push({ id: thread.id, messages: reacted });
    }
  }
  return { activeThreadIds, newlyResolvedIds, batchThreads };
}

function buildSubmissionReply(
  store: PairStore,
  batch: FeedbackBatch,
): OverlaySubmission["reply"] {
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

function resolveSubmissionExtra(
  batch: FeedbackBatch,
  extra: OverlaySidecar["submissionExtras"][string] | undefined,
  fallbackInputs: Readonly<Record<string, unknown>>,
): Pick<
  OverlaySubmission,
  "eventId" | "noteIds" | "threadIds" | "inputs" | "delivery"
> {
  if (!extra) {
    return {
      eventId: batch.id,
      noteIds: [],
      threadIds: [],
      inputs: { ...fallbackInputs },
    };
  }
  return {
    eventId: extra.eventId ?? batch.id,
    noteIds: extra.noteIds ?? [],
    threadIds: extra.threadIds ?? [],
    inputs: extra.inputs ?? { ...fallbackInputs },
    ...(extra.delivery ? { delivery: extra.delivery } : {}),
  };
}

function batchToSubmission(opts: {
  readonly store: PairStore;
  readonly batch: FeedbackBatch;
  readonly sidecar: OverlaySidecar;
  readonly fallbackInputs: Readonly<Record<string, unknown>>;
}): OverlaySubmission {
  const { store, batch, sidecar, fallbackInputs } = opts;
  const reply = buildSubmissionReply(store, batch);
  return {
    id: batch.id,
    summary: batch.summary ?? "",
    intent: batch.intent,
    ...resolveSubmissionExtra(
      batch,
      sidecar.submissionExtras[batch.id],
      fallbackInputs,
    ),
    attachments: batch.attachments.map((att) =>
      protocolAttachmentToOverlay(att, sidecar.assetMeta[att.id], {
        includeScene: false,
        stateDir: store.stateDir,
      }),
    ),
    createdAt: batch.createdAt,
    ...(reply ? { reply } : {}),
  };
}

function isAncientRunningRun(run: LiveRun, nowMs: number): boolean {
  if (run.state !== "running") return false;
  const ms = Date.parse(run.updatedAt);
  return Number.isFinite(ms) && nowMs - ms > ZOMBIE_RUNNING_RUN_MS;
}

export function filterZombieRunningRuns(opts: {
  readonly store: PairStore;
  readonly targetId: string;
  readonly runs: Readonly<Record<string, LiveRun>> | undefined;
  readonly nowMs?: number;
}): Record<string, LiveRun> {
  const { store, targetId, runs, nowMs = Date.now() } = opts;
  if (!runs) return {};
  const entries = Object.entries(runs);
  if (
    !entries.some(([, r]) => isAncientRunningRun(r, nowMs)) ||
    store.getTargetLiveness(targetId, { nowMs }) === "live"
  ) {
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
    protocolThreadToOverlay({
      thread,
      sidecar,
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
  const notes = sidecar.notes.map((n) =>
    n.submittedIn && n.attachments.some((a) => a.scene !== undefined)
      ? Object.assign({}, n, {
          attachments: stripAttachmentScenes(n.attachments),
        })
      : n,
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

export function buildArtifactSnapshot(
  store: PairStore,
  targetId: string,
): ArtifactSnapshot {
  const feedback = buildFeedbackState(store, targetId);
  const hasActiveReviewerState =
    feedback.notes.some((n) => !n.submittedIn) ||
    feedback.threads.some((t) => !t.resolved && t.unread);
  const artifact = store.getArtifact(targetId);
  if (artifact) {
    return {
      meta: artifactToMeta(artifact),
      feedback,
      url: `/a/${encodeURIComponent(artifact.id)}`,
      liveness: deriveLiveness({
        archived: artifact.archived,
        scratch: artifact.scratch,
        hasActiveReviewerState,
        lease: artifact.lease,
      }),
    };
  }
  const col = store.getCollection(targetId);
  const now = new Date().toISOString();
  return col
    ? {
        meta: {
          artifactId: col.id,
          title: col.title,
          format: "html",
          hasPrevious: col.round > 1,
          revision: col.round,
          createdAt: col.createdAt,
          updatedAt: col.updatedAt,
        },
        feedback,
        url: col.baseHref ?? `/s/${encodeURIComponent(col.id)}`,
        liveness: deriveLiveness({
          archived: col.archived,
          scratch: col.scratch,
          hasActiveReviewerState,
          lease: col.lease,
        }),
      }
    : {
        meta: {
          artifactId: targetId,
          title: targetId,
          format: "html",
          hasPrevious: false,
          revision: 1,
          createdAt: now,
          updatedAt: now,
        },
        feedback,
        url: `/a/${encodeURIComponent(targetId)}`,
      };
}
