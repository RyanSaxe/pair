import { LiveRunSchema, StatusLineSchema } from "@ryansaxe/pair-protocol";
import type {
  OverlayOutlineConfig,
  ServerEvent,
} from "@ryansaxe/pair-protocol/overlay-types";
import { z } from "zod";
import {
  buildArtifactSnapshot,
  buildFeedbackState,
  protocolMessageToOverlay,
  readOverlaySidecar,
} from "./target-state.ts";
import { buildArtifactOutlineConfig } from "./routes-artifact-views.ts";
import { buildCollectionOutline } from "./routes-collections.ts";
import type { ServerRouteContext } from "./routes-system.ts";
import type { SseEventName } from "./sse.ts";

const LiveRunsMapSchema = z.record(LiveRunSchema);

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
  if (extractRecordField(payload, "metadataOnly") === true) return;
  const thread = extractRecordField(payload, "thread");
  const threadId = extractRecordField(thread, "id");
  if (typeof threadId !== "string") return;
  const storedThread = ctx.store.getThread(targetId, threadId);
  if (!storedThread) return;
  const { messages } = storedThread;
  const latest = messages.at(-1);
  if (latest?.author !== "agent") return;
  if (!messages.slice(0, -1).some((m) => m.author === "reviewer")) return;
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

function computeGenericCollectionMaxPageRev(
  ctx: ServerRouteContext,
  collectionId: string,
): number {
  const stored = ctx.store.getCollection(collectionId);
  if (!stored || stored.providerId !== "collection") return 1;
  let maxRev = 1;
  for (const page of stored.pages) {
    const rev = ctx.store.getArtifact(page.artifactId)?.currentRevision ?? 1;
    if (rev > maxRev) maxRev = rev;
  }
  return maxRev;
}

function resolveCollectionUpdateRevision(
  ctx: ServerRouteContext,
  collectionId: string,
  rawRev: unknown,
): number {
  const stored = ctx.store.getCollection(collectionId);
  const baseRev = typeof rawRev === "number" ? rawRev : (stored?.round ?? 1);
  if (stored?.providerId === "collection") {
    return Math.max(
      baseRev,
      computeGenericCollectionMaxPageRev(ctx, collectionId),
    );
  }
  return baseRev;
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
  const revision = resolveCollectionUpdateRevision(ctx, rawId, rawRev);
  const rawHasPrev = extractRecordField(payload, "hasPrevious");
  const hasPrevious =
    typeof rawHasPrev === "boolean" ? rawHasPrev : revision > 1;
  return { id: rawId, revision, hasPrevious };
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
  if (artifactId.startsWith(prefix)) {
    return artifactId.slice(prefix.length) || null;
  }
  return null;
}

function buildUpdatedOutline(
  ctx: ServerRouteContext,
  targetId: string,
  pageId?: string,
): OverlayOutlineConfig | undefined {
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
  return buildArtifactOutlineConfig(artifact, artifact.currentRevision);
}

function isBackingArtifactOfTarget(
  ctx: ServerRouteContext,
  targetId: string,
  artifactId: string,
): boolean {
  const collection = ctx.store.getCollection(targetId);
  if (!collection) return false;
  return (
    collection.pages.some((p) => p.artifactId === artifactId) ||
    artifactId.startsWith(`${collection.id}--`)
  );
}

function forwardArtifactUpdatedEvent(options: {
  ctx: ServerRouteContext;
  targetId: string;
  payload: unknown;
  writeEvent: (ev: ServerEvent) => void;
}): void {
  const { ctx, targetId, payload, writeEvent } = options;
  const artifact = extractRecordField(payload, "artifact");
  const artifactId = extractRecordField(artifact, "id");
  if (typeof artifactId !== "string") return;
  let pageId: string | undefined;
  if (artifactId !== targetId) {
    const matchedPageId = resolveCollectionPageForArtifact(
      ctx,
      targetId,
      artifactId,
    );
    if (!matchedPageId) {
      if (!isBackingArtifactOfTarget(ctx, targetId, artifactId)) {
        writeEvent({ type: "hubs_changed", targetId: artifactId });
      }
      return;
    }
    pageId = matchedPageId;
  }
  const rev = extractRecordField(artifact, "currentRevision");
  const revisions = extractRecordField(artifact, "revisions");
  const pageRev = typeof rev === "number" ? rev : 1;
  const outline = buildUpdatedOutline(ctx, targetId, pageId);
  writeEvent({
    type: "updated",
    revision: pageRev,
    hasPrevious:
      pageRev > 1 || (Array.isArray(revisions) && revisions.length > 1),
    ...(pageId ? { pageId } : {}),
    ...(outline ? { outline } : {}),
  });
}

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

