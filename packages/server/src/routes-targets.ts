import { createReadStream, statSync } from "node:fs";
import path from "node:path";
import { isEnoent } from "./fs-utils.ts";
import { readJsonBody, sendError, sendJson } from "./http-utils.ts";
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
      ctx.indexDb.upsertDocument(
        ctx.store.buildArtifactSearchDocument(artifact),
      );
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

function handleListThreads(ctx: ServerRouteContext, rawTargetId: string): void {
  const targetId = decodeSegment(rawTargetId);
  sendJson(ctx.res, 200, { threads: ctx.store.listThreads(targetId) });
}

async function handleCreateThread(
  ctx: ServerRouteContext,
  rawTargetId: string,
): Promise<void> {
  const targetId = decodeSegment(rawTargetId);
  const raw = await readJsonBody(ctx.req);
  const input = CreateThreadInputSchema.parse(raw);
  const thread = ctx.store.createThread(targetId, input);
  ctx.sse.broadcast("thread:updated", { targetId, thread });
  const firstMsg = thread.messages[0];
  const isAgent = firstMsg?.author === "agent";
  createTargetNotification(ctx, {
    targetId,
    title: isAgent ? "Agent started a thread" : "New review thread",
    summary: firstMsg?.text ?? "New thread message",
    category: isAgent ? "reply" : "feedback",
    fragment: thread.id,
  });
  sendJson(ctx.res, 201, { thread });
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
  const thread = ctx.store.addThreadMessage(targetId, threadId, input);
  if (!thread) {
    sendError(ctx.res, 404, "Thread not found.");
    return;
  }
  ctx.sse.broadcast("thread:updated", { targetId, thread });
  if (input.author === "agent") {
    createTargetNotification(ctx, {
      targetId,
      title: "Agent replied",
      summary: input.text ?? "Agent responded on thread",
      category: "reply",
      fragment: thread.id,
    });
  }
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

async function handleCreateFeedback(
  ctx: ServerRouteContext,
  rawTargetId: string,
): Promise<void> {
  const targetId = decodeSegment(rawTargetId);
  const raw = await readJsonBody(ctx.req);
  const input = CreateFeedbackInputSchema.parse(raw);
  const feedback = ctx.store.createFeedback(targetId, input);
  ctx.sse.broadcast("feedback:created", { targetId, feedback });
  createTargetNotification(ctx, {
    targetId,
    title: "Feedback submitted",
    summary: feedback.summary ?? `${feedback.items.length} feedback item(s)`,
    category: "feedback",
    fragment: feedback.id,
  });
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
    summary: `Outcome: ${feedback.outcome ?? "acknowledged"}`,
    category: "reply",
    fragment: feedback.id,
  });
  sendJson(ctx.res, 200, { feedback });
}

const TARGET_API_ROUTES: readonly RouteRule[] = [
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
