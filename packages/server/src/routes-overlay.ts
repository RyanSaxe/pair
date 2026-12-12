import { randomUUID } from "node:crypto";
import { createReadStream, statSync, writeFileSync } from "node:fs";
import path from "node:path";
import type {
  Attachment as ProtocolAttachment,
  FeedbackItem,
} from "@ryansaxe/pair-protocol";
import type {
  Attachment as OverlayAttachment,
  DeliveryReceipt,
  Note as OverlayNote,
  ServerEvent,
} from "@ryansaxe/pair-protocol/overlay-types";
import { z } from "zod";
import { assertSafeId, ensureDir, isEnoent } from "./fs-utils.ts";
import { readJsonBody, sendError, sendJson } from "./http-utils.ts";
import {
  InputDescriptorSchema,
  LiveRunSchema,
  OverlayAnchorSchema,
  OverlayAttachmentSchema,
  PinOffsetSchema,
  StatusLineSchema,
  applyPinOffsetToAnchor,
  buildArtifactIndexEntries,
  buildArtifactSnapshot,
  buildFeedbackState,
  buildSnapshotSummaries,
  overlayAnchorToProtocol,
  protocolAttachmentToOverlay,
  protocolMessageToOverlay,
  readOverlaySidecar,
  updateTargetStatus,
  writeOverlaySidecar,
} from "./overlay-store.ts";
import type { AssetMeta } from "./overlay-store.ts";
import { serveReplyView } from "./routes-assets.ts";
import { decodeSegment } from "./routes-system.ts";
import type { ServerRouteContext } from "./routes-system.ts";
import type { SseEventName } from "./sse.ts";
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
  attachments: z.array(OverlayAttachmentSchema).default([]),
});

