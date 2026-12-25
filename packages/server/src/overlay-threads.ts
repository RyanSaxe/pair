import {
  OverlayAnchorSchema,
  OverlayAttachmentSchema,
  PinOffsetSchema,
  ReactionSchema,
  applyPinOffsetToAnchor,
  buildThreadReviewPatch,
  deriveReopenThreadState,
} from "@ryansaxe/pair-protocol";
import { z } from "zod";
import {
  isExplicitPreviewRequest,
  readJsonBody,
  sendError,
  sendJson,
} from "./http-utils.ts";
import { recordWakeMilestoneIfLive } from "./live-status.ts";
import { enrichOverlayThread } from "./overlay-index.ts";
import {
  resolveRevisionNumber,
  toProtocolAttachments,
} from "./overlay-submissions.ts";
import type { ServerRouteContext } from "./routes-system.ts";
import {
  buildFeedbackState,
  markThreadActiveForReview,
  normalizeOverlayAnchor,
  overlayAnchorToProtocol,
  readOverlaySidecar,
  writeOverlaySidecar,
} from "./target-state.ts";
import {
  formatNewThreadWakeMessage,
  handleReviewerThreadReplyEffects,
  markThreadNotificationsRead,
  persistThreadMessageDelivery,
  resolveReplyText,
  wakeResultToDeliveryReceipt,
  wakeTargetWithMessage,
} from "./thread-wake.ts";

const CreateOverlayThreadBodySchema = z.object({
  anchor: OverlayAnchorSchema,
  markdown: z.string().default(""),
  text: z.string().optional(),
  revision: z.number().int().positive().optional(),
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
  pinOffset: PinOffsetSchema.optional(),
});

type UpdateOverlayThreadInput = z.output<typeof UpdateOverlayThreadBodySchema>;

function persistCreatedThreadExtra(options: {
  readonly ctx: ServerRouteContext;
  readonly targetId: string;
  readonly threadId: string;
  readonly includeInReview: boolean;
  readonly anchor: ReturnType<typeof normalizeOverlayAnchor>;
  readonly firstMsgId?: string;
  readonly delivery: ReturnType<typeof wakeResultToDeliveryReceipt>;
}): void {
  const {
    ctx,
    targetId,
    threadId,
    includeInReview,
    anchor,
    firstMsgId,
    delivery,
  } = options;
  const sidecar = readOverlaySidecar(ctx.store, targetId);
  const prevExtra = sidecar.threadExtras[threadId] ?? {};
  const seq = prevExtra.seq ?? sidecar.nextSeq;
  const nextSeq =
    prevExtra.seq === undefined
      ? Math.max(sidecar.nextSeq, seq + 1)
      : sidecar.nextSeq;
  writeOverlaySidecar(ctx.store, targetId, {
    ...sidecar,
    lastEventId: sidecar.lastEventId + 1,
    nextSeq,
    threadExtras: {
      ...sidecar.threadExtras,
      [threadId]: {
        ...prevExtra,
        seq,
        includeInReview,
        anchor,
        ...(firstMsgId
          ? { messageDeliveries: { [firstMsgId]: delivery } }
          : {}),
      },
    },
  });
}

