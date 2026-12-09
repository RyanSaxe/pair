import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import {
  AgentLeaseSchema,
  NamespaceSchema,
  PlanBundleSchema,
  ThreadStateSchema,
  deriveLiveness,
  resolveNamespace,
} from "@pair/protocol";
import type {
  Artifact,
  Attachment,
  FeedbackBatch,
  FeedbackItem,
  LivenessState,
  PlanBundle,
  SearchHit,
  Thread,
  ThreadMessage,
} from "@pair/protocol";
import { checkUpstreamReachable, isLoopbackUrl } from "@pair/server";
import type { PairServerHandle } from "@pair/server";
import { z } from "zod";

export const CreateArtifactToolShape = {
  id: z.string().min(1).optional(),
  title: z.string().min(1),
  kind: z.enum(["html", "tsx"]).default("html"),
  content: z.string(),
  data: z.unknown().optional(),
  summary: z.string().optional(),
  namespace: NamespaceSchema.optional(),
  providerId: z.string().min(1).default("artifact"),
  lease: AgentLeaseSchema.nullable().optional(),
};
export const CreateArtifactToolInputSchema = z.object(CreateArtifactToolShape);
export type CreateArtifactToolInput = z.input<
  typeof CreateArtifactToolInputSchema
>;

export const UpdateArtifactToolShape = {
  id: z.string().min(1),
  content: z.string(),
  data: z.unknown().optional(),
  summary: z.string().optional(),
  title: z.string().min(1).optional(),
  kind: z.enum(["html", "tsx"]).optional(),
};
export const UpdateArtifactToolInputSchema = z.object(UpdateArtifactToolShape);
export type UpdateArtifactToolInput = z.input<
  typeof UpdateArtifactToolInputSchema
>;

export const AttachUrlToolShape = {
  id: z.string().min(1).optional(),
  title: z.string().min(1),
  url: z.string().url(),
  summary: z.string().optional(),
  namespace: NamespaceSchema.optional(),
  providerId: z.string().min(1).default("artifact"),
  lease: AgentLeaseSchema.nullable().optional(),
};
export const AttachUrlToolInputSchema = z.object(AttachUrlToolShape);
export type AttachUrlToolInput = z.input<typeof AttachUrlToolInputSchema>;

export const ReadFeedbackToolShape = {
  targetId: z.string().min(1),
  includeReplied: z.boolean().default(false),
};
export const ReadFeedbackToolInputSchema = z.object(ReadFeedbackToolShape);
export type ReadFeedbackToolInput = z.input<typeof ReadFeedbackToolInputSchema>;

export const ReplyFeedbackToolShape = {
  targetId: z.string().min(1),
  batchId: z.string().min(1),
  outcome: z.enum(["updated", "answered", "acknowledged"]),
};
export const ReplyFeedbackToolInputSchema = z.object(ReplyFeedbackToolShape);
export type ReplyFeedbackToolInput = z.input<
  typeof ReplyFeedbackToolInputSchema
>;

export const ReadThreadToolShape = {
  targetId: z.string().min(1),
  threadId: z.string().min(1).optional(),
};
export const ReadThreadToolInputSchema = z.object(ReadThreadToolShape);
export type ReadThreadToolInput = z.input<typeof ReadThreadToolInputSchema>;

export const ReplyThreadToolShape = {
  targetId: z.string().min(1),
  threadId: z.string().min(1),
  ack: z.boolean().optional(),
  text: z.string().optional(),
  html: z.string().optional(),
  tsx: z.string().optional(),
  state: ThreadStateSchema.optional(),
};
export const ReplyThreadToolInputSchema = z.object(ReplyThreadToolShape);
export type ReplyThreadToolInput = z.input<typeof ReplyThreadToolInputSchema>;

export const ListArtifactsToolShape = {
  namespace: NamespaceSchema.optional(),
};
export const ListArtifactsToolInputSchema = z.object(ListArtifactsToolShape);
export type ListArtifactsToolInput = z.input<
  typeof ListArtifactsToolInputSchema
>;

export const SearchAllToolShape = {
  text: z.string().default(""),
  namespace: NamespaceSchema.optional(),
  includeExcluded: z.boolean().default(false),
  limit: z.number().int().positive().optional(),
};
export const SearchAllToolInputSchema = z.object(SearchAllToolShape);
export type SearchAllToolInput = z.input<typeof SearchAllToolInputSchema>;

export const GetPlanToolShape = {
  collectionId: z.string().min(1),
};
export const GetPlanToolInputSchema = z.object(GetPlanToolShape);
export type GetPlanToolInput = z.input<typeof GetPlanToolInputSchema>;

export type PlanBundleProvider = (
  collectionId: string,
) => Promise<PlanBundle | null | undefined> | PlanBundle | null | undefined;

export interface CreateToolHandlersOptions {
  readonly hub: PairServerHandle;
  readonly baseUrl?: string;
  readonly phoneBaseUrl?: string;
  readonly getPlanBundle?: PlanBundleProvider;
  readonly upstreamTimeoutMs?: number;
  readonly env?: NodeJS.ProcessEnv;
}

