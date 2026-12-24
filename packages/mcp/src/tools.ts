import { deriveLiveness, resolveNamespace } from "@ryansaxe/pair-protocol";
import type {
  Artifact,
  Collection,
  FeedbackBatch,
} from "@ryansaxe/pair-protocol";
import {
  buildThreadSearchDocument,
  checkUpstreamReachable,
  computeArtifactLiveness,
  formatThreadRunId,
  isLoopbackUrl,
  readTargetLiveStatus,
  shouldIndexThread,
  updateTargetStatus,
  validateHtmlContent,
} from "@ryansaxe/pair-server";
import type { PairServerHandle } from "@ryansaxe/pair-server";
import type { z } from "zod";
import { buildAskUserHandler } from "./ask-user.ts";
import {
  buildCreateCollectionHandler,
  buildUpdateCollectionHandler,
  createCollectionPageArtifact,
  findCollectionForArtifact,
  upsertCollectionPage,
} from "./collection-tools.ts";
import {
  assertUpdatedRevisionAfterBatch,
  buildArtifactUrls,
  buildImageContentBlocks,
  buildReadFeedbackNextHint,
  buildTargetUrls,
  collectBatchAttachments,
  createLeaseSessionManager,
  formatWakeResultFields,
  resolveBaseUrl,
  runPluginAfterTool,
  saveAgentReplyNotification,
} from "./tool-helpers.ts";
import type { LeaseSessionManager } from "./tool-helpers.ts";
import { withToolLifecycle } from "./tool-registry.ts";
import {
  AttachUrlToolInputSchema,
  CreateArtifactToolInputSchema,
  ListArtifactsToolInputSchema,
  ListCollectionsToolInputSchema,
  ReadArtifactToolInputSchema,
  ReadFeedbackToolInputSchema,
  ReadThreadToolInputSchema,
  ReplyFeedbackToolInputSchema,
  ReplyThreadToolInputSchema,
  SearchAllToolInputSchema,
  SetStatusToolInputSchema,
  UpdateArtifactToolInputSchema,
} from "./tool-schemas.ts";
import type {
  CreateArtifactResult,
  CreateToolHandlersOptions,
  ListedArtifactSummary,
  ListedCollectionSummary,
  McpContentBlock,
  PairToolHandlers,
  ReadArtifactResult,
  ResolvedAttachmentInfo,
  SetStatusResult,
  UpdateArtifactResult,
} from "./tool-schemas.ts";

function isBatchPending(batch: FeedbackBatch): boolean {
  return batch.repliedAt === undefined && batch.outcome === undefined;
}

async function validateArtifactContent(options: {
  readonly hub: PairServerHandle;
  readonly kind: Artifact["kind"];
  readonly content: string;
  readonly status?: "pending" | "started" | "published";
}): Promise<string[]> {
  const { hub, kind, content, status } = options;
  const effectiveStatus = status ?? "published";
  if (content.trim().length === 0) {
    if (effectiveStatus !== "published") return [];
    if (kind === "html") validateHtmlContent(content);
    throw new Error(
      'Published content must not be empty. Provide page content or set status to "pending" or "started".',
    );
  }
  if (kind === "tsx") {
    const compiled = await hub.tsxCompiler.compile(content);
    return compiled.warnings ?? [];
  }
  if (kind === "html") validateHtmlContent(content);
  return [];
}

function buildCreateArtifactHandler(
  options: CreateToolHandlersOptions,
  leases: LeaseSessionManager,
): PairToolHandlers["create_artifact"] {
  const { hub } = options;
  return withToolLifecycle({
    hub,
    leases,
    schema: CreateArtifactToolInputSchema,
    afterTool: {
      tool: "create_artifact",
      targetId: (_input, res) => res.collectionId ?? res.id,
    },
    run: async (input): Promise<CreateArtifactResult> => {
      const warnings = await validateArtifactContent({
        hub,
        kind: input.kind,
        content: input.content,
        status: input.collectionId ? input.status : "published",
      });
      if (input.collectionId) {
        return createCollectionPageArtifact({
          handlerOptions: options,
          leases,
          input,
          warnings,
        });
      }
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
      hub.indexDb.upsertDocument(
        hub.store.buildArtifactSearchDocument(artifact),
      );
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
        ...(warnings.length > 0 ? { warnings } : {}),
        ...formatWakeResultFields(leases),
      };
    },
  });
}

