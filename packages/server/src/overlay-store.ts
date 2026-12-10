import path from "node:path";
import type {
  Anchor as ProtocolAnchor,
  Artifact,
  Attachment as ProtocolAttachment,
  Collection,
  FeedbackBatch,
  Thread as ProtocolThread,
  ThreadMessage as ProtocolThreadMessage,
} from "@pair/protocol";
import type {
  Anchor as OverlayAnchor,
  ArtifactIndexEntry,
  ArtifactMeta,
  ArtifactSnapshot,
  Attachment as OverlayAttachment,
  FeedbackState,
  Note as OverlayNote,
  PinOffset,
  ReplyCard,
  ReplyOutcome,
  SnapshotSummary,
  Submission as OverlaySubmission,
  Thread as OverlayThread,
  ThreadMessage as OverlayThreadMessage,
} from "@pair/protocol/overlay-types";
import { z } from "zod";
import { assertSafeId, readJsonIfExists, writeJsonAtomic } from "./fs-utils.ts";
import type { PairStore } from "./storage.ts";

export const PinOffsetSchema = z.object({
  dx: z.number(),
  dy: z.number(),
});

export const RelBoxSchema = z.object({
  x: z.number(),
  y: z.number(),
  w: z.number(),
  h: z.number(),
});

export const OverlayAnchorSchema = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("text"),
    quote: z.string(),
    prefix: z.string(),
    suffix: z.string(),
    occurrence: z.number().int().nonnegative().default(0),
    selector: z.string(),
    line: z.number().int().optional(),
    route: z.string().optional(),
    scrollY: z.number().optional(),
  }),
  z.object({
    kind: z.literal("element"),
    selector: z.string(),
    label: z.string(),
    pinOffset: PinOffsetSchema.optional(),
    route: z.string().optional(),
    scrollY: z.number().optional(),
  }),
  z.object({
    kind: z.literal("region"),
    hostSelector: z.string(),
    label: z.string().optional(),
    relBox: RelBoxSchema,
    pinOffset: PinOffsetSchema.optional(),
    route: z.string().optional(),
    scrollY: z.number().optional(),
  }),
  z.object({
    kind: z.literal("page"),
    route: z.string().optional(),
  }),
]);

export const OverlayAttachmentSchema = z.object({
  id: z.string().min(1),
  kind: z.enum(["image", "drawing", "file"]),
  mimeType: z.string().min(1),
  fileName: z.string().min(1),
  filePath: z.string().min(1),
  bytes: z.number().int().nonnegative().optional(),
  width: z.number().nonnegative().default(0),
  height: z.number().nonnegative().default(0),
  scene: z.unknown().optional(),
});

const OverlayNoteSchema = z.object({
  id: z.string().min(1),
  seq: z.number().int().positive().optional(),
  anchor: OverlayAnchorSchema,
  text: z.string(),
  draft: z.boolean(),
  attachments: z.array(OverlayAttachmentSchema),
  createdAt: z.string(),
  updatedAt: z.string(),
  submittedIn: z.string().optional(),
});

export const InputDescriptorSchema = z.object({
  label: z.string().default(""),
  options: z.record(z.string()).optional(),
  emptyText: z.string().optional(),
});

const ThreadExtraSchema = z.object({
  seq: z.number().int().positive().optional(),
  includeInReview: z.boolean().optional(),
  anchor: OverlayAnchorSchema.optional(),
  acknowledgedAt: z.string().optional(),
  acknowledgedMessageId: z.string().optional(),
  agreedAt: z.string().optional(),
  agreedMessageId: z.string().optional(),
});
export type ThreadExtra = z.infer<typeof ThreadExtraSchema>;

const SubmissionExtraSchema = z.object({
  eventId: z.string(),
  noteIds: z.array(z.string()),
  threadIds: z.array(z.string()),
  inputs: z.record(z.unknown()),
});
export type SubmissionExtra = z.infer<typeof SubmissionExtraSchema>;

const AssetMetaSchema = z.object({
  kind: z.enum(["image", "drawing", "file"]),
  fileName: z.string(),
  width: z.number().nonnegative(),
  height: z.number().nonnegative(),
  scene: z.unknown().optional(),
});
export type AssetMeta = z.infer<typeof AssetMetaSchema>;

