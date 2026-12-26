import { spawn } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import type {
  Artifact,
  Attachment,
  FeedbackBatch,
  NotificationAttention,
  NotificationCategory,
  PluginAfterToolEvent,
  PluginAfterToolName,
  PluginFeedbackReplyNotificationDecision,
  Thread,
} from "@ryansaxe/pair-protocol";
import {
  createTargetNotification,
  isLoopbackUrl,
  readOverlaySidecar,
  validateHtmlContent,
} from "@ryansaxe/pair-server";
import type { PairServerHandle } from "@ryansaxe/pair-server";
import { isTestProcess } from "./lease-manager.ts";
import type {
  CreateToolHandlersOptions,
  McpImageContent,
  ResolvedAttachmentInfo,
  ResolvedFeedbackBatch,
  ResolvedFeedbackItem,
} from "./tool-schemas.ts";

export {
  LEASE_HEARTBEAT_INTERVAL_MS,
  createLeaseSessionManager,
  formatWakeResultFields,
  renewRunningAgentLeases,
} from "./lease-manager.ts";
export type {
  ClaimTargetOptions,
  ClaimTargetResult,
  LeaseSessionManager,
  WakeDiagnostics,
} from "./lease-manager.ts";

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

function wrapPageValidationError(
  error: unknown,
  pageId: string | undefined,
  kind: "tsx" | "html",
): never {
  if (!pageId) throw error;
  const message = error instanceof Error ? error.message : String(error);
  const label = kind === "tsx" ? "TSX" : "HTML";
  throw new Error(`Invalid ${label} for page "${pageId}": ${message}`, {
    cause: error,
  });
}

function assertNonEmptyPublishedContent(options: {
  readonly kind: Artifact["kind"];
  readonly content: string;
  readonly status?: "pending" | "started" | "published";
  readonly pageId?: string;
}): boolean {
  if (options.content.trim().length > 0) return false;
  if ((options.status ?? "published") !== "published") return true;
  if (options.pageId) {
    throw new Error(
      `Page "${options.pageId}" has status "published" with empty content. Provide page content or set status to "pending" or "started".`,
    );
  }
  if (options.kind === "html") validateHtmlContent(options.content);
  throw new Error(
    'Published content must not be empty. Provide page content or set status to "pending" or "started".',
  );
}

export async function validateArtifactContent(options: {
  readonly hub: PairServerHandle;
  readonly kind: Artifact["kind"];
  readonly content: string;
  readonly status?: "pending" | "started" | "published";
  readonly pageId?: string;
}): Promise<string[]> {
  const { hub, kind, content, pageId } = options;
  if (assertNonEmptyPublishedContent(options)) return [];
  if (kind === "tsx") {
    try {
      const compiled = await hub.tsxCompiler.compile(content);
      const warnings = compiled.warnings ?? [];
      return pageId ? warnings.map((w) => `[page:${pageId}] ${w}`) : warnings;
    } catch (error) {
      wrapPageValidationError(error, pageId, "tsx");
    }
  }
  if (kind === "html") {
    try {
      validateHtmlContent(content);
    } catch (error) {
      wrapPageValidationError(error, pageId, "html");
    }
  }
  return [];
}

const MAX_REPLY_TITLE_CHARS = 60;

/** Extracts a concise leading sentence/line for feedback-reply notification titles. */
export function deriveReplyNotificationTitle(
  rawText: string | undefined,
  fallback = "Feedback replied",
): string {
  const firstLine = (rawText ?? "")
    .split(/\r?\n/)
    .map((line) => line.trim())
    .find((line) => line.length > 0);
  if (!firstLine) return fallback;
  const sentenceMatch = /^(.+?[.!?])(?:\s|$)/.exec(firstLine);
  const lead = (sentenceMatch?.[1] ?? firstLine).replace(/\s+/g, " ").trim();
  if (lead.length <= MAX_REPLY_TITLE_CHARS) return lead;
  return `${lead.slice(0, MAX_REPLY_TITLE_CHARS - 1).trimEnd()}…`;
}

export function saveAgentReplyNotification(options: {
  hub: PairServerHandle;
  targetId: string;
  title: string;
  summary: string;
  category?: NotificationCategory;
  attention?: NotificationAttention;
  groupKey?: string;
  threadId?: string;
  statusLabel?: string;
  unread?: boolean;
  fragment?: string;
  thread?: Thread;
  href?: string;
  fallbackHref?: string;
  namespace?: string;
  providerId?: string;
}): void {
  const { hub, category, ...rest } = options;
  createTargetNotification(hub, { ...rest, category: category ?? "reply" });
}

function normalizeReplyDecision(
  raw: boolean | PluginFeedbackReplyNotificationDecision | undefined,
): PluginFeedbackReplyNotificationDecision {
  if (raw === false) return { notify: false };
  if (raw === true || raw === undefined) return { notify: true };
  return raw;
}

async function queryFeedbackReplyDecision(options: {
  readonly hub: PairServerHandle;
  readonly targetId: string;
  readonly batch: FeedbackBatch;
  readonly outcome: "updated" | "answered" | "acknowledged";
  readonly text?: string;
  readonly summary?: string;
}): Promise<PluginFeedbackReplyNotificationDecision> {
  const { hub, targetId, batch, outcome, text, summary } = options;
  const collection = hub.store.getCollection(targetId) ?? undefined;
  const artifact = collection
    ? undefined
    : (hub.store.getArtifact(targetId) ?? undefined);
  const providerId = collection?.providerId ?? artifact?.providerId;
  const plugin = providerId ? hub.plugins.getPlugin(providerId) : undefined;
  if (!plugin?.shouldNotifyFeedbackReply) return { notify: true };
  return normalizeReplyDecision(
    await plugin.shouldNotifyFeedbackReply({
      targetId,
      collection,
      artifact,
      batch,
      outcome,
      text,
      summary,
    }),
  );
}

export async function announceFeedbackReply(options: {
  readonly hub: PairServerHandle;
  readonly targetId: string;
  readonly batch: FeedbackBatch;
  readonly outcome: "updated" | "answered" | "acknowledged";
  readonly text?: string;
  readonly summary?: string;
}): Promise<void> {
  const { hub, targetId, batch, outcome, summary } = options;
  const decision = await queryFeedbackReplyDecision(options);
  hub.sse.broadcast("feedback:created", {
    targetId,
    feedback: batch,
    ...(decision.notify ? {} : { silent: true }),
  });
  if (!decision.notify) return;
  saveAgentReplyNotification({
    hub,
    targetId,
    title:
      decision.title ??
      deriveReplyNotificationTitle(summary, "Feedback replied"),
    summary: decision.summary ?? summary ?? `Outcome: ${outcome}`,
    category: decision.category,
    attention: decision.attention,
    groupKey: decision.groupKey ?? batch.groupKey,
    threadId: decision.threadId,
    statusLabel: decision.statusLabel,
    fragment: batch.id,
  });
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

const PROPOSAL_WORK_INTENTS = new Set(["start-proposal", "decline-proposal"]);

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
  const exemptUnfinished =
    batch.intent !== undefined && PROPOSAL_WORK_INTENTS.has(batch.intent);
  if (collection && !exemptUnfinished) {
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

function resolveTargetProviderId(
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
