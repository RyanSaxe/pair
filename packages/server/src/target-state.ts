import path from "node:path";
import {
  type Anchor as ProtocolAnchor,
  type Artifact,
  type AssetMeta,
  type Attachment as ProtocolAttachment,
  type Collection,
  type DeliveryReceipt,
  type FeedbackBatch,
  type FeedbackState,
  type OverlayAnchor,
  type OverlayAttachment,
  type OverlaySidecar,
  OverlaySidecarSchema,
  type OverlaySubmission,
  type OverlayThread,
  type OverlayThreadMessage,
  type ReplyCard,
  type Thread as ProtocolThread,
  type ThreadExtra,
  type ThreadMessage as ProtocolThreadMessage,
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
import { assertSafeId, readJsonIfExists, writeJsonAtomic } from "./fs-utils.ts";
import type { PairStore } from "./storage.ts";
import {
  buildLegacyThreadLastSentMap,
  ensureTargetItemSeqs,
  migrateOverlaySidecar,
  normalizeOverlayAnchor,
} from "./storage-migrate.ts";
import { normalizeAnchorRoute } from "./thread-meta.ts";

export { normalizeOverlayAnchor } from "./storage-migrate.ts";

function sidecarPath(store: PairStore, targetId: string): string {
  return path.join(
    store.stateDir,
    "targets",
    assertSafeId(targetId, "targetId"),
    "overlay.json",
  );
}

export function readOverlaySidecar(
  store: PairStore,
  targetId: string,
): OverlaySidecar {
  return migrateOverlaySidecar(readJsonIfExists(sidecarPath(store, targetId)));
}

export function ensureOverlayItemSeqs(
  store: PairStore,
  targetId: string,
  threads?: readonly ProtocolThread[],
): OverlaySidecar {
  return ensureTargetItemSeqs(
    store.stateDir,
    targetId,
    threads ?? store.listThreads(targetId),
  );
}

export function writeOverlaySidecar(
  store: PairStore,
  targetId: string,
  sidecar: OverlaySidecar,
): OverlaySidecar {
  const validated = OverlaySidecarSchema.parse(sidecar);
  writeJsonAtomic(sidecarPath(store, targetId), validated);
  return validated;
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

export function protocolAttachmentToOverlay(
  att: ProtocolAttachment,
  meta?: AssetMeta,
): OverlayAttachment {
  return {
    id: att.id,
    kind: meta ? meta.kind : att.kind,
    mimeType: att.mimeType,
    fileName: meta ? meta.fileName : att.name,
    filePath: att.path,
    bytes: att.bytes,
    width: meta ? meta.width : 0,
    height: meta ? meta.height : 0,
    ...(meta && meta.scene !== undefined ? { scene: meta.scene } : {}),
  };
}

export function protocolMessageToOverlay(
  msg: ProtocolThreadMessage,
  assetMeta: Readonly<Record<string, AssetMeta>>,
  delivery?: DeliveryReceipt,
): OverlayThreadMessage {
  return {
    id: msg.id,
    author: msg.author,
    markdown: msg.text ?? "",
    reactions: msg.reactions,
    ...(msg.html ? { html: msg.html } : {}),
    ...(msg.tsx ? { tsx: msg.tsx } : {}),
    ...(msg.selectedOptionId ? { selectedOptionId: msg.selectedOptionId } : {}),
    ...(delivery ? { delivery } : {}),
    attachments: (msg.attachments ?? []).map((att) =>
      protocolAttachmentToOverlay(att, assetMeta[att.id]),
    ),
    createdAt: msg.createdAt,
  };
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
  if (extra?.agreedAt) result.agreedAt = extra.agreedAt;
}

function applyThreadMarkerIds(
  result: OverlayThread,
  thread: ProtocolThread,
  extra: ThreadExtra | undefined,
): OverlayThread {
  const ackMsgId = resolveAckMessageId(thread, extra);
  const agreedId =
    extra?.agreedMessageId ?? thread.messages.findLast((m) => m.agreed)?.id;
  if (ackMsgId) result.acknowledgedMessageId = ackMsgId;
  if (agreedId) result.agreedMessageId = agreedId;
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
      } = false,
): OverlayThread {
  const isCollection =
    typeof options === "boolean" ? options : (options.isCollection ?? false);
  const legacyLastSentAt =
    typeof options === "boolean" ? undefined : options.legacyLastSentAt;
  const extra = sidecar.threadExtras[thread.id];
  const base: OverlayThread = {
    id: thread.id,
    anchor: resolveOverlayThreadAnchor(thread, extra, isCollection),
    messages: thread.messages.map((m) =>
      protocolMessageToOverlay(
        m,
        sidecar.assetMeta,
        extra?.messageDeliveries?.[m.id],
      ),
    ),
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
  const legacyLastSent = buildLegacyThreadLastSentMap(
    options.batches,
    options.sidecar,
  );
  const activeThreadIds = options.threads
    .filter((t) =>
      options.requestedThreadIds
        ? t.state !== "resolved" && options.requestedThreadIds.includes(t.id)
        : resolveThreadIncludeInReview(
            t,
            options.sidecar.threadExtras[t.id],
            legacyLastSent.get(t.id),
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

export function markThreadActiveForReview(
  store: PairStore,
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
      protocolAttachmentToOverlay(att, sidecar.assetMeta[att.id]),
    ),
    ...(extra?.delivery ? { delivery: extra.delivery } : {}),
    createdAt: batch.createdAt,
    ...(reply ? { reply } : {}),
  };
}

export function buildFeedbackState(
  store: PairStore,
  targetId: string,
): FeedbackState {
  const rawThreads = store.listThreads(targetId);
  const sidecar = ensureOverlayItemSeqs(store, targetId, rawThreads);
  const isCollection = store.getCollection(targetId) !== null;
  const batches = store.listFeedback(targetId);
  const legacyLastSent = buildLegacyThreadLastSentMap(batches, sidecar);
  const threads = rawThreads.map((thread) =>
    protocolThreadToOverlay(thread, sidecar, {
      isCollection,
      legacyLastSentAt: legacyLastSent.get(thread.id),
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
  return {
    artifactId: targetId,
    lastEventId: sidecar.lastEventId,
    nextSeq: sidecar.nextSeq,
    notes: sidecar.notes,
    threads,
    submissions,
    inputs: sidecar.inputs,
    ...(Object.keys(sidecar.inputMeta).length > 0
      ? { inputMeta: sidecar.inputMeta }
      : {}),
    ...(sidecar.status ? { status: sidecar.status } : {}),
    ...(sidecar.runs && Object.keys(sidecar.runs).length > 0
      ? { runs: sidecar.runs }
      : {}),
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
    };
  }
  const resolved = collectionOrFallbackMeta(
    targetId,
    store.getCollection(targetId),
  );
  return { meta: resolved.meta, feedback, url: resolved.url };
}
