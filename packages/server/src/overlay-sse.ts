/**
 * Typed overlay SSE bridge: translates typed SseBroker broadcasts into
 * per-target overlay frames with frame deduplication across sibling clients.
 */
import type { LivenessState } from "@ryansaxe/pair-protocol";
import type {
  OverlayOutlineConfig,
  ServerEvent,
} from "@ryansaxe/pair-protocol/overlay-types";
import { parsePositiveInt } from "./http-utils.ts";
import type { ServerRouteContext } from "./routes-system.ts";
import {
  buildArtifactOutlineConfig,
  buildCollectionOutline,
} from "./routes-views.ts";
import type { SseBroadcastArgs, SseBroker, SseEventMap } from "./sse.ts";
import {
  buildArtifactSnapshot,
  buildFeedbackState,
  protocolMessageToOverlay,
  readOverlaySidecar,
} from "./target-state.ts";

function resolveViewedRevision(ctx: ServerRouteContext): number | undefined {
  const direct = parsePositiveInt(ctx.url.searchParams.get("rev"));
  if (direct !== undefined) return direct;
  const referer = ctx.req.headers.referer;
  if (typeof referer !== "string" || !referer) return undefined;
  try {
    return parsePositiveInt(new URL(referer).searchParams.get("rev"));
  } catch {
    return undefined;
  }
}

function latestAgentReplyMessage(
  ctx: ServerRouteContext,
  targetId: string,
  threadId: string,
) {
  const stored = ctx.store.getThread(targetId, threadId);
  const latest = stored?.messages.at(-1);
  if (!stored || latest?.author !== "agent") return null;
  if (!latest.text && !latest.html && !latest.tsx) return null;
  return stored.messages.slice(0, -1).some((m) => m.author === "reviewer")
    ? latest
    : null;
}

function forwardThreadUpdated(options: {
  readonly ctx: ServerRouteContext;
  readonly targetId: string;
  readonly data: SseEventMap["thread:updated"];
  readonly writeEvent: (ev: ServerEvent) => void;
}): void {
  const { ctx, targetId, data, writeEvent } = options;
  if (data.targetId !== targetId) {
    writeEvent({ type: "inbox_changed", targetId: data.targetId });
    return;
  }
  writeEvent({
    type: "feedback",
    feedback: buildFeedbackState(ctx.store, targetId),
  });
  if (data.metadataOnly || !data.thread?.id) return;
  const latest = latestAgentReplyMessage(ctx, targetId, data.thread.id);
  if (!latest) return;
  const sidecar = readOverlaySidecar(ctx.store, targetId);
  writeEvent({
    type: "thread_reply",
    threadId: data.thread.id,
    message: protocolMessageToOverlay(latest, sidecar.assetMeta),
  });
}

function forwardFeedbackCreated(options: {
  readonly ctx: ServerRouteContext;
  readonly targetId: string;
  readonly data: SseEventMap["feedback:created"];
  readonly writeEvent: (ev: ServerEvent) => void;
}): void {
  const { ctx, targetId, data, writeEvent } = options;
  if (data.targetId !== targetId) return;
  const feedback = buildFeedbackState(ctx.store, targetId);
  writeEvent({ type: "feedback", feedback });
  if (data.silent || !data.feedback?.id) return;
  const sub = feedback.submissions.find((s) => s.id === data.feedback?.id);
  if (sub?.reply) {
    writeEvent({
      type: "reply_feedback",
      submissionId: sub.id,
      reply: sub.reply,
    });
  }
}

function resolveCollectionUpdateRevision(
  ctx: ServerRouteContext,
  collectionId: string,
  rawRev: number | undefined,
): number {
  const stored = ctx.store.getCollection(collectionId);
  const baseRev = rawRev ?? stored?.round ?? 1;
  if (stored?.providerId !== "collection") return baseRev;
  let maxRev = baseRev;
  for (const page of stored.pages) {
    const rev = ctx.store.getArtifact(page.artifactId)?.currentRevision ?? 1;
    if (rev > maxRev) maxRev = rev;
  }
  return maxRev;
}

function resolveCollectionPageForArtifact(
  ctx: ServerRouteContext,
  targetId: string,
  artifactId: string,
): string | null {
  const collection = ctx.store.getCollection(targetId);
  if (!collection || collection.providerId !== "collection") return null;
  const matched = collection.pages.find((p) => p.artifactId === artifactId);
  if (matched) return matched.id;
  const prefix = `${collection.id}--`;
  return artifactId.startsWith(prefix)
    ? artifactId.slice(prefix.length) || null
    : null;
}

