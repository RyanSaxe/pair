import { spawn } from "node:child_process";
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
  PluginAfterToolEvent,
  PluginAfterToolName,
  Thread,
} from "@ryansaxe/pair-protocol";
import {
  checkUpstreamReachable,
  isLoopbackUrl,
  resolveThreadMeta,
} from "@ryansaxe/pair-server";
import type { PairServerHandle } from "@ryansaxe/pair-server";
import { detectCurrentAgent, registerAgent } from "@ryansaxe/pair-wake";
import type { AgentIdentity } from "@ryansaxe/pair-wake";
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
  readonly detectedIdentity: AgentIdentity | null;
  resolveForCreate(explicit: AgentLease | null | undefined): AgentLease | null;
  ensureRegistered(branch?: string): Promise<void>;
  trackOwned(targetId: string, lease: AgentLease | null): void;
  refreshAll(): void;
  releaseAll(): void;
}

function canonicalHolderId(detected: AgentIdentity | null): string {
  if (!detected) return `mcp-${randomUUID().slice(0, 12)}`;
  const prefix = `${detected.cli}:`;
  return detected.id.startsWith(prefix)
    ? detected.id
    : `${prefix}${detected.id}`;
}

function releaseSingleTargetLease(
  hub: PairServerHandle,
  targetId: string,
  holderId: string,
): void {
  const artifact = hub.store.getArtifact(targetId);
  if (artifact?.lease?.holderId === holderId) {
    const updated = hub.store.updateArtifact(targetId, { lease: null });
    if (!updated) return;
    if (!hub.store.isPluginManagedPageArtifact(updated.id)) {
      hub.indexDb.upsertDocument(
        hub.store.buildArtifactSearchDocument(updated),
      );
    }
    const liveness = deriveLiveness({
      archived: updated.archived,
      lease: updated.lease,
    });
    hub.sse.broadcast("artifact:updated", { artifact: updated, liveness });
    return;
  }
  const collection = hub.store.getCollection(targetId);
  if (collection?.lease?.holderId !== holderId) return;
  const updated = hub.store.updateCollection(targetId, { lease: null });
  if (!updated) return;
  hub.indexDb.upsertDocument(hub.store.buildCollectionSearchDocument(updated));
  const liveness = deriveLiveness({
    archived: updated.archived,
    lease: updated.lease,
  });
  hub.sse.broadcast("collection:updated", {
    collectionId: updated.id,
    collection: updated,
    liveness,
  });
}

const LEASE_HEARTBEAT_INTERVAL_MS = 5 * 60_000;

