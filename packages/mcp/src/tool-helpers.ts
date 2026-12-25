import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import type {
  Artifact,
  Attachment,
  FeedbackBatch,
  Thread,
} from "@ryansaxe/pair-protocol";
import {
  createTargetNotification,
  isLoopbackUrl,
  readOverlaySidecar,
  validateHtmlContent,
} from "@ryansaxe/pair-server";
import type { PairServerHandle } from "@ryansaxe/pair-server";
import type {
  CreateToolHandlersOptions,
  McpImageContent,
  ResolvedAttachmentInfo,
  ResolvedFeedbackBatch,
  ResolvedFeedbackItem,
} from "./tool-schemas.ts";

export {
  LEASE_HEARTBEAT_INTERVAL_MS,
  renewRunningAgentLeases,
} from "./lease-records.ts";
export type { ClaimTargetOptions, ClaimTargetResult } from "./lease-records.ts";
export {
  createLeaseSessionManager,
  formatWakeResultFields,
} from "./lease-manager.ts";
export type { LeaseSessionManager, WakeDiagnostics } from "./lease-manager.ts";
export { maybeOpenBrowser, runPluginAfterTool } from "./tool-runtime.ts";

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

function resolveEffectivePort(options: CreateToolHandlersOptions): number {
  if (options.hub.port > 0) return options.hub.port;
  try {
    const parsed = new URL(resolveBaseUrl(options));
    if (parsed.port) return Number(parsed.port);
    return parsed.protocol === "https:" ? 443 : 80;
  } catch {
    return options.hub.port;
  }
}

function resolvePhoneBaseUrl(
  options: CreateToolHandlersOptions,
): string | undefined {
  if (options.phoneBaseUrl) return acceptNonLoopbackUrl(options.phoneBaseUrl);
  const host =
    options.hub.getConfig().host?.trim() ||
    (options.env ?? process.env).PAIR_HOST?.trim();
  if (!host) return undefined;
  return acceptNonLoopbackUrl(
    formatHostBaseUrl(host, resolveEffectivePort(options)),
  );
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

export async function validateArtifactContent(options: {
  readonly hub: PairServerHandle;
  readonly kind: Artifact["kind"];
  readonly content: string;
  readonly status?: "pending" | "started" | "published";
  readonly pageId?: string;
}): Promise<string[]> {
  const { hub, kind, content, status, pageId } = options;
  const effectiveStatus = status ?? "published";
  if (content.trim().length === 0) {
    if (effectiveStatus !== "published") return [];
    if (pageId) {
      throw new Error(
        `Page "${pageId}" has status "published" with empty content. Provide page content or set status to "pending" or "started".`,
      );
    }
    if (kind === "html") validateHtmlContent(content);
    throw new Error(
      'Published content must not be empty. Provide page content or set status to "pending" or "started".',
    );
  }
  if (kind === "tsx") {
    const compiled = await hub.tsxCompiler.compile(content);
    const warnings = compiled.warnings ?? [];
    return pageId ? warnings.map((w) => `[page:${pageId}] ${w}`) : warnings;
  }
  if (kind === "html") validateHtmlContent(content);
  return [];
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
  const { hub, ...rest } = options;
  createTargetNotification(hub, { ...rest, category: "reply" });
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

export function buildReadFeedbackNextHint(options: {
  readonly pendingCount: number;
  readonly guidance?: string;
  readonly targetId: string;
  readonly owningCollectionId: string | null;
}): string | undefined {
  if (options.pendingCount > 0 && !options.guidance) {
    return "Next: if work is multi-step, call set_status with a brief phase update. Fetch current source with read_artifact before calling update_artifact, then close with reply_feedback.";
  }
  if (options.pendingCount === 0 && options.owningCollectionId) {
    return `Note: "${options.targetId}" is a page inside collection "${options.owningCollectionId}". Feedback for collection pages is stored on the collection; call read_feedback({ targetId: "${options.owningCollectionId}" }).`;
  }
  return undefined;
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
  if (collection) {
    const unfinished = collection.pages.filter(
      (page) => page.status === "pending" || page.status === "started",
    );
    if (unfinished.length > 0) {
      const list = unfinished
        .map((page) => `"${page.id}" (${page.status})`)
        .join(", ");
      throw new Error(
        `Cannot reply with outcome "updated" for batch "${batch.id}": collection "${targetId}" still has unpublished page(s) in progress (${list}). Publish all planned pages before closing feedback.`,
      );
    }
  }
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

function hasTargetAnnotations(hub: PairServerHandle, id: string): boolean {
  return (
    hub.store.listFeedback(id).length > 0 ||
    hub.store.listThreads(id).length > 0 ||
    readOverlaySidecar(hub.store, id).notes.length > 0
  );
}

export function canCoalesceGenericPageRevision(
  hub: PairServerHandle,
  opts: {
    readonly collectionId: string;
    readonly targetId: string;
    readonly round?: number;
    readonly summary?: string;
  },
): boolean {
  if (opts.summary?.trim()) return false;
  const existing = hub.store.getArtifact(opts.targetId);
  const latest = existing?.revisions.find(
    (rev) => rev.number === existing.currentRevision,
  );
  if (!latest || latest.round !== opts.round) return false;
  return (
    !hasTargetAnnotations(hub, opts.targetId) &&
    !hasTargetAnnotations(hub, opts.collectionId)
  );
}
