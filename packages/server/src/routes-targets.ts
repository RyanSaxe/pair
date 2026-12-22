import { createReadStream, statSync } from "node:fs";
import path from "node:path";
import { isEnoent } from "./fs-utils.ts";
import { validateHtmlContent } from "./html.ts";
import { HttpError, readJsonBody, sendError, sendJson } from "./http-utils.ts";
import {
  formatThreadRunId,
  recordWakeMilestoneIfLive,
  updateTargetStatus,
} from "./live-status.ts";
import {
  TargetStatusUpdateInputSchema,
  markThreadActiveForReview,
} from "./overlay-store.ts";
import {
  computeArtifactLiveness,
  createTargetNotification,
  decodeSegment,
  dispatchRouteRules,
} from "./routes-system.ts";
import type { RouteRule, ServerRouteContext } from "./routes-system.ts";
import {
  AddThreadMessageInputSchema,
  AgreeThreadInputSchema,
  CreateFeedbackInputSchema,
  CreateThreadInputSchema,
  LeaseHeartbeatInputSchema,
  ReplyFeedbackInputSchema,
} from "./storage.ts";
import {
  buildThreadSearchDocument,
  listEnrichedThreads,
  resolveThreadMeta,
  shouldIndexThread,
} from "./thread-meta.ts";
import {
  formatNewThreadWakeMessage,
  handleReviewerThreadReplyEffects,
  markThreadNotificationsRead,
  persistThreadMessageDelivery,
  wakeResultToDeliveryReceipt,
  wakeTargetWithMessage,
} from "./thread-wake.ts";
import { handleBinaryUpload } from "./uploads.ts";

async function handleLeaseHeartbeat(
  ctx: ServerRouteContext,
  rawTargetId: string,
): Promise<void> {
  const targetId = decodeSegment(rawTargetId);
  const raw = await readJsonBody(ctx.req);
  const input = LeaseHeartbeatInputSchema.parse(raw);
  const result = ctx.store.heartbeatLease(targetId, input);
  if (!result) {
    sendError(ctx.res, 404, "Target not found.");
    return;
  }
  if (result.targetKind === "artifact") {
    const artifact = ctx.store.getArtifact(targetId);
    if (artifact) {
      if (!ctx.store.isPluginManagedPageArtifact(artifact.id)) {
        ctx.indexDb.upsertDocument(
          ctx.store.buildArtifactSearchDocument(artifact),
        );
      }
      const liveness = await computeArtifactLiveness(
        artifact,
        ctx.upstreamTimeoutMs,
      );
      ctx.sse.broadcast("artifact:updated", { artifact, liveness });
      sendJson(ctx.res, 200, { ...result, liveness });
      return;
    }
  }
  const collection = ctx.store.getCollection(targetId);
  if (collection) {
    ctx.indexDb.upsertDocument(
      ctx.store.buildCollectionSearchDocument(collection),
    );
    ctx.sse.broadcast("collection:updated", {
      collection,
      liveness: result.liveness,
    });
  }
  sendJson(ctx.res, 200, result);
}

async function handleTargetUpload(
  ctx: ServerRouteContext,
  rawTargetId: string,
): Promise<void> {
  const targetId = decodeSegment(rawTargetId);
  const queryName =
    ctx.url.searchParams.get("filename") ??
    ctx.url.searchParams.get("name") ??
    undefined;
  const attachment = await handleBinaryUpload({
    req: ctx.req,
    stateDir: ctx.store.stateDir,
    targetId,
    filename: queryName,
    maxBytes: ctx.maxUploadBytes,
  });
  ctx.store.saveAttachment(targetId, attachment);
  const url = `/api/uploads/${encodeURIComponent(targetId)}/${encodeURIComponent(attachment.id)}`;
  sendJson(ctx.res, 201, { attachment, url });
}

function handleDownloadUpload(
  ctx: ServerRouteContext,
  rawTargetId: string,
  rawAttachmentId: string,
): Promise<void> {
  const targetId = decodeSegment(rawTargetId);
  const attachmentId = decodeSegment(rawAttachmentId);
  const attachment = ctx.store.getAttachment(targetId, attachmentId);
  if (!attachment) {
    sendError(ctx.res, 404, "Attachment not found.");
    return Promise.resolve();
  }
  const absPath = path.resolve(ctx.store.stateDir, attachment.path);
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
    "Content-Type": attachment.mimeType,
    "Content-Length": size,
    "Content-Disposition": `inline; filename="${attachment.name}"`,
    "Cache-Control": "private, max-age=3600",
  });
  return new Promise((resolve, reject) => {
    const stream = createReadStream(absPath);
    stream.on("end", resolve);
    stream.on("error", reject);
    stream.pipe(ctx.res);
  });
}