function resolveUpdatableArtifact(
  hub: PairServerHandle,
  input: z.output<typeof UpdateArtifactToolInputSchema>,
): Artifact {
  let existing = hub.store.getArtifact(input.id);
  if (!existing && input.collectionId) {
    const col = hub.store.getCollection(input.collectionId);
    const pageKey = input.pageId ?? input.id;
    const match = col?.pages.find((p) => p.id === pageKey);
    if (match) existing = hub.store.getArtifact(match.artifactId);
  }
  if (!existing) throw new Error(`Artifact "${input.id}" not found.`);
  if (existing.kind === "url") {
    throw new Error(
      `Cannot update artifact "${existing.id}" with update_artifact because it is a live URL proxy (kind: "url") created by attach_url.`,
    );
  }
  return existing;
}

function writeArtifactRevisionAndBroadcast(options: {
  readonly hub: PairServerHandle;
  readonly artifactId: string;
  readonly input: z.output<typeof UpdateArtifactToolInputSchema>;
  readonly collection?: Collection;
}): Artifact {
  const { hub, artifactId, input, collection } = options;
  const added = hub.store.addRevision(artifactId, {
    content: input.content,
    data: input.data,
    summary: input.summary,
    title: input.title,
    kind: input.kind,
    round: input.round ?? collection?.round,
  });
  if (!added) throw new Error(`Artifact "${artifactId}" not found.`);
  if (!hub.store.isPluginManagedPageArtifact(added.id)) {
    hub.indexDb.upsertDocument(hub.store.buildArtifactSearchDocument(added));
  }
  const liveness = deriveLiveness({
    archived: added.archived,
    lease: added.lease,
  });
  hub.sse.broadcast("artifact:updated", {
    artifact: added,
    revision: added.revisions[added.revisions.length - 1],
    liveness,
  });
  updateTargetStatus(hub, added.id, {
    text: "Updated artifact",
    state: "done",
    runId: "main",
  });
  return added;
}

function formatUpdateArtifactResult(options: {
  readonly handlerOptions: CreateToolHandlersOptions;
  readonly leases: LeaseSessionManager;
  readonly updated: Artifact;
  readonly urls: { url: string; phoneUrl?: string; href: string };
  readonly linked?: { readonly collectionId: string; readonly pageId: string };
  readonly takenOverFrom?: string;
  readonly warnings: readonly string[];
}): UpdateArtifactResult {
  const { handlerOptions, leases, updated, urls, linked, warnings } = options;
  const latest = updated.revisions[updated.revisions.length - 1];
  return {
    id: updated.id,
    revision: updated.currentRevision,
    url: urls.url,
    ...(urls.phoneUrl ? { phoneUrl: urls.phoneUrl } : {}),
    revisionUrl: `${urls.url}?rev=${updated.currentRevision}`,
    ...(latest?.dataPath
      ? {
          dataUrl: `${resolveBaseUrl(handlerOptions)}/a/${updated.id}/data.json`,
        }
      : {}),
    createdAt: latest?.createdAt ?? updated.updatedAt,
    ...(linked
      ? { collectionId: linked.collectionId, pageId: linked.pageId }
      : {}),
    ...(warnings.length > 0 ? { warnings } : {}),
    ...formatWakeResultFields(leases, options.takenOverFrom),
  };
}

