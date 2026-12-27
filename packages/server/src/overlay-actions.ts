import { TargetSeenRequestSchema } from "@ryansaxe/pair-protocol";
import type { Artifact, Collection } from "@ryansaxe/pair-protocol";
import type { SnapshotSummary } from "@ryansaxe/pair-protocol/overlay-types";
import { z } from "zod";
import { archiveTargetWithCascade } from "./archive-targets.ts";
import {
  isExplicitPreviewRequest,
  readJsonBody,
  sendError,
  sendJson,
} from "./http-utils.ts";
import { recordWakeMilestoneIfLive } from "./live-status.ts";
import type { ServerRouteContext } from "./routes-system.ts";
import type { PairStore } from "./storage.ts";
import { readOverlaySidecar, writeOverlaySidecar } from "./target-state.ts";
import {
  formatNewThreadWakeMessage,
  formatPingRunMessage,
  formatSubmissionWakeMessage,
  persistSubmissionDelivery,
  persistThreadMessageDelivery,
  wakeResultToDeliveryReceipt,
  wakeTargetWithMessage,
} from "./thread-wake.ts";

export interface SnapshotQueryOptions {
  readonly pageId?: string;
  readonly route?: string;
  readonly resolvePluginSnapshots?: (
    collection: Collection,
  ) => readonly SnapshotSummary[] | undefined;
}

const COLLECTION_PAGE_ROUTE_RE = /^\/s\/[^/]+(?:\/[^/]+)*\/p\/([^/]+)/;

