import { randomUUID } from "node:crypto";
import { writeFileSync } from "node:fs";
import path from "node:path";
import {
  type AssetMeta,
  type FeedbackItem,
  InputDescriptorSchema,
  OverlayAnchorSchema,
  OverlayAttachmentSchema,
  PinOffsetSchema,
  type Attachment as ProtocolAttachment,
  applyPinOffsetToAnchor,
  buildSubmissionThreadExtras,
} from "@ryansaxe/pair-protocol";
import type {
  Attachment as OverlayAttachment,
  Note as OverlayNote,
} from "@ryansaxe/pair-protocol/overlay-types";
import { z } from "zod";
import { assertSafeId, ensureDir } from "./fs-utils.ts";
import {
  readJsonBody,
  sendContainedFile,
  sendError,
  sendJson,
} from "./http-utils.ts";
import { recordWakeMilestoneIfLive } from "./live-status.ts";
import {
  notifyCollectionFeedbackSubmitted,
  validateCollectionSubmission,
} from "./overlay-actions.ts";
import type { ServerRouteContext } from "./routes-system.ts";
import {
  buildFeedbackState,
  collectSubmissionThreads,
  ensureOverlayItemSeqs,
  normalizeOverlayAnchor,
  overlayAnchorToProtocol,
  protocolAttachmentToOverlay,
  readOverlaySidecar,
  stripAttachmentScenes,
  writeOverlaySidecar,
} from "./target-state.ts";
import {
  formatSubmissionWakeMessage,
  wakeResultToDeliveryReceipt,
  wakeTargetWithMessage,
} from "./thread-wake.ts";
import {
  readImageDimensions,
  rememberImageDimensions,
  resolveAttachmentImageDims,
} from "./image-dims.ts";
import { handleBinaryUpload, sanitizeFilename } from "./uploads.ts";

const CreateNoteBodySchema = z.object({
  anchor: OverlayAnchorSchema,
  text: z.string().default(""),
  draft: z.boolean().default(false),
  revision: z.number().int().positive().optional(),
  attachments: z.array(OverlayAttachmentSchema).default([]),
});