const OverlaySidecarSchema = z.object({
  lastEventId: z.number().int().nonnegative().default(0),
  nextSeq: z.number().int().positive().default(1),
  notes: z.array(OverlayNoteSchema).default([]),
  inputs: z.record(z.unknown()).default({}),
  inputMeta: z.record(InputDescriptorSchema).default({}),
  threadExtras: z.record(ThreadExtraSchema).default({}),
  submissionExtras: z.record(SubmissionExtraSchema).default({}),
  assetMeta: z.record(AssetMetaSchema).default({}),
});
export type OverlaySidecar = z.infer<typeof OverlaySidecarSchema>;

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
  const raw = readJsonIfExists(sidecarPath(store, targetId));
  if (raw === null) return OverlaySidecarSchema.parse({});
  const parsed = OverlaySidecarSchema.safeParse(raw);
  return parsed.success ? parsed.data : OverlaySidecarSchema.parse({});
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
  if (anchor.kind === "text") {
    return {
      type: "text",
      quote: anchor.quote,
      prefix: anchor.prefix,
      suffix: anchor.suffix,
      selector: anchor.selector,
      ...(anchor.route ? { route: anchor.route } : {}),
    };
  }
  if (anchor.kind === "element") {
    return {
      type: "element",
      selector: anchor.selector,
      ...(anchor.route ? { route: anchor.route } : {}),
    };
  }
  if (anchor.kind === "region") {
    return {
      type: "region",
      selector: anchor.hostSelector,
      rect: {
        x: anchor.relBox.x,
        y: anchor.relBox.y,
        width: anchor.relBox.w,
        height: anchor.relBox.h,
      },
      ...(anchor.route ? { route: anchor.route } : {}),
    };
  }
  return {
    type: "page",
    ...(anchor.route ? { route: anchor.route } : {}),
  };
}

function protocolTextAnchorToOverlay(anchor: ProtocolAnchor): OverlayAnchor {
  return {
    kind: "text",
    quote: anchor.quote ?? "",
    prefix: anchor.prefix ?? "",
    suffix: anchor.suffix ?? "",
    occurrence: 0,
    selector: anchor.selector ?? "",
    ...(anchor.route ? { route: anchor.route } : {}),
  };
}

function protocolRegionAnchorToOverlay(anchor: ProtocolAnchor): OverlayAnchor {
  const rect = anchor.rect ?? { x: 0, y: 0, width: 0, height: 0 };
  return {
    kind: "region",
    hostSelector: anchor.selector ?? "",
    relBox: { x: rect.x, y: rect.y, w: rect.width, h: rect.height },
    ...(anchor.route ? { route: anchor.route } : {}),
  };
}

export function protocolAnchorToOverlay(anchor: ProtocolAnchor): OverlayAnchor {
  if (anchor.type === "text") return protocolTextAnchorToOverlay(anchor);
  if (anchor.type === "region") return protocolRegionAnchorToOverlay(anchor);
  if (anchor.type === "element") {
    return {
      kind: "element",
      selector: anchor.selector ?? "",
      label: anchor.selector ?? "Element",
      ...(anchor.route ? { route: anchor.route } : {}),
    };
  }
  return {
    kind: "page",
    ...(anchor.route ? { route: anchor.route } : {}),
  };
}

export function applyPinOffsetToAnchor(
  anchor: OverlayAnchor,
  pinOffset: PinOffset,
): OverlayAnchor {
  if (anchor.kind === "element" || anchor.kind === "region") {
    return { ...anchor, pinOffset };
  }
  return anchor;
}

export function protocolAttachmentToOverlay(
  att: ProtocolAttachment,
  meta?: AssetMeta,
): OverlayAttachment {
  const base: OverlayAttachment = {
    id: att.id,
    kind: meta ? meta.kind : att.kind,
    mimeType: att.mimeType,
    fileName: meta ? meta.fileName : att.name,
    filePath: att.path,
    bytes: att.bytes,
    width: meta ? meta.width : 0,
    height: meta ? meta.height : 0,
  };
  if (meta && meta.scene !== undefined) {
    return { ...base, scene: meta.scene };
  }
  return base;
}

export function protocolMessageToOverlay(
  msg: ProtocolThreadMessage,
  assetMeta: Readonly<Record<string, AssetMeta>>,
): OverlayThreadMessage {
  return {
    id: msg.id,
    author: msg.author,
    markdown: msg.text ?? "",
    ...(msg.html ? { html: msg.html } : {}),
    ...(msg.tsx ? { tsx: msg.tsx } : {}),
    attachments: (msg.attachments ?? []).map((att) =>
      protocolAttachmentToOverlay(att, assetMeta[att.id]),
    ),
    createdAt: msg.createdAt,
  };
}

function findLastReviewerMessageId(
  messages: readonly ProtocolThreadMessage[],
): string | undefined {
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    const msg = messages[i];
    if (msg?.author === "reviewer") return msg.id;
  }
  return undefined;
}

function findAgreedMessageId(
  messages: readonly ProtocolThreadMessage[],
  extra?: ThreadExtra,
): string | undefined {
  if (extra?.agreedMessageId) return extra.agreedMessageId;
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    const msg = messages[i];
    if (msg?.agreed) return msg.id;
  }
  return undefined;
}

function resolveAckMessageId(
  thread: ProtocolThread,
  extra?: ThreadExtra,
): string | undefined {
  if (extra?.acknowledgedMessageId) return extra.acknowledgedMessageId;
  if (thread.state === "replying") {
    return findLastReviewerMessageId(thread.messages);
  }
  return undefined;
}

