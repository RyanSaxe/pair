import { randomUUID } from "node:crypto";
import { createReadStream, statSync, writeFileSync } from "node:fs";
import path from "node:path";
import {
  ReactionSchema,
  type Attachment as ProtocolAttachment,
} from "@ryansaxe/pair-protocol";
import type {
  Attachment as OverlayAttachment,
  Note as OverlayNote,
} from "@ryansaxe/pair-protocol/overlay-types";
import { z } from "zod";
import { assertSafeId, ensureDir, isEnoent } from "./fs-utils.ts";
import { readJsonBody, sendError, sendJson } from "./http-utils.ts";
import { recordWakeMilestoneIfLive } from "./live-status.ts";
import { handleArchiveTarget } from "./overlay-archive.ts";
import { buildArtifactIndexEntries } from "./overlay-index.ts";
import { buildSubmissionFeedbackItems } from "./overlay-inputs.ts";
import { sendOverlaySse } from "./overlay-sse.ts";
import {
  InputDescriptorSchema,
  OverlayAnchorSchema,
  OverlayAttachmentSchema,
  PinOffsetSchema,
  applyPinOffsetToAnchor,
  buildAgreedExtraPatch,
  buildArtifactSnapshot,
  buildFeedbackState,
  buildSnapshotSummaries,
  buildSubmissionThreadExtras,
  buildThreadReviewPatch,
  collectSubmissionThreads,
  markThreadActiveForReview,
  overlayAnchorToProtocol,
  protocolAttachmentToOverlay,
  readOverlaySidecar,
  writeOverlaySidecar,
} from "./overlay-store.ts";
import type { AssetMeta } from "./overlay-store.ts";
import { serveReplyView } from "./routes-assets.ts";
import { decodeSegment } from "./routes-system.ts";
import type { ServerRouteContext } from "./routes-system.ts";
import { enrichThread, listEnrichedThreads } from "./thread-meta.ts";
import {
  formatNewThreadWakeMessage,
  formatSubmissionWakeMessage,
  handleReviewerThreadReplyEffects,
  markThreadNotificationsRead,
  persistSubmissionDelivery,
  persistThreadMessageDelivery,
  resolveReplyText,
  wakeResultToDeliveryReceipt,
  wakeTargetWithMessage,
} from "./thread-wake.ts";
import { handleBinaryUpload, sanitizeFilename } from "./uploads.ts";

const CreateNoteBodySchema = z.object({
  anchor: OverlayAnchorSchema,
  text: z.string().default(""),
  draft: z.boolean().default(false),
  attachments: z.array(OverlayAttachmentSchema).default([]),
});

const UpdateNoteBodySchema = z.object({
  text: z.string().optional(),
  draft: z.boolean().optional(),
  attachments: z.array(OverlayAttachmentSchema).optional(),
  pinOffset: PinOffsetSchema.optional(),
});

const CreateOverlayThreadBodySchema = z.object({
  anchor: OverlayAnchorSchema,
  markdown: z.string().default(""),
  text: z.string().optional(),
  attachments: z.array(OverlayAttachmentSchema).default([]),
  includeInReview: z.boolean().default(true),
});

const AddOverlayThreadMessageBodySchema = z.object({
  markdown: z.string().default(""),
  text: z.string().optional(),
  selectedOptionId: z.string().min(1).optional(),
  attachments: z.array(OverlayAttachmentSchema).default([]),
});

const UpdateOverlayThreadBodySchema = z.object({
  includeInReview: z.boolean().optional(),
  resolved: z.boolean().optional(),
  unread: z.boolean().optional(),
  toggleReaction: z
    .object({ messageId: z.string().min(1), emoji: ReactionSchema })
    .optional(),
  agreedMessageId: z.string().nullable().optional(),
  pinOffset: PinOffsetSchema.optional(),
});

const MergeInputsBodySchema = z.object({
  inputs: z.record(z.unknown()).default({}),
  inputMeta: z.record(InputDescriptorSchema).optional(),
});

const CreateSubmissionBodySchema = z.object({
  summary: z.string().default(""),
  intent: z.string().min(1).optional(),
  noteIds: z.array(z.string()).optional(),
  threadIds: z.array(z.string()).optional(),
  attachments: z.array(OverlayAttachmentSchema).default([]),
});

const JsonAssetUploadBodySchema = z.object({
  kind: z.enum(["image", "drawing", "file"]).default("image"),
  mimeType: z.string().min(1).default("image/png"),
  dataBase64: z.string().min(1),
  fileName: z.string().optional(),
  width: z.number().nonnegative().default(0),
  height: z.number().nonnegative().default(0),
  scene: z.unknown().optional(),
});