export interface CreateArtifactResult {
  readonly id: string;
  readonly revision: number;
  readonly url: string;
  readonly phoneUrl?: string;
  readonly href: string;
  readonly namespace: string;
  readonly liveness: LivenessState;
}

export interface UpdateArtifactResult {
  readonly id: string;
  readonly revision: number;
  readonly url: string;
  readonly phoneUrl?: string;
  readonly revisionUrl: string;
  readonly dataUrl?: string;
  readonly createdAt: string;
}

export interface AttachUrlResult {
  readonly id: string;
  readonly revision: number;
  readonly url: string;
  readonly phoneUrl?: string;
  readonly href: string;
  readonly upstreamUrl: string;
  readonly reachable: boolean;
  readonly liveness: LivenessState;
}

export interface ResolvedAttachmentInfo {
  readonly id: string;
  readonly name: string;
  readonly mimeType: string;
  readonly bytes: number;
  readonly kind: "image" | "file";
  readonly path: string;
  readonly relativePath: string;
  readonly createdAt: string;
}

export interface ResolvedFeedbackItem extends Omit<
  FeedbackItem,
  "attachments"
> {
  readonly attachments?: readonly ResolvedAttachmentInfo[];
}

export interface ResolvedFeedbackBatch extends Omit<
  FeedbackBatch,
  "items" | "attachments"
> {
  readonly items: readonly ResolvedFeedbackItem[];
  readonly attachments: readonly ResolvedAttachmentInfo[];
}

export interface McpTextContent {
  readonly type: "text";
  readonly text: string;
}

export interface McpImageContent {
  readonly type: "image";
  readonly data: string;
  readonly mimeType: string;
}

export type McpContentBlock = McpTextContent | McpImageContent;

export interface ReadFeedbackResult {
  readonly targetId: string;
  readonly pendingCount: number;
  readonly batches: readonly ResolvedFeedbackBatch[];
  readonly attachments: readonly ResolvedAttachmentInfo[];
  readonly imageBlocks: readonly McpImageContent[];
  readonly content: readonly McpContentBlock[];
}

export interface ReplyFeedbackResult {
  readonly feedback: FeedbackBatch;
}

export interface ReadThreadResult {
  readonly targetId: string;
  readonly thread?: Thread;
  readonly threads: readonly Thread[];
}

export interface ReplyThreadResult {
  readonly targetId: string;
  readonly thread: Thread;
  readonly message: ThreadMessage;
}

export interface ListedArtifactSummary {
  readonly id: string;
  readonly title: string;
  readonly kind: Artifact["kind"];
  readonly namespace: string;
  readonly revision: number;
  readonly liveness: LivenessState;
  readonly href: string;
  readonly url: string;
  readonly phoneUrl?: string;
  readonly upstreamUrl?: string;
  readonly updatedAt: string;
}

export interface ListArtifactsResult {
  readonly live: readonly ListedArtifactSummary[];
  readonly offline: readonly ListedArtifactSummary[];
  readonly archived: readonly ListedArtifactSummary[];
  readonly total: number;
}

export interface SearchAllResult {
  readonly query: string;
  readonly namespace?: string;
  readonly includeExcluded: boolean;
  readonly total: number;
  readonly hits: readonly SearchHit[];
}

export interface GetPlanResult {
  readonly bundle: PlanBundle;
  readonly handoffPrompt: string;
}

export interface PairToolHandlers {
  readonly create_artifact: (
    rawInput: CreateArtifactToolInput,
  ) => Promise<CreateArtifactResult>;
  readonly update_artifact: (
    rawInput: UpdateArtifactToolInput,
  ) => Promise<UpdateArtifactResult>;
  readonly attach_url: (
    rawInput: AttachUrlToolInput,
  ) => Promise<AttachUrlResult>;
  readonly read_feedback: (
    rawInput: ReadFeedbackToolInput,
  ) => Promise<ReadFeedbackResult>;
  readonly reply_feedback: (
    rawInput: ReplyFeedbackToolInput,
  ) => Promise<ReplyFeedbackResult>;
  readonly read_thread: (
    rawInput: ReadThreadToolInput,
  ) => Promise<ReadThreadResult>;
  readonly reply_thread: (
    rawInput: ReplyThreadToolInput,
  ) => Promise<ReplyThreadResult>;
  readonly list_artifacts: (
    rawInput?: ListArtifactsToolInput,
  ) => Promise<ListArtifactsResult>;
  readonly search_all: (
    rawInput?: SearchAllToolInput,
  ) => Promise<SearchAllResult>;
  readonly get_plan: (rawInput: GetPlanToolInput) => Promise<GetPlanResult>;
}

const OPEN_DECISION_PATTERN =
  /data-open-decision\s*=\s*["']true["']|data-decision-state\s*=\s*["']open["']/i;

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
  return `http://${trimmed}:${port}`;
}