const UpdateNoteBodySchema = z.object({
  text: z.string().optional(),
  draft: z.boolean().optional(),
  attachments: z.array(OverlayAttachmentSchema).optional(),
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

type InputDescriptor = z.output<typeof InputDescriptorSchema>;

const StructuredInputValueSchema = z.object({
  value: z.union([z.string(), z.array(z.string())]),
  label: z.string().optional(),
  valueLabel: z.string().optional(),
  kind: z.enum(["decision", "checklist", "text"]).optional(),
  pageId: z.string().optional(),
});
type StructuredInputValue = z.output<typeof StructuredInputValueSchema>;

const INPUT_KIND_MAP: Readonly<
  Record<string, "decision" | "checklist" | "question">
> = {
  decision: "decision",
  checklist: "checklist",
  text: "question",
  question: "question",
};

function resolveInputKind(
  rawValue: string | readonly string[],
  structuredKind: StructuredInputValue["kind"],
  meta?: InputDescriptor,
): "decision" | "checklist" | "question" {
  const explicit = structuredKind ?? meta?.kind;
  if (explicit && INPUT_KIND_MAP[explicit]) return INPUT_KIND_MAP[explicit];
  if (Array.isArray(rawValue)) return "checklist";
  if (meta && !meta.options) return "question";
  return "decision";
}

function readOwnString(
  record: Readonly<Record<string, string>> | undefined,
  key: string,
): string | undefined {
  if (!record || !Object.hasOwn(record, key)) return undefined;
  return record[key];
}

function resolveStringHumanValue(
  rawValue: string,
  valueLabel: string | undefined,
  options: Readonly<Record<string, string>> | undefined,
): { readonly value: string; readonly text: string } {
  const label = valueLabel ?? readOwnString(options, rawValue);
  const display = label?.trim() ? label : rawValue;
  const text = label && label !== rawValue ? `${label} (${rawValue})` : display;
  return { value: rawValue, text };
}

function resolveHumanValue(
  rawValue: string | readonly string[],
  structuredValueLabel: string | undefined,
  meta?: InputDescriptor,
): { readonly value: string | string[]; readonly text: string } {
  if (typeof rawValue === "string") {
    return resolveStringHumanValue(
      rawValue,
      structuredValueLabel,
      meta?.options,
    );
  }
  const options = meta?.options;
  const mapped = options
    ? rawValue.map((entry) => readOwnString(options, entry) ?? entry)
    : [...rawValue];
  return {
    value: [...rawValue],
    text: structuredValueLabel ?? mapped.join(", "),
  };
}

function parseRawInputValue(raw: unknown): {
  readonly rawValue: string | readonly string[];
  readonly structured: StructuredInputValue | null;
} | null {
  if (typeof raw === "string") {
    return { rawValue: raw, structured: null };
  }
  if (Array.isArray(raw) && raw.every((x) => typeof x === "string")) {
    return { rawValue: raw, structured: null };
  }
  const parsed = StructuredInputValueSchema.safeParse(raw);
  if (!parsed.success) return null;
  return { rawValue: parsed.data.value, structured: parsed.data };
}

function resolveInputLabel(
  key: string,
  structured: StructuredInputValue | null,
  meta?: InputDescriptor,
): string {
  const fromStructured = structured?.label?.trim();
  if (fromStructured) return fromStructured;
  const fromMeta = meta?.label.trim();
  return fromMeta || key;
}

function normalizeInputEntry(
  key: string,
  raw: unknown,
  meta?: InputDescriptor,
): FeedbackItem | null {
  const parsed = parseRawInputValue(raw);
  if (!parsed) return null;
  const { rawValue, structured } = parsed;
  const label = resolveInputLabel(key, structured, meta);
  const pageId = structured?.pageId ?? meta?.pageId;
  const kind = resolveInputKind(rawValue, structured?.kind, meta);
  const { value, text } = resolveHumanValue(
    rawValue,
    structured?.valueLabel,
    meta,
  );
  const item: FeedbackItem = {
    id: `input-${key}`,
    kind,
    label,
    value,
    text,
  };
  if (pageId) item.pageId = pageId;
  return item;
}

function buildSubmissionFeedbackItems(options: {
  readonly notes: readonly OverlayNote[];
  readonly inputs: Readonly<Record<string, unknown>>;
  readonly inputMeta: Readonly<Record<string, InputDescriptor>>;
  readonly resolveAttachments: (
    attachments: readonly OverlayAttachment[],
  ) => ProtocolAttachment[];
}): FeedbackItem[] {
  const { notes, inputs, inputMeta, resolveAttachments } = options;
  const items: FeedbackItem[] = [];
  for (const note of notes) {
    const attachments = resolveAttachments(note.attachments);
    const item: FeedbackItem = {
      id: note.id,
      kind: "note",
      text: note.text,
      anchor: overlayAnchorToProtocol(note.anchor),
    };
    if (note.anchor.pageId) item.pageId = note.anchor.pageId;
    if (typeof note.revision === "number") item.revision = note.revision;
    if (attachments.length > 0) item.attachments = attachments;
    items.push(item);
  }
  for (const [key, val] of Object.entries(inputs)) {
    const meta = Object.hasOwn(inputMeta, key) ? inputMeta[key] : undefined;
    const item = normalizeInputEntry(key, val, meta);
    if (item) items.push(item);
  }
  return items;
}

export function resolveRevisionNumber(
  ctx: ServerRouteContext,
  targetId: string,
  pageId?: string,
): number {
  const artifact = ctx.store.getArtifact(targetId);
  if (artifact) return artifact.currentRevision;
  const collection = ctx.store.getCollection(targetId);
  if (!collection) return 1;
  if (collection.providerId === "collection") {
    const matched = pageId
      ? collection.pages.find((p) => p.id === pageId)
      : collection.pages[0];
    const backing = matched ? ctx.store.getArtifact(matched.artifactId) : null;
    if (backing) return backing.currentRevision;
  }
  return collection.round;
}

export function toProtocolAttachments(
  ctx: ServerRouteContext,
  targetId: string,
  items: readonly OverlayAttachment[],
): ProtocolAttachment[] {
  const out: ProtocolAttachment[] = [];
  for (const item of items) {
    const existing = ctx.store.getAttachment(targetId, item.id);
    if (existing) out.push(existing);
  }
  return out;
}

export async function handleCreateNote(
  ctx: ServerRouteContext,
  targetId: string,
): Promise<void> {
  const input = CreateNoteBodySchema.parse(await readJsonBody(ctx.req));
  const sidecar = ensureOverlayItemSeqs(ctx.store, targetId);
  const now = new Date().toISOString();
  const normalizedAnchor = normalizeOverlayAnchor(input.anchor);
  const revision =
    input.revision ??
    resolveRevisionNumber(ctx, targetId, normalizedAnchor.pageId);
  const note: OverlayNote = {
    id: `note-${randomUUID().slice(0, 12)}`,
    seq: sidecar.nextSeq,
    revision,
    anchor: normalizedAnchor,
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

export async function handleUpdateNote(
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

export function handleDeleteNote(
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

export async function handleMergeInputs(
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

function buildUploadedAssetMeta(opts: {
  readonly input: ReturnType<typeof JsonAssetUploadBodySchema.parse>;
  readonly fileName: string;
  readonly absPath: string;
  readonly buf: Buffer;
}): AssetMeta {
  const { input, fileName, absPath, buf } = opts;
  const parsed = input.mimeType.startsWith("image/")
    ? readImageDimensions(buf)
    : null;
  if (parsed) rememberImageDimensions(absPath, parsed);
  return {
    kind: input.kind,
    fileName,
    width: input.width > 0 ? input.width : (parsed?.width ?? 0),
    height: input.height > 0 ? input.height : (parsed?.height ?? 0),
    ...(input.scene === undefined ? {} : { scene: input.scene }),
  };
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
  const meta = buildUploadedAssetMeta({ input, fileName, absPath, buf });
  const sidecar = readOverlaySidecar(ctx.store, targetId);
  writeOverlaySidecar(ctx.store, targetId, {
    ...sidecar,
    assetMeta: { ...sidecar.assetMeta, [id]: meta },
  });
  sendJson(ctx.res, 201, protocolAttachmentToOverlay(canonical, meta));
}

export async function handleUploadAsset(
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
  const saved = ctx.store.saveAttachment(targetId, canonical);
  const dims = resolveAttachmentImageDims(ctx.store.stateDir, saved);
  if (dims) {
    const sidecar = readOverlaySidecar(ctx.store, targetId);
    const meta: AssetMeta = {
      kind: saved.kind,
      fileName: saved.name,
      width: dims.width,
      height: dims.height,
    };
    writeOverlaySidecar(ctx.store, targetId, {
      ...sidecar,
      assetMeta: { ...sidecar.assetMeta, [saved.id]: meta },
    });
  }
  sendJson(ctx.res, 201, {
    ...protocolAttachmentToOverlay(saved, undefined, { dims }),
    url: `/api/uploads/${encodeURIComponent(targetId)}/${encodeURIComponent(saved.id)}`,
  });
}

export function handleGetAsset(
  ctx: ServerRouteContext,
  targetId: string,
  fileOrId: string,
): Promise<void> {
  const all = ctx.store.listAttachments(targetId);
  const match =
    all.find((a) => a.id === fileOrId) ??
    all.find((a) => a.name === fileOrId) ??
    all.find((a) => path.posix.basename(a.path) === fileOrId);
  if (!match) {
    sendError(ctx.res, 404, "Attachment not found.");
    return Promise.resolve();
  }
  return sendContainedFile(ctx.res, {
    req: ctx.req,
    rootDir: ctx.store.stateDir,
    relPath: match.path,
    mimeType: match.mimeType,
    fileName: match.name,
    cors: true,
  });
}

export async function handleCreateSubmission(
  ctx: ServerRouteContext,
  targetId: string,
): Promise<void> {
  const input = CreateSubmissionBodySchema.parse(await readJsonBody(ctx.req));
  const sidecar = readOverlaySidecar(ctx.store, targetId);
  const pendingNotes = sidecar.notes.filter((n) => !n.submittedIn);
  const chosenNotes = input.noteIds
    ? pendingNotes.filter((n) => input.noteIds?.includes(n.id))
    : pendingNotes;
  const attachments = toProtocolAttachments(ctx, targetId, input.attachments);
  const allowed = await validateCollectionSubmission({
    ctx,
    targetId,
    intent: input.intent,
    summary: input.summary,
    noteCount: chosenNotes.length,
    inputs: { ...sidecar.inputs },
    attachmentCount: attachments.length,
  });
  if (!allowed) return;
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
      chosenSet.has(n.id)
        ? {
            ...n,
            draft: false,
            submittedIn: batch.id,
            attachments: stripAttachmentScenes(n.attachments),
          }
        : n,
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
  await notifyCollectionFeedbackSubmitted(ctx, targetId, batch);
  sendJson(ctx.res, 201, { submission, feedback });
}