const TARGET_ARTIFACTS_PREFIX = "/__pair/api/artifacts/";
const TARGET_SHORT_PREFIX = "/__pair/api/";

function parseOverlayTargetPath(
  pathname: string,
): { targetId: string; subPath: string } | null {
  if (
    pathname === "/__pair/api/artifacts" ||
    pathname === "/__pair/api/threads" ||
    pathname.startsWith("/__pair/api/threads/") ||
    pathname === "/__pair/api/highlight-batch"
  ) {
    return null;
  }
  let rest: string;
  if (pathname.startsWith(TARGET_ARTIFACTS_PREFIX)) {
    rest = pathname.slice(TARGET_ARTIFACTS_PREFIX.length);
  } else if (pathname.startsWith(TARGET_SHORT_PREFIX)) {
    rest = pathname.slice(TARGET_SHORT_PREFIX.length);
  } else {
    return null;
  }
  const slash = rest.indexOf("/");
  if (slash <= 0) return null;
  const targetId = decodeSegment(rest.slice(0, slash));
  const subPath = rest.slice(slash);
  return { targetId, subPath };
}

function resolveRevisionNumber(
  ctx: ServerRouteContext,
  targetId: string,
): number {
  const artifact = ctx.store.getArtifact(targetId);
  if (artifact) return artifact.currentRevision;
  const collection = ctx.store.getCollection(targetId);
  return collection ? collection.round : 1;
}

function toProtocolAttachments(
  ctx: ServerRouteContext,
  targetId: string,
  items: readonly OverlayAttachment[],
): ProtocolAttachment[] {
  const out: ProtocolAttachment[] = [];
  for (const item of items) {
    const existing = ctx.store.getAttachment(targetId, item.id);
    if (existing) {
      out.push(existing);
    }
  }
  return out;
}

async function handleCreateNote(
  ctx: ServerRouteContext,
  targetId: string,
): Promise<void> {
  const input = CreateNoteBodySchema.parse(await readJsonBody(ctx.req));
  const sidecar = readOverlaySidecar(ctx.store, targetId);
  const now = new Date().toISOString();
  const note: OverlayNote = {
    id: `note-${randomUUID().slice(0, 12)}`,
    seq: sidecar.nextSeq,
    anchor: input.anchor,
    text: input.text,
    draft: input.draft,
    attachments: input.attachments,
    createdAt: now,
    updatedAt: now,
  };
  writeOverlaySidecar(ctx.store, targetId, {
    ...sidecar,
    lastEventId: sidecar.lastEventId + 1,
    nextSeq: sidecar.nextSeq + 1,
    notes: [...sidecar.notes, note],
  });
  const feedback = buildFeedbackState(ctx.store, targetId);
  ctx.sse.broadcast("feedback:created", { targetId, note });
  sendJson(ctx.res, 201, { note, feedback });
}

async function handleUpdateNote(
  ctx: ServerRouteContext,
  targetId: string,
  noteId: string,
): Promise<void> {
  const input = UpdateNoteBodySchema.parse(await readJsonBody(ctx.req));
  const sidecar = readOverlaySidecar(ctx.store, targetId);
  const existing = sidecar.notes.find((n) => n.id === noteId);
  if (!existing) {
    sendError(ctx.res, 404, "Note not found.");
    return;
  }
  const updated: OverlayNote = {
    ...existing,
    ...(input.text === undefined ? {} : { text: input.text }),
    ...(input.draft === undefined ? {} : { draft: input.draft }),
    ...(input.attachments === undefined
      ? {}
      : { attachments: input.attachments }),
    ...(input.pinOffset === undefined
      ? {}
      : { anchor: applyPinOffsetToAnchor(existing.anchor, input.pinOffset) }),
    updatedAt: new Date().toISOString(),
  };
  writeOverlaySidecar(ctx.store, targetId, {
    ...sidecar,
    lastEventId: sidecar.lastEventId + 1,
    notes: sidecar.notes.map((n) => (n.id === noteId ? updated : n)),
  });
  const feedback = buildFeedbackState(ctx.store, targetId);
  ctx.sse.broadcast("feedback:created", { targetId, note: updated });
  sendJson(ctx.res, 200, { note: updated, feedback });
}