function buildUpdatedOutline(options: {
  readonly ctx: ServerRouteContext;
  readonly targetId: string;
  readonly pageId?: string;
  readonly viewedRevision?: number;
}): OverlayOutlineConfig | undefined {
  const { ctx, targetId, pageId, viewedRevision } = options;
  const collection = ctx.store.getCollection(targetId);
  if (collection) {
    const activePage =
      collection.pages.find((p) => p.id === pageId) ?? collection.pages[0];
    if (!activePage) return undefined;
    const backing = ctx.store.getArtifact(activePage.artifactId);
    return buildCollectionOutline({
      ctx,
      collection,
      activePageId: activePage.id,
      activeRevision: backing?.currentRevision ?? 1,
    });
  }
  const artifact = ctx.store.getArtifact(targetId);
  if (!artifact) return undefined;
  const activeRevision =
    viewedRevision !== undefined && viewedRevision <= artifact.currentRevision
      ? viewedRevision
      : artifact.currentRevision;
  return buildArtifactOutlineConfig(artifact, activeRevision);
}

function emitUpdatedWithLiveness(options: {
  readonly ctx: ServerRouteContext;
  readonly targetId: string;
  readonly explicitLiveness?: LivenessState;
  readonly revision: number;
  readonly hasPrevious: boolean;
  readonly pageId?: string;
  readonly outline?: OverlayOutlineConfig;
  readonly writeEvent: (ev: ServerEvent) => void;
}): void {
  const { ctx, targetId, explicitLiveness, revision, hasPrevious, writeEvent } =
    options;
  const liveness =
    explicitLiveness ?? ctx.store.getTargetLiveness(targetId) ?? undefined;
  writeEvent({
    type: "updated",
    revision,
    hasPrevious,
    ...(options.pageId ? { pageId: options.pageId } : {}),
    ...(options.outline ? { outline: options.outline } : {}),
    ...(liveness ? { liveness } : {}),
  });
  if (explicitLiveness) {
    writeEvent({ type: "liveness", liveness: explicitLiveness });
  }
}

function isBackingArtifactOfTarget(
  ctx: ServerRouteContext,
  targetId: string,
  artifactId: string,
): boolean {
  const collection = ctx.store.getCollection(targetId);
  return Boolean(
    collection &&
    (collection.pages.some((p) => p.artifactId === artifactId) ||
      artifactId.startsWith(`${collection.id}--`)),
  );
}

function forwardArtifactUpdated(options: {
  readonly ctx: ServerRouteContext;
  readonly targetId: string;
  readonly data: SseEventMap["artifact:updated"];
  readonly viewedRevision?: number;
  readonly writeEvent: (ev: ServerEvent) => void;
}): void {
  const { ctx, targetId, data, viewedRevision, writeEvent } = options;
  const { artifact } = data;
  let pageId: string | undefined;
  if (artifact.id !== targetId) {
    const matched = resolveCollectionPageForArtifact(
      ctx,
      targetId,
      artifact.id,
    );
    if (!matched) {
      if (!isBackingArtifactOfTarget(ctx, targetId, artifact.id)) {
        writeEvent({ type: "hubs_changed", targetId: artifact.id });
      }
      return;
    }
    pageId = matched;
  }
  emitUpdatedWithLiveness({
    ctx,
    targetId,
    explicitLiveness: data.liveness,
    revision: artifact.currentRevision,
    hasPrevious: artifact.currentRevision > 1 || artifact.revisions.length > 1,
    pageId,
    outline: buildUpdatedOutline({ ctx, targetId, pageId, viewedRevision }),
    writeEvent,
  });
}

function emitHubsChanged(
  targetId: string | undefined,
  writeEvent: (ev: ServerEvent) => void,
): void {
  writeEvent({
    type: "hubs_changed",
    ...(targetId ? { targetId } : {}),
  });
}

function resolveCollectionRawRev(
  data: SseEventMap["collection:updated"],
): number | undefined {
  return data.revision ?? data.round ?? data.collection?.round;
}

