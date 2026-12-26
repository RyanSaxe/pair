import {
  OverlayAnchorSchema,
  OverlayAttachmentSchema,
  PinOffsetSchema,
  ReactionSchema,
  type Thread,
  applyPinOffsetToAnchor,
  buildThreadReviewPatch,
  deriveReopenThreadState,
} from "@ryansaxe/pair-protocol";
import { z } from "zod";
import { handleArchiveBatch } from "./archive-targets.ts";
import {
  isExplicitPreviewRequest,
  readJsonBody,
  sendError,
  sendJson,
} from "./http-utils.ts";
import { recordWakeMilestoneIfLive } from "./live-status.ts";
import {
  buildSnapshotSummaries,
  handleArchiveTarget,
  handlePingRun,
  handleWakeRetry,
} from "./overlay-actions.ts";
import {
  buildArtifactIndexEntries,
  enrichOverlayThread,
  listEnrichedOverlayThreads,
} from "./overlay-index.ts";
import { sendOverlaySse } from "./overlay-sse.ts";
import {
  handleCreateNote,
  handleCreateSubmission,
  handleDeleteNote,
  handleGetAsset,
  handleMergeInputs,
  handleUpdateNote,
  handleUploadAsset,
  resolveRevisionNumber,
  toProtocolAttachments,
} from "./overlay-submissions.ts";
import {
  notifyThreadCreated,
  notifyThreadReplied,
  notifyThreadResolved,
} from "./plugin-thread-hooks.ts";
import { decodeSegment } from "./routes-system.ts";
import type { ServerRouteContext } from "./routes-system.ts";
import {
  buildArtifactSnapshot,
  buildFeedbackState,
  markThreadActiveForReview,
  normalizeOverlayAnchor,
  overlayAnchorToProtocol,
  readOverlaySidecar,
  writeOverlaySidecar,
} from "./target-state.ts";
import {
  dispatchThreadWakeWithFastWait,
  findCachedThreadMessage,
  formatNewThreadWakeMessage,
  formatThreadReplyWakeMessage,
  indexAndMarkReplyRead,
  lookupClientRequest,
  markThreadNotificationsRead,
  persistCreatedThreadExtra,
  persistThreadMessageDelivery,
  rememberClientRequest,
  resolveReplyText,
} from "./thread-wake.ts";

const CreateOverlayThreadBodySchema = z.object({
  anchor: OverlayAnchorSchema,
  markdown: z.string().default(""),
  text: z.string().optional(),
  revision: z.number().int().positive().optional(),
  attachments: z.array(OverlayAttachmentSchema).default([]),
  includeInReview: z.boolean().default(true),
  clientRequestId: z.string().min(1).max(128).optional(),
});