function emitInboxChanged(
  payload: unknown,
  writeEvent: (ev: ServerEvent) => void,
): void {
  const target = extractRecordField(payload, "targetId");
  writeEvent({
    type: "inbox_changed",
    ...(typeof target === "string" ? { targetId: target } : {}),
  });
}

function forwardTargetHubEvent(options: {
  ctx: ServerRouteContext;
  targetId: string;
  eventName: SseEventName;
  payload: unknown;
  writeEvent: (ev: ServerEvent) => void;
}): void {
  const { ctx, targetId, eventName, payload, writeEvent } = options;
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

function isCrossTargetInboxEvent(eventName: SseEventName): boolean {
  return eventName === "thread:updated" || eventName === "progress:updated";
}

function forwardCollectionUpdatedEvent(options: {
  ctx: ServerRouteContext;
  targetId: string;
  payload: unknown;
  writeEvent: (ev: ServerEvent) => void;
}): void {
  const { ctx, targetId, payload, writeEvent } = options;
  const update = extractCollectionUpdate(payload, ctx);
  if (update && update.id === targetId) {
    const outline = buildUpdatedOutline(ctx, targetId);
    writeEvent({
      type: "updated",
      revision: update.revision,
      hasPrevious: update.hasPrevious,
      ...(outline ? { outline } : {}),
    });
    return;
  }
  const otherId =
    update?.id ??
    (typeof extractRecordField(payload, "targetId") === "string"
      ? String(extractRecordField(payload, "targetId"))
      : undefined);
  if (otherId && otherId !== targetId) {
    writeEvent({ type: "hubs_changed", targetId: otherId });
  }
}

function emitCrossTargetHubChange(
  eventName: SseEventName,
  payload: unknown,
  writeEvent: (ev: ServerEvent) => void,
): void {
  if (isCrossTargetInboxEvent(eventName)) {
    emitInboxChanged(payload, writeEvent);
  }
  if (eventName === "progress:updated") {
    const otherId = extractRecordField(payload, "targetId");
    if (typeof otherId === "string" && otherId.length > 0) {
      writeEvent({ type: "hubs_changed", targetId: otherId });
    }
  }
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
    forwardArtifactUpdatedEvent({ ctx, targetId, payload, writeEvent });
    return;
  }
  if (eventName === "collection:updated") {
    forwardCollectionUpdatedEvent({ ctx, targetId, payload, writeEvent });
    return;
  }
  if (
    eventName === "notification:created" ||
    eventName === "notification:read"
  ) {
    emitInboxChanged(payload, writeEvent);
    return;
  }
  if (extractRecordField(payload, "targetId") !== targetId) {
    emitCrossTargetHubChange(eventName, payload, writeEvent);
    return;
  }
  forwardTargetHubEvent(options);
}

function extractCollectionTargetId(payload: unknown): string | null {
  const direct = extractRecordField(payload, "collectionId");
  if (typeof direct === "string") return direct;
  const collection = extractRecordField(payload, "collection");
  const nested = extractRecordField(collection, "id");
  return typeof nested === "string" ? nested : null;
}

function forwardNamedTargetEvent(options: {
  targetId: string;
  eventName: SseEventName;
  payload: unknown;
  writeNamedEvent: (name: string, payload: unknown) => void;
}): void {
  const { targetId, eventName, payload, writeNamedEvent } = options;
  if (eventName === "config:updated") {
    writeNamedEvent("config:updated", payload);
    return;
  }
  if (
    eventName === "collection:updated" &&
    extractCollectionTargetId(payload) === targetId
  ) {
    writeNamedEvent("collection:updated", payload);
    return;
  }
  if (
    (eventName === "progress:updated" || eventName === "feedback:created") &&
    extractRecordField(payload, "targetId") === targetId
  ) {
    writeNamedEvent(eventName, payload);
  }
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
  const writeEvent = (event: ServerEvent): void => {
    if (res.writableEnded || res.destroyed) return;
    res.write(`data: ${JSON.stringify(event)}\n\n`);
  };
  const writeNamedEvent = (name: string, payload: unknown): void => {
    if (res.writableEnded || res.destroyed) return;
    res.write(`event: ${name}\ndata: ${JSON.stringify(payload)}\n\n`);
  };
  writeEvent({
    type: "snapshot",
    snapshot: buildArtifactSnapshot(ctx.store, targetId),
  });
  const unsubscribe = ctx.sse.subscribe((eventName, payload) => {
    forwardNamedTargetEvent({ targetId, eventName, payload, writeNamedEvent });
    if (eventName === "config:updated") return;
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
