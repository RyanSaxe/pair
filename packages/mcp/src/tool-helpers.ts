import { randomUUID } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import {
  NotificationItemSchema,
  deriveLiveness,
  resolveNamespace,
} from "@ryansaxe/pair-protocol";
import type {
  AgentLease,
  Artifact,
  Attachment,
  FeedbackBatch,
  LivenessState,
} from "@ryansaxe/pair-protocol";
import { checkUpstreamReachable, isLoopbackUrl } from "@ryansaxe/pair-server";
import type { PairServerHandle } from "@ryansaxe/pair-server";
import { detectCurrentAgent } from "@ryansaxe/pair-wake";
import type {
  CreateToolHandlersOptions,
  McpImageContent,
  ResolvedAttachmentInfo,
  ResolvedFeedbackBatch,
  ResolvedFeedbackItem,
} from "./tool-schemas.ts";

const DEFAULT_LEASE_TTL_MS = 30 * 60_000;

function stripTrailingSlash(rawUrl: string): string {
  return rawUrl.replace(/\/+$/, "");
}

export function resolveBaseUrl(options: CreateToolHandlersOptions): string {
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

export function buildTargetUrls(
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

export function buildArtifactUrls(
  options: CreateToolHandlersOptions,
  artifactId: string,
): { url: string; phoneUrl?: string; href: string } {
  return buildTargetUrls(options, `/a/${artifactId}`);
}

export interface LeaseSessionManager {
  resolveForCreate(explicit: AgentLease | null | undefined): AgentLease | null;
  trackOwned(targetId: string, lease: AgentLease | null): void;
  refreshAll(): void;
  releaseAll(): void;
}

export function createLeaseSessionManager(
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

export function saveAgentReplyNotification(options: {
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

export function resolveContainedPath(
  rootDir: string,
  targetPath: string,
  label = "Path",
): string {
  const root = path.resolve(rootDir);
  const resolved = path.isAbsolute(targetPath)
    ? path.resolve(targetPath)
    : path.resolve(root, targetPath);
  const prefix = `${root}${path.sep}`;
  if (!resolved.startsWith(prefix)) {
    throw new Error(`${label} escapes state directory: "${targetPath}".`);
  }
  return resolved;
}

function toResolvedAttachment(
  stateDir: string,
  attachment: Attachment,
): ResolvedAttachmentInfo {
  const absPath = resolveContainedPath(
    stateDir,
    attachment.path,
    "Attachment path",
  );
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

export function collectBatchAttachments(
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

export function buildImageContentBlocks(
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

export function assertUpdatedRevisionAfterBatch(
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

export async function computeArtifactLiveness(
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