function handleDeleteNote(
  ctx: ServerRouteContext,
  targetId: string,
  noteId: string,
): void {
  const sidecar = readOverlaySidecar(ctx.store, targetId);
  const nextNotes = sidecar.notes.filter((n) => n.id !== noteId);
  if (nextNotes.length === sidecar.notes.length) {
    sendError(ctx.res, 404, "Note not found.");
    return;
  }
  writeOverlaySidecar(ctx.store, targetId, {
    ...sidecar,
    lastEventId: sidecar.lastEventId + 1,
    notes: nextNotes,
  });
  const feedback = buildFeedbackState(ctx.store, targetId);
  ctx.sse.broadcast("feedback:created", { targetId, deletedNoteId: noteId });
  sendJson(ctx.res, 200, { ok: true, noteId, feedback });
}

async function handleCreateOverlayThread(
  ctx: ServerRouteContext,
  targetId: string,
): Promise<void> {
  const input = CreateOverlayThreadBodySchema.parse(
    await readJsonBody(ctx.req),
  );
  const text = input.markdown || input.text || "";
  const attachments = toProtocolAttachments(ctx, targetId, input.attachments);
  const thread = ctx.store.createThread(targetId, {
    revision: resolveRevisionNumber(ctx, targetId),
    anchor: overlayAnchorToProtocol(input.anchor),
    author: "reviewer",
    text,
    ...(attachments.length > 0 ? { attachments } : {}),
  });
  const { result: wakeResult, hasLease } = await wakeTargetWithMessage(ctx, {
    targetId,
    thread,
    message: formatNewThreadWakeMessage({ targetId, thread, text }),
  });
  const delivery = wakeResultToDeliveryReceipt(wakeResult, hasLease);
  const firstMsgId = thread.messages.at(-1)?.id;
  const sidecar = readOverlaySidecar(ctx.store, targetId);
  writeOverlaySidecar(ctx.store, targetId, {
    ...sidecar,
    lastEventId: sidecar.lastEventId + 1,
    nextSeq: sidecar.nextSeq + 1,
    threadExtras: {
      ...sidecar.threadExtras,
      [thread.id]: {
        seq: sidecar.nextSeq,
        includeInReview: input.includeInReview,
        anchor: input.anchor,
        ...(firstMsgId
          ? { messageDeliveries: { [firstMsgId]: delivery } }
          : {}),
      },
    },
  });
  recordWakeMilestoneIfLive(ctx, targetId, {
    woke: wakeResult?.ok === true,
    threadId: thread.id,
  });
  const feedback = buildFeedbackState(ctx.store, targetId);
  const overlayThread = feedback.threads.find((t) => t.id === thread.id);
  ctx.sse.broadcast("thread:updated", { targetId, thread });
  sendJson(ctx.res, 201, { thread: overlayThread, feedback });
}

async function handleAddOverlayThreadMessage(options: {
  ctx: ServerRouteContext;
  targetId: string;
  threadId: string;
  enriched?: boolean;
}): Promise<void> {
  const { ctx, targetId, threadId, enriched } = options;
  const existing = ctx.store.getThread(targetId, threadId);
  if (!existing) {
    sendError(ctx.res, 404, "Thread not found.");
    return;
  }
  const input = AddOverlayThreadMessageBodySchema.parse(
    await readJsonBody(ctx.req),
  );
  const text = resolveReplyText({
    thread: existing,
    rawText: input.markdown || input.text || "",
    selectedOptionId: input.selectedOptionId,
  });
  const attachments = toProtocolAttachments(ctx, targetId, input.attachments);
  const updated = ctx.store.addThreadMessage(targetId, threadId, {
    author: "reviewer",
    text,
    ...(input.selectedOptionId
      ? { selectedOptionId: input.selectedOptionId }
      : {}),
    ...(attachments.length > 0 ? { attachments } : {}),
  });
  if (!updated) {
    sendError(ctx.res, 404, "Thread not found.");
    return;
  }
  const { result: wakeResult, hasLease } =
    await handleReviewerThreadReplyEffects(ctx, {
      targetId,
      thread: updated,
      text,
      selectedOptionId: input.selectedOptionId,
    });
  persistThreadMessageDelivery(ctx.store, targetId, {
    threadId,
    thread: updated,
    receipt: wakeResultToDeliveryReceipt(wakeResult, hasLease),
  });
  markThreadActiveForReview(ctx.store, targetId, updated);
  recordWakeMilestoneIfLive(ctx, targetId, {
    woke: wakeResult?.ok === true,
    threadId,
  });
  const feedback = buildFeedbackState(ctx.store, targetId);
  ctx.sse.broadcast("thread:updated", { targetId, thread: updated });
  if (enriched) {
    sendJson(ctx.res, 200, {
      thread: enrichThread(ctx.store, updated),
      message: updated.messages.at(-1),
      feedback,
    });
    return;
  }
  const overlayThread = feedback.threads.find((t) => t.id === threadId);
  sendJson(ctx.res, 200, {
    thread: overlayThread,
    message: overlayThread?.messages.at(-1),
    feedback,
  });
}