const UpdateOverlayThreadBodySchema = z.object({
  includeInReview: z.boolean().optional(),
  resolved: z.boolean().optional(),
  unread: z.boolean().optional(),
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

function sendOverlaySse(ctx: ServerRouteContext, targetId: string): void {
  const { req, res } = ctx;
  res.writeHead(200, {
    "Content-Type": "text/event-stream; charset=utf-8",
    "Cache-Control": "no-cache, no-transform",
    Connection: "keep-alive",
    "X-Accel-Buffering": "no",
  });
  ctx.sse.trackRawClient(req, res);
  const writeEvent = (event: ServerEvent): void => {
    if (res.writableEnded || res.destroyed) return;
    res.write(`data: ${JSON.stringify(event)}\n\n`);
  };
  writeEvent({
    type: "snapshot",
    snapshot: buildArtifactSnapshot(ctx.store, targetId),
  });
  const unsubscribe = ctx.sse.subscribe((eventName, payload) => {
    forwardHubEventToOverlay({
      ctx,
      targetId,
      eventName,
      payload,
      writeEvent,
    });
  });
  const cleanup = (): void => {
    unsubscribe();
  };
  req.once("close", cleanup);
  res.once("close", cleanup);
  res.once("error", cleanup);
}

function extractRecordField(value: unknown, key: string): unknown {
  if (typeof value !== "object" || value === null) return undefined;
  return Reflect.get(value, key);
}

function forwardThreadUpdatedEvent(options: {
  ctx: ServerRouteContext;
  targetId: string;
  payload: unknown;
  writeEvent: (ev: ServerEvent) => void;
}): void {
  const { ctx, targetId, payload, writeEvent } = options;
  writeEvent({
    type: "feedback",
    feedback: buildFeedbackState(ctx.store, targetId),
  });
  const thread = extractRecordField(payload, "thread");
  const threadId = extractRecordField(thread, "id");
  if (typeof threadId !== "string") return;
  const latest = ctx.store.getThread(targetId, threadId)?.messages.at(-1);
  if (latest?.author !== "agent") return;
  if (!latest.text && !latest.html && !latest.tsx) return;
  const sidecar = readOverlaySidecar(ctx.store, targetId);
  writeEvent({
    type: "thread_reply",
    threadId,
    message: protocolMessageToOverlay(latest, sidecar.assetMeta),
  });
}

function forwardFeedbackCreatedEvent(options: {
  ctx: ServerRouteContext;
  targetId: string;
  payload: unknown;
  writeEvent: (ev: ServerEvent) => void;
}): void {
  const { ctx, targetId, payload, writeEvent } = options;
  const feedback = buildFeedbackState(ctx.store, targetId);
  writeEvent({ type: "feedback", feedback });
  const batch = extractRecordField(payload, "feedback");
  const batchId = extractRecordField(batch, "id");
  if (typeof batchId !== "string") return;
  const sub = feedback.submissions.find((s) => s.id === batchId);
  if (sub?.reply) {
    writeEvent({
      type: "reply_feedback",
      submissionId: sub.id,
      reply: sub.reply,
    });
  }
}

function extractCollectionUpdate(
  payload: unknown,
  ctx: ServerRouteContext,
): { id: string; revision: number; hasPrevious: boolean } | null {
  const collection = extractRecordField(payload, "collection");
  const rawId =
    extractRecordField(payload, "collectionId") ??
    extractRecordField(collection, "id");
  if (typeof rawId !== "string") return null;
  const rawRev =
    extractRecordField(payload, "revision") ??
    extractRecordField(payload, "round") ??
    extractRecordField(collection, "round");
  const stored = ctx.store.getCollection(rawId);
  const revision = typeof rawRev === "number" ? rawRev : (stored?.round ?? 1);
  const rawHasPrev = extractRecordField(payload, "hasPrevious");
  const hasPrevious =
    typeof rawHasPrev === "boolean" ? rawHasPrev : revision > 1;
  return { id: rawId, revision, hasPrevious };
}

function forwardArtifactUpdatedEvent(
  targetId: string,
  payload: unknown,
  writeEvent: (ev: ServerEvent) => void,
): void {
  const artifact = extractRecordField(payload, "artifact");
  if (extractRecordField(artifact, "id") !== targetId) return;
  const rev = extractRecordField(artifact, "currentRevision");
  const revisions = extractRecordField(artifact, "revisions");
  writeEvent({
    type: "updated",
    revision: typeof rev === "number" ? rev : 1,
    hasPrevious: Array.isArray(revisions) && revisions.length > 1,
  });
}

const LiveRunsMapSchema = z.record(LiveRunSchema);

function forwardProgressUpdatedEvent(
  payload: unknown,
  writeEvent: (ev: ServerEvent) => void,
): void {
  const parsedStatus = StatusLineSchema.safeParse(
    extractRecordField(payload, "status"),
  );
  const parsedRuns = LiveRunsMapSchema.safeParse(
    extractRecordField(payload, "runs"),
  );
  writeEvent({
    type: "status",
    ...(parsedStatus.success ? { status: parsedStatus.data } : {}),
    ...(parsedRuns.success ? { runs: parsedRuns.data } : {}),
  });
}

function forwardHubEventToOverlay(options: {
  ctx: ServerRouteContext;
  targetId: string;
  eventName: SseEventName;
  payload: unknown;
  writeEvent: (ev: ServerEvent) => void;
}): void {
  const { ctx, targetId, eventName, payload, writeEvent } = options;
  if (eventName === "artifact:updated") {
    forwardArtifactUpdatedEvent(targetId, payload, writeEvent);
    return;
  }
  if (eventName === "collection:updated") {
    const update = extractCollectionUpdate(payload, ctx);
    if (!update || update.id !== targetId) return;
    writeEvent({
      type: "updated",
      revision: update.revision,
      hasPrevious: update.hasPrevious,
    });
    return;
  }
  if (extractRecordField(payload, "targetId") !== targetId) return;
  if (eventName === "thread:updated") {
    forwardThreadUpdatedEvent({ ctx, targetId, payload, writeEvent });
    return;
  }
  if (eventName === "feedback:created") {
    forwardFeedbackCreatedEvent({ ctx, targetId, payload, writeEvent });
    return;
  }
  if (eventName === "progress:updated") {
    forwardProgressUpdatedEvent(payload, writeEvent);
  }
}

function recordWakeMilestoneIfLive(
  ctx: ServerRouteContext,
  targetId: string,
  threadId?: string,
): void {
  if (ctx.store.getTargetLiveness(targetId) !== "live") return;
  updateTargetStatus(ctx, targetId, {
    text: "Woke agent",
    state: "running",
    runId: "main",
    ...(threadId ? { threadId } : {}),
  });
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
      },
    },
  });
  recordWakeMilestoneIfLive(ctx, targetId, thread.id);
  const feedback = buildFeedbackState(ctx.store, targetId);
  const overlayThread = feedback.threads.find((t) => t.id === thread.id);
  ctx.sse.broadcast("thread:updated", { targetId, thread });
  sendJson(ctx.res, 201, { thread: overlayThread, feedback });
}