const AddOverlayThreadMessageBodySchema = z.object({
  markdown: z.string().default(""),
  text: z.string().optional(),
  selectedOptionId: z.string().min(1).optional(),
  attachments: z.array(OverlayAttachmentSchema).default([]),
  clientRequestId: z.string().min(1).max(128).optional(),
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

async function handleCreateOverlayThread(
  ctx: ServerRouteContext,
  targetId: string,
): Promise<void> {
  const input = CreateOverlayThreadBodySchema.parse(
    await readJsonBody(ctx.req),
  );
  const reqKey = input.clientRequestId
    ? `${targetId}:create:${input.clientRequestId}`
    : null;
  const cached = lookupClientRequest(reqKey);
  if (cached && ctx.store.getThread(targetId, cached.threadId)) {
    const feedback = buildFeedbackState(ctx.store, targetId);
    const thread = feedback.threads.find((t) => t.id === cached.threadId);
    sendJson(ctx.res, 200, { thread, feedback });
    return;
  }
  const text = input.markdown || input.text || "";
  const normalizedAnchor = normalizeOverlayAnchor(input.anchor);
  const attachments = toProtocolAttachments(ctx, targetId, input.attachments);
  const thread = ctx.store.createThread(targetId, {
    ...(normalizedAnchor.pageId ? { pageId: normalizedAnchor.pageId } : {}),
    revision:
      input.revision ??
      resolveRevisionNumber(ctx, targetId, normalizedAnchor.pageId),
    anchor: overlayAnchorToProtocol(normalizedAnchor),
    author: "reviewer",
    text,
    ...(attachments.length > 0 ? { attachments } : {}),
  });
  const firstMsgId = thread.messages.at(-1)?.id;
  const { immediateReceipt, woke } = await dispatchThreadWakeWithFastWait(ctx, {
    targetId,
    thread,
    message: formatNewThreadWakeMessage({ targetId, thread, text }),
    messageId: firstMsgId,
    onBackgroundSettled: (settled) =>
      recordWakeMilestoneIfLive(ctx, targetId, {
        woke: settled.woke,
        threadId: thread.id,
      }),
  });
  persistCreatedThreadExtra(ctx.store, {
    targetId,
    threadId: thread.id,
    includeInReview: input.includeInReview,
    anchor: normalizedAnchor,
    firstMsgId,
    delivery: immediateReceipt,
  });
  recordWakeMilestoneIfLive(ctx, targetId, {
    woke,
    threadId: thread.id,
  });
  const feedback = buildFeedbackState(ctx.store, targetId);
  const overlayThread = feedback.threads.find((t) => t.id === thread.id);
  ctx.sse.broadcast("thread:updated", { targetId, thread });
  await notifyThreadCreated(ctx, {
    targetId,
    thread,
    message: thread.messages[0],
  });
  rememberClientRequest(reqKey, { threadId: thread.id });
  sendJson(ctx.res, 201, { thread: overlayThread, feedback });
}

function sendReplyResponse(
  ctx: ServerRouteContext,
  opts: {
    readonly targetId: string;
    readonly threadId: string;
    readonly thread: Thread;
    readonly message: Thread["messages"][number] | undefined;
    readonly enriched?: boolean;
  },
): void {
  const feedback = buildFeedbackState(ctx.store, opts.targetId);
  if (opts.enriched) {
    sendJson(ctx.res, 200, {
      thread: enrichOverlayThread(ctx.store, opts.thread),
      message: opts.message,
      feedback,
    });
    return;
  }
  const overlayThread = feedback.threads.find((t) => t.id === opts.threadId);
  sendJson(ctx.res, 200, {
    thread: overlayThread,
    message: overlayThread?.messages.at(-1),
    feedback,
  });
}

async function finalizeReviewerThreadReply(options: {
  readonly ctx: ServerRouteContext;
  readonly targetId: string;
  readonly threadId: string;
  readonly updated: Thread;
  readonly text: string;
  readonly selectedOptionId?: string;
  readonly reqKey: string | null;
  readonly enriched?: boolean;
}): Promise<void> {
  const { ctx, targetId, threadId, updated, text, selectedOptionId } = options;
  const latestMsg = updated.messages.at(-1);
  const messageId = latestMsg?.id;
  indexAndMarkReplyRead(ctx, { targetId, thread: updated });
  const { immediateReceipt, woke } = await dispatchThreadWakeWithFastWait(ctx, {
    targetId,
    thread: updated,
    message: formatThreadReplyWakeMessage({
      targetId,
      thread: updated,
      text,
      selectedOptionId,
    }),
    messageId,
    onBackgroundSettled: (s) =>
      recordWakeMilestoneIfLive(ctx, targetId, { woke: s.woke, threadId }),
  });
  persistThreadMessageDelivery(ctx.store, targetId, {
    threadId,
    thread: updated,
    messageId,
    receipt: immediateReceipt,
  });
  markThreadActiveForReview(ctx.store, targetId, updated);
  recordWakeMilestoneIfLive(ctx, targetId, { woke, threadId });
  ctx.sse.broadcast("thread:updated", { targetId, thread: updated });
  await notifyThreadReplied(ctx, {
    targetId,
    thread: updated,
    message: latestMsg,
  });
  rememberClientRequest(options.reqKey, { threadId, messageId });
  sendReplyResponse(ctx, {
    targetId,
    threadId,
    thread: updated,
    message: latestMsg,
    enriched: options.enriched,
  });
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
  const reqKey = input.clientRequestId
    ? `${targetId}:reply:${threadId}:${input.clientRequestId}`
    : null;
  const cachedMsg = findCachedThreadMessage(existing, reqKey);
  if (cachedMsg) {
    sendReplyResponse(ctx, {
      targetId,
      threadId,
      thread: existing,
      message: cachedMsg,
      enriched,
    });
    return;
  }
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
  await finalizeReviewerThreadReply({
    ctx,
    targetId,
    threadId,
    updated,
    text,
    selectedOptionId: input.selectedOptionId,
    reqKey,
    enriched,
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

async function finalizeUpdatedOverlayThread(options: {
  readonly ctx: ServerRouteContext;
  readonly targetId: string;
  readonly threadId: string;
  readonly input: UpdateOverlayThreadInput;
  readonly wasResolved: boolean;
}): Promise<void> {
  const { ctx, targetId, threadId, input, wasResolved } = options;
  const thread = ctx.store.getThread(targetId, threadId);
  const isResolvedNow = thread?.state === "resolved";
  persistUpdatedThreadSidecar({
    ctx,
    targetId,
    threadId,
    input,
    isResolvedNow,
  });
  const feedback = buildFeedbackState(ctx.store, targetId);
  ctx.sse.broadcast("thread:updated", { targetId, thread, metadataOnly: true });
  if (thread && input.resolved !== undefined && wasResolved !== isResolvedNow) {
    await notifyThreadResolved(ctx, {
      targetId,
      thread,
      resolved: isResolvedNow,
    });
  }
  sendJson(ctx.res, 200, {
    thread: feedback.threads.find((t) => t.id === threadId),
    enrichedThread: thread ? enrichOverlayThread(ctx.store, thread) : undefined,
    feedback,
  });
}

async function handleUpdateOverlayThread(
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
  const wasResolved =
    ctx.store.getThread(targetId, threadId)?.state === "resolved";
  if (!applyThreadStatePatch({ ctx, targetId, threadId, input })) {
    sendError(ctx.res, 404, "Thread not found.");
    return;
  }
  await finalizeUpdatedOverlayThread({
    ctx,
    targetId,
    threadId,
    input,
    wasResolved,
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

const TARGET_ARTIFACTS_PREFIX = "/__pair/api/artifacts/";
const NOTE_ID_RE = /^\/notes\/([^/]+)$/;
const THREAD_ID_RE = /^\/threads\/([^/]+)$/;
const THREAD_MSG_RE = /^\/threads\/([^/]+)\/messages$/;
const CROSS_TARGET_REPLY_RE =
  /^\/__pair\/api\/threads\/([^/]+)\/([^/]+)\/reply$/;
const ASSET_ID_RE = /^\/assets\/([^/]+)$/;

function parseOverlayTargetPath(
  pathname: string,
): { targetId: string; subPath: string } | null {
  if (!pathname.startsWith(TARGET_ARTIFACTS_PREFIX)) {
    return null;
  }
  const rest = pathname.slice(TARGET_ARTIFACTS_PREFIX.length);
  const slash = rest.indexOf("/");
  if (slash <= 0) return null;
  const targetId = decodeSegment(rest.slice(0, slash));
  const subPath = rest.slice(slash);
  return { targetId, subPath };
}

const OVERLAY_GET_HANDLERS: Readonly<
  Record<string, (ctx: ServerRouteContext, targetId: string) => void>
> = {
  "/state": (ctx, targetId) => {
    sendJson(ctx.res, 200, buildArtifactSnapshot(ctx.store, targetId));
  },
  "/feedback": (ctx, targetId) => {
    sendJson(ctx.res, 200, buildFeedbackState(ctx.store, targetId));
  },
  "/snapshots": (ctx, targetId) => {
    const pageId = ctx.url.searchParams.get("pageId") ?? undefined;
    const route = ctx.url.searchParams.get("route") ?? undefined;
    sendJson(ctx.res, 200, {
      snapshots: buildSnapshotSummaries(ctx.store, targetId, {
        pageId,
        route,
        resolvePluginSnapshots: (collection) =>
          ctx.plugins
            .getPlugin(collection.providerId)
            ?.getCollectionSnapshots?.({ collection, pageId, route }),
      }),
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
  "/submissions": handleCreateSubmission,
  "/wake-retry": handleWakeRetry,
  "/ping-run": handlePingRun,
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
    sendJson(ctx.res, 200, { threads: listEnrichedOverlayThreads(ctx.store) });
    return true;
  }
  if (ctx.method === "POST") {
    if (ctx.pathname === "/__pair/api/targets/archive-batch") {
      await handleArchiveBatch(ctx);
      return true;
    }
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