function resolveNextResolvedThreadState(
  resolved: boolean,
  messages: readonly { readonly author: string }[],
): "resolved" | "unread" | "waiting" {
  if (resolved) return "resolved";
  return messages.at(-1)?.author === "agent" ? "unread" : "waiting";
}

function applyThreadStatePatch(options: {
  ctx: ServerRouteContext;
  targetId: string;
  threadId: string;
  input: z.output<typeof UpdateOverlayThreadBodySchema>;
}): boolean {
  const { ctx, targetId, threadId, input } = options;
  const current = ctx.store.getThread(targetId, threadId);
  if (!current) return false;
  if (typeof input.agreedMessageId === "string") {
    ctx.store.agreeThread(targetId, threadId, {
      messageId: input.agreedMessageId,
    });
    markThreadNotificationsRead(ctx, targetId, threadId);
    return true;
  }
  if (input.agreedMessageId === null) {
    ctx.store.unagreeThread(targetId, threadId);
    return true;
  }
  if (input.resolved !== undefined) {
    ctx.store.updateThreadState(
      targetId,
      threadId,
      resolveNextResolvedThreadState(input.resolved, current.messages),
    );
    if (input.resolved) markThreadNotificationsRead(ctx, targetId, threadId);
    return true;
  }
  if (input.unread === false) {
    if (current.state === "unread") {
      ctx.store.updateThreadState(targetId, threadId, "waiting");
    }
    markThreadNotificationsRead(ctx, targetId, threadId);
  }
  return true;
}

function applyReaction(
  ctx: ServerRouteContext,
  targetId: string,
  options: {
    threadId: string;
    toggleReaction: { messageId: string; emoji: string };
  },
): boolean {
  const { threadId, toggleReaction } = options;
  const updated = ctx.store.toggleReaction(targetId, threadId, toggleReaction);
  if (!updated) return false;
  const last = updated.messages.at(-1);
  if (last?.author === "agent" && last.id === toggleReaction.messageId) {
    markThreadNotificationsRead(ctx, targetId, threadId);
  }
  return true;
}

async function handleUpdateOverlayThread(
  ctx: ServerRouteContext,
  targetId: string,
  threadId: string,
): Promise<void> {
  const input = UpdateOverlayThreadBodySchema.parse(
    await readJsonBody(ctx.req),
  );
  if (input.toggleReaction) {
    if (
      !applyReaction(ctx, targetId, {
        threadId,
        toggleReaction: input.toggleReaction,
      })
    ) {
      sendError(ctx.res, 404, "Thread message not found.");
      return;
    }
  }
  if (!applyThreadStatePatch({ ctx, targetId, threadId, input })) {
    sendError(ctx.res, 404, "Thread not found.");
    return;
  }
  const sidecar = readOverlaySidecar(ctx.store, targetId);
  const prevExtra = sidecar.threadExtras[threadId] ?? {};
  const nextAnchor =
    input.pinOffset && prevExtra.anchor
      ? applyPinOffsetToAnchor(prevExtra.anchor, input.pinOffset)
      : prevExtra.anchor;
  const threadAfter = ctx.store.getThread(targetId, threadId);
  const reviewPatch = buildThreadReviewPatch({
    prev: prevExtra,
    resolved: input.resolved,
    agreedMessageId: input.agreedMessageId,
    toggleReaction: Boolean(input.toggleReaction),
    includeInReview: input.includeInReview,
    nowIso: new Date().toISOString(),
    isResolvedNow: threadAfter?.state === "resolved",
  });
  writeOverlaySidecar(ctx.store, targetId, {
    ...sidecar,
    lastEventId: sidecar.lastEventId + 1,
    threadExtras: {
      ...sidecar.threadExtras,
      [threadId]: {
        ...prevExtra,
        ...reviewPatch,
        ...(nextAnchor ? { anchor: nextAnchor } : {}),
        ...buildAgreedExtraPatch(input.agreedMessageId),
      },
    },
  });
  const thread = threadAfter;
  const feedback = buildFeedbackState(ctx.store, targetId);
  ctx.sse.broadcast("thread:updated", { targetId, thread, metadataOnly: true });
  sendJson(ctx.res, 200, {
    thread: feedback.threads.find((t) => t.id === threadId),
    enrichedThread: thread ? enrichThread(ctx.store, thread) : undefined,
    feedback,
  });
}