function forwardCollectionUpdated(options: {
  readonly ctx: ServerRouteContext;
  readonly targetId: string;
  readonly data: SseEventMap["collection:updated"];
  readonly writeEvent: (ev: ServerEvent) => void;
}): void {
  const { ctx, targetId, data, writeEvent } = options;
  const colId = data.collectionId ?? data.collection?.id;
  if (data.kind === "pages:seen") {
    emitHubsChanged(colId ?? data.targetId, writeEvent);
    return;
  }
  if (colId === targetId) {
    const revision = resolveCollectionUpdateRevision(
      ctx,
      colId,
      resolveCollectionRawRev(data),
    );
    emitUpdatedWithLiveness({
      ctx,
      targetId,
      explicitLiveness: data.liveness,
      revision,
      hasPrevious: data.hasPrevious ?? revision > 1,
      outline: buildUpdatedOutline({ ctx, targetId }),
      writeEvent,
    });
    return;
  }
  const otherId = colId ?? data.targetId;
  if (otherId && otherId !== targetId) emitHubsChanged(otherId, writeEvent);
}

function forwardProgressUpdated(options: {
  readonly targetId: string;
  readonly data: SseEventMap["progress:updated"];
  readonly writeEvent: (ev: ServerEvent) => void;
}): void {
  const { targetId, data, writeEvent } = options;
  if (data.targetId !== targetId) {
    writeEvent({ type: "inbox_changed", targetId: data.targetId });
    if (data.targetId) emitHubsChanged(data.targetId, writeEvent);
    return;
  }
  writeEvent({
    type: "status",
    ...(data.status ? { status: data.status } : {}),
    ...(data.runs ? { runs: data.runs } : {}),
  });
}

function forwardTargetScopedEvent(options: {
  readonly ctx: ServerRouteContext;
  readonly targetId: string;
  readonly args: SseBroadcastArgs;
  readonly writeEvent: (ev: ServerEvent) => void;
}): void {
  const { ctx, targetId, args, writeEvent } = options;
  if (args[0] === "liveness:updated") {
    if (args[1].targetId === targetId) {
      writeEvent({ type: "liveness", liveness: args[1].liveness });
    }
    return;
  }
  if (args[0] === "notification:created" || args[0] === "notification:read") {
    writeEvent({
      type: "inbox_changed",
      ...(args[1].targetId ? { targetId: args[1].targetId } : {}),
    });
    return;
  }
  if (args[0] === "thread:updated") {
    forwardThreadUpdated({ ctx, targetId, data: args[1], writeEvent });
  } else if (args[0] === "feedback:created") {
    forwardFeedbackCreated({ ctx, targetId, data: args[1], writeEvent });
  } else if (args[0] === "progress:updated") {
    forwardProgressUpdated({ targetId, data: args[1], writeEvent });
  }
}

function forwardHubEventToOverlay(options: {
  readonly ctx: ServerRouteContext;
  readonly targetId: string;
  readonly args: SseBroadcastArgs;
  readonly viewedRevision?: number;
  readonly writeEvent: (ev: ServerEvent) => void;
}): void {
  const { ctx, targetId, args, viewedRevision, writeEvent } = options;
  if (args[0] === "artifact:updated") {
    forwardArtifactUpdated({
      ctx,
      targetId,
      data: args[1],
      viewedRevision,
      writeEvent,
    });
    return;
  }
  if (args[0] === "artifact:data-updated") {
    if (args[1].targetId === targetId) {
      writeEvent({
        type: "artifact_data_updated",
        targetId,
        artifactId: args[1].artifactId,
        ...(args[1].pageId ? { pageId: args[1].pageId } : {}),
        revision: args[1].revision,
        updatedAt: args[1].updatedAt,
      });
    }
    return;
  }
  if (args[0] === "collection:updated") {
    forwardCollectionUpdated({ ctx, targetId, data: args[1], writeEvent });
    return;
  }
  forwardTargetScopedEvent({ ctx, targetId, args, writeEvent });
}

function formatNamedTargetFrame(
  targetId: string,
  args: SseBroadcastArgs,
): string {
  if (args[0] === "config:updated") {
    return `event: config:updated\ndata: ${JSON.stringify(args[1])}\n\n`;
  }
  if (args[0] === "collection:updated") {
    const colId = args[1].collectionId ?? args[1].collection?.id;
    return colId === targetId
      ? `event: collection:updated\ndata: ${JSON.stringify(args[1])}\n\n`
      : "";
  }
  if (
    (args[0] === "progress:updated" ||
      args[0] === "feedback:created" ||
      args[0] === "artifact:data-updated") &&
    args[1].targetId === targetId
  ) {
    return `event: ${args[0]}\ndata: ${JSON.stringify(args[1])}\n\n`;
  }
  return "";
}