export function createLeaseSessionManager(
  options: CreateToolHandlersOptions,
): LeaseSessionManager {
  const { hub } = options;
  const env = options.env ?? process.env;
  const detected = detectCurrentAgent(env);
  const holderId = canonicalHolderId(detected);
  const cli = detected?.cli ?? "mcp";
  const startedAt = new Date().toISOString();
  const ownedTargetIds = new Set<string>();
  let registerPromise: Promise<void> | null = null;
  let heartbeatTimer: ReturnType<typeof setInterval> | null = null;

  const buildLease = (): AgentLease => ({
    holderId,
    cli,
    pid: process.pid,
    startedAt,
    expiresAt: new Date(Date.now() + DEFAULT_LEASE_TTL_MS).toISOString(),
  });

  const refreshAll = (): void => {
    if (ownedTargetIds.size === 0) return;
    const nextLease = buildLease();
    for (const targetId of ownedTargetIds) {
      const artifact = hub.store.getArtifact(targetId);
      if (artifact?.lease?.holderId === holderId) {
        hub.store.updateArtifact(targetId, { lease: nextLease });
        continue;
      }
      const collection = hub.store.getCollection(targetId);
      if (collection?.lease?.holderId === holderId) {
        hub.store.updateCollection(targetId, { lease: nextLease });
      }
    }
  };

  const ensureHeartbeat = (): void => {
    if (heartbeatTimer !== null) return;
    heartbeatTimer = setInterval(refreshAll, LEASE_HEARTBEAT_INTERVAL_MS);
    heartbeatTimer.unref();
  };

  const ensureRegistered = (branch?: string): Promise<void> => {
    if (!detected) return Promise.resolve();
    registerPromise ??= registerAgent({
      identity: detected,
      stateDir: hub.store.stateDir,
      env,
      branch: branch ?? null,
    })
      .then(() => undefined)
      .catch(() => {
        registerPromise = null;
      });
    return registerPromise;
  };

  const reclaimExistingOwned = (): void => {
    if (!detected) return;
    const candidates = [
      ...hub.store.listArtifacts(),
      ...hub.store.listCollections(),
    ];
    for (const target of candidates) {
      if (!target.archived && target.lease?.holderId === holderId) {
        ownedTargetIds.add(target.id);
      }
    }
    if (ownedTargetIds.size > 0) {
      refreshAll();
      ensureHeartbeat();
      void ensureRegistered();
    }
  };
  reclaimExistingOwned();

  return {
    detectedIdentity: detected,
    resolveForCreate(explicit): AgentLease | null {
      if (explicit !== undefined) return explicit;
      return buildLease();
    },
    ensureRegistered,
    trackOwned(targetId, lease): void {
      if (lease?.holderId === holderId) {
        ownedTargetIds.add(targetId);
        ensureHeartbeat();
      }
    },
    refreshAll,
    releaseAll(): void {
      if (heartbeatTimer !== null) {
        clearInterval(heartbeatTimer);
        heartbeatTimer = null;
      }
      for (const targetId of ownedTargetIds) {
        releaseSingleTargetLease(hub, targetId, holderId);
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

interface ResolvedNotificationRoute {
  readonly href: string;
  readonly fallbackHref: string;
  readonly providerId: string;
  readonly namespace: string;
}

function resolveNotificationRoute(options: {
  hub: PairServerHandle;
  targetId: string;
  fragment?: string;
  thread?: Thread;
}): ResolvedNotificationRoute {
  const { hub, targetId, fragment, thread } = options;
  if (thread) {
    const meta = resolveThreadMeta(hub.store, thread);
    return {
      href: meta.href,
      fallbackHref: meta.fallbackHref,
      providerId: meta.providerId,
      namespace: meta.namespace,
    };
  }
  const meta = resolveNotificationTargetMeta(hub, targetId);
  return {
    href: fragment ? `${meta.baseHref}#${fragment}` : meta.baseHref,
    fallbackHref: meta.baseHref,
    providerId: meta.providerId,
    namespace: meta.namespace,
  };
}

export function saveAgentReplyNotification(options: {
  hub: PairServerHandle;
  targetId: string;
  title: string;
  summary: string;
  fragment?: string;
  thread?: Thread;
  href?: string;
  fallbackHref?: string;
  namespace?: string;
  providerId?: string;
}): void {
  const { hub, targetId, title, summary } = options;
  const route = resolveNotificationRoute(options);
  const item = NotificationItemSchema.parse({
    id: `notif-${randomUUID().slice(0, 12)}`,
    providerId: options.providerId ?? route.providerId,
    namespace: options.namespace ?? route.namespace,
    targetId,
    title,
    summary: summary.trim() || title,
    category: "reply",
    href: options.href ?? route.href,
    fallbackHref: options.fallbackHref ?? route.fallbackHref,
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
  const contentUpdatedAt = collection
    ? hub.store.getCollectionContentUpdatedAt(targetId)
    : null;
  if (contentUpdatedAt && Date.parse(contentUpdatedAt) > batchMs) {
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

function isTestProcess(env: NodeJS.ProcessEnv): boolean {
  return (
    env.NODE_ENV === "test" ||
    process.env.NODE_ENV === "test" ||
    process.env.NODE_TEST_CONTEXT !== undefined
  );
}

function resolveBrowserCommand(url: string): [string, readonly string[]] {
  if (process.platform === "darwin") return ["open", [url]];
  if (process.platform === "win32") return ["cmd", ["/c", "start", "", url]];
  return ["xdg-open", [url]];
}

function defaultOpenBrowserUrl(url: string): void {
  if (isTestProcess(process.env)) return;
  const [command, args] = resolveBrowserCommand(url);
  try {
    const child = spawn(command, [...args], {
      detached: true,
      stdio: "ignore",
    });
    child.on("error", () => undefined);
    child.unref();
  } catch {
    // Best-effort browser open; never fail if launcher is unavailable.
  }
}

export function maybeOpenBrowser(options: {
  readonly handlerOptions: CreateToolHandlersOptions;
  readonly env: NodeJS.ProcessEnv;
  readonly openBrowser: boolean;
  readonly url: string;
}): boolean {
  const { handlerOptions, env, openBrowser, url } = options;
  const wakeOff = (env.PAIR_WAKE ?? "").trim().toLowerCase() === "off";
  if (!openBrowser || wakeOff || handlerOptions.hub.sse.clientCount() !== 0) {
    return false;
  }
  const injected = handlerOptions.openBrowserUrl;
  if (!injected && isTestProcess(env)) {
    return false;
  }
  const opener = injected ?? defaultOpenBrowserUrl;
  try {
    opener(url);
    return true;
  } catch {
    return false;
  }
}

const GENERIC_PROVIDERS = new Set(["artifact", "collection", "ask"]);

export function resolveTargetProviderId(
  hub: PairServerHandle,
  targetId: string,
): string | undefined {
  const collection = hub.store.getCollection(targetId);
  if (collection) return collection.providerId;
  const artifact = hub.store.getArtifact(targetId);
  if (artifact) return artifact.providerId;
  return undefined;
}

export async function runPluginAfterTool(options: {
  readonly hub: PairServerHandle;
  readonly tool: PluginAfterToolName;
  readonly targetId: string;
  readonly providerId?: string;
  readonly input: Record<string, unknown>;
  readonly result: Record<string, unknown>;
}): Promise<string | undefined> {
  const providerId =
    options.providerId ??
    resolveTargetProviderId(options.hub, options.targetId);
  if (!providerId || GENERIC_PROVIDERS.has(providerId)) {
    return undefined;
  }
  const plugin = options.hub.plugins.getPlugin(providerId);
  if (!plugin?.afterTool) {
    return undefined;
  }
  const event: PluginAfterToolEvent = {
    tool: options.tool,
    targetId: options.targetId,
    providerId,
    input: options.input,
    result: options.result,
  };
  const raw = await plugin.afterTool(event);
  if (typeof raw !== "string") return undefined;
  const trimmed = raw.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}