function resolvePhoneBaseUrl(
  options: CreateToolHandlersOptions,
): string | undefined {
  if (options.phoneBaseUrl) {
    return stripTrailingSlash(options.phoneBaseUrl);
  }
  const configHost = options.hub.getConfig().host?.trim();
  if (configHost) {
    return formatHostBaseUrl(configHost, options.hub.port);
  }
  const envHost = (options.env ?? process.env).PAIR_HOST?.trim();
  if (envHost) {
    return formatHostBaseUrl(envHost, options.hub.port);
  }
  return undefined;
}

function buildArtifactUrls(
  options: CreateToolHandlersOptions,
  artifactId: string,
): { url: string; phoneUrl?: string; href: string } {
  const href = `/a/${artifactId}`;
  const baseUrl = resolveBaseUrl(options);
  const phoneBase = resolvePhoneBaseUrl(options);
  return {
    href,
    url: `${baseUrl}${href}`,
    ...(phoneBase ? { phoneUrl: `${phoneBase}${href}` } : {}),
  };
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
  const pages = [];
  for (const page of collection.pages) {
    const rev = hub.store.readRevision(page.artifactId);
    if (!rev) continue;
    if (OPEN_DECISION_PATTERN.test(rev.content)) {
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

function buildCreateArtifactHandler(
  options: CreateToolHandlersOptions,
): PairToolHandlers["create_artifact"] {
  const { hub } = options;
  return async (rawInput) => {
    const input = CreateArtifactToolInputSchema.parse(rawInput);
    const artifact = hub.store.createArtifact({
      id: input.id,
      title: input.title,
      kind: input.kind,
      content: input.content,
      data: input.data,
      summary: input.summary,
      namespace: input.namespace,
      providerId: input.providerId,
      lease: input.lease ?? null,
    });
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
): PairToolHandlers["update_artifact"] {
  const { hub } = options;
  return async (rawInput) => {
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
): PairToolHandlers["attach_url"] {
  const { hub, upstreamTimeoutMs } = options;
  return async (rawInput) => {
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
    const artifact = hub.store.createArtifact({
      id: input.id,
      title: input.title,
      kind: "url",
      content: input.url,
      upstreamUrl: input.url,
      summary: input.summary,
      namespace: input.namespace,
      providerId: input.providerId,
      lease: input.lease ?? null,
    });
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
): PairToolHandlers["read_feedback"] {
  const { hub } = options;
  return async (rawInput) => {
    const input = ReadFeedbackToolInputSchema.parse(rawInput);
    const allBatches = hub.store.listFeedback(input.targetId);
    const selected = input.includeReplied
      ? allBatches
      : allBatches.filter(
          (batch) =>
            batch.repliedAt === undefined && batch.outcome === undefined,
        );
    const deduped = new Map<string, ResolvedAttachmentInfo>();
    const resolvedBatches = selected.map((batch) =>
      collectBatchAttachments(hub.store.stateDir, batch, deduped),
    );
    const attachments = [...deduped.values()];
    const imageBlocks = buildImageContentBlocks(attachments);
    const textPayload = {
      targetId: input.targetId,
      pendingCount: resolvedBatches.length,
      batches: resolvedBatches,
      attachments,
    };
    const content: McpContentBlock[] = [
      { type: "text", text: JSON.stringify(textPayload, null, 2) },
      ...imageBlocks,
    ];
    return {
      targetId: input.targetId,
      pendingCount: resolvedBatches.length,
      batches: resolvedBatches,
      attachments,
      imageBlocks,
      content,
    };
  };
}

function buildReplyFeedbackHandler(
  options: CreateToolHandlersOptions,
): PairToolHandlers["reply_feedback"] {
  const { hub } = options;
  return async (rawInput) => {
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
    });
    if (!updated) {
      throw new Error(
        `Feedback batch "${input.batchId}" not found for target "${input.targetId}".`,
      );
    }
    hub.sse.broadcast("feedback:created", {
      targetId: input.targetId,
      feedback: updated,
    });
    return { feedback: updated };
  };
}

function buildReadThreadHandler(
  options: CreateToolHandlersOptions,
): PairToolHandlers["read_thread"] {
  const { hub } = options;
  return async (rawInput) => {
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
): PairToolHandlers["reply_thread"] {
  const { hub } = options;
  return async (rawInput) => {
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

export function createToolHandlers(
  options: CreateToolHandlersOptions,
): PairToolHandlers {
  return {
    create_artifact: buildCreateArtifactHandler(options),
    update_artifact: buildUpdateArtifactHandler(options),
    attach_url: buildAttachUrlHandler(options),
    read_feedback: buildReadFeedbackHandler(options),
    reply_feedback: buildReplyFeedbackHandler(options),
    read_thread: buildReadThreadHandler(options),
    reply_thread: buildReplyThreadHandler(options),
    list_artifacts: buildListArtifactsHandler(options),
    search_all: buildSearchAllHandler(options),
    get_plan: buildGetPlanHandler(options),
  };
}