function buildUpdateArtifactHandler(
  options: CreateToolHandlersOptions,
  leases: LeaseSessionManager,
): PairToolHandlers["update_artifact"] {
  const { hub } = options;
  return withToolLifecycle({
    hub,
    leases,
    schema: UpdateArtifactToolInputSchema,
    afterTool: {
      tool: "update_artifact",
      targetId: (_input, res) => res.collectionId ?? res.id,
    },
    run: async (input): Promise<UpdateArtifactResult> => {
      const existing = resolveUpdatableArtifact(hub, input);
      const nextKind = input.kind ?? existing.kind;
      const warnings = await validateArtifactContent({
        hub,
        kind: nextKind,
        content: input.content,
        status: input.status,
      });
      const linked = findCollectionForArtifact({
        hub,
        artifactId: existing.id,
        collectionId: input.collectionId,
        pageId: input.pageId,
      });
      if (linked && nextKind !== "url") {
        const synced = await upsertCollectionPage({
          hub,
          leases,
          collection: linked.collection,
          pageId: linked.pageId,
          artifactId: existing.id,
          title: input.title ?? existing.title,
          kind: nextKind,
          content: input.content,
          data: input.data,
          summary: input.summary,
          round: input.round,
          status: input.status,
          writeArtifact: (activeCollection) =>
            writeArtifactRevisionAndBroadcast({
              hub,
              artifactId: existing.id,
              input,
              collection: activeCollection,
            }),
        });
        return formatUpdateArtifactResult({
          handlerOptions: options,
          leases,
          updated: synced.artifact ?? existing,
          urls: buildTargetUrls(options, synced.href),
          linked: {
            collectionId: synced.collection.id,
            pageId: synced.pageId,
          },
          takenOverFrom: synced.takenOverFrom,
          warnings,
        });
      }
      const added = writeArtifactRevisionAndBroadcast({
        hub,
        artifactId: existing.id,
        input,
      });
      const claim = leases.claimTarget(added.id);
      const updated = hub.store.getArtifact(added.id) ?? added;
      return formatUpdateArtifactResult({
        handlerOptions: options,
        leases,
        updated,
        urls: buildArtifactUrls(options, updated.id),
        takenOverFrom: claim.takenOverFrom,
        warnings,
      });
    },
  });
}

function resolveReadableRevision(
  hub: PairServerHandle,
  artifactId: string,
  requestedRev?: number,
) {
  const artifact = hub.store.getArtifact(artifactId);
  if (!artifact) {
    throw new Error(`Artifact "${artifactId}" not found.`);
  }
  const targetRev = requestedRev ?? artifact.currentRevision;
  const revision = artifact.revisions.find((rev) => rev.number === targetRev);
  if (!revision) {
    throw new Error(
      `Revision ${targetRev} not found for artifact "${artifactId}".`,
    );
  }
  return { artifact, revision };
}

function buildReadArtifactHandler(
  options: CreateToolHandlersOptions,
  leases: LeaseSessionManager,
): PairToolHandlers["read_artifact"] {
  const { hub, upstreamTimeoutMs } = options;
  return withToolLifecycle({
    hub,
    leases,
    schema: ReadArtifactToolInputSchema,
    leaseMode: "refresh",
    run: async (input): Promise<ReadArtifactResult> => {
      const { artifact, revision } = resolveReadableRevision(
        hub,
        input.artifactId,
        input.revision,
      );
      const read = hub.store.readRevision(artifact.id, revision.number);
      const content = revision.kind === "url" ? null : (read?.content ?? null);
      const title =
        read?.title ?? hub.store.readRevisionTitle(artifact, revision.number);
      const liveness = await computeArtifactLiveness(
        artifact,
        upstreamTimeoutMs,
      );
      const urls = buildArtifactUrls(options, artifact.id);
      return {
        artifactId: artifact.id,
        title,
        kind: revision.kind,
        revision: revision.number,
        currentRevision: artifact.currentRevision,
        content,
        ...(read?.hasData ? { data: read.data } : {}),
        url: urls.url,
        ...(urls.phoneUrl ? { phoneUrl: urls.phoneUrl } : {}),
        liveness,
        ...(artifact.upstreamUrl ? { upstreamUrl: artifact.upstreamUrl } : {}),
      };
    },
  });
}

function buildAttachUrlHandler(
  options: CreateToolHandlersOptions,
  leases: LeaseSessionManager,
): PairToolHandlers["attach_url"] {
  const { hub, upstreamTimeoutMs } = options;
  return withToolLifecycle({
    hub,
    leases,
    schema: AttachUrlToolInputSchema,
    run: async (input) => {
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
      hub.indexDb.upsertDocument(
        hub.store.buildArtifactSearchDocument(artifact),
      );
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
        ...formatWakeResultFields(leases),
      };
    },
  });
}