interface OverlaySseClient {
  readonly ctx: ServerRouteContext;
  readonly targetId: string;
  readonly viewedRevision?: number;
  readonly res: ServerRouteContext["res"];
}

interface OverlaySseHub {
  readonly clients: Set<OverlaySseClient>;
  unsubscribe: (() => void) | null;
}

const overlaySseHubs = new WeakMap<SseBroker, OverlaySseHub>();

function serializeOverlayEvents(
  collect: (writeEvent: (ev: ServerEvent) => void) => void,
): string {
  let out = "";
  collect((ev) => {
    out += `data: ${JSON.stringify(ev)}\n\n`;
  });
  return out;
}

function writeChunkSafe(
  res: ServerRouteContext["res"],
  chunk: string,
): boolean {
  if (!chunk) return true;
  if (res.writableEnded || res.destroyed) return false;
  try {
    res.write(chunk);
    return true;
  } catch {
    return false;
  }
}

function getOrBuildFrame(
  cache: Map<string, string>,
  key: string,
  build: () => string,
): string {
  const cached = cache.get(key);
  if (cached !== undefined) return cached;
  const built = build();
  cache.set(key, built);
  return built;
}

function deliverBroadcastToClient(options: {
  readonly client: OverlaySseClient;
  readonly args: SseBroadcastArgs;
  readonly frameCache: Map<string, string>;
}): boolean {
  const { client, args, frameCache } = options;
  if (client.res.writableEnded || client.res.destroyed) return false;
  const namedChunk = getOrBuildFrame(frameCache, `n:${client.targetId}`, () =>
    formatNamedTargetFrame(client.targetId, args),
  );
  if (!writeChunkSafe(client.res, namedChunk)) return false;
  if (args[0] === "config:updated") return true;
  const revSuffix =
    args[0] === "artifact:updated"
      ? `:${String(client.viewedRevision ?? "")}`
      : "";
  const evChunk = getOrBuildFrame(
    frameCache,
    `e:${client.targetId}${revSuffix}`,
    () =>
      serializeOverlayEvents((writeEvent) => {
        forwardHubEventToOverlay({
          ctx: client.ctx,
          targetId: client.targetId,
          args,
          viewedRevision: client.viewedRevision,
          writeEvent,
        });
      }),
  );
  return writeChunkSafe(client.res, evChunk);
}

function getOverlaySseHub(sse: SseBroker): OverlaySseHub {
  let hub = overlaySseHubs.get(sse);
  if (!hub) {
    hub = { clients: new Set(), unsubscribe: null };
    overlaySseHubs.set(sse, hub);
  }
  if (!hub.unsubscribe) {
    const activeHub = hub;
    activeHub.unsubscribe = sse.subscribeTyped((args) => {
      const frameCache = new Map<string, string>();
      for (const client of activeHub.clients) {
        if (!deliverBroadcastToClient({ client, args, frameCache })) {
          activeHub.clients.delete(client);
        }
      }
      if (activeHub.clients.size === 0 && activeHub.unsubscribe) {
        activeHub.unsubscribe();
        activeHub.unsubscribe = null;
      }
    });
  }
  return hub;
}

export function sendOverlaySse(
  ctx: ServerRouteContext,
  targetId: string,
): void {
  const { req, res } = ctx;
  res.writeHead(200, {
    "Content-Type": "text/event-stream; charset=utf-8",
    "Cache-Control": "no-cache, no-transform",
    Connection: "keep-alive",
    "X-Accel-Buffering": "no",
  });
  ctx.sse.trackRawClient(req, res);
  const snapshotFrame = serializeOverlayEvents((writeEvent) => {
    writeEvent({
      type: "snapshot",
      snapshot: buildArtifactSnapshot(ctx.store, targetId),
    });
  });
  if (!writeChunkSafe(res, snapshotFrame)) return;
  const hub = getOverlaySseHub(ctx.sse);
  const client: OverlaySseClient = {
    ctx,
    targetId,
    viewedRevision: resolveViewedRevision(ctx),
    res,
  };
  hub.clients.add(client);
  const cleanup = (): void => {
    hub.clients.delete(client);
    if (hub.clients.size === 0 && hub.unsubscribe) {
      hub.unsubscribe();
      hub.unsubscribe = null;
    }
  };
  req.once("close", cleanup);
  res.once("close", cleanup);
  res.once("error", cleanup);
}