function attachThreadOptionalFields(
  result: OverlayThread,
  extra: ThreadExtra | undefined,
  ids: { ackMsgId?: string; agreedMessageId?: string },
): OverlayThread {
  if (extra?.seq) result.seq = extra.seq;
  if (ids.ackMsgId) result.acknowledgedMessageId = ids.ackMsgId;
  if (extra?.acknowledgedAt) result.acknowledgedAt = extra.acknowledgedAt;
  if (ids.agreedMessageId) result.agreedMessageId = ids.agreedMessageId;
  if (extra?.agreedAt) result.agreedAt = extra.agreedAt;
  return result;
}

export function protocolThreadToOverlay(
  thread: ProtocolThread,
  sidecar: OverlaySidecar,
): OverlayThread {
  const extra = sidecar.threadExtras[thread.id];
  const anchor = extra?.anchor ?? protocolAnchorToOverlay(thread.anchor);
  const result: OverlayThread = {
    id: thread.id,
    anchor,
    messages: thread.messages.map((m) =>
      protocolMessageToOverlay(m, sidecar.assetMeta),
    ),
    includeInReview: extra?.includeInReview ?? true,
    resolved: thread.state === "resolved",
    unread: thread.state === "unread",
    createdAt: thread.createdAt,
    updatedAt: thread.updatedAt,
  };
  return attachThreadOptionalFields(result, extra, {
    ackMsgId: resolveAckMessageId(thread, extra),
    agreedMessageId: findAgreedMessageId(thread.messages, extra),
  });
}

function mapReplyOutcome(
  outcome: "updated" | "answered" | "acknowledged",
): ReplyOutcome {
  if (outcome === "updated") return "updated";
  return "replied";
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
    outcome: mapReplyOutcome(batch.outcome),
    summary: replyMeta?.summary ?? replyMeta?.text ?? batch.outcome,
    createdAt: batch.repliedAt ?? batch.createdAt,
  };
}

function batchToSubmission(
  store: PairStore,
  batch: FeedbackBatch,
  sidecar: OverlaySidecar,
): OverlaySubmission {
  const extra = sidecar.submissionExtras[batch.id];
  const reply = buildReplyCard(store, batch);
  const submission: OverlaySubmission = {
    id: batch.id,
    eventId: extra ? extra.eventId : batch.id,
    summary: batch.summary ?? "",
    intent: batch.intent,
    noteIds: extra ? extra.noteIds : [],
    threadIds: extra ? extra.threadIds : [],
    inputs: extra ? extra.inputs : {},
    attachments: batch.attachments.map((att) =>
      protocolAttachmentToOverlay(att, sidecar.assetMeta[att.id]),
    ),
    createdAt: batch.createdAt,
  };
  if (reply) submission.reply = reply;
  return submission;
}

export function buildFeedbackState(
  store: PairStore,
  targetId: string,
): FeedbackState {
  const sidecar = readOverlaySidecar(store, targetId);
  const notes: OverlayNote[] = sidecar.notes;
  const threads = store
    .listThreads(targetId)
    .map((thread) => protocolThreadToOverlay(thread, sidecar));
  const submissions = store
    .listFeedback(targetId)
    .map((batch) => batchToSubmission(store, batch, sidecar));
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
  };
}

function artifactToMeta(artifact: Artifact): ArtifactMeta {
  const format = artifact.kind === "url" ? "proxy" : artifact.kind;
  const prevRev =
    artifact.revisions.length > 1
      ? artifact.revisions[artifact.revisions.length - 2]
      : undefined;
  const prevFormat =
    prevRev && prevRev.kind !== "url" ? prevRev.kind : undefined;
  return {
    artifactId: artifact.id,
    title: artifact.title,
    format,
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
      url: `/s/${encodeURIComponent(collection.id)}`,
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

export function buildArtifactIndexEntries(
  store: PairStore,
): ArtifactIndexEntry[] {
  return store.listArtifacts().map((artifact) => {
    const sidecar = readOverlaySidecar(store, artifact.id);
    const threads = store.listThreads(artifact.id);
    const unreadCount = threads.filter((t) => t.state === "unread").length;
    const draftCount = sidecar.notes.filter((n) => !n.submittedIn).length;
    return {
      artifactId: artifact.id,
      title: artifact.title,
      format: artifact.kind === "url" ? "proxy" : artifact.kind,
      url: `/a/${encodeURIComponent(artifact.id)}`,
      updatedAt: artifact.updatedAt,
      revision: artifact.currentRevision,
      unreadCount,
      draftCount,
    };
  });
}

export function buildSnapshotSummaries(
  store: PairStore,
  artifactId: string,
): SnapshotSummary[] {
  const artifact = store.getArtifact(artifactId);
  if (!artifact) return [];
  return artifact.revisions.map((rev) => ({
    revision: rev.number,
    format: rev.kind === "tsx" ? "tsx" : "html",
    updatedAt: rev.createdAt,
    title: store.readRevisionTitle(artifact, rev.number),
  }));
}