function findOwningCollectionId(
  hub: PairServerHandle,
  artifactId: string,
): string | null {
  for (const col of hub.store.listCollections()) {
    if (col.pages.some((p) => p.artifactId === artifactId)) return col.id;
  }
  return null;
}

function buildReadFeedbackHandler(
  options: CreateToolHandlersOptions,
  leases: LeaseSessionManager,
): PairToolHandlers["read_feedback"] {
  const { hub } = options;
  return withToolLifecycle({
    hub,
    leases,
    schema: ReadFeedbackToolInputSchema,
    run: async (input) => {
      const allBatches = hub.store.listFeedback(input.targetId);
      const pendingCount = allBatches.filter(isBatchPending).length;
      const owningCollectionId =
        allBatches.length === 0
          ? findOwningCollectionId(hub, input.targetId)
          : null;
      const selected = input.includeReplied
        ? allBatches
        : allBatches.filter(isBatchPending);
      const deduped = new Map<string, ResolvedAttachmentInfo>();
      const resolvedBatches = selected.map((batch) =>
        collectBatchAttachments(hub.store.stateDir, batch, deduped),
      );
      const attachments = [...deduped.values()];
      const imageBlocks = buildImageContentBlocks(attachments);
      if (pendingCount > 0) {
        updateTargetStatus(hub, input.targetId, {
          text: "Read feedback",
          state: "running",
          runId: "main",
        });
      }
      const guidance = await runPluginAfterTool({
        hub,
        tool: "read_feedback",
        targetId: input.targetId,
        input: { ...input },
        result: {
          targetId: input.targetId,
          pendingCount,
          batches: resolvedBatches,
        },
      });
      const next = buildReadFeedbackNextHint({
        pendingCount,
        guidance,
        targetId: input.targetId,
        owningCollectionId,
      });
      const textPayload = {
        targetId: input.targetId,
        pendingCount,
        batches: resolvedBatches,
        attachments,
        ...(next ? { next } : {}),
        ...(guidance ? { guidance } : {}),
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
        ...(guidance ? { guidance } : {}),
      };
    },
  });
}

function buildReplyFeedbackHandler(
  options: CreateToolHandlersOptions,
  leases: LeaseSessionManager,
): PairToolHandlers["reply_feedback"] {
  const { hub } = options;
  return withToolLifecycle({
    hub,
    leases,
    schema: ReplyFeedbackToolInputSchema,
    afterTool: {
      tool: "reply_feedback",
      targetId: (input) => input.targetId,
    },
    run: async (input) => {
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
      const claim = leases.claimTarget(input.targetId);
      const replySummary = input.summary ?? input.text;
      updateTargetStatus(hub, input.targetId, {
        text: "Replied to feedback",
        state: "done",
        runId: "main",
      });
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
        ...(claim.takenOverFrom ? { takenOverFrom: claim.takenOverFrom } : {}),
      };
    },
  });
}

function advanceRunningThreadReadMilestone(
  hub: PairServerHandle,
  targetId: string,
  threadId: string,
): void {
  const runId = formatThreadRunId(threadId);
  const existing = readTargetLiveStatus(hub.store, targetId).runs[runId];
  if (!existing || existing.state !== "running") return;
  if (existing.steps.at(-1)?.text !== "Sent to agent") return;
  updateTargetStatus(hub, targetId, {
    text: "Reading thread",
    state: "running",
    runId,
    threadId,
  });
}

function buildReadThreadHandler(
  options: CreateToolHandlersOptions,
  leases: LeaseSessionManager,
): PairToolHandlers["read_thread"] {
  const { hub } = options;
  return withToolLifecycle({
    hub,
    leases,
    schema: ReadThreadToolInputSchema,
    afterTool: {
      tool: "read_thread",
      targetId: (input) => input.targetId,
    },
    run: async (input) => {
      if (input.threadId) {
        const thread = hub.store.getThread(input.targetId, input.threadId);
        if (!thread) {
          throw new Error(
            `Thread "${input.threadId}" not found for target "${input.targetId}".`,
          );
        }
        advanceRunningThreadReadMilestone(hub, input.targetId, input.threadId);
        return { targetId: input.targetId, thread, threads: [thread] };
      }
      return {
        targetId: input.targetId,
        threads: hub.store.listThreads(input.targetId),
      };
    },
  });
}