function handleDeleteOverlayThread(
  ctx: ServerRouteContext,
  targetId: string,
  threadId: string,
): void {
  if (!ctx.store.getThread(targetId, threadId)) {
    sendError(ctx.res, 404, "Thread not found.");
    return;
  }
  markThreadNotificationsRead(ctx, targetId, threadId);
  ctx.store.deleteThread(targetId, threadId);
  const sidecar = readOverlaySidecar(ctx.store, targetId);
  const { [threadId]: _dropped, ...restExtras } = sidecar.threadExtras;
  writeOverlaySidecar(ctx.store, targetId, {
    ...sidecar,
    lastEventId: sidecar.lastEventId + 1,
    threadExtras: restExtras,
  });
  const feedback = buildFeedbackState(ctx.store, targetId);
  ctx.sse.broadcast("thread:updated", { targetId, deletedThreadId: threadId });
  sendJson(ctx.res, 200, { ok: true, threadId, feedback });
}

async function handleMergeInputs(
  ctx: ServerRouteContext,
  targetId: string,
): Promise<void> {
  const input = MergeInputsBodySchema.parse(await readJsonBody(ctx.req));
  const sidecar = readOverlaySidecar(ctx.store, targetId);
  const nextInputs = { ...sidecar.inputs, ...input.inputs };
  const nextInputMeta = input.inputMeta
    ? { ...sidecar.inputMeta, ...input.inputMeta }
    : sidecar.inputMeta;
  writeOverlaySidecar(ctx.store, targetId, {
    ...sidecar,
    lastEventId: sidecar.lastEventId + 1,
    inputs: nextInputs,
    inputMeta: nextInputMeta,
  });
  const feedback = buildFeedbackState(ctx.store, targetId);
  ctx.sse.broadcast("feedback:created", { targetId, inputs: nextInputs });
  sendJson(ctx.res, 200, {
    inputs: nextInputs,
    inputMeta: nextInputMeta,
    feedback,
  });
}

async function handleJsonAssetUpload(
  ctx: ServerRouteContext,
  targetId: string,
): Promise<void> {
  const input = JsonAssetUploadBodySchema.parse(
    await readJsonBody(ctx.req, ctx.maxUploadBytes),
  );
  const buf = Buffer.from(input.dataBase64, "base64");
  const safeTarget = assertSafeId(targetId, "targetId");
  const id = `att-${randomUUID().slice(0, 12)}`;
  const baseName = sanitizeFilename(input.fileName, input.mimeType);
  const ext = path.posix.extname(baseName) || ".png";
  const fileName =
    !input.fileName && input.kind === "drawing"
      ? `drawing-${id}${ext}`
      : `${id}-${baseName}`;
  const relPath = path.posix.join("uploads", safeTarget, fileName);
  const absPath = path.join(ctx.store.stateDir, relPath);
  ensureDir(path.dirname(absPath));
  writeFileSync(absPath, buf);

  const canonical = ctx.store.saveAttachment(targetId, {
    id,
    name: fileName,
    mimeType: input.mimeType,
    bytes: buf.length,
    path: relPath,
    kind: input.mimeType.startsWith("image/") ? "image" : "file",
    createdAt: new Date().toISOString(),
  });
  const meta: AssetMeta = {
    kind: input.kind,
    fileName,
    width: input.width,
    height: input.height,
    ...(input.scene === undefined ? {} : { scene: input.scene }),
  };
  const sidecar = readOverlaySidecar(ctx.store, targetId);
  writeOverlaySidecar(ctx.store, targetId, {
    ...sidecar,
    assetMeta: { ...sidecar.assetMeta, [id]: meta },
  });
  sendJson(ctx.res, 201, protocolAttachmentToOverlay(canonical, meta));
}

async function handleUploadAsset(
  ctx: ServerRouteContext,
  targetId: string,
): Promise<void> {
  const ct = (ctx.req.headers["content-type"] ?? "").toLowerCase();
  if (ct.includes("application/json")) {
    await handleJsonAssetUpload(ctx, targetId);
    return;
  }
  const queryName =
    ctx.url.searchParams.get("filename") ??
    ctx.url.searchParams.get("name") ??
    undefined;
  const canonical = await handleBinaryUpload({
    req: ctx.req,
    stateDir: ctx.store.stateDir,
    targetId,
    filename: queryName,
    maxBytes: ctx.maxUploadBytes,
  });
  const saved = ctx.store.saveAttachment(targetId, {
    ...canonical,
    name: `${canonical.id}-${canonical.name}`,
  });
  sendJson(ctx.res, 201, protocolAttachmentToOverlay(saved));
}