function handleListAllThreads(ctx: ServerRouteContext): void {
  sendJson(ctx.res, 200, { threads: listEnrichedThreads(ctx.store) });
}

function handleListThreads(ctx: ServerRouteContext, rawTargetId: string): void {
  const targetId = decodeSegment(rawTargetId);
  sendJson(ctx.res, 200, { threads: ctx.store.listThreads(targetId) });
}

async function validateThreadMessageContentOrThrow(
  ctx: ServerRouteContext,
  input: { readonly tsx?: string; readonly html?: string },
): Promise<void> {
  try {
    if (input.tsx !== undefined) {
      await ctx.tsxCompiler.compile(input.tsx, undefined, { kind: "reply" });
    }
    if (input.html !== undefined) {
      validateHtmlContent(input.html);
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    throw new HttpError(400, message);
  }
}

async function handleCreateThread(
  ctx: ServerRouteContext,
  rawTargetId: string,
): Promise<void> {
  const targetId = decodeSegment(rawTargetId);
  const raw = await readJsonBody(ctx.req);
  const input = CreateThreadInputSchema.parse(raw);
  assertAttachmentPathsContained(ctx.store.stateDir, input.attachments);
  await validateThreadMessageContentOrThrow(ctx, input);
  const thread = ctx.store.createThread(targetId, input);
  if (shouldIndexThread(thread)) {
    ctx.indexDb.upsertDocument(buildThreadSearchDocument(ctx.store, thread));
  }
  const firstMsg = thread.messages[0];
  if (firstMsg?.author === "reviewer") {
    const { result: wakeResult, hasLease } = await wakeTargetWithMessage(ctx, {
      targetId,
      thread,
      message: formatNewThreadWakeMessage({
        targetId,
        thread,
        text: firstMsg.text ?? "",
      }),
    });
    persistThreadMessageDelivery(ctx.store, targetId, {
      threadId: thread.id,
      thread,
      messageId: firstMsg.id,
      receipt: wakeResultToDeliveryReceipt(wakeResult, hasLease),
    });
    recordWakeMilestoneIfLive(ctx, targetId, {
      woke: wakeResult?.ok === true,
      threadId: thread.id,
    });
  } else if (firstMsg?.author === "agent") {
    const meta = resolveThreadMeta(ctx.store, thread);
    createTargetNotification(ctx, {
      targetId,
      title: thread.title ?? "Agent started a thread",
      summary: firstMsg.text ?? "New thread message",
      category: "reply",
      href: meta.href,
      fallbackHref: meta.fallbackHref,
      namespace: meta.namespace,
      providerId: meta.providerId,
    });
  }
  ctx.sse.broadcast("thread:updated", { targetId, thread });
  sendJson(ctx.res, 201, { thread });
}

function handleAgentThreadReplyEffects(
  ctx: ServerRouteContext,
  options: {
    readonly targetId: string;
    readonly thread: ReturnType<
      ServerRouteContext["store"]["addThreadMessage"]
    >;
    readonly input: ReturnType<typeof AddThreadMessageInputSchema.parse>;
  },
): void {
  const { targetId, thread, input } = options;
  if (!thread || input.author !== "agent") return;
  const hasReplyBody = Boolean(input.text || input.html || input.tsx);
  if (hasReplyBody) {
    updateTargetStatus(ctx, targetId, {
      text: "Replied to thread",
      state: "done",
      runId: formatThreadRunId(thread.id),
      threadId: thread.id,
    });
    const meta = resolveThreadMeta(ctx.store, thread);
    createTargetNotification(ctx, {
      targetId,
      title: "Agent replied",
      summary: input.text ?? "Agent responded on thread",
      category: "reply",
      href: meta.href,
      fallbackHref: meta.fallbackHref,
      namespace: meta.namespace,
      providerId: meta.providerId,
    });
    return;
  }
  if (input.ack) {
    updateTargetStatus(ctx, targetId, {
      text: "Acknowledged",
      state: "done",
      runId: formatThreadRunId(thread.id),
      threadId: thread.id,
    });
  }
}

async function handleAddThreadMessage(
  ctx: ServerRouteContext,
  rawTargetId: string,
  rawThreadId: string,
): Promise<void> {
  const targetId = decodeSegment(rawTargetId);
  const threadId = decodeSegment(rawThreadId);
  const raw = await readJsonBody(ctx.req);
  const input = AddThreadMessageInputSchema.parse(raw);
  assertAttachmentPathsContained(ctx.store.stateDir, input.attachments);
  await validateThreadMessageContentOrThrow(ctx, input);
  const thread = ctx.store.addThreadMessage(targetId, threadId, input);
  if (!thread) {
    sendError(ctx.res, 404, "Thread not found.");
    return;
  }
  if (input.author === "reviewer") {
    const { result: wakeResult, hasLease } =
      await handleReviewerThreadReplyEffects(ctx, {
        targetId,
        thread,
        text: input.text ?? "",
        selectedOptionId: input.selectedOptionId,
      });
    persistThreadMessageDelivery(ctx.store, targetId, {
      threadId,
      thread,
      receipt: wakeResultToDeliveryReceipt(wakeResult, hasLease),
    });
    markThreadActiveForReview(ctx.store, targetId, thread);
    recordWakeMilestoneIfLive(ctx, targetId, {
      woke: wakeResult?.ok === true,
      threadId,
    });
  } else if (shouldIndexThread(thread)) {
    ctx.indexDb.upsertDocument(buildThreadSearchDocument(ctx.store, thread));
  }
  ctx.sse.broadcast("thread:updated", { targetId, thread });
  handleAgentThreadReplyEffects(ctx, { targetId, thread, input });
  sendJson(ctx.res, 200, { thread });
}

async function handleAgreeThread(
  ctx: ServerRouteContext,
  rawTargetId: string,
  rawThreadId: string,
): Promise<void> {
  const targetId = decodeSegment(rawTargetId);
  const threadId = decodeSegment(rawThreadId);
  const raw = await readJsonBody(ctx.req);
  const input = AgreeThreadInputSchema.parse(raw);
  const thread = ctx.store.agreeThread(targetId, threadId, input);
  if (!thread) {
    sendError(ctx.res, 404, "Thread not found.");
    return;
  }
  markThreadNotificationsRead(ctx, targetId, threadId);
  ctx.sse.broadcast("thread:updated", { targetId, thread });
  sendJson(ctx.res, 200, { thread });
}

function handleListFeedback(
  ctx: ServerRouteContext,
  rawTargetId: string,
): void {
  const targetId = decodeSegment(rawTargetId);
  sendJson(ctx.res, 200, { feedback: ctx.store.listFeedback(targetId) });
}

function assertAttachmentPathsContained(
  stateDir: string,
  attachments: readonly { readonly path: string }[] | undefined,
): void {
  if (!attachments || attachments.length === 0) return;
  const root = path.resolve(stateDir);
  const prefix = `${root}${path.sep}`;
  for (const att of attachments) {
    if (path.isAbsolute(att.path)) {
      throw new HttpError(
        400,
        "Attachment path must be relative to state directory.",
      );
    }
    const resolved = path.resolve(root, att.path);
    if (!resolved.startsWith(prefix)) {
      throw new HttpError(400, "Attachment path escapes state directory.");
    }
  }
}

async function handleCreateFeedback(
  ctx: ServerRouteContext,
  rawTargetId: string,
): Promise<void> {
  const targetId = decodeSegment(rawTargetId);
  const raw = await readJsonBody(ctx.req);
  const input = CreateFeedbackInputSchema.parse(raw);
  assertAttachmentPathsContained(ctx.store.stateDir, input.attachments);
  for (const item of input.items ?? []) {
    assertAttachmentPathsContained(ctx.store.stateDir, item.attachments);
  }
  const feedback = ctx.store.createFeedback(targetId, input);
  ctx.sse.broadcast("feedback:created", { targetId, feedback });
  sendJson(ctx.res, 201, { feedback });
}

async function handleReplyFeedback(
  ctx: ServerRouteContext,
  rawTargetId: string,
  rawBatchId: string,
): Promise<void> {
  const targetId = decodeSegment(rawTargetId);
  const batchId = decodeSegment(rawBatchId);
  const raw = await readJsonBody(ctx.req);
  const input = ReplyFeedbackInputSchema.parse(raw);
  const feedback = ctx.store.replyFeedback(targetId, batchId, input);
  if (!feedback) {
    sendError(ctx.res, 404, "Feedback batch not found.");
    return;
  }
  ctx.sse.broadcast("feedback:created", { targetId, feedback });
  createTargetNotification(ctx, {
    targetId,
    title: "Feedback replied",
    summary:
      input.summary ??
      input.text ??
      `Outcome: ${feedback.outcome ?? "acknowledged"}`,
    category: "reply",
    fragment: feedback.id,
  });
  sendJson(ctx.res, 200, { feedback });
}

async function handleUpdateTargetStatus(
  ctx: ServerRouteContext,
  rawTargetId: string,
): Promise<void> {
  const targetId = decodeSegment(rawTargetId);
  const raw = await readJsonBody(ctx.req);
  const input = TargetStatusUpdateInputSchema.parse(raw);
  const result = updateTargetStatus(ctx, targetId, {
    ...input,
    guardUnansweredThread: true,
  });
  sendJson(ctx.res, 200, {
    ok: true,
    ...(result.status ? { status: result.status } : {}),
    runs: result.runs,
    ...(result.warning ? { warning: result.warning } : {}),
  });
}

const TARGET_API_ROUTES: readonly RouteRule[] = [
  {
    methods: ["GET"],
    pattern: /^\/api\/threads$/,
    handle: (ctx) => handleListAllThreads(ctx),
  },
  {
    methods: ["POST"],
    pattern: /^\/api\/targets\/([^/]+)\/status$/,
    handle: (ctx, m) => handleUpdateTargetStatus(ctx, m[1] ?? ""),
  },
  {
    methods: ["POST"],
    pattern: /^\/api\/targets\/([^/]+)\/lease$/,
    handle: (ctx, m) => handleLeaseHeartbeat(ctx, m[1] ?? ""),
  },
  {
    methods: ["POST"],
    pattern: /^\/api\/targets\/([^/]+)\/uploads$/,
    handle: (ctx, m) => handleTargetUpload(ctx, m[1] ?? ""),
  },
  {
    methods: ["GET"],
    pattern: /^\/api\/uploads\/([^/]+)\/([^/]+)$/,
    handle: (ctx, m) => handleDownloadUpload(ctx, m[1] ?? "", m[2] ?? ""),
  },
  {
    methods: ["GET"],
    pattern: /^\/api\/targets\/([^/]+)\/threads$/,
    handle: (ctx, m) => handleListThreads(ctx, m[1] ?? ""),
  },
  {
    methods: ["POST"],
    pattern: /^\/api\/targets\/([^/]+)\/threads$/,
    handle: (ctx, m) => handleCreateThread(ctx, m[1] ?? ""),
  },
  {
    methods: ["POST"],
    pattern: /^\/api\/targets\/([^/]+)\/threads\/([^/]+)\/messages$/,
    handle: (ctx, m) => handleAddThreadMessage(ctx, m[1] ?? "", m[2] ?? ""),
  },
  {
    methods: ["POST"],
    pattern: /^\/api\/targets\/([^/]+)\/threads\/([^/]+)\/agree$/,
    handle: (ctx, m) => handleAgreeThread(ctx, m[1] ?? "", m[2] ?? ""),
  },
  {
    methods: ["GET"],
    pattern: /^\/api\/targets\/([^/]+)\/feedback$/,
    handle: (ctx, m) => handleListFeedback(ctx, m[1] ?? ""),
  },
  {
    methods: ["POST"],
    pattern: /^\/api\/targets\/([^/]+)\/feedback$/,
    handle: (ctx, m) => handleCreateFeedback(ctx, m[1] ?? ""),
  },
  {
    methods: ["POST"],
    pattern: /^\/api\/targets\/([^/]+)\/feedback\/([^/]+)\/reply$/,
    handle: (ctx, m) => handleReplyFeedback(ctx, m[1] ?? "", m[2] ?? ""),
  },
];

export function handleTargetApiRoutes(
  ctx: ServerRouteContext,
): Promise<boolean> {
  return dispatchRouteRules(ctx, TARGET_API_ROUTES);
}