function recordThreadReplyStatus(options: {
  readonly hub: PairServerHandle;
  readonly input: z.output<typeof ReplyThreadToolInputSchema>;
  readonly updated: ReturnType<PairServerHandle["store"]["addThreadMessage"]>;
}): void {
  const { hub, input, updated } = options;
  if (!updated) return;
  if (input.text || input.html || input.tsx) {
    updateTargetStatus(hub, input.targetId, {
      text: "Replied to thread",
      state: "done",
      runId: formatThreadRunId(input.threadId),
      threadId: input.threadId,
    });
    saveAgentReplyNotification({
      hub,
      targetId: input.targetId,
      title: "Agent replied",
      summary: input.text ?? "Agent responded on thread",
      thread: updated,
    });
    return;
  }
  if (input.ack) {
    updateTargetStatus(hub, input.targetId, {
      text: "Acknowledged",
      state: "done",
      runId: formatThreadRunId(input.threadId),
      threadId: input.threadId,
    });
  }
}

async function validateThreadReplyBody(
  hub: PairServerHandle,
  input: z.output<typeof ReplyThreadToolInputSchema>,
): Promise<void> {
  if (!input.ack && !input.text && !input.html && !input.tsx) {
    throw new Error(
      "reply_thread requires at least one of ack: true, text, html, or tsx.",
    );
  }
  if (input.tsx !== undefined) {
    await hub.tsxCompiler.compile(input.tsx, undefined, { kind: "reply" });
  }
  if (input.html !== undefined) validateHtmlContent(input.html);
}

function buildReplyThreadHandler(
  options: CreateToolHandlersOptions,
  leases: LeaseSessionManager,
): PairToolHandlers["reply_thread"] {
  const { hub } = options;
  return withToolLifecycle({
    hub,
    leases,
    schema: ReplyThreadToolInputSchema,
    afterTool: {
      tool: "reply_thread",
      targetId: (input) => input.targetId,
    },
    run: async (input) => {
      await validateThreadReplyBody(hub, input);
      const updated = hub.store.addThreadMessage(
        input.targetId,
        input.threadId,
        {
          author: "agent",
          ack: input.ack,
          text: input.text,
          html: input.html,
          tsx: input.tsx,
          state: input.state,
        },
      );
      if (!updated) {
        throw new Error(
          `Thread "${input.threadId}" not found for target "${input.targetId}".`,
        );
      }
      const claim = leases.claimTarget(input.targetId);
      const message = updated.messages[updated.messages.length - 1];
      if (!message) {
        throw new Error(`Thread "${input.threadId}" has no messages.`);
      }
      if (shouldIndexThread(updated)) {
        hub.indexDb.upsertDocument(
          buildThreadSearchDocument(hub.store, updated),
        );
      }
      recordThreadReplyStatus({ hub, input, updated });
      hub.sse.broadcast("thread:updated", {
        targetId: input.targetId,
        thread: updated,
      });
      return {
        targetId: input.targetId,
        thread: updated,
        message,
        ...(claim.takenOverFrom ? { takenOverFrom: claim.takenOverFrom } : {}),
      };
    },
  });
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

    for (const artifact of hub.store.listArtifacts()) {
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
      if (liveness === "live") live.push(summary);
      else if (liveness === "archived") archived.push(summary);
      else offline.push(summary);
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
      const liveness = deriveLiveness({
        archived: collection.archived,
        lease: collection.lease,
      });
      const urls = buildTargetUrls(
        options,
        collection.baseHref ?? `/s/${encodeURIComponent(collection.id)}`,
      );
      const pages = collection.pages.map((page) => ({
        id: page.id,
        artifactId: page.artifactId,
        title: page.title,
        kind: hub.store.getArtifact(page.artifactId)?.kind ?? "html",
        status: page.status,
      }));
      collections.push({
        id: collection.id,
        collectionId: collection.id,
        title: collection.title,
        namespace,
        round: collection.round,
        ...(collection.metadata === undefined
          ? {}
          : { metadata: collection.metadata }),
        liveness,
        href: urls.href,
        url: urls.url,
        ...(urls.phoneUrl ? { phoneUrl: urls.phoneUrl } : {}),
        pageCount: collection.pages.length,
        pages,
        updatedAt: collection.updatedAt,
      });
    }
    return { collections, total: collections.length };
  };
}

