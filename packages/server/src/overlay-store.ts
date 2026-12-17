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
  LiveRunStep,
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
import type { SseBroker } from "./sse.ts";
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

export function protocolThreadToOverlay(
  thread: ProtocolThread,
  sidecar: OverlaySidecar,
  isCollection = false,
): OverlayThread {
  const extra = sidecar.threadExtras[thread.id];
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
  const threads = store
    .listThreads(targetId)
    .map((thread) => protocolThreadToOverlay(thread, sidecar, isCollection));
  let lastSubmittedInputs: Record<string, unknown> = {};
  const submissions = store.listFeedback(targetId).map((batch) => {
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

const MAX_LIVE_RUN_STEPS = 20;

function lastStepText(run?: LiveRun): string | undefined {
  if (!run || run.steps.length === 0) return undefined;
  return run.steps[run.steps.length - 1]?.text;
}

function transitionRunningSteps(
  steps: readonly LiveRunStep[],
  nextStatus: LiveRunState,
): LiveRunStep[] {
  const out: LiveRunStep[] = [];
  for (const step of steps) {
    if (step.status === "running") {
      out.push({ text: step.text, at: step.at, status: nextStatus });
    } else {
      out.push(step);
    }
  }
  return out;
}

function appendLiveRunStep(options: {
  readonly baseSteps: readonly LiveRunStep[];
  readonly text: string;
  readonly state: LiveRunState;
  readonly now: string;
}): LiveRunStep[] {
  const { baseSteps, text, state, now } = options;
  if (!text) {
    return transitionRunningSteps(baseSteps, state).slice(-MAX_LIVE_RUN_STEPS);
  }
  const prev = baseSteps[baseSteps.length - 1];
  if (prev && prev.text === text) {
    const updatedLast: LiveRunStep = {
      text: prev.text,
      at: now,
      status: state,
    };
    return [...baseSteps.slice(0, -1), updatedLast].slice(-MAX_LIVE_RUN_STEPS);
  }
  const completed = transitionRunningSteps(baseSteps, "done");
  return [...completed, { text, at: now, status: state }].slice(
    -MAX_LIVE_RUN_STEPS,
  );
}

function resolveRunLabel(
  runId: string,
  requested?: string,
  existing?: LiveRun,
): string {
  const trimmed = requested?.trim();
  if (trimmed) return trimmed;
  if (existing?.label) return existing.label;
  return runId === "main" ? "Agent" : runId;
}

function buildUpdatedLiveRun(options: {
  readonly existing?: LiveRun;
  readonly runId: string;
  readonly input: z.output<typeof TargetStatusUpdateInputSchema>;
  readonly now: string;
}): LiveRun {
  const { existing, runId, input, now } = options;
  const nextState: LiveRunState = input.state ?? "running";
  const text = typeof input.text === "string" ? input.text.trim() : "";
  const preserveRun =
    existing !== undefined &&
    (existing.state === "running" || nextState !== "running");
  return {
    runId,
    label: resolveRunLabel(runId, input.label, existing),
    state: nextState,
    startedAt: preserveRun ? existing.startedAt : now,
    updatedAt: now,
    steps: appendLiveRunStep({
      baseSteps: preserveRun ? existing.steps : [],
      text,
      state: nextState,
      now,
    }),
  };
}

function findEarliestStartedAt(
  runs: readonly LiveRun[],
  fallback: string,
): string {
  let earliest = runs[0]?.startedAt ?? fallback;
  for (const run of runs) {
    if (run.startedAt < earliest) earliest = run.startedAt;
  }
  return earliest;
}

function findLatestActiveRun(
  activeRuns: readonly LiveRun[],
): LiveRun | undefined {
  let latest = activeRuns[0];
  for (const run of activeRuns) {
    if (latest && run.updatedAt >= latest.updatedAt) latest = run;
  }
  return latest;
}

function pickActiveStatusText(
  activeRuns: readonly LiveRun[],
  updatedRun?: LiveRun,
): string {
  if (updatedRun?.state === "running") {
    const own = lastStepText(updatedRun);
    if (own) return own;
  }
  const latest = findLatestActiveRun(activeRuns);
  return lastStepText(latest) || latest?.label || "Working";
}

function computeTerminalStatus(options: {
  readonly statusTargetId: string;
  readonly allRuns: readonly LiveRun[];
  readonly updatedRun?: LiveRun;
  readonly transitionedState?: LiveRunState;
  readonly trimmedText: string;
  readonly now: string;
}): StatusLine | undefined {
  const {
    statusTargetId,
    allRuns,
    updatedRun,
    transitionedState,
    trimmedText,
    now,
  } = options;
  const fallbackText = trimmedText || lastStepText(updatedRun);
  if (
    transitionedState === "done" &&
    allRuns.length > 0 &&
    allRuns.every((r) => r.state === "done")
  ) {
    return {
      targetId: statusTargetId,
      text: fallbackText || "Done",
      updatedAt: now,
      startedAt: findEarliestStartedAt(allRuns, now),
      state: "done",
    };
  }
  if (transitionedState === "error") {
    return {
      targetId: statusTargetId,
      text: fallbackText || "Error",
      updatedAt: now,
      startedAt: updatedRun?.startedAt ?? now,
      state: "error",
    };
  }
  return undefined;
}

function computeTopLevelStatus(options: {
  readonly statusTargetId: string;
  readonly runs: Readonly<Record<string, LiveRun>>;
  readonly updatedRun?: LiveRun;
  readonly transitionedState?: LiveRunState;
  readonly trimmedText: string;
  readonly now: string;
}): StatusLine | undefined {
  const { statusTargetId, runs, updatedRun, now } = options;
  const allRuns = Object.values(runs);
  const activeRuns = allRuns.filter((r) => r.state === "running");
  if (activeRuns.length > 0) {
    return {
      targetId: statusTargetId,
      text: pickActiveStatusText(activeRuns, updatedRun),
      updatedAt: now,
      startedAt: findEarliestStartedAt(activeRuns, now),
      state: "running",
    };
  }
  return computeTerminalStatus({
    statusTargetId,
    allRuns,
    updatedRun,
    transitionedState: options.transitionedState,
    trimmedText: options.trimmedText,
    now,
  });
}

function persistAndBroadcastStatus(options: {
  readonly deps: { readonly store: PairStore; readonly sse: SseBroker };
  readonly targetId: string;
  readonly sidecar: OverlaySidecar;
  readonly status?: StatusLine;
  readonly runs: Record<string, LiveRun>;
}): TargetStatusUpdateResult {
  const { deps, targetId, sidecar, status, runs } = options;
  const { status: _prevStatus, runs: _prevRuns, ...rest } = sidecar;
  writeOverlaySidecar(deps.store, targetId, {
    ...rest,
    lastEventId: sidecar.lastEventId + 1,
    ...(status ? { status } : {}),
    ...(Object.keys(runs).length > 0 ? { runs } : {}),
  });
  deps.sse.broadcast("progress:updated", {
    targetId,
    ...(status ? { status } : {}),
    runs,
  });
  return status ? { status, runs } : { runs };
}

function isStatusClearInput(
  input: z.output<typeof TargetStatusUpdateInputSchema>,
  trimmedText: string,
): boolean {
  if (input.state !== undefined) return false;
  if (input.text === null) return true;
  return typeof input.text === "string" && trimmedText.length === 0;
}

function clearTargetStatus(options: {
  readonly deps: { readonly store: PairStore; readonly sse: SseBroker };
  readonly targetId: string;
  readonly sidecar: OverlaySidecar;
  readonly input: z.output<typeof TargetStatusUpdateInputSchema>;
  readonly now: string;
}): TargetStatusUpdateResult {
  const { deps, targetId, sidecar, input, now } = options;
  if (!input.runId) {
    return persistAndBroadcastStatus({ deps, targetId, sidecar, runs: {} });
  }
  const nextRuns: Record<string, LiveRun> = { ...sidecar.runs };
  delete nextRuns[input.runId];
  const status = computeTopLevelStatus({
    statusTargetId: input.threadId ?? targetId,
    runs: nextRuns,
    trimmedText: "",
    now,
  });
  return persistAndBroadcastStatus({
    deps,
    targetId,
    sidecar,
    status,
    runs: nextRuns,
  });
}

export function updateTargetStatus(
  deps: { readonly store: PairStore; readonly sse: SseBroker },
  targetId: string,
  rawInput: TargetStatusUpdateInput,
): TargetStatusUpdateResult {
  const input = TargetStatusUpdateInputSchema.parse(rawInput);
  const sidecar = readOverlaySidecar(deps.store, targetId);
  const now = new Date().toISOString();
  const trimmedText = typeof input.text === "string" ? input.text.trim() : "";

  if (isStatusClearInput(input, trimmedText)) {
    return clearTargetStatus({ deps, targetId, sidecar, input, now });
  }

  const runId = input.runId ?? "main";
  const currentRuns = sidecar.runs ?? {};
  const nextRun = buildUpdatedLiveRun({
    existing: currentRuns[runId],
    runId,
    input,
    now,
  });
  const nextRuns: Record<string, LiveRun> = {
    ...currentRuns,
    [runId]: nextRun,
  };
  const status = computeTopLevelStatus({
    statusTargetId: input.threadId ?? targetId,
    runs: nextRuns,
    updatedRun: nextRun,
    transitionedState: nextRun.state,
    trimmedText,
    now,
  });
  return persistAndBroadcastStatus({
    deps,
    targetId,
    sidecar,
    status,
    runs: nextRuns,
  });
}