function handleGetAsset(
  ctx: ServerRouteContext,
  targetId: string,
  fileOrId: string,
): Promise<void> {
  const all = ctx.store.listAttachments(targetId);
  const match =
    all.find((a) => a.id === fileOrId) ?? all.find((a) => a.name === fileOrId);
  if (!match) {
    sendError(ctx.res, 404, "Attachment not found.");
    return Promise.resolve();
  }
  const absPath = path.resolve(ctx.store.stateDir, match.path);
  const prefix = `${ctx.store.stateDir}${path.sep}`;
  if (!absPath.startsWith(prefix)) {
    sendError(ctx.res, 403, "Invalid attachment path.");
    return Promise.resolve();
  }
  let size: number;
  try {
    size = statSync(absPath).size;
  } catch (error) {
    if (isEnoent(error)) {
      sendError(ctx.res, 404, "Attachment file missing.");
      return Promise.resolve();
    }
    throw error;
  }
  ctx.res.writeHead(200, {
    "Access-Control-Allow-Origin": "*",
    "Content-Type": match.mimeType,
    "Content-Length": size,
    "Content-Disposition": `inline; filename="${match.name}"`,
    "Cache-Control": "private, max-age=3600",
  });
  return new Promise((resolve, reject) => {
    const stream = createReadStream(absPath);
    stream.on("end", resolve);
    stream.on("error", reject);
    stream.pipe(ctx.res);
  });
}

const WakeRetryBodySchema = z.object({
  targetKind: z.enum(["submission", "thread"]).optional(),
  targetId: z.string().min(1).optional(),
  messageId: z.string().min(1).optional(),
});

async function handleCreateSubmission(
  ctx: ServerRouteContext,
  targetId: string,
): Promise<void> {
  const input = CreateSubmissionBodySchema.parse(await readJsonBody(ctx.req));
  const sidecar = readOverlaySidecar(ctx.store, targetId);
  const pendingNotes = sidecar.notes.filter((n) => !n.submittedIn);
  const chosenNotes = input.noteIds
    ? pendingNotes.filter((n) => input.noteIds?.includes(n.id))
    : pendingNotes;
  const noteIds = chosenNotes.map((n) => n.id);
  const threads = ctx.store.listThreads(targetId);
  const { activeThreadIds, newlyResolvedIds, batchThreads } =
    collectSubmissionThreads({
      threads,
      sidecar,
      batches: ctx.store.listFeedback(targetId),
      requestedThreadIds: input.threadIds,
    });
  const threadIds = [...activeThreadIds, ...newlyResolvedIds];
  const items = buildSubmissionFeedbackItems({
    notes: chosenNotes,
    inputs: sidecar.inputs,
    inputMeta: sidecar.inputMeta,
    resolveAttachments: (atts) => toProtocolAttachments(ctx, targetId, atts),
  });
  const attachments = toProtocolAttachments(ctx, targetId, input.attachments);
  const batch = ctx.store.createFeedback(targetId, {
    revision: resolveRevisionNumber(ctx, targetId),
    ...(input.intent ? { intent: input.intent } : {}),
    ...(input.summary ? { summary: input.summary } : {}),
    ...(batchThreads.length ? { threads: batchThreads } : {}),
    items,
    attachments,
  });
  const { result: wakeResult, hasLease } = await wakeTargetWithMessage(ctx, {
    targetId,
    message: formatSubmissionWakeMessage({ targetId, batch }),
  });
  const delivery = wakeResultToDeliveryReceipt(wakeResult, hasLease);
  const freshSidecar = readOverlaySidecar(ctx.store, targetId);
  const nextEventId = freshSidecar.lastEventId + 1;
  const chosenSet = new Set(noteIds);
  writeOverlaySidecar(ctx.store, targetId, {
    ...freshSidecar,
    lastEventId: nextEventId,
    notes: freshSidecar.notes.map((n) =>
      chosenSet.has(n.id) ? { ...n, draft: false, submittedIn: batch.id } : n,
    ),
    threadExtras: buildSubmissionThreadExtras(
      freshSidecar.threadExtras,
      threadIds,
      batch.createdAt,
    ),
    submissionExtras: {
      ...freshSidecar.submissionExtras,
      [batch.id]: {
        eventId: String(nextEventId),
        noteIds,
        threadIds,
        inputs: { ...sidecar.inputs },
        delivery,
      },
    },
  });
  recordWakeMilestoneIfLive(ctx, targetId, {
    woke: wakeResult?.ok === true,
    pruneCompleted: true,
  });
  const feedback = buildFeedbackState(ctx.store, targetId);
  const submission = feedback.submissions.find((s) => s.id === batch.id);
  ctx.sse.broadcast("feedback:created", { targetId, feedback: batch });
  sendJson(ctx.res, 201, { submission, feedback });
}