function parseInlineNamespaceQuery(
  rawText: string,
  explicitNamespace?: string,
): { readonly text: string; readonly namespace?: string } {
  if (explicitNamespace) {
    return { text: rawText, namespace: explicitNamespace };
  }
  const match = /(?:^|\s)in:([a-z0-9][a-z0-9._-]{0,63})(?=\s|$)/i.exec(rawText);
  if (!match?.[1]) return { text: rawText };
  const namespace = match[1].toLowerCase();
  const stripped = rawText
    .replace(/(?:^|\s)in:[a-z0-9][a-z0-9._-]{0,63}(?=\s|$)/gi, " ")
    .replace(/\s+/g, " ")
    .trim();
  return { text: stripped, namespace };
}

function buildSearchAllHandler(
  options: CreateToolHandlersOptions,
): PairToolHandlers["search_all"] {
  const { hub } = options;
  return async (rawInput = {}) => {
    const input = SearchAllToolInputSchema.parse(rawInput);
    for (const doc of await hub.plugins.collectSearchDocuments()) {
      hub.indexDb.upsertDocument(doc);
    }
    const parsed = parseInlineNamespaceQuery(input.text, input.namespace);
    const hits = hub.indexDb.search({
      text: parsed.text,
      namespace: parsed.namespace,
      includeExcluded: input.includeExcluded,
      limit: input.limit,
    });
    return {
      query: parsed.text,
      ...(parsed.namespace ? { namespace: parsed.namespace } : {}),
      includeExcluded: input.includeExcluded,
      total: hits.length,
      hits,
    };
  };
}

function buildSetStatusHandler(
  options: CreateToolHandlersOptions,
  leases: LeaseSessionManager,
): PairToolHandlers["set_status"] {
  const { hub } = options;
  return withToolLifecycle({
    hub,
    leases,
    schema: SetStatusToolInputSchema,
    run: async (input): Promise<SetStatusResult> => {
      leases.claimTarget(input.targetId, { onlyIfDeadOrUnowned: true });
      const result = updateTargetStatus(hub, input.targetId, {
        text: input.text,
        runId: input.runId,
        label: input.label,
        state: input.state,
        threadId: input.threadId,
        guardUnansweredThread: true,
      });
      return {
        ok: true,
        targetId: input.targetId,
        ...(result.status ? { status: result.status } : {}),
        runs: result.runs,
        ...(result.warning ? { warning: result.warning } : {}),
      };
    },
  });
}

function buildWrappedAskUserHandler(
  options: CreateToolHandlersOptions,
  leases: LeaseSessionManager,
): PairToolHandlers["ask_user"] {
  const inner = buildAskUserHandler(options, leases);
  return async (rawInput) => {
    const result = await inner(rawInput);
    if (rawInput.targetId) leases.claimTarget(rawInput.targetId);
    return result;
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
    create_collection: buildCreateCollectionHandler(options, leases),
    update_collection: buildUpdateCollectionHandler(options, leases),
    read_artifact: buildReadArtifactHandler(options, leases),
    attach_url: buildAttachUrlHandler(options, leases),
    read_feedback: buildReadFeedbackHandler(options, leases),
    reply_feedback: buildReplyFeedbackHandler(options, leases),
    read_thread: buildReadThreadHandler(options, leases),
    reply_thread: buildReplyThreadHandler(options, leases),
    ask_user: buildWrappedAskUserHandler(options, leases),
    list_artifacts: buildListArtifactsHandler(options),
    list_collections: buildListCollectionsHandler(options),
    search_all: buildSearchAllHandler(options),
    set_status: buildSetStatusHandler(options, leases),
    releaseLeases: () => leases.releaseAll(),
  };
}
