import { randomUUID } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import {
  NotificationItemSchema,
  PlanBundleSchema,
  deriveLiveness,
  resolveNamespace,
} from "@pair/protocol";
import type {
  AgentLease,
  Artifact,
  Attachment,
  FeedbackBatch,
  LivenessState,
  PlanBundle,
} from "@pair/protocol";
import { checkUpstreamReachable, isLoopbackUrl } from "@pair/server";
import type { PairServerHandle } from "@pair/server";
import { detectCurrentAgent } from "@pair/wake";
import type { z } from "zod";
import {
  AttachUrlToolInputSchema,
  CreateArtifactToolInputSchema,
  GetPlanToolInputSchema,
  ListArtifactsToolInputSchema,
  ListCollectionsToolInputSchema,
  ReadFeedbackToolInputSchema,
  ReadThreadToolInputSchema,
  ReplyFeedbackToolInputSchema,
  ReplyThreadToolInputSchema,
  SearchAllToolInputSchema,
  UpdateArtifactToolInputSchema,
} from "./tool-schemas.ts";
import type {
  CreateToolHandlersOptions,
  ListedArtifactSummary,
  ListedCollectionSummary,
  McpContentBlock,
  McpImageContent,
  PairToolHandlers,
  ResolvedAttachmentInfo,
  ResolvedFeedbackBatch,
  ResolvedFeedbackItem,
} from "./tool-schemas.ts";

export {
  AttachUrlToolInputSchema,
  AttachUrlToolShape,
  CreateArtifactToolInputSchema,
  CreateArtifactToolShape,
  GetPlanToolInputSchema,
  GetPlanToolShape,
  ListArtifactsToolInputSchema,
  ListArtifactsToolShape,
  ListCollectionsToolInputSchema,
  ListCollectionsToolShape,
  ReadFeedbackToolInputSchema,
  ReadFeedbackToolShape,
  ReadThreadToolInputSchema,
  ReadThreadToolShape,
  ReplyFeedbackToolInputSchema,
  ReplyFeedbackToolShape,
  ReplyThreadToolInputSchema,
  ReplyThreadToolShape,
  SearchAllToolInputSchema,
  SearchAllToolShape,
  UpdateArtifactToolInputSchema,
  UpdateArtifactToolShape,
} from "./tool-schemas.ts";
export type {
  AttachUrlResult,
  AttachUrlToolInput,
  CreateArtifactResult,
  CreateArtifactToolInput,
  CreateToolHandlersOptions,
  GetPlanResult,
  GetPlanToolInput,
  ListArtifactsResult,
  ListArtifactsToolInput,
  ListCollectionsResult,
  ListCollectionsToolInput,
  ListedArtifactSummary,
  ListedCollectionSummary,
  McpContentBlock,
  McpImageContent,
  McpTextContent,
  PairToolHandlers,
  PlanBundleProvider,
  ReadFeedbackResult,
  ReadFeedbackToolInput,
  ReadThreadResult,
  ReadThreadToolInput,
  ReplyFeedbackResult,
  ReplyFeedbackToolInput,
  ReplyThreadResult,
  ReplyThreadToolInput,
  ResolvedAttachmentInfo,
  ResolvedFeedbackBatch,
  ResolvedFeedbackItem,
  SearchAllResult,
  SearchAllToolInput,
  UpdateArtifactResult,
  UpdateArtifactToolInput,
} from "./tool-schemas.ts";

const DEFAULT_LEASE_TTL_MS = 30 * 60_000;