async function handleAddOverlayThreadMessage(
  ctx: ServerRouteContext,
  targetId: string,
  threadId: string,
): Promise<void> {
  const input = AddOverlayThreadMessageBodySchema.parse(
    await readJsonBody(ctx.req),
  );
  const text = input.markdown || input.text || "";
  const attachments = toProtocolAttachments(ctx, targetId, input.attachments);
  const updated = ctx.store.addThreadMessage(targetId, threadId, {
    author: "reviewer",
    text,
    ...(attachments.length > 0 ? { attachments } : {}),
  });
  if (!updated) {
    sendError(ctx.res, 404, "Thread not found.");
    return;
  }
  const sidecar = readOverlaySidecar(ctx.store, targetId);
  writeOverlaySidecar(ctx.store, targetId, {
    ...sidecar,
    lastEventId: sidecar.lastEventId + 1,
  });
  recordWakeMilestoneIfLive(ctx, targetId, threadId);
  const feedback = buildFeedbackState(ctx.store, targetId);
  const overlayThread = feedback.threads.find((t) => t.id === threadId);
  ctx.sse.broadcast("thread:updated", { targetId, thread: updated });
  sendJson(ctx.res, 200, {
    thread: overlayThread,
    message: overlayThread?.messages.at(-1),
    feedback,
  });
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
      input.resolved ? "resolved" : "waiting",
    );
    return true;
  }
  if (input.unread === false && current.state === "unread") {
    ctx.store.updateThreadState(targetId, threadId, "waiting");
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
  const exists = applyThreadStatePatch({ ctx, targetId, threadId, input });
  if (!exists) {
    sendError(ctx.res, 404, "Thread not found.");
    return;
  }
  const sidecar = readOverlaySidecar(ctx.store, targetId);
  const prevExtra = sidecar.threadExtras[threadId] ?? {};
  const nextAnchor =
    input.pinOffset && prevExtra.anchor
      ? applyPinOffsetToAnchor(prevExtra.anchor, input.pinOffset)
      : prevExtra.anchor;
  const agreedUpdate =
    input.agreedMessageId === undefined
      ? {}
      : {
          agreedMessageId: input.agreedMessageId ?? undefined,
          agreedAt: input.agreedMessageId
            ? new Date().toISOString()
            : undefined,
        };
  writeOverlaySidecar(ctx.store, targetId, {
    ...sidecar,
    lastEventId: sidecar.lastEventId + 1,
    threadExtras: {
      ...sidecar.threadExtras,
      [threadId]: {
        ...prevExtra,
        ...(input.includeInReview === undefined
          ? {}
          : { includeInReview: input.includeInReview }),
        ...(nextAnchor ? { anchor: nextAnchor } : {}),
        ...agreedUpdate,
      },
    },
  });
  const thread = ctx.store.getThread(targetId, threadId);
  const feedback = buildFeedbackState(ctx.store, targetId);
  ctx.sse.broadcast("thread:updated", { targetId, thread });
  sendJson(ctx.res, 200, {
    thread: feedback.threads.find((t) => t.id === threadId),
    feedback,
  });
}

