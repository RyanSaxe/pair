import {
  LiveRunSchema,
  LivenessStateSchema,
  StatusLineSchema,
  type LivenessState,
} from "@ryansaxe/pair-protocol";
import type {
  OverlayOutlineConfig,
  ServerEvent,
} from "@ryansaxe/pair-protocol/overlay-types";
import { z } from "zod";
import { parsePositiveInt } from "./http-utils.ts";
import {
  buildArtifactSnapshot,
  buildFeedbackState,
  protocolMessageToOverlay,
  readOverlaySidecar,
} from "./target-state.ts";
import { buildArtifactOutlineConfig } from "./routes-artifact-views.ts";
import { buildCollectionOutline } from "./routes-collection-views.ts";
import type { ServerRouteContext } from "./routes-system.ts";
import type { SseBroker, SseEventName } from "./sse.ts";

const LiveRunsMapSchema = z.record(LiveRunSchema);

function extractRecordField(value: unknown, key: string): unknown {
  if (typeof value !== "object" || value === null) return undefined;
  return Reflect.get(value, key);
}

function extractStringField(value: unknown, key: string): string | undefined {
  const raw = extractRecordField(value, key);
  return typeof raw === "string" && raw.length > 0 ? raw : undefined;
}

function extractLiveness(payload: unknown): LivenessState | undefined {
  const parsed = LivenessStateSchema.safeParse(
    extractRecordField(payload, "liveness"),
  );
  return parsed.success ? parsed.data : undefined;
}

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
  if (extractRecordField(payload, "silent") === true) return;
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

function emitUpdatedWithLiveness(options: {
  readonly ctx: ServerRouteContext;
  readonly targetId: string;
  readonly payload: unknown;
  readonly revision: number;
  readonly hasPrevious: boolean;
  readonly pageId?: string;
  readonly outline?: OverlayOutlineConfig;
  readonly writeEvent: (ev: ServerEvent) => void;
}): void {
  const { ctx, targetId, payload, revision, hasPrevious, writeEvent } = options;
  const explicitLiveness = extractLiveness(payload);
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

function forwardArtifactUpdatedEvent(options: {
  ctx: ServerRouteContext;
  targetId: string;
  payload: unknown;
  viewedRevision?: number;
  writeEvent: (ev: ServerEvent) => void;
}): void {
  const { ctx, targetId, payload, viewedRevision, writeEvent } = options;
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
  emitUpdatedWithLiveness({
    ctx,
    targetId,
    payload,
    revision: pageRev,
    hasPrevious:
      pageRev > 1 || (Array.isArray(revisions) && revisions.length > 1),
    pageId,
    outline: buildUpdatedOutline({ ctx, targetId, pageId, viewedRevision }),
    writeEvent,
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
  if (extractRecordField(payload, "kind") === "pages:seen") {
    const seenTargetId =
      extractCollectionTargetId(payload) ??
      extractStringField(payload, "targetId");
    writeEvent({
      type: "hubs_changed",
      ...(seenTargetId ? { targetId: seenTargetId } : {}),
    });
    return;
  }
  const update = extractCollectionUpdate(payload, ctx);
  if (update && update.id === targetId) {
    emitUpdatedWithLiveness({
      ctx,
      targetId,
      payload,
      revision: update.revision,
      hasPrevious: update.hasPrevious,
      outline: buildUpdatedOutline({ ctx, targetId }),
      writeEvent,
    });
    return;
  }
  const otherId = update?.id ?? extractStringField(payload, "targetId");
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

function forwardArtifactDataUpdatedEvent(options: {
  targetId: string;
  payload: unknown;
  writeEvent: (ev: ServerEvent) => void;
}): void {
  const { targetId, payload, writeEvent } = options;
  if (extractStringField(payload, "targetId") !== targetId) return;
  const artifactId = extractStringField(payload, "artifactId");
  const updatedAt = extractStringField(payload, "updatedAt");
  const rawRevision = extractRecordField(payload, "revision");
  if (!artifactId || !updatedAt || typeof rawRevision !== "number") return;
  const pageId = extractStringField(payload, "pageId");
  writeEvent({
    type: "artifact_data_updated",
    targetId,
    artifactId,
    ...(pageId ? { pageId } : {}),
    revision: rawRevision,
    updatedAt,
  });
}

function forwardHubEventToOverlay(options: {
  ctx: ServerRouteContext;
  targetId: string;
  eventName: SseEventName;
  payload: unknown;
  viewedRevision?: number;
  writeEvent: (ev: ServerEvent) => void;
}): void {
  const { ctx, targetId, eventName, payload, viewedRevision, writeEvent } =
    options;
  if (eventName === "artifact:updated") {
    forwardArtifactUpdatedEvent({
      ctx,
      targetId,
      payload,
      viewedRevision,
      writeEvent,
    });
    return;
  }
  if (eventName === "artifact:data-updated") {
    forwardArtifactDataUpdatedEvent({ targetId, payload, writeEvent });
    return;
  }
  if (eventName === "collection:updated") {
    forwardCollectionUpdatedEvent({ ctx, targetId, payload, writeEvent });
    return;
  }
  if (eventName === "liveness:updated") {
    if (extractRecordField(payload, "targetId") === targetId) {
      const liveness = extractLiveness(payload);
      if (liveness) writeEvent({ type: "liveness", liveness });
    }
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
    (eventName === "progress:updated" ||
      eventName === "feedback:created" ||
      eventName === "artifact:data-updated") &&
    extractRecordField(payload, "targetId") === targetId
  ) {
    writeNamedEvent(eventName, payload);
  }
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

function serializeNamedEvents(
  collect: (writeNamedEvent: (name: string, payload: unknown) => void) => void,
): string {
  let out = "";
  collect((name, payload) => {
    out += `event: ${name}\ndata: ${JSON.stringify(payload)}\n\n`;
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
  readonly eventName: SseEventName;
  readonly payload: unknown;
  readonly frameCache: Map<string, string>;
}): boolean {
  const { client, eventName, payload, frameCache } = options;
  if (client.res.writableEnded || client.res.destroyed) return false;
  const namedChunk = getOrBuildFrame(frameCache, `n:${client.targetId}`, () =>
    serializeNamedEvents((writeNamedEvent) => {
      forwardNamedTargetEvent({
        targetId: client.targetId,
        eventName,
        payload,
        writeNamedEvent,
      });
    }),
  );
  if (!writeChunkSafe(client.res, namedChunk)) return false;
  if (eventName === "config:updated") return true;
  const revSuffix =
    eventName === "artifact:updated"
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
          eventName,
          payload,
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
    activeHub.unsubscribe = sse.subscribe((eventName, payload) => {
      const frameCache = new Map<string, string>();
      for (const client of activeHub.clients) {
        if (
          !deliverBroadcastToClient({ client, eventName, payload, frameCache })
        ) {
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
  const viewedRevision = resolveViewedRevision(ctx);
  const snapshotFrame = serializeOverlayEvents((writeEvent) => {
    writeEvent({
      type: "snapshot",
      snapshot: buildArtifactSnapshot(ctx.store, targetId),
    });
  });
  if (!writeChunkSafe(res, snapshotFrame)) return;
  const hub = getOverlaySseHub(ctx.sse);
  const client: OverlaySseClient = { ctx, targetId, viewedRevision, res };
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