function buildThreadRetryTarget(
  ctx: ServerRouteContext,
  targetId: string,
  threadId: string,
): {
  readonly message: string;
  readonly thread: ReturnType<ServerRouteContext["store"]["getThread"]>;
} {
  const thread = ctx.store.getThread(targetId, threadId);
  if (!thread) {
    return {
      thread: null,
      message: `Reviewer requested a reply on thread ${threadId} for target ${targetId}. Read with read_thread({ targetId: "${targetId}", threadId: "${threadId}" }).`,
    };
  }
  const lastText = thread.messages.at(-1)?.text ?? "";
  return {
    thread,
    message: formatNewThreadWakeMessage({ targetId, thread, text: lastText }),
  };
}

function buildWakeRetryTarget(
  ctx: ServerRouteContext,
  targetId: string,
  body: z.output<typeof WakeRetryBodySchema>,
): {
  readonly message: string;
  readonly thread?: ReturnType<ServerRouteContext["store"]["getThread"]>;
  readonly submissionId?: string;
} {
  if (body.targetKind === "thread" && body.targetId) {
    return buildThreadRetryTarget(ctx, targetId, body.targetId);
  }
  const batch = body.targetId
    ? ctx.store.getFeedback(targetId, body.targetId)
    : (ctx.store.listFeedback(targetId).at(-1) ?? null);
  const message = batch
    ? formatSubmissionWakeMessage({ targetId, batch })
    : `Reviewer retried wake on target ${targetId}. Read with read_feedback({ targetId: "${targetId}" }).`;
  return { message, submissionId: batch?.id };
}

async function handleWakeRetry(
  ctx: ServerRouteContext,
  targetId: string,
): Promise<void> {
  const body = WakeRetryBodySchema.parse(await readJsonBody(ctx.req));
  const retry = buildWakeRetryTarget(ctx, targetId, body);
  const { result: wakeResult, hasLease } = await wakeTargetWithMessage(ctx, {
    targetId,
    thread: retry.thread ?? undefined,
    message: retry.message,
  });
  const receipt = wakeResultToDeliveryReceipt(wakeResult, hasLease);
  if (retry.submissionId) {
    persistSubmissionDelivery(ctx.store, targetId, {
      submissionId: retry.submissionId,
      receipt,
    });
  } else if (body.targetKind === "thread" && body.targetId) {
    persistThreadMessageDelivery(ctx.store, targetId, {
      threadId: body.targetId,
      thread: retry.thread,
      messageId: body.messageId,
      receipt,
    });
  }
  recordWakeMilestoneIfLive(ctx, targetId, {
    woke: wakeResult?.ok === true,
    threadId: retry.thread?.id,
  });
  sendJson(ctx.res, 200, { receipt });
}

const NOTE_ID_RE = /^\/notes\/([^/]+)$/;
const THREAD_ID_RE = /^\/threads\/([^/]+)$/;
const THREAD_MSG_RE = /^\/threads\/([^/]+)\/(?:messages|reply)$/;
const CROSS_TARGET_REPLY_RE =
  /^\/__pair\/api\/threads\/([^/]+)\/([^/]+)\/reply$/;
const ASSET_ID_RE = /^\/(?:assets|attachments)\/([^/]+)$/;
const SHORT_REPLY_VIEW_RE = /^\/([^/]+)\/([^/]+)$/;

const OVERLAY_GET_HANDLERS: Readonly<
  Record<string, (ctx: ServerRouteContext, targetId: string) => void>
> = {
  "/artifacts": (ctx) => {
    sendJson(ctx.res, 200, {
      artifacts: buildArtifactIndexEntries(ctx.store, {
        resolveKindLabel: (id) => ctx.plugins.getPlugin(id)?.kindLabel,
      }),
    });
  },
  "/state": (ctx, targetId) => {
    sendJson(ctx.res, 200, buildArtifactSnapshot(ctx.store, targetId));
  },
  "/feedback": (ctx, targetId) => {
    sendJson(ctx.res, 200, buildFeedbackState(ctx.store, targetId));
  },
  "/snapshots": (ctx, targetId) => {
    sendJson(ctx.res, 200, {
      snapshots: buildSnapshotSummaries(ctx.store, targetId),
    });
  },
  "/events": (ctx, targetId) => {
    sendOverlaySse(ctx, targetId);
  },
};