function handleDeleteOverlayThread(
  ctx: ServerRouteContext,
  targetId: string,
  threadId: string,
): void {
  const removed = ctx.store.deleteThread(targetId, threadId);
  if (!removed) {
    sendError(ctx.res, 404, "Thread not found.");
    return;
  }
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
  const fileName = sanitizeFilename(input.fileName, input.mimeType);
  const relPath = path.posix.join("uploads", safeTarget, `${id}-${fileName}`);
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
  ctx.store.saveAttachment(targetId, canonical);
  sendJson(ctx.res, 201, protocolAttachmentToOverlay(canonical));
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

function buildSubmissionItems(
  notes: readonly OverlayNote[],
  inputs: Readonly<Record<string, unknown>>,
): FeedbackItem[] {
  const items: FeedbackItem[] = notes.map((note) => ({
    id: note.id,
    kind: "note",
    text: note.text,
    anchor: overlayAnchorToProtocol(note.anchor),
  }));
  for (const [key, val] of Object.entries(inputs)) {
    if (typeof val === "string") {
      items.push({
        id: `input-${key}`,
        kind: "decision",
        label: key,
        value: val,
      });
    } else if (Array.isArray(val) && val.every((x) => typeof x === "string")) {
      items.push({
        id: `input-${key}`,
        kind: "checklist",
        label: key,
        value: val,
      });
    }
  }
  return items;
}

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
  const threadIds =
    input.threadIds ??
    ctx.store
      .listThreads(targetId)
      .filter((t) => sidecar.threadExtras[t.id]?.includeInReview ?? true)
      .map((t) => t.id);

  const items = buildSubmissionItems(chosenNotes, sidecar.inputs);
  const attachments = toProtocolAttachments(ctx, targetId, input.attachments);
  const batch = ctx.store.createFeedback(targetId, {
    revision: resolveRevisionNumber(ctx, targetId),
    ...(input.intent ? { intent: input.intent } : {}),
    ...(input.summary ? { summary: input.summary } : {}),
    items,
    attachments,
  });
  const nextEventId = sidecar.lastEventId + 1;
  const chosenSet = new Set(noteIds);
  writeOverlaySidecar(ctx.store, targetId, {
    ...sidecar,
    lastEventId: nextEventId,
    notes: sidecar.notes.map((n) =>
      chosenSet.has(n.id) ? { ...n, draft: false, submittedIn: batch.id } : n,
    ),
    submissionExtras: {
      ...sidecar.submissionExtras,
      [batch.id]: {
        eventId: String(nextEventId),
        noteIds,
        threadIds,
        inputs: { ...sidecar.inputs },
      },
    },
  });
  recordWakeMilestoneIfLive(ctx, targetId);
  const feedback = buildFeedbackState(ctx.store, targetId);
  const submission = feedback.submissions.find((s) => s.id === batch.id);
  ctx.sse.broadcast("feedback:created", { targetId, feedback: batch });
  sendJson(ctx.res, 201, { submission, feedback });
}

function handleWakeRetry(ctx: ServerRouteContext): void {
  const receipt: DeliveryReceipt = {
    state: "wake_unavailable",
    reason: "No wake handle configured.",
    updatedAt: new Date().toISOString(),
  };
  sendJson(ctx.res, 200, { receipt });
}

const NOTE_ID_RE = /^\/notes\/([^/]+)$/;
const THREAD_ID_RE = /^\/threads\/([^/]+)$/;
const THREAD_MSG_RE = /^\/threads\/([^/]+)\/messages$/;
const ASSET_ID_RE = /^\/(?:assets|attachments)\/([^/]+)$/;
const SHORT_REPLY_VIEW_RE = /^\/([^/]+)\/([^/]+)$/;

const OVERLAY_GET_HANDLERS: Readonly<
  Record<string, (ctx: ServerRouteContext, targetId: string) => void>
> = {
  "/artifacts": (ctx) => {
    sendJson(ctx.res, 200, {
      artifacts: buildArtifactIndexEntries(ctx.store),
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
  "/wake-retry": (ctx) => handleWakeRetry(ctx),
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
    await handleAddOverlayThreadMessage(
      ctx,
      targetId,
      decodeSegment(msgMatch[1] ?? ""),
    );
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

export async function handleOverlayBridgeRoutes(
  ctx: ServerRouteContext,
): Promise<boolean> {
  if (ctx.method === "GET" && ctx.pathname === "/__pair/api/artifacts") {
    sendJson(ctx.res, 200, {
      artifacts: buildArtifactIndexEntries(ctx.store),
    });
    return true;
  }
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
