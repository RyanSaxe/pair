import path from "node:path";
import type {
  Anchor as ProtocolAnchor,
  Artifact,
  Attachment as ProtocolAttachment,
  Collection,
  FeedbackBatch,
  Thread as ProtocolThread,
  ThreadMessage as ProtocolThreadMessage,
} from "@ryansaxe/pair-protocol";
import type {
  Anchor as OverlayAnchor,
  ArtifactIndexEntry,
  ArtifactMeta,
  ArtifactSnapshot,
  Attachment as OverlayAttachment,
  DeliveryReceipt,
  FeedbackState,
  LiveRun,
  Note as OverlayNote,
  PinOffset,
  ReplyCard,
  ReplyOutcome,
  SnapshotSummary,
  StatusLine,
  Submission as OverlaySubmission,
  Thread as OverlayThread,
  ThreadMessage as OverlayThreadMessage,
} from "@ryansaxe/pair-protocol/overlay-types";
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
    pageId: z.string().optional(),
    scrollY: z.number().optional(),
  }),
  z.object({
    kind: z.literal("element"),
    selector: z.string(),
    label: z.string(),
    pinOffset: PinOffsetSchema.optional(),
    route: z.string().optional(),
    pageId: z.string().optional(),
    scrollY: z.number().optional(),
  }),
  z.object({
    kind: z.literal("region"),
    hostSelector: z.string(),
    label: z.string().optional(),
    relBox: RelBoxSchema,
    pinOffset: PinOffsetSchema.optional(),
    route: z.string().optional(),
    pageId: z.string().optional(),
    scrollY: z.number().optional(),
  }),
  z.object({
    kind: z.literal("page"),
    route: z.string().optional(),
    pageId: z.string().optional(),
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
  kind: z.enum(["decision", "checklist", "text", "question"]).optional(),
  pageId: z.string().optional(),
});

const DeliveryReceiptSchema = z.object({
  state: z.enum(["waking", "delivered", "wake_unavailable", "wake_failed"]),
  harness: z.string().optional(),
  reason: z.string().optional(),
  fallbackPrompt: z.string().optional(),
  updatedAt: z.string(),
});

const ThreadExtraSchema = z.object({
  seq: z.number().int().positive().optional(),
  includeInReview: z.boolean().optional(),
  lastSentAt: z.string().optional(),
  resolvedAt: z.string().optional(),
  anchor: OverlayAnchorSchema.optional(),
  acknowledgedAt: z.string().optional(),
  acknowledgedMessageId: z.string().optional(),
  agreedAt: z.string().optional(),
  agreedMessageId: z.string().optional(),
  messageDeliveries: z.record(DeliveryReceiptSchema).optional(),
});
export type ThreadExtra = z.infer<typeof ThreadExtraSchema>;