function extractRoutePath(rawRoute: string | undefined): string | null {
  if (!rawRoute) return null;
  const trimmed = rawRoute.trim();
  if (!trimmed) return null;
  return trimmed.split(/[?#]/, 1)[0] ?? null;
}

function extractPageIdFromRoute(routePath: string | null): string | undefined {
  if (!routePath) return undefined;
  const match = COLLECTION_PAGE_ROUTE_RE.exec(routePath);
  if (!match?.[1]) return undefined;
  try {
    return decodeURIComponent(match[1]);
  } catch {
    return match[1];
  }
}

function mapArtifactSnapshots(options: {
  readonly store: PairStore;
  readonly artifact: Artifact;
  readonly baseHref: string;
  readonly pageId?: string;
}): SnapshotSummary[] {
  const { store, artifact, baseHref, pageId } = options;
  const out: SnapshotSummary[] = [];
  for (const rev of artifact.revisions) {
    const entry: SnapshotSummary = {
      revision: rev.number,
      format: rev.kind === "tsx" ? "tsx" : "html",
      updatedAt: rev.createdAt,
      createdAt: rev.createdAt,
      title: store.readRevisionTitle(artifact, rev.number),
      href:
        rev.number === artifact.currentRevision
          ? baseHref
          : `${baseHref}?rev=${rev.number}`,
    };
    if (rev.summary) entry.summary = rev.summary;
    if (typeof rev.round === "number") entry.round = rev.round;
    if (pageId) entry.pageId = pageId;
    out.push(entry);
  }
  return out;
}

function buildRoundFallbackSnapshots(
  collection: Collection,
): SnapshotSummary[] {
  if (collection.round <= 1) return [];
  const cid = encodeURIComponent(collection.id);
  const latestHref = collection.baseHref ?? `/s/${cid}`;
  const out: SnapshotSummary[] = [];
  for (let roundNum = 1; roundNum <= collection.round; roundNum += 1) {
    out.push({
      revision: roundNum,
      format: "html",
      updatedAt: collection.updatedAt,
      createdAt: collection.updatedAt,
      title: collection.title,
      round: roundNum,
      href:
        roundNum === collection.round
          ? latestHref
          : `${latestHref}?round=${roundNum}`,
    });
  }
  return out;
}

function resolveCollectionSnapshotTarget(
  store: PairStore,
  collection: Collection,
  requestedPageId: string | undefined,
): { readonly backing: Artifact; readonly pageId: string } | null {
  const matchedPage = requestedPageId
    ? collection.pages.find((entry) => entry.id === requestedPageId)
    : collection.pages[0];
  const resolvedPageId = matchedPage?.id ?? requestedPageId;
  if (!resolvedPageId) return null;
  const backingId =
    matchedPage?.artifactId ?? `${collection.id}--${resolvedPageId}`;
  const backing = store.getArtifact(backingId);
  return backing ? { backing, pageId: resolvedPageId } : null;
}

function buildCollectionSnapshotSummaries(
  store: PairStore,
  collection: Collection,
  options?: SnapshotQueryOptions,
): SnapshotSummary[] {
  const pluginSnapshots = options?.resolvePluginSnapshots?.(collection);
  if (pluginSnapshots !== undefined) {
    return [...pluginSnapshots];
  }
  const routePath = extractRoutePath(options?.route);
  const requestedPageId =
    options?.pageId?.trim() || extractPageIdFromRoute(routePath);
  const resolved = resolveCollectionSnapshotTarget(
    store,
    collection,
    requestedPageId,
  );
  if (resolved) {
    const pageHref = `/s/${encodeURIComponent(collection.id)}/p/${encodeURIComponent(resolved.pageId)}`;
    return mapArtifactSnapshots({
      store,
      artifact: resolved.backing,
      baseHref: pageHref,
      pageId: resolved.pageId,
    });
  }
  return buildRoundFallbackSnapshots(collection);
}

export function buildSnapshotSummaries(
  store: PairStore,
  targetId: string,
  options?: SnapshotQueryOptions,
): SnapshotSummary[] {
  const artifact = store.getArtifact(targetId);
  if (artifact) {
    return mapArtifactSnapshots({
      store,
      artifact,
      baseHref: `/a/${encodeURIComponent(artifact.id)}`,
    });
  }
  const collection = store.getCollection(targetId);
  if (collection) {
    return buildCollectionSnapshotSummaries(store, collection, options);
  }
  return [];
}

const WakeRetryBodySchema = z.object({
  targetKind: z.enum(["submission", "thread"]).optional(),
  targetId: z.string().min(1).optional(),
  messageId: z.string().min(1).optional(),
});

const PingRunBodySchema = z.object({
  runId: z.string().trim().min(1),
});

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

export async function handleWakeRetry(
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

function resolvePingRunContext(
  ctx: ServerRouteContext,
  targetId: string,
  runId: string,
) {
  const threadId = runId.startsWith("thread:")
    ? runId.slice("thread:".length).trim() || undefined
    : undefined;
  const thread = threadId
    ? (ctx.store.getThread(targetId, threadId) ?? undefined)
    : undefined;
  return { thread, message: formatPingRunMessage(targetId, runId, threadId) };
}

export async function handlePingRun(
  ctx: ServerRouteContext,
  targetId: string,
): Promise<void> {
  const body = PingRunBodySchema.parse(await readJsonBody(ctx.req));
  const exists =
    ctx.store.getArtifact(targetId) !== null ||
    ctx.store.getCollection(targetId) !== null;
  if (!exists) {
    sendError(ctx.res, 404, "Target not found.");
    return;
  }
  if (ctx.store.getTargetLiveness(targetId) !== "live") {
    const delivery = wakeResultToDeliveryReceipt(null, false);
    sendJson(ctx.res, 409, {
      ok: false,
      error: delivery.reason ?? "No active agent connected.",
      delivery,
    });
    return;
  }
  const { thread, message } = resolvePingRunContext(ctx, targetId, body.runId);
  const { result: wakeResult, hasLease } = await wakeTargetWithMessage(ctx, {
    targetId,
    thread,
    message,
  });
  const delivery = wakeResultToDeliveryReceipt(wakeResult, hasLease);
  if (!hasLease || delivery.state !== "delivered") {
    const statusCode =
      !hasLease || delivery.state === "wake_unavailable" ? 409 : 502;
    sendJson(ctx.res, statusCode, {
      ok: false,
      error: delivery.reason ?? "Agent cannot be reached for wake.",
      delivery,
    });
    return;
  }
  sendJson(ctx.res, 200, { ok: true, delivery });
}

function resolveCollectionPlugin(ctx: ServerRouteContext, targetId: string) {
  const collection = ctx.store.getCollection(targetId);
  const plugin = collection
    ? ctx.plugins.getPlugin(collection.providerId)
    : undefined;
  return collection && plugin ? { collection, plugin } : null;
}

export async function validateCollectionSubmission(options: {
  readonly ctx: ServerRouteContext;
  readonly targetId: string;
  readonly intent?: string;
  readonly summary?: string;
  readonly noteCount?: number;
  readonly inputs?: Record<string, unknown>;
  readonly attachmentCount?: number;
}): Promise<boolean> {
  const found = resolveCollectionPlugin(options.ctx, options.targetId);
  if (!found?.plugin.validateSubmission) return true;
  const verdict = await found.plugin.validateSubmission({
    collection: found.collection,
    intent: options.intent,
    summary: options.summary,
    noteCount: options.noteCount,
    inputs: options.inputs,
    attachmentCount: options.attachmentCount,
  });
  if (!verdict || verdict.allowed) return true;
  sendJson(options.ctx.res, verdict.statusCode ?? 409, {
    error: verdict.reason ?? "Submission is currently disabled.",
  });
  return false;
}

export async function notifyCollectionFeedbackSubmitted(
  ctx: ServerRouteContext,
  targetId: string,
  batch: ReturnType<ServerRouteContext["store"]["createFeedback"]>,
): Promise<void> {
  const found = resolveCollectionPlugin(ctx, targetId);
  if (found?.plugin.onFeedbackSubmitted) {
    await found.plugin.onFeedbackSubmitted({
      collection: found.collection,
      batch,
    });
  }
}

const MAX_ARCHIVE_BODY_BYTES = 16 * 1024;

function parseArchivedFlag(raw: unknown): boolean | null {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    return null;
  }
  const value: unknown = Reflect.get(raw, "archived");
  return typeof value === "boolean" ? value : null;
}

export async function handleArchiveTarget(
  ctx: ServerRouteContext,
  targetId: string,
): Promise<void> {
  const body = await readJsonBody(ctx.req, MAX_ARCHIVE_BODY_BYTES);
  const archived = parseArchivedFlag(body);
  if (archived === null) {
    sendError(ctx.res, 400, "Request body requires boolean 'archived'.");
    return;
  }
  const result = await archiveTargetWithCascade(ctx, targetId, archived);
  if (!result.found) {
    sendError(ctx.res, 404, "Target not found.");
    return;
  }
  const refreshed =
    ctx.store.getArtifact(targetId) ?? ctx.store.getCollection(targetId);
  sendJson(ctx.res, 200, {
    ok: true,
    artifactId: targetId,
    archived: refreshed?.archived ?? archived,
    cascadedIds: result.cascadedIds,
  });
}

function formatSeenResponse(seen: {
  readonly seenRevision?: number;
  readonly seenPages?: Record<string, number>;
}): Record<string, unknown> {
  return {
    ok: true,
    ...(seen.seenRevision === undefined
      ? {}
      : { seenRevision: seen.seenRevision }),
    ...(seen.seenPages ? { seenPages: seen.seenPages } : {}),
  };
}

function mergeSeenPages(
  existing: Record<string, number> | undefined,
  input: {
    readonly pages?: Record<string, number>;
    readonly pageId?: string;
    readonly pageRevision?: number;
  },
): { readonly seenPages?: Record<string, number>; readonly changed: boolean } {
  const updates: Record<string, number> = { ...input.pages };
  if (input.pageId && input.pageRevision !== undefined) {
    updates[input.pageId] = Math.max(
      updates[input.pageId] ?? 0,
      input.pageRevision,
    );
  }
  const entries = Object.entries(updates);
  if (entries.length === 0) return { seenPages: existing, changed: false };
  const merged: Record<string, number> = { ...existing };
  let changed = false;
  for (const [pageId, rev] of entries) {
    if (rev > (merged[pageId] ?? 0)) {
      merged[pageId] = rev;
      changed = true;
    }
  }
  return { seenPages: changed ? merged : existing, changed };
}

export async function handleMarkTargetSeen(
  ctx: ServerRouteContext,
  targetId: string,
): Promise<void> {
  const exists =
    ctx.store.getArtifact(targetId) !== null ||
    ctx.store.getCollection(targetId) !== null;
  if (!exists) {
    sendError(ctx.res, 404, "Target not found.");
    return;
  }
  const input = TargetSeenRequestSchema.parse(await readJsonBody(ctx.req));
  const sidecar = readOverlaySidecar(ctx.store, targetId);
  if (isExplicitPreviewRequest(ctx.req, ctx.url)) {
    sendJson(ctx.res, 200, formatSeenResponse(sidecar));
    return;
  }
  const nextSeenRevision =
    input.revision === undefined
      ? sidecar.seenRevision
      : Math.max(sidecar.seenRevision ?? 0, input.revision);
  const { seenPages: nextSeenPages, changed: pagesChanged } = mergeSeenPages(
    sidecar.seenPages,
    input,
  );
  if (nextSeenRevision !== sidecar.seenRevision || pagesChanged) {
    writeOverlaySidecar(ctx.store, targetId, {
      ...sidecar,
      ...(nextSeenRevision === undefined
        ? {}
        : { seenRevision: nextSeenRevision }),
      ...(nextSeenPages ? { seenPages: nextSeenPages } : {}),
    });
  }
  sendJson(
    ctx.res,
    200,
    formatSeenResponse({
      seenRevision: nextSeenRevision,
      seenPages: nextSeenPages,
    }),
  );
}
