import { spawn } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import type {
  Artifact,
  Attachment,
  FeedbackBatch,
  NotificationAttention,
  NotificationCategory,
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
import type { z } from "zod";
import { isTestProcess } from "./lease-manager.ts";
import type { LeaseSessionManager } from "./lease-manager.ts";
import type {
  CreateToolHandlersOptions,
  McpImageContent,
  ResolvedAttachmentInfo,
  ResolvedFeedbackBatch,
} from "./tool-schemas.ts";

export {
  createLeaseSessionManager,
  formatWakeResultFields,
} from "./lease-manager.ts";

export interface ToolCtx {
  readonly options: CreateToolHandlersOptions;
  readonly hub: PairServerHandle;
  readonly leases: LeaseSessionManager;
}

const MAX_REPLY_TITLE_CHARS = 60;
const GENERIC_PROVIDERS = new Set(["artifact", "collection", "ask"]);

const stripTrailingSlash = (rawUrl: string): string =>
  rawUrl.replace(/\/+$/, "");

export function resolveBaseUrl(options: CreateToolHandlersOptions): string {
  return stripTrailingSlash(options.baseUrl ?? options.hub.url);
}

function acceptNonLoopbackUrl(raw: string): string | undefined {
  const normalized = stripTrailingSlash(raw);
  return isLoopbackUrl(normalized) ? undefined : normalized;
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

function formatHostBaseUrl(host: string, port: number): string {
  if (host.startsWith("http://") || host.startsWith("https://")) return host;
  return /:\d+$/.test(host) ? `http://${host}` : `http://${host}:${port}`;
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
  const phoneBase = resolvePhoneBaseUrl(options);
  return {
    href,
    url: `${resolveBaseUrl(options)}${href}`,
    ...(phoneBase ? { phoneUrl: `${phoneBase}${href}` } : {}),
  };
}

export const buildArtifactUrls = (
  options: CreateToolHandlersOptions,
  artifactId: string,
) => buildTargetUrls(options, `/a/${artifactId}`);

function wrapPageError(
  error: unknown,
  pageId: string | undefined,
  label: "TSX" | "HTML",
): never {
  if (!pageId) throw error;
  const message = error instanceof Error ? error.message : String(error);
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
  if (assertNonEmptyPublishedContent(options)) return [];
  const { hub, kind, content, pageId } = options;
  if (kind === "tsx") {
    try {
      const compiled = await hub.tsxCompiler.compile(content);
      const warnings = compiled.warnings ?? [];
      return pageId ? warnings.map((w) => `[page:${pageId}] ${w}`) : warnings;
    } catch (error) {
      wrapPageError(error, pageId, "TSX");
    }
  }
  if (kind === "html") {
    try {
      validateHtmlContent(content);
    } catch (error) {
      wrapPageError(error, pageId, "HTML");
    }
  }
  return [];
}

function deriveReplyNotificationTitle(
  rawText: string | undefined,
  fallback = "Feedback replied",
): string {
  const firstLine = (rawText ?? "")
    .split(/\r?\n/)
    .map((line) => line.trim())
    .find(Boolean);
  if (!firstLine) return fallback;
  const lead = (/^(.+?[.!?])(?:\s|$)/.exec(firstLine)?.[1] ?? firstLine)
    .replace(/\s+/g, " ")
    .trim();
  return lead.length <= MAX_REPLY_TITLE_CHARS
    ? lead
    : `${lead.slice(0, MAX_REPLY_TITLE_CHARS - 1).trimEnd()}…`;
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

async function resolveFeedbackReplyDecision(options: {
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
  const decision = await resolveFeedbackReplyDecision(options);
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

function toResolvedAttachment(
  stateDir: string,
  attachment: Attachment,
): ResolvedAttachmentInfo {
  const root = path.resolve(stateDir);
  const absPath = path.isAbsolute(attachment.path)
    ? path.resolve(attachment.path)
    : path.resolve(root, attachment.path);
  if (!absPath.startsWith(`${root}${path.sep}`)) {
    throw new Error(
      `Attachment path escapes state directory: "${attachment.path}".`,
    );
  }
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
  const resolveOne = (att: Attachment): ResolvedAttachmentInfo => {
    const info = toResolvedAttachment(stateDir, att);
    deduped.set(info.id, info);
    return info;
  };
  return {
    ...batch,
    attachments: batch.attachments.map(resolveOne),
    items: batch.items.map(({ attachments, ...rest }) =>
      attachments
        ? { ...rest, attachments: attachments.map(resolveOne) }
        : rest,
    ),
  };
}

export function buildImageContentBlocks(
  attachments: readonly ResolvedAttachmentInfo[],
): McpImageContent[] {
  const blocks: McpImageContent[] = [];
  for (const att of attachments) {
    if (att.kind === "image" && existsSync(att.path)) {
      blocks.push({
        type: "image",
        data: readFileSync(att.path).toString("base64"),
        mimeType: att.mimeType,
      });
    }
  }
  return blocks;
}

function assertCollectionPagesPublishedForReply(
  hub: PairServerHandle,
  targetId: string,
  batch: FeedbackBatch,
): void {
  const collection = hub.store.getCollection(targetId);
  if (!collection) return;
  const plugin = hub.plugins.getPlugin(collection.providerId);
  if (plugin?.allowUnfinishedOnUpdatedReply?.({ collection, batch }) === true) {
    return;
  }
  const unfinished = collection.pages.filter(
    (p) => p.status === "pending" || p.status === "started",
  );
  if (unfinished.length > 0) {
    const list = unfinished.map((p) => `"${p.id}" (${p.status})`).join(", ");
    throw new Error(
      `Cannot reply with outcome "updated" for batch "${batch.id}": collection "${targetId}" still has unpublished page(s) in progress (${list}). Publish all planned pages before closing feedback.`,
    );
  }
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
  assertCollectionPagesPublishedForReply(hub, targetId, batch);
  const contentUpdatedAt = hub.store.getCollection(targetId)
    ? hub.store.getCollectionContentUpdatedAt(targetId)
    : null;
  if (contentUpdatedAt && Date.parse(contentUpdatedAt) > batchMs) return;
  throw new Error(
    `Cannot reply with outcome "updated" for batch "${batch.id}": no revision was created chronologically after ${batch.createdAt}.`,
  );
}

const hasTargetAnnotations = (hub: PairServerHandle, id: string): boolean =>
  hub.store.listFeedback(id).length > 0 ||
  hub.store.listThreads(id).length > 0 ||
  readOverlaySidecar(hub.store, id).notes.length > 0;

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
  return (
    latest !== undefined &&
    latest.round === opts.round &&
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
    // Best-effort browser open.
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
  if (!injected && isTestProcess(env)) return false;
  try {
    (injected ?? defaultOpenBrowserUrl)(url);
    return true;
  } catch {
    return false;
  }
}

function resolveTargetProviderId(
  hub: PairServerHandle,
  targetId: string,
): string | undefined {
  return (
    hub.store.getCollection(targetId)?.providerId ??
    hub.store.getArtifact(targetId)?.providerId
  );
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
  if (!providerId || GENERIC_PROVIDERS.has(providerId)) return undefined;
  const plugin = options.hub.plugins.getPlugin(providerId);
  if (!plugin?.afterTool) return undefined;
  const raw = await plugin.afterTool({
    tool: options.tool,
    targetId: options.targetId,
    providerId,
    input: options.input,
    result: options.result,
  });
  const trimmed = typeof raw === "string" ? raw.trim() : "";
  return trimmed.length > 0 ? trimmed : undefined;
}

export function withToolLifecycle<
  TInput,
  TOutput extends Record<string, unknown>,
  TResult extends object,
>(options: {
  readonly ctx: ToolCtx;
  readonly schema: z.ZodType<TOutput, z.ZodTypeDef, TInput>;
  readonly leaseMode?: "register" | "refresh" | "none";
  readonly afterTool?: {
    readonly tool: PluginAfterToolName;
    readonly targetId: (
      input: NoInfer<TOutput>,
      result: NoInfer<TResult>,
    ) => string;
    readonly providerId?: (
      input: NoInfer<TOutput>,
      result: NoInfer<TResult>,
    ) => string | undefined;
  };
  readonly run: (input: TOutput) => Promise<TResult>;
}): (rawInput: unknown) => Promise<TResult> {
  const mode = options.leaseMode ?? "register";
  return async (rawInput) => {
    if (mode === "register") {
      await options.ctx.leases.ensureRegistered();
      options.ctx.leases.refreshAll();
    } else if (mode === "refresh") {
      options.ctx.leases.refreshAll();
    }
    const input = options.schema.parse(rawInput);
    const baseResult = await options.run(input);
    if (!options.afterTool) return baseResult;
    const guidance = await runPluginAfterTool({
      hub: options.ctx.hub,
      tool: options.afterTool.tool,
      targetId: options.afterTool.targetId(input, baseResult),
      providerId: options.afterTool.providerId?.(input, baseResult),
      input: { ...input },
      result: Object.fromEntries(Object.entries(baseResult)),
    });
    return guidance ? { ...baseResult, guidance } : baseResult;
  };
}