async function handleOverlayGet(
  ctx: ServerRouteContext,
  targetId: string,
  subPath: string,
): Promise<boolean> {
  const direct = OVERLAY_GET_HANDLERS[subPath];
  if (direct) {
    direct(ctx, targetId);
    return true;
  }
  const assetMatch = ASSET_ID_RE.exec(subPath);
  if (assetMatch) {
    await handleGetAsset(ctx, targetId, decodeSegment(assetMatch[1] ?? ""));
    return true;
  }
  if (ctx.url.searchParams.has("kind")) {
    const replyMatch = SHORT_REPLY_VIEW_RE.exec(subPath);
    if (replyMatch) {
      await serveReplyView(ctx, {
        targetId,
        threadId: decodeSegment(replyMatch[1] ?? ""),
        messageId: decodeSegment(replyMatch[2] ?? ""),
      });
      return true;
    }
  }
  return false;
}

const OVERLAY_POST_HANDLERS: Readonly<
  Record<
    string,
    (ctx: ServerRouteContext, targetId: string) => Promise<void> | void
  >
> = {
  "/notes": handleCreateNote,
  "/threads": handleCreateOverlayThread,
  "/inputs": handleMergeInputs,
  "/assets": handleUploadAsset,
  "/attachments": handleUploadAsset,
  "/submissions": handleCreateSubmission,
  "/submit": handleCreateSubmission,
  "/wake-retry": handleWakeRetry,
  "/archive": handleArchiveTarget,
};

async function handleOverlayPost(
  ctx: ServerRouteContext,
  targetId: string,
  subPath: string,
): Promise<boolean> {
  const direct = OVERLAY_POST_HANDLERS[subPath];
  if (direct) {
    await direct(ctx, targetId);
    return true;
  }
  const msgMatch = THREAD_MSG_RE.exec(subPath);
  if (msgMatch) {
    await handleAddOverlayThreadMessage({
      ctx,
      targetId,
      threadId: decodeSegment(msgMatch[1] ?? ""),
    });
    return true;
  }
  return false;
}

async function handleOverlayPatchOrDelete(
  ctx: ServerRouteContext,
  targetId: string,
  subPath: string,
): Promise<boolean> {
  const noteMatch = NOTE_ID_RE.exec(subPath);
  if (noteMatch) {
    const noteId = decodeSegment(noteMatch[1] ?? "");
    if (ctx.method === "PATCH") {
      await handleUpdateNote(ctx, targetId, noteId);
      return true;
    }
    if (ctx.method === "DELETE") {
      handleDeleteNote(ctx, targetId, noteId);
      return true;
    }
  }
  const threadMatch = THREAD_ID_RE.exec(subPath);
  if (threadMatch) {
    const threadId = decodeSegment(threadMatch[1] ?? "");
    if (ctx.method === "PATCH") {
      await handleUpdateOverlayThread(ctx, targetId, threadId);
      return true;
    }
    if (ctx.method === "DELETE") {
      handleDeleteOverlayThread(ctx, targetId, threadId);
      return true;
    }
  }
  return false;
}

async function handleGlobalOverlayRoute(
  ctx: ServerRouteContext,
): Promise<boolean> {
  if (ctx.method === "GET" && ctx.pathname === "/__pair/api/artifacts") {
    sendJson(ctx.res, 200, {
      artifacts: buildArtifactIndexEntries(ctx.store, {
        resolveKindLabel: (id) => ctx.plugins.getPlugin(id)?.kindLabel,
      }),
    });
    return true;
  }
  if (ctx.method === "GET" && ctx.pathname === "/__pair/api/threads") {
    sendJson(ctx.res, 200, { threads: listEnrichedThreads(ctx.store) });
    return true;
  }
  if (ctx.method === "POST") {
    const crossMatch = CROSS_TARGET_REPLY_RE.exec(ctx.pathname);
    if (crossMatch) {
      await handleAddOverlayThreadMessage({
        ctx,
        targetId: decodeSegment(crossMatch[1] ?? ""),
        threadId: decodeSegment(crossMatch[2] ?? ""),
        enriched: true,
      });
      return true;
    }
  }
  return false;
}

export async function handleOverlayBridgeRoutes(
  ctx: ServerRouteContext,
): Promise<boolean> {
  if (await handleGlobalOverlayRoute(ctx)) return true;
  const parsed = parseOverlayTargetPath(ctx.pathname);
  if (!parsed) return false;
  if (ctx.method === "GET") {
    return handleOverlayGet(ctx, parsed.targetId, parsed.subPath);
  }
  if (ctx.method === "POST") {
    return handleOverlayPost(ctx, parsed.targetId, parsed.subPath);
  }
  if (ctx.method === "PATCH" || ctx.method === "DELETE") {
    return handleOverlayPatchOrDelete(ctx, parsed.targetId, parsed.subPath);
  }
  return false;
}