export async function handleCreateOverlayThread(
  ctx: ServerRouteContext,
  targetId: string,
): Promise<void> {
  const input = CreateOverlayThreadBodySchema.parse(
    await readJsonBody(ctx.req),
  );
  const text = input.markdown || input.text || "";
  const normalizedAnchor = normalizeOverlayAnchor(input.anchor);
  const attachments = toProtocolAttachments(ctx, targetId, input.attachments);
  const thread = ctx.store.createThread(targetId, {
    revision:
      input.revision ??
      resolveRevisionNumber(ctx, targetId, normalizedAnchor.pageId),
    anchor: overlayAnchorToProtocol(normalizedAnchor),
    author: "reviewer",
    text,
    ...(attachments.length > 0 ? { attachments } : {}),
  });
  const { result: wakeResult, hasLease } = await wakeTargetWithMessage(ctx, {
    targetId,
    thread,
    message: formatNewThreadWakeMessage({ targetId, thread, text }),
  });
  persistCreatedThreadExtra({
    ctx,
    targetId,
    threadId: thread.id,
    includeInReview: input.includeInReview,
    anchor: normalizedAnchor,
    firstMsgId: thread.messages.at(-1)?.id,
    delivery: wakeResultToDeliveryReceipt(wakeResult, hasLease),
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

export async function handleAddOverlayThreadMessage(options: {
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
      thread: enrichOverlayThread(ctx.store, updated),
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

function applyThreadStatePatch(options: {
  ctx: ServerRouteContext;
  targetId: string;
  threadId: string;
  input: UpdateOverlayThreadInput;
}): boolean {
  const { ctx, targetId, threadId, input } = options;
  const current = ctx.store.getThread(targetId, threadId);
  if (!current) return false;
  if (input.resolved !== undefined) {
    ctx.store.updateThreadState(
      targetId,
      threadId,
      input.resolved ? "resolved" : deriveReopenThreadState(current.messages),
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

function hasThreadPatchMutation(input: UpdateOverlayThreadInput): boolean {
  return (
    input.includeInReview !== undefined ||
    input.resolved !== undefined ||
    input.unread !== undefined ||
    input.toggleReaction !== undefined ||
    input.pinOffset !== undefined
  );
}

function sendPreviewThreadSnapshot(
  ctx: ServerRouteContext,
  targetId: string,
  threadId: string,
): void {
  const existing = ctx.store.getThread(targetId, threadId);
  if (!existing) {
    sendError(ctx.res, 404, "Thread not found.");
    return;
  }
  const feedback = buildFeedbackState(ctx.store, targetId);
  sendJson(ctx.res, 200, {
    thread: feedback.threads.find((t) => t.id === threadId),
    enrichedThread: enrichOverlayThread(ctx.store, existing),
    feedback,
  });
}

function persistUpdatedThreadSidecar(options: {
  readonly ctx: ServerRouteContext;
  readonly targetId: string;
  readonly threadId: string;
  readonly input: UpdateOverlayThreadInput;
  readonly isResolvedNow: boolean;
}): void {
  const { ctx, targetId, threadId, input, isResolvedNow } = options;
  const sidecar = readOverlaySidecar(ctx.store, targetId);
  const prevExtra = sidecar.threadExtras[threadId] ?? {};
  const nextAnchor =
    input.pinOffset && prevExtra.anchor
      ? applyPinOffsetToAnchor(prevExtra.anchor, input.pinOffset)
      : prevExtra.anchor;
  const reviewPatch = buildThreadReviewPatch({
    prev: prevExtra,
    resolved: input.resolved,
    toggleReaction: Boolean(input.toggleReaction),
    includeInReview: input.includeInReview,
    nowIso: new Date().toISOString(),
    isResolvedNow,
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
      },
    },
  });
}

export async function handleUpdateOverlayThread(
  ctx: ServerRouteContext,
  targetId: string,
  threadId: string,
): Promise<void> {
  const rawInput = UpdateOverlayThreadBodySchema.parse(
    await readJsonBody(ctx.req),
  );
  const isPreview = isExplicitPreviewRequest(ctx.req, ctx.url);
  const input = isPreview ? { ...rawInput, unread: undefined } : rawInput;
  if (isPreview && !hasThreadPatchMutation(input)) {
    sendPreviewThreadSnapshot(ctx, targetId, threadId);
    return;
  }
  if (
    input.toggleReaction &&
    !applyReaction(ctx, targetId, {
      threadId,
      toggleReaction: input.toggleReaction,
    })
  ) {
    sendError(ctx.res, 404, "Thread message not found.");
    return;
  }
  if (!applyThreadStatePatch({ ctx, targetId, threadId, input })) {
    sendError(ctx.res, 404, "Thread not found.");
    return;
  }
  const thread = ctx.store.getThread(targetId, threadId);
  persistUpdatedThreadSidecar({
    ctx,
    targetId,
    threadId,
    input,
    isResolvedNow: thread?.state === "resolved",
  });
  const feedback = buildFeedbackState(ctx.store, targetId);
  ctx.sse.broadcast("thread:updated", { targetId, thread, metadataOnly: true });
  sendJson(ctx.res, 200, {
    thread: feedback.threads.find((t) => t.id === threadId),
    enrichedThread: thread ? enrichOverlayThread(ctx.store, thread) : undefined,
    feedback,
  });
}

export function handleDeleteOverlayThread(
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