const SubmissionExtraSchema = z.object({
  eventId: z.string(),
  noteIds: z.array(z.string()),
  threadIds: z.array(z.string()),
  inputs: z.record(z.unknown()),
  delivery: DeliveryReceiptSchema.optional(),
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

export const LiveRunStateSchema = z.enum(["running", "done", "error"]);
export type LiveRunState = z.infer<typeof LiveRunStateSchema>;

export const LiveRunStepSchema = z.object({
  text: z.string(),
  at: z.string(),
  status: LiveRunStateSchema.optional(),
});

export const LiveRunSchema = z.object({
  runId: z.string().min(1),
  label: z.string(),
  state: LiveRunStateSchema,
  startedAt: z.string(),
  updatedAt: z.string(),
  steps: z.array(LiveRunStepSchema),
});

export const StatusLineSchema = z.object({
  targetId: z.string().min(1),
  text: z.string(),
  updatedAt: z.string(),
  startedAt: z.string().optional(),
  state: LiveRunStateSchema.optional(),
});

export const TargetStatusUpdateInputSchema = z
  .object({
    text: z.string().nullable().optional(),
    runId: z.string().min(1).optional(),
    label: z.string().min(1).optional(),
    state: LiveRunStateSchema.optional(),
    threadId: z.string().min(1).optional(),
    pruneCompleted: z.boolean().optional(),
  })
  .refine((data) => data.text !== undefined || data.state !== undefined, {
    message: "Provide text or state.",
  });
export type TargetStatusUpdateInput = z.input<
  typeof TargetStatusUpdateInputSchema
>;

export interface TargetStatusUpdateResult {
  readonly status?: StatusLine;
  readonly runs: Record<string, LiveRun>;
}

const OverlaySidecarSchema = z.object({
  lastEventId: z.number().int().nonnegative().default(0),
  nextSeq: z.number().int().positive().default(1),
  notes: z.array(OverlayNoteSchema).default([]),
  inputs: z.record(z.unknown()).default({}),
  inputMeta: z.record(InputDescriptorSchema).default({}),
  threadExtras: z.record(ThreadExtraSchema).default({}),
  submissionExtras: z.record(SubmissionExtraSchema).default({}),
  assetMeta: z.record(AssetMetaSchema).default({}),
  status: StatusLineSchema.optional(),
  runs: z.record(LiveRunSchema).optional(),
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
  const shared = {
    ...(anchor.route ? { route: anchor.route } : {}),
    ...(anchor.pageId ? { pageId: anchor.pageId } : {}),
  };
  if (anchor.kind === "text") {
    return {
      type: "text",
      quote: anchor.quote,
      prefix: anchor.prefix,
      suffix: anchor.suffix,
      selector: anchor.selector,
      ...shared,
    };
  }
  if (anchor.kind === "element") {
    return {
      type: "element",
      selector: anchor.selector,
      ...shared,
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
      ...shared,
    };
  }
  return {
    type: "page",
    ...shared,
  };
}

function protocolAnchorExtras(
  anchor: ProtocolAnchor,
  fallback?: { route?: string; pageId?: string },
): { route?: string; pageId?: string } {
  const route = anchor.route ?? fallback?.route;
  const pageId = anchor.pageId ?? fallback?.pageId;
  return {
    ...(route ? { route } : {}),
    ...(pageId ? { pageId } : {}),
  };
}

function protocolTextOrRegionToOverlay(
  anchor: ProtocolAnchor,
  shared: { route?: string; pageId?: string },
): OverlayAnchor | null {
  if (anchor.type === "text") {
    return {
      kind: "text",
      quote: anchor.quote ?? "",
      prefix: anchor.prefix ?? "",
      suffix: anchor.suffix ?? "",
      occurrence: 0,
      selector: anchor.selector ?? "",
      ...shared,
    };
  }
  if (anchor.type === "region") {
    const rect = anchor.rect ?? { x: 0, y: 0, width: 0, height: 0 };
    return {
      kind: "region",
      hostSelector: anchor.selector ?? "",
      relBox: { x: rect.x, y: rect.y, w: rect.width, h: rect.height },
      ...shared,
    };
  }
  return null;
}

export function protocolAnchorToOverlay(
  anchor: ProtocolAnchor,
  fallback?: { route?: string; pageId?: string },
): OverlayAnchor {
  const shared = protocolAnchorExtras(anchor, fallback);
  const textOrRegion = protocolTextOrRegionToOverlay(anchor, shared);
  if (textOrRegion) return textOrRegion;
  if (anchor.type === "element") {
    return {
      kind: "element",
      selector: anchor.selector ?? "",
      label: anchor.selector ?? "Element",
      ...shared,
    };
  }
  return { kind: "page", ...shared };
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

function attachThreadTimestamps(
  result: OverlayThread,
  extra: ThreadExtra | undefined,
  lastSentAt?: string,
): void {
  if (extra?.seq) result.seq = extra.seq;
  if (lastSentAt) result.lastSentAt = lastSentAt;
  if (extra?.resolvedAt) result.resolvedAt = extra.resolvedAt;
}

function attachThreadOptionalFields(
  result: OverlayThread,
  extra: ThreadExtra | undefined,
  ids: {
    ackMsgId?: string;
    agreedMessageId?: string;
    lastSentAt?: string;
  },
): OverlayThread {
  attachThreadTimestamps(result, extra, ids.lastSentAt);
  if (ids.ackMsgId) result.acknowledgedMessageId = ids.ackMsgId;
  if (extra?.acknowledgedAt) result.acknowledgedAt = extra.acknowledgedAt;
  if (ids.agreedMessageId) result.agreedMessageId = ids.agreedMessageId;
  if (extra?.agreedAt) result.agreedAt = extra.agreedAt;
  return result;
}

function enrichOverlayAnchorWithPageRoute(
  anchor: OverlayAnchor,
  derivedRoute: string | undefined,
  pageId: string | undefined,
): OverlayAnchor {
  if ((anchor.route || !derivedRoute) && (anchor.pageId || !pageId)) {
    return anchor;
  }
  return {
    ...anchor,
    ...(!anchor.route && derivedRoute ? { route: derivedRoute } : {}),
    ...(!anchor.pageId && pageId ? { pageId } : {}),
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
  const baseAnchor =
    extra?.anchor ??
    protocolAnchorToOverlay(thread.anchor, { route: derivedRoute, pageId });
  return enrichOverlayAnchorWithPageRoute(baseAnchor, derivedRoute, pageId);
}

function buildLegacyThreadLastSentMap(
  batches: readonly FeedbackBatch[],
  sidecar: OverlaySidecar,
): Map<string, string> {
  const map = new Map<string, string>();
  for (const batch of batches) {
    const extra = sidecar.submissionExtras[batch.id];
    if (!extra) continue;
    for (const threadId of extra.threadIds) {
      const prev = map.get(threadId);
      if (!prev || batch.createdAt > prev) {
        map.set(threadId, batch.createdAt);
      }
    }
  }
  return map;
}

function isLegacyAlreadySent(
  thread: ProtocolThread,
  extra: ThreadExtra | undefined,
  legacyLastSentAt: string | undefined,
): boolean {
  return (
    extra?.lastSentAt === undefined &&
    legacyLastSentAt !== undefined &&
    thread.updatedAt <= legacyLastSentAt
  );
}

function resolveThreadIncludeInReview(
  thread: ProtocolThread,
  extra: ThreadExtra | undefined,
  legacyLastSentAt: string | undefined,
): boolean {
  if (thread.state === "resolved") return false;
  if (isLegacyAlreadySent(thread, extra, legacyLastSentAt)) return false;
  if (extra?.includeInReview !== undefined) return extra.includeInReview;
  const sentAt = extra?.lastSentAt ?? legacyLastSentAt;
  return sentAt === undefined || thread.updatedAt > sentAt;
}

export function isNewlyResolvedThread(
  thread: ProtocolThread,
  extra: ThreadExtra | undefined,
): boolean {
  if (thread.state !== "resolved" || !extra?.resolvedAt) return false;
  return !extra.lastSentAt || extra.resolvedAt > extra.lastSentAt;
}

export function buildSubmissionThreadExtras(
  prevExtras: Readonly<Record<string, ThreadExtra>>,
  sentIds: readonly string[],
  sentAt: string,
): Record<string, ThreadExtra> {
  const next: Record<string, ThreadExtra> = { ...prevExtras };
  for (const id of sentIds) {
    next[id] = {
      ...prevExtras[id],
      includeInReview: false,
      lastSentAt: sentAt,
    };
  }
  return next;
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
  const activeThreadIds = options.requestedThreadIds
    ? options.threads
        .filter(
          (t) =>
            t.state !== "resolved" &&
            options.requestedThreadIds?.includes(t.id),
        )
        .map((t) => t.id)
    : options.threads
        .filter((t) =>
          resolveThreadIncludeInReview(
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
      batchThreads.push({
        id: thread.id,
        messages: reacted,
        resolved: true,
      });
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

export function buildAgreedExtraPatch(
  agreedMessageId: string | null | undefined,
): Record<string, string | undefined> {
  if (agreedMessageId === undefined) return {};
  return {
    agreedMessageId: agreedMessageId ?? undefined,
    agreedAt: agreedMessageId ? new Date().toISOString() : undefined,
  };
}

export function buildThreadReviewPatch(options: {
  readonly prev: ThreadExtra;
  readonly resolved?: boolean;
  readonly agreedMessageId?: string | null;
  readonly toggleReaction?: boolean;
  readonly includeInReview?: boolean;
  readonly nowIso: string;
  readonly isResolvedNow: boolean;
}): Partial<ThreadExtra> {
  const { resolved, agreedMessageId, toggleReaction, includeInReview, nowIso } =
    options;
  if (resolved === true || typeof agreedMessageId === "string") {
    return { includeInReview: false, resolvedAt: nowIso };
  }
  if (resolved === false || agreedMessageId === null) {
    return { includeInReview: true, resolvedAt: undefined };
  }
  if (includeInReview !== undefined) {
    return { includeInReview };
  }
  if (toggleReaction && !options.isResolvedNow) {
    return { includeInReview: true };
  }
  return {};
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
  const lastSentAt = extra?.lastSentAt ?? legacyLastSentAt;
  const anchor = resolveOverlayThreadAnchor(thread, extra, isCollection);
  const result: OverlayThread = {
    id: thread.id,
    anchor,
    ...(thread.title ? { title: thread.title } : {}),
    ...(thread.options ? { options: thread.options } : {}),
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
  return attachThreadOptionalFields(result, extra, {
    ackMsgId: resolveAckMessageId(thread, extra),
    agreedMessageId: findAgreedMessageId(thread.messages, extra),
    lastSentAt,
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

function batchToSubmission(options: {
  readonly store: PairStore;
  readonly batch: FeedbackBatch;
  readonly sidecar: OverlaySidecar;
  readonly fallbackInputs: Readonly<Record<string, unknown>>;
}): OverlaySubmission {
  const { store, batch, sidecar, fallbackInputs } = options;
  const extra = sidecar.submissionExtras[batch.id];
  const reply = buildReplyCard(store, batch);
  const submission: OverlaySubmission = {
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
  const isCollection = store.getCollection(targetId) !== null;
  const batches = store.listFeedback(targetId);
  const legacyLastSent = buildLegacyThreadLastSentMap(batches, sidecar);
  const threads = store.listThreads(targetId).map((thread) =>
    protocolThreadToOverlay(thread, sidecar, {
      isCollection,
      legacyLastSentAt: legacyLastSent.get(thread.id),
    }),
  );
  let lastSubmittedInputs: Record<string, unknown> = {};
  const submissions = batches.map((batch) => {
    const extra = sidecar.submissionExtras[batch.id];
    const sub = batchToSubmission({
      store,
      batch,
      sidecar,
      fallbackInputs: lastSubmittedInputs,
    });
    if (extra) {
      lastSubmittedInputs = extra.inputs;
    }
    return sub;
  });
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
    ...(sidecar.status ? { status: sidecar.status } : {}),
    ...(sidecar.runs && Object.keys(sidecar.runs).length > 0
      ? { runs: sidecar.runs }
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

function formatProviderKindLabel(providerId: string): string {
  const trimmed = providerId.trim();
  if (!trimmed || trimmed.toLowerCase() === "collection") return "Collection";
  return trimmed.charAt(0).toUpperCase() + trimmed.slice(1);
}

function formatArtifactKindLabel(kind: "html" | "tsx" | "url"): string {
  if (kind === "tsx") return "TSX";
  if (kind === "url") return "URL";
  return "HTML";
}

export function buildArtifactIndexEntries(
  store: PairStore,
): ArtifactIndexEntry[] {
  const collections = store.listCollections();
  const backingPageIds = new Set<string>();
  const collectionPrefixes: string[] = [];
  const entries: ArtifactIndexEntry[] = [];

  for (const collection of collections) {
    collectionPrefixes.push(`${collection.id}--`);
    for (const page of collection.pages) {
      backingPageIds.add(page.artifactId);
      backingPageIds.add(`${collection.id}--${page.id}`);
    }
    const sidecar = readOverlaySidecar(store, collection.id);
    const threads = store.listThreads(collection.id);
    const unreadCount = threads.filter((t) => t.state === "unread").length;
    const draftCount = sidecar.notes.filter((n) => !n.submittedIn).length;
    entries.push({
      artifactId: collection.id,
      title: collection.title,
      format: "html",
      url: collection.baseHref ?? `/s/${encodeURIComponent(collection.id)}`,
      updatedAt: collection.updatedAt,
      revision: collection.round,
      unreadCount,
      draftCount,
      archived: collection.archived,
      kindLabel: formatProviderKindLabel(collection.providerId),
      targetKind: "collection",
    });
  }

  for (const artifact of store.listArtifacts()) {
    if (
      backingPageIds.has(artifact.id) ||
      collectionPrefixes.some((prefix) => artifact.id.startsWith(prefix))
    ) {
      continue;
    }
    const sidecar = readOverlaySidecar(store, artifact.id);
    const threads = store.listThreads(artifact.id);
    const unreadCount = threads.filter((t) => t.state === "unread").length;
    const draftCount = sidecar.notes.filter((n) => !n.submittedIn).length;
    entries.push({
      artifactId: artifact.id,
      title: artifact.title,
      format: artifact.kind === "url" ? "proxy" : artifact.kind,
      url: `/a/${encodeURIComponent(artifact.id)}`,
      updatedAt: artifact.updatedAt,
      revision: artifact.currentRevision,
      unreadCount,
      draftCount,
      archived: artifact.archived,
      kindLabel: formatArtifactKindLabel(artifact.kind),
      targetKind: "artifact",
    });
  }

  return entries.toSorted((a, b) => b.updatedAt.localeCompare(a.updatedAt));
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