const OPEN_DECISION_PATTERNS: readonly RegExp[] = [
  /data-open-decision\s*=\s*["']true["']/i,
  /data-decision-state\s*=\s*["']open["']/i,
  /\bdata-choice(?:-group)?(?:\s*=|[\s>])/i,
  /\bclass\s*=\s*["'][^"']*\bdecision\b[^"']*["']/i,
  /<Decision(?:Card)?(?:\s|>|\/)/,
];

function hasOpenDecisionControl(content: string): boolean {
  return OPEN_DECISION_PATTERNS.some((pattern) => pattern.test(content));
}

function stripTrailingSlash(rawUrl: string): string {
  return rawUrl.replace(/\/+$/, "");
}

function resolveBaseUrl(options: CreateToolHandlersOptions): string {
  return stripTrailingSlash(options.baseUrl ?? options.hub.url);
}

function formatHostBaseUrl(rawHost: string, port: number): string {
  const trimmed = rawHost.trim();
  if (trimmed.startsWith("http://") || trimmed.startsWith("https://")) {
    return stripTrailingSlash(trimmed);
  }
  const hasPort = /:\d+$/.test(trimmed);
  return hasPort ? `http://${trimmed}` : `http://${trimmed}:${port}`;
}

function acceptNonLoopbackUrl(candidate: string): string | undefined {
  const normalized = stripTrailingSlash(candidate);
  if (isLoopbackUrl(normalized)) return undefined;
  return normalized;
}

function resolvePhoneBaseUrl(
  options: CreateToolHandlersOptions,
): string | undefined {
  if (options.phoneBaseUrl) {
    return acceptNonLoopbackUrl(options.phoneBaseUrl);
  }
  const configHost = options.hub.getConfig().host?.trim();
  if (configHost) {
    return acceptNonLoopbackUrl(
      formatHostBaseUrl(configHost, options.hub.port),
    );
  }
  const envHost = (options.env ?? process.env).PAIR_HOST?.trim();
  if (envHost) {
    return acceptNonLoopbackUrl(formatHostBaseUrl(envHost, options.hub.port));
  }
  return undefined;
}

function buildTargetUrls(
  options: CreateToolHandlersOptions,
  href: string,
): { url: string; phoneUrl?: string; href: string } {
  const baseUrl = resolveBaseUrl(options);
  const phoneBase = resolvePhoneBaseUrl(options);
  return {
    href,
    url: `${baseUrl}${href}`,
    ...(phoneBase ? { phoneUrl: `${phoneBase}${href}` } : {}),
  };
}

function buildArtifactUrls(
  options: CreateToolHandlersOptions,
  artifactId: string,
): { url: string; phoneUrl?: string; href: string } {
  return buildTargetUrls(options, `/a/${artifactId}`);
}

interface LeaseSessionManager {
  resolveForCreate(explicit: AgentLease | null | undefined): AgentLease | null;
  trackOwned(targetId: string, lease: AgentLease | null): void;
  refreshAll(): void;
  releaseAll(): void;
}

function createLeaseSessionManager(
  options: CreateToolHandlersOptions,
): LeaseSessionManager {
  const { hub } = options;
  const detected = detectCurrentAgent(options.env ?? process.env);
  const holderId = `mcp-${randomUUID().slice(0, 12)}`;
  const cli = detected?.cli ?? "mcp";
  const startedAt = new Date().toISOString();
  const ownedTargetIds = new Set<string>();

  const buildLease = (): AgentLease => ({
    holderId,
    cli,
    pid: process.pid,
    startedAt,
    expiresAt: new Date(Date.now() + DEFAULT_LEASE_TTL_MS).toISOString(),
  });

  return {
    resolveForCreate(explicit): AgentLease | null {
      if (explicit !== undefined) return explicit;
      return buildLease();
    },
    trackOwned(targetId, lease): void {
      if (lease?.holderId === holderId) {
        ownedTargetIds.add(targetId);
      }
    },
    refreshAll(): void {
      if (ownedTargetIds.size === 0) return;
      const nextLease = buildLease();
      for (const targetId of ownedTargetIds) {
        const artifact = hub.store.getArtifact(targetId);
        if (artifact?.lease?.holderId === holderId) {
          hub.store.updateArtifact(targetId, { lease: nextLease });
        }
      }
    },
    releaseAll(): void {
      for (const targetId of ownedTargetIds) {
        const artifact = hub.store.getArtifact(targetId);
        if (artifact?.lease?.holderId !== holderId) continue;
        const updated = hub.store.updateArtifact(targetId, { lease: null });
        if (!updated) continue;
        hub.indexDb.upsertDocument(
          hub.store.buildArtifactSearchDocument(updated),
        );
        const liveness = deriveLiveness({
          archived: updated.archived,
          lease: updated.lease,
        });
        hub.sse.broadcast("artifact:updated", { artifact: updated, liveness });
      }
      ownedTargetIds.clear();
    },
  };
}

function resolveNotificationTargetMeta(
  hub: PairServerHandle,
  targetId: string,
): { baseHref: string; providerId: string; namespace: string } {
  const artifact = hub.store.getArtifact(targetId);
  if (artifact) {
    return {
      baseHref: `/a/${targetId}`,
      providerId: artifact.providerId,
      namespace: resolveNamespace(artifact.namespace, artifact.providerId),
    };
  }
  const collection = hub.store.getCollection(targetId);
  if (collection) {
    return {
      baseHref: `/s/${targetId}`,
      providerId: collection.providerId,
      namespace: resolveNamespace(collection.namespace, collection.providerId),
    };
  }
  return {
    baseHref: `/a/${targetId}`,
    providerId: "artifact",
    namespace: "artifact",
  };
}

function saveAgentReplyNotification(options: {
  hub: PairServerHandle;
  targetId: string;
  title: string;
  summary: string;
  fragment?: string;
}): void {
  const { hub, targetId, title, summary, fragment } = options;
  const meta = resolveNotificationTargetMeta(hub, targetId);
  const item = NotificationItemSchema.parse({
    id: `notif-${randomUUID().slice(0, 12)}`,
    providerId: meta.providerId,
    namespace: meta.namespace,
    targetId,
    title,
    summary: summary.trim() || title,
    category: "reply",
    href: fragment ? `${meta.baseHref}#${fragment}` : meta.baseHref,
    fallbackHref: meta.baseHref,
    unread: true,
    createdAt: new Date().toISOString(),
  });
  hub.store.saveNotification(item);
  hub.indexDb.upsertNotification(item);
  hub.sse.broadcast("notification:created", item);
}

function resolveAttachmentAbsolutePath(
  stateDir: string,
  storedPath: string,
): string {
  if (path.isAbsolute(storedPath)) {
    return path.resolve(storedPath);
  }
  const root = path.resolve(stateDir);
  const resolved = path.resolve(root, storedPath);
  const prefix = `${root}${path.sep}`;
  if (!resolved.startsWith(prefix)) {
    throw new Error(
      `Attachment path escapes state directory: "${storedPath}".`,
    );
  }
  return resolved;
}

function toResolvedAttachment(
  stateDir: string,
  attachment: Attachment,
): ResolvedAttachmentInfo {
  const absPath = resolveAttachmentAbsolutePath(stateDir, attachment.path);
  return {
    id: attachment.id,
    name: attachment.name,
    mimeType: attachment.mimeType,
    bytes: attachment.bytes,
    kind: attachment.kind,
    path: absPath,
    relativePath: attachment.path,
    createdAt: attachment.createdAt,
  };
}

function collectBatchAttachments(
  stateDir: string,
  batch: FeedbackBatch,
  deduped: Map<string, ResolvedAttachmentInfo>,
): ResolvedFeedbackBatch {
  const resolvedBatchAttachments = batch.attachments.map((att) => {
    const info = toResolvedAttachment(stateDir, att);
    deduped.set(info.id, info);
    return info;
  });
  const resolvedItems: ResolvedFeedbackItem[] = batch.items.map((item) => {
    const { attachments: rawAttachments, ...rest } = item;
    if (!rawAttachments) return rest;
    const itemAttachments = rawAttachments.map((att) => {
      const info = toResolvedAttachment(stateDir, att);
      deduped.set(info.id, info);
      return info;
    });
    return { ...rest, attachments: itemAttachments };
  });
  return {
    ...batch,
    items: resolvedItems,
    attachments: resolvedBatchAttachments,
  };
}

function buildImageContentBlocks(
  attachments: readonly ResolvedAttachmentInfo[],
): McpImageContent[] {
  const blocks: McpImageContent[] = [];
  for (const att of attachments) {
    if (att.kind !== "image") continue;
    if (!existsSync(att.path)) continue;
    const raw = readFileSync(att.path);
    blocks.push({
      type: "image",
      data: raw.toString("base64"),
      mimeType: att.mimeType,
    });
  }
  return blocks;
}

function assertUpdatedRevisionAfterBatch(
  hub: PairServerHandle,
  targetId: string,
  batch: FeedbackBatch,
): void {
  const batchMs = Date.parse(batch.createdAt);
  const artifact = hub.store.getArtifact(targetId);
  if (artifact) {
    const hasNewer = artifact.revisions.some(
      (rev) =>
        rev.number > batch.revision && Date.parse(rev.createdAt) > batchMs,
    );
    if (!hasNewer) {
      throw new Error(
        `Cannot reply with outcome "updated" for batch "${batch.id}": no revision newer than revision ${batch.revision} was created chronologically after ${batch.createdAt}.`,
      );
    }
    return;
  }
  const collection = hub.store.getCollection(targetId);
  if (collection && Date.parse(collection.updatedAt) > batchMs) {
    return;
  }
  throw new Error(
    `Cannot reply with outcome "updated" for batch "${batch.id}": no revision was created chronologically after ${batch.createdAt}.`,
  );
}

async function computeArtifactLiveness(
  artifact: Artifact,
  upstreamTimeoutMs?: number,
): Promise<LivenessState> {
  if (artifact.archived) return "archived";
  if (artifact.kind === "url" && artifact.upstreamUrl) {
    const reachable = await checkUpstreamReachable(
      artifact.upstreamUrl,
      upstreamTimeoutMs,
    );
    return deriveLiveness({
      archived: artifact.archived,
      lease: artifact.lease,
      upstreamReachable: reachable,
    });
  }
  return deriveLiveness({
    archived: artifact.archived,
    lease: artifact.lease,
  });
}

function buildPlanBundleFromStore(
  hub: PairServerHandle,
  collectionId: string,
): PlanBundle {
  const collection = hub.store.getCollection(collectionId);
  if (!collection) {
    throw new Error(`Collection "${collectionId}" not found.`);
  }
  if (collection.phase !== "plan") {
    throw new Error(
      `Collection "${collectionId}" is in phase "${collection.phase}"; get_plan requires phase "plan".`,
    );
  }
  const pages = [];
  for (const page of collection.pages) {
    const rev = hub.store.readRevision(page.artifactId);
    if (!rev) continue;
    if (hasOpenDecisionControl(rev.content)) {
      throw new Error(
        `Plan for collection "${collectionId}" still has open decisions on page "${page.id}".`,
      );
    }
    pages.push({
      id: page.id,
      title: page.title,
      kind: rev.artifact.kind,
      content: rev.content,
    });
  }
  const agreedPage =
    pages.find(
      (page) =>
        page.id.toLowerCase() === "agreed" ||
        page.title.toLowerCase() === "agreed",
    ) ?? pages[0];
  if (!agreedPage) {
    throw new Error(
      `Collection "${collectionId}" has no published page snapshots for a plan bundle.`,
    );
  }
  return PlanBundleSchema.parse({
    collectionId: collection.id,
    title: collection.title,
    round: collection.round,
    agreedHtml: agreedPage.content,
    pages,
    openDecisionCount: 0,
    generatedAt: collection.updatedAt,
  });
}

export function buildPlanHandoffPrompt(bundle: PlanBundle): string {
  const pageSections = bundle.pages
    .map(
      (page) =>
        `### Page: ${page.title} (${page.id}, ${page.kind})\n\n${page.content}`,
    )
    .join("\n\n");

  return [
    `# Implementation Plan: ${bundle.title}`,
    "",
    "You are starting a fresh implementation session with zero prior chat context.",
    `Collection: ${bundle.collectionId}`,
    `Round: ${bundle.round}`,
    `Open decisions: ${bundle.openDecisionCount}`,
    `Generated: ${bundle.generatedAt}`,
    "",
    "Every decision in this plan is settled. Implement the agreed behavior cleanly and verify it against the acceptance criteria in the pages below.",
    "",
    "## Agreed Specification",
    "",
    bundle.agreedHtml,
    "",
    "## Plan Pages",
    "",
    pageSections,
  ].join("\n");
}

function hasThreadReplyBody(
  input: z.output<typeof ReplyThreadToolInputSchema>,
): boolean {
  return Boolean(input.ack || input.text || input.html || input.tsx);
}

function isBatchPending(batch: FeedbackBatch): boolean {
  return batch.repliedAt === undefined && batch.outcome === undefined;
}

function buildCreateArtifactHandler(
  options: CreateToolHandlersOptions,
  leases: LeaseSessionManager,
): PairToolHandlers["create_artifact"] {
  const { hub } = options;
  return async (rawInput) => {
    leases.refreshAll();
    const input = CreateArtifactToolInputSchema.parse(rawInput);
    const lease = leases.resolveForCreate(input.lease);
    const artifact = hub.store.createArtifact({
      id: input.id,
      title: input.title,
      kind: input.kind,
      content: input.content,
      data: input.data,
      summary: input.summary,
      namespace: input.namespace,
      providerId: input.providerId,
      lease,
    });
    leases.trackOwned(artifact.id, lease);
    hub.indexDb.upsertDocument(hub.store.buildArtifactSearchDocument(artifact));
    const liveness = deriveLiveness({
      archived: artifact.archived,
      lease: artifact.lease,
    });
    hub.sse.broadcast("artifact:updated", { artifact, liveness });
    const urls = buildArtifactUrls(options, artifact.id);
    return {
      id: artifact.id,
      revision: artifact.currentRevision,
      url: urls.url,
      ...(urls.phoneUrl ? { phoneUrl: urls.phoneUrl } : {}),
      href: urls.href,
      namespace: resolveNamespace(artifact.namespace, artifact.providerId),
      liveness,
    };
  };
}

function buildUpdateArtifactHandler(
  options: CreateToolHandlersOptions,
  leases: LeaseSessionManager,
): PairToolHandlers["update_artifact"] {
  const { hub } = options;
  return async (rawInput) => {
    leases.refreshAll();
    const input = UpdateArtifactToolInputSchema.parse(rawInput);
    const existing = hub.store.getArtifact(input.id);
    if (!existing) {
      throw new Error(`Artifact "${input.id}" not found.`);
    }
    if (existing.kind === "url") {
      throw new Error(
        `Cannot update artifact "${input.id}" with update_artifact because it is a live URL proxy (kind: "url") created by attach_url.`,
      );
    }
    const updated = hub.store.addRevision(input.id, {
      content: input.content,
      data: input.data,
      summary: input.summary,
      title: input.title,
      kind: input.kind,
    });
    if (!updated) {
      throw new Error(`Artifact "${input.id}" not found.`);
    }
    hub.indexDb.upsertDocument(hub.store.buildArtifactSearchDocument(updated));
    const liveness = deriveLiveness({
      archived: updated.archived,
      lease: updated.lease,
    });
    const latest = updated.revisions[updated.revisions.length - 1];
    hub.sse.broadcast("artifact:updated", {
      artifact: updated,
      revision: latest,
      liveness,
    });
    const urls = buildArtifactUrls(options, updated.id);
    const baseUrl = resolveBaseUrl(options);
    return {
      id: updated.id,
      revision: updated.currentRevision,
      url: urls.url,
      ...(urls.phoneUrl ? { phoneUrl: urls.phoneUrl } : {}),
      revisionUrl: `${baseUrl}/a/${updated.id}/rev/${updated.currentRevision}`,
      ...(latest?.dataPath
        ? { dataUrl: `${baseUrl}/a/${updated.id}/data.json` }
        : {}),
      createdAt: latest?.createdAt ?? updated.updatedAt,
    };
  };
}

function buildAttachUrlHandler(
  options: CreateToolHandlersOptions,
  leases: LeaseSessionManager,
): PairToolHandlers["attach_url"] {
  const { hub, upstreamTimeoutMs } = options;
  return async (rawInput) => {
    leases.refreshAll();
    const input = AttachUrlToolInputSchema.parse(rawInput);
    if (!isLoopbackUrl(input.url)) {
      throw new Error(
        `Upstream URL "${input.url}" must be a local loopback http or https address (127.0.0.1, localhost, or ::1).`,
      );
    }
    const reachable = await checkUpstreamReachable(
      input.url,
      upstreamTimeoutMs,
    );
    const lease = leases.resolveForCreate(input.lease);
    const artifact = hub.store.createArtifact({
      id: input.id,
      title: input.title,
      kind: "url",
      content: input.url,
      upstreamUrl: input.url,
      summary: input.summary,
      namespace: input.namespace,
      providerId: input.providerId,
      lease,
    });
    leases.trackOwned(artifact.id, lease);
    hub.indexDb.upsertDocument(hub.store.buildArtifactSearchDocument(artifact));
    const liveness = deriveLiveness({
      archived: artifact.archived,
      lease: artifact.lease,
      upstreamReachable: reachable,
    });
    hub.sse.broadcast("artifact:updated", { artifact, liveness });
    const urls = buildArtifactUrls(options, artifact.id);
    return {
      id: artifact.id,
      revision: artifact.currentRevision,
      url: urls.url,
      ...(urls.phoneUrl ? { phoneUrl: urls.phoneUrl } : {}),
      href: urls.href,
      upstreamUrl: input.url,
      reachable,
      liveness,
    };
  };
}

function buildReadFeedbackHandler(
  options: CreateToolHandlersOptions,
  leases: LeaseSessionManager,
): PairToolHandlers["read_feedback"] {
  const { hub } = options;
  return async (rawInput) => {
    leases.refreshAll();
    const input = ReadFeedbackToolInputSchema.parse(rawInput);
    const allBatches = hub.store.listFeedback(input.targetId);
    const pendingCount = allBatches.filter(isBatchPending).length;
    const selected = input.includeReplied
      ? allBatches
      : allBatches.filter(isBatchPending);
    const deduped = new Map<string, ResolvedAttachmentInfo>();
    const resolvedBatches = selected.map((batch) =>
      collectBatchAttachments(hub.store.stateDir, batch, deduped),
    );
    const attachments = [...deduped.values()];
    const imageBlocks = buildImageContentBlocks(attachments);
    const textPayload = {
      targetId: input.targetId,
      pendingCount,
      batches: resolvedBatches,
      attachments,
    };
    const content: McpContentBlock[] = [
      { type: "text", text: JSON.stringify(textPayload, null, 2) },
      ...imageBlocks,
    ];
    return {
      targetId: input.targetId,
      pendingCount,
      batches: resolvedBatches,
      attachments,
      imageBlocks,
      content,
    };
  };
}

function buildReplyFeedbackHandler(
  options: CreateToolHandlersOptions,
  leases: LeaseSessionManager,
): PairToolHandlers["reply_feedback"] {
  const { hub } = options;
  return async (rawInput) => {
    leases.refreshAll();
    const input = ReplyFeedbackToolInputSchema.parse(rawInput);
    const existing = hub.store.getFeedback(input.targetId, input.batchId);
    if (!existing) {
      throw new Error(
        `Feedback batch "${input.batchId}" not found for target "${input.targetId}".`,
      );
    }
    if (input.outcome === "updated") {
      assertUpdatedRevisionAfterBatch(hub, input.targetId, existing);
    }
    const updated = hub.store.replyFeedback(input.targetId, input.batchId, {
      outcome: input.outcome,
      text: input.text,
      summary: input.summary,
    });
    if (!updated) {
      throw new Error(
        `Feedback batch "${input.batchId}" not found for target "${input.targetId}".`,
      );
    }
    const replySummary = input.summary ?? input.text;
    hub.sse.broadcast("feedback:created", {
      targetId: input.targetId,
      feedback: updated,
    });
    saveAgentReplyNotification({
      hub,
      targetId: input.targetId,
      title: "Feedback replied",
      summary: replySummary ?? `Outcome: ${input.outcome}`,
      fragment: updated.id,
    });
    return {
      feedback: updated,
      ...(input.text === undefined ? {} : { text: input.text }),
      ...(replySummary === undefined ? {} : { summary: replySummary }),
    };
  };
}

function buildReadThreadHandler(
  options: CreateToolHandlersOptions,
  leases: LeaseSessionManager,
): PairToolHandlers["read_thread"] {
  const { hub } = options;
  return async (rawInput) => {
    leases.refreshAll();
    const input = ReadThreadToolInputSchema.parse(rawInput);
    if (input.threadId) {
      const thread = hub.store.getThread(input.targetId, input.threadId);
      if (!thread) {
        throw new Error(
          `Thread "${input.threadId}" not found for target "${input.targetId}".`,
        );
      }
      return { targetId: input.targetId, thread, threads: [thread] };
    }
    const threads = hub.store.listThreads(input.targetId);
    return { targetId: input.targetId, threads };
  };
}

function buildReplyThreadHandler(
  options: CreateToolHandlersOptions,
  leases: LeaseSessionManager,
): PairToolHandlers["reply_thread"] {
  const { hub } = options;
  return async (rawInput) => {
    leases.refreshAll();
    const input = ReplyThreadToolInputSchema.parse(rawInput);
    if (!hasThreadReplyBody(input)) {
      throw new Error(
        "reply_thread requires at least one of ack: true, text, html, or tsx.",
      );
    }
    const updated = hub.store.addThreadMessage(input.targetId, input.threadId, {
      author: "agent",
      ack: input.ack,
      text: input.text,
      html: input.html,
      tsx: input.tsx,
      state: input.state,
    });
    if (!updated) {
      throw new Error(
        `Thread "${input.threadId}" not found for target "${input.targetId}".`,
      );
    }
    const message = updated.messages[updated.messages.length - 1];
    if (!message) {
      throw new Error(`Thread "${input.threadId}" has no messages.`);
    }
    hub.sse.broadcast("thread:updated", {
      targetId: input.targetId,
      thread: updated,
    });
    if (input.text || input.html || input.tsx) {
      saveAgentReplyNotification({
        hub,
        targetId: input.targetId,
        title: "Agent replied",
        summary: input.text ?? "Agent responded on thread",
        fragment: updated.id,
      });
    }
    return { targetId: input.targetId, thread: updated, message };
  };
}

function buildListArtifactsHandler(
  options: CreateToolHandlersOptions,
): PairToolHandlers["list_artifacts"] {
  const { hub, upstreamTimeoutMs } = options;
  return async (rawInput = {}) => {
    const input = ListArtifactsToolInputSchema.parse(rawInput);
    const live: ListedArtifactSummary[] = [];
    const offline: ListedArtifactSummary[] = [];
    const archived: ListedArtifactSummary[] = [];
    const all = hub.store.listArtifacts();

    for (const artifact of all) {
      const namespace = resolveNamespace(
        artifact.namespace,
        artifact.providerId,
      );
      if (input.namespace && namespace !== input.namespace) continue;
      const liveness = await computeArtifactLiveness(
        artifact,
        upstreamTimeoutMs,
      );
      const urls = buildArtifactUrls(options, artifact.id);
      const summary: ListedArtifactSummary = {
        id: artifact.id,
        title: artifact.title,
        kind: artifact.kind,
        namespace,
        revision: artifact.currentRevision,
        liveness,
        href: urls.href,
        url: urls.url,
        ...(urls.phoneUrl ? { phoneUrl: urls.phoneUrl } : {}),
        ...(artifact.upstreamUrl ? { upstreamUrl: artifact.upstreamUrl } : {}),
        updatedAt: artifact.updatedAt,
      };
      if (liveness === "live") {
        live.push(summary);
      } else if (liveness === "archived") {
        archived.push(summary);
      } else {
        offline.push(summary);
      }
    }

    return {
      live,
      offline,
      archived,
      total: live.length + offline.length + archived.length,
    };
  };
}

function buildListCollectionsHandler(
  options: CreateToolHandlersOptions,
): PairToolHandlers["list_collections"] {
  const { hub } = options;
  return async (rawInput = {}) => {
    const input = ListCollectionsToolInputSchema.parse(rawInput);
    const collections: ListedCollectionSummary[] = [];
    for (const collection of hub.store.listCollections()) {
      const namespace = resolveNamespace(
        collection.namespace,
        collection.providerId,
      );
      if (input.namespace && namespace !== input.namespace) continue;
      if (input.phase && collection.phase !== input.phase) continue;
      const liveness = deriveLiveness({
        archived: collection.archived,
        lease: collection.lease,
      });
      const urls = buildTargetUrls(options, `/s/${collection.id}`);
      collections.push({
        id: collection.id,
        title: collection.title,
        namespace,
        round: collection.round,
        phase: collection.phase,
        liveness,
        href: urls.href,
        url: urls.url,
        ...(urls.phoneUrl ? { phoneUrl: urls.phoneUrl } : {}),
        pageCount: collection.pages.length,
        updatedAt: collection.updatedAt,
      });
    }
    return { collections, total: collections.length };
  };
}

function buildSearchAllHandler(
  options: CreateToolHandlersOptions,
): PairToolHandlers["search_all"] {
  const { hub } = options;
  return async (rawInput = {}) => {
    const input = SearchAllToolInputSchema.parse(rawInput);
    const hits = hub.indexDb.search({
      text: input.text,
      namespace: input.namespace,
      includeExcluded: input.includeExcluded,
      limit: input.limit,
    });
    return {
      query: input.text,
      ...(input.namespace ? { namespace: input.namespace } : {}),
      includeExcluded: input.includeExcluded,
      total: hits.length,
      hits,
    };
  };
}

function buildGetPlanHandler(
  options: CreateToolHandlersOptions,
): PairToolHandlers["get_plan"] {
  const { hub, getPlanBundle } = options;
  return async (rawInput) => {
    const input = GetPlanToolInputSchema.parse(rawInput);
    if (getPlanBundle) {
      const supplied = await getPlanBundle(input.collectionId);
      if (supplied !== null && supplied !== undefined) {
        const bundle = PlanBundleSchema.parse(supplied);
        return { bundle, handoffPrompt: buildPlanHandoffPrompt(bundle) };
      }
    }
    const bundle = buildPlanBundleFromStore(hub, input.collectionId);
    return { bundle, handoffPrompt: buildPlanHandoffPrompt(bundle) };
  };
}

export function assertValidToolOptions(
  options: CreateToolHandlersOptions,
): void {
  if (
    !options ||
    typeof options !== "object" ||
    !options.hub ||
    typeof options.hub.store !== "object"
  ) {
    throw new Error(
      "createToolHandlers requires options.hub (a PairServerHandle from createPairServer).",
    );
  }
}

export function createToolHandlers(
  options: CreateToolHandlersOptions,
): PairToolHandlers {
  assertValidToolOptions(options);
  const leases = createLeaseSessionManager(options);
  return {
    create_artifact: buildCreateArtifactHandler(options, leases),
    update_artifact: buildUpdateArtifactHandler(options, leases),
    attach_url: buildAttachUrlHandler(options, leases),
    read_feedback: buildReadFeedbackHandler(options, leases),
    reply_feedback: buildReplyFeedbackHandler(options, leases),
    read_thread: buildReadThreadHandler(options, leases),
    reply_thread: buildReplyThreadHandler(options, leases),
    list_artifacts: buildListArtifactsHandler(options),
    list_collections: buildListCollectionsHandler(options),
    search_all: buildSearchAllHandler(options),
    get_plan: buildGetPlanHandler(options),
    releaseLeases: () => leases.releaseAll(),
  };
}
