import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { resolveNamespace } from "@ryansaxe/pair-protocol";
import type {
  Artifact,
  Collection,
  LivenessState,
} from "@ryansaxe/pair-protocol";
import {
  archiveTargetWithCascade,
  checkUpstreamReachable,
  computeArtifactLiveness,
  deriveTargetLiveness,
  hasTargetActiveReviewerState,
  isLoopbackUrl,
  updateTargetStatus,
} from "@ryansaxe/pair-server";
import type { PairServerHandle } from "@ryansaxe/pair-server";
import type { z } from "zod";
import {
  createCollectionPageArtifact,
  findCollectionForArtifact,
  upsertCollectionPage,
} from "./collection-pages.ts";
import {
  buildCreateCollectionHandler,
  buildListCollectionsHandler,
  buildSearchAllHandler,
  buildUpdateCollectionHandler,
} from "./collection-tools.ts";
import {
  buildAskUserHandler,
  buildReadFeedbackHandler,
  buildReadThreadHandler,
  buildReplyFeedbackHandler,
  buildReplyThreadHandler,
  buildSetStatusHandler,
} from "./feedback-tools.ts";
import {
  buildArtifactUrls,
  buildTargetUrls,
  createLeaseSessionManager,
  formatWakeResultFields,
  resolveBaseUrl,
  validateArtifactContent,
  withToolLifecycle,
} from "./tool-helpers.ts";
import type { ToolCtx } from "./tool-helpers.ts";
import {
  AttachUrlToolInputSchema,
  CreateArtifactToolInputSchema,
  ListArtifactsToolInputSchema,
  ReadArtifactToolInputSchema,
  UpdateArtifactToolInputSchema,
} from "./tool-schemas.ts";
import type {
  AttachUrlResult,
  CreateArtifactResult,
  CreateToolHandlersOptions,
  ListArtifactsResult,
  ListedArtifactSummary,
  PairToolHandlers,
  ReadArtifactResult,
  UpdateArtifactResult,
} from "./tool-schemas.ts";

const computeCheckedArtifactLiveness = (
  hub: PairServerHandle,
  artifact: Artifact,
  upstreamTimeoutMs?: number,
) =>
  computeArtifactLiveness(artifact, upstreamTimeoutMs, {
    hasActiveReviewerState: artifact.scratch
      ? hasTargetActiveReviewerState(hub.store, artifact.id)
      : false,
  });

function publishCreatedArtifact(options: {
  readonly ctx: ToolCtx;
  readonly artifact: Artifact;
  readonly lease: ReturnType<ToolCtx["leases"]["resolveForCreate"]>;
  readonly liveness: LivenessState;
}) {
  const { ctx, artifact, lease, liveness } = options;
  ctx.leases.trackOwned(artifact.id, lease);
  ctx.hub.indexDb.upsertDocument(
    ctx.hub.store.buildArtifactSearchDocument(artifact),
  );
  ctx.hub.sse.broadcast("artifact:updated", { artifact, liveness });
  return buildArtifactUrls(ctx.options, artifact.id);
}

function buildCreateArtifactHandler(
  ctx: ToolCtx,
): (rawInput: unknown) => Promise<CreateArtifactResult> {
  const { hub, leases } = ctx;
  return withToolLifecycle({
    ctx,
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
        ...(input.collectionId ? { pageId: input.pageId ?? input.id } : {}),
      });
      if (input.collectionId) {
        return createCollectionPageArtifact({ ctx, input, warnings });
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
        scratch: input.scratch,
        parentTargetId: input.parentTargetId,
        lease,
      });
      const liveness = deriveTargetLiveness(hub.store, artifact);
      const urls = publishCreatedArtifact({ ctx, artifact, lease, liveness });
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
    const match = col?.pages.find((p) => p.id === (input.pageId ?? input.id));
    if (match) existing = hub.store.getArtifact(match.artifactId);
  }
  if (!existing) throw new Error(`Artifact "${input.id}" not found.`);
  if (
    existing.kind === "url" &&
    (input.content !== undefined || input.data !== undefined)
  ) {
    throw new Error(
      `Cannot update artifact "${existing.id}" content or data because it is a live URL proxy (kind: "url") created by attach_url. Pass archived to archive or restore it.`,
    );
  }
  return existing;
}

function writeArtifactRevisionAndBroadcast(options: {
  readonly hub: PairServerHandle;
  readonly artifactId: string;
  readonly content: string;
  readonly input: z.output<typeof UpdateArtifactToolInputSchema>;
  readonly collection?: Collection;
}): Artifact {
  const { hub, artifactId, content, input, collection } = options;
  const added = hub.store.addRevision(artifactId, {
    content,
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
  hub.sse.broadcast("artifact:updated", {
    artifact: added,
    revision: added.revisions.at(-1),
    liveness: deriveTargetLiveness(hub.store, added),
  });
  if (!collection) {
    updateTargetStatus(hub, added.id, {
      text: "Updated artifact",
      state: "done",
      runId: "main",
    });
  }
  return added;
}

function resolveArtifactDataUrl(
  baseUrl: string,
  updated: Artifact,
  linked?: { readonly collectionId: string; readonly pageId: string },
): string | undefined {
  if (!updated.revisions.at(-1)?.dataPath) return undefined;
  return linked
    ? `${baseUrl}/s/${encodeURIComponent(linked.collectionId)}/p/${encodeURIComponent(linked.pageId)}/data.json`
    : `${baseUrl}/a/${encodeURIComponent(updated.id)}/data.json`;
}

function formatUpdateArtifactResult(options: {
  readonly ctx: ToolCtx;
  readonly updated: Artifact;
  readonly urls: { url: string; phoneUrl?: string; href: string };
  readonly linked?: { readonly collectionId: string; readonly pageId: string };
  readonly takenOverFrom?: string;
  readonly warnings: readonly string[];
  readonly dataOnly?: boolean;
  readonly liveness?: LivenessState;
}): UpdateArtifactResult {
  const { ctx, updated, urls, linked, warnings, dataOnly, liveness } = options;
  const latest = updated.revisions.at(-1);
  const dataUrl = resolveArtifactDataUrl(
    resolveBaseUrl(ctx.options),
    updated,
    linked,
  );
  return {
    id: updated.id,
    revision: updated.currentRevision,
    url: urls.url,
    ...(urls.phoneUrl ? { phoneUrl: urls.phoneUrl } : {}),
    revisionUrl: `${urls.url}?rev=${updated.currentRevision}`,
    ...(dataUrl ? { dataUrl } : {}),
    createdAt: latest?.createdAt ?? updated.updatedAt,
    ...(dataOnly ? { updatedAt: updated.updatedAt, dataOnly: true } : {}),
    archived: updated.archived,
    ...(liveness ? { liveness } : {}),
    ...(linked
      ? { collectionId: linked.collectionId, pageId: linked.pageId }
      : {}),
    ...(warnings.length > 0 ? { warnings } : {}),
    ...formatWakeResultFields(ctx.leases, options.takenOverFrom),
  };
}

function runDataOnlyArtifactUpdate(options: {
  readonly ctx: ToolCtx;
  readonly existing: Artifact;
  readonly linked: {
    readonly collection: Collection;
    readonly pageId: string;
  } | null;
  readonly data: unknown;
}): UpdateArtifactResult {
  const { ctx, existing, linked, data } = options;
  const { hub, leases } = ctx;
  const updated = hub.store.updateArtifactData(existing.id, data);
  if (!updated) throw new Error(`Artifact "${existing.id}" not found.`);
  const payload = {
    artifactId: existing.id,
    revision: updated.currentRevision,
    updatedAt: updated.updatedAt,
  };
  hub.sse.broadcast("artifact:data-updated", {
    targetId: existing.id,
    ...payload,
  });
  if (linked) {
    hub.sse.broadcast("artifact:data-updated", {
      targetId: linked.collection.id,
      pageId: linked.pageId,
      ...payload,
    });
  }
  const claim = leases.claimTarget(linked ? linked.collection.id : updated.id);
  const pageHref = linked
    ? (linked.collection.pages.find((p) => p.id === linked.pageId)?.href ??
      `/s/${encodeURIComponent(linked.collection.id)}/p/${encodeURIComponent(linked.pageId)}`)
    : undefined;
  return formatUpdateArtifactResult({
    ctx,
    updated: hub.store.getArtifact(updated.id) ?? updated,
    urls: pageHref
      ? buildTargetUrls(ctx.options, pageHref)
      : buildArtifactUrls(ctx.options, updated.id),
    ...(linked
      ? {
          linked: { collectionId: linked.collection.id, pageId: linked.pageId },
        }
      : {}),
    takenOverFrom: claim.takenOverFrom,
    warnings: [],
    dataOnly: true,
  });
}

async function runContentArtifactUpdate(options: {
  readonly ctx: ToolCtx;
  readonly existing: Artifact;
  readonly linked: {
    readonly collection: Collection;
    readonly pageId: string;
  } | null;
  readonly content: string;
  readonly input: z.output<typeof UpdateArtifactToolInputSchema>;
}): Promise<UpdateArtifactResult> {
  const { ctx, existing, linked, content, input } = options;
  const { hub, leases } = ctx;
  const nextKind = input.kind ?? existing.kind;
  const warnings = await validateArtifactContent({
    hub,
    kind: nextKind,
    content,
    status: input.status,
    pageId: linked?.pageId ?? input.pageId,
  });
  if (linked && nextKind !== "url") {
    const synced = await upsertCollectionPage({
      ctx,
      collection: linked.collection,
      pageId: linked.pageId,
      artifactId: existing.id,
      title: input.title ?? existing.title,
      kind: nextKind,
      content,
      data: input.data,
      summary: input.summary,
      round: input.round,
      status: input.status,
      writeArtifact: (active) =>
        writeArtifactRevisionAndBroadcast({
          hub,
          artifactId: existing.id,
          content,
          input,
          collection: active,
        }),
    });
    return formatUpdateArtifactResult({
      ctx,
      updated: synced.artifact ?? existing,
      urls: buildTargetUrls(ctx.options, synced.href),
      linked: { collectionId: synced.collection.id, pageId: synced.pageId },
      takenOverFrom: synced.takenOverFrom,
      warnings,
    });
  }
  const added = writeArtifactRevisionAndBroadcast({
    hub,
    artifactId: existing.id,
    content,
    input,
  });
  const claim = leases.claimTarget(added.id);
  return formatUpdateArtifactResult({
    ctx,
    updated: hub.store.getArtifact(added.id) ?? added,
    urls: buildArtifactUrls(ctx.options, added.id),
    takenOverFrom: claim.takenOverFrom,
    warnings,
  });
}

async function runArchiveOnlyArtifactUpdate(
  ctx: ToolCtx,
  existing: Artifact,
  input: z.output<typeof UpdateArtifactToolInputSchema>,
): Promise<UpdateArtifactResult> {
  if (input.archived === undefined) {
    throw new Error(
      'update_artifact requires at least one of "content", "data", or "archived".',
    );
  }
  if (input.title !== undefined) {
    ctx.hub.store.updateArtifact(existing.id, { title: input.title });
  }
  await archiveTargetWithCascade(ctx.hub, existing.id, input.archived);
  const claim = input.archived
    ? undefined
    : ctx.leases.claimTarget(existing.id);
  const updated = ctx.hub.store.getArtifact(existing.id) ?? existing;
  return formatUpdateArtifactResult({
    ctx,
    updated,
    urls: buildArtifactUrls(ctx.options, updated.id),
    takenOverFrom: claim?.takenOverFrom,
    warnings: [],
    liveness: deriveTargetLiveness(ctx.hub.store, updated),
  });
}

function buildUpdateArtifactHandler(
  ctx: ToolCtx,
): (rawInput: unknown) => Promise<UpdateArtifactResult> {
  const { hub } = ctx;
  return withToolLifecycle({
    ctx,
    schema: UpdateArtifactToolInputSchema,
    afterTool: {
      tool: "update_artifact",
      targetId: (_input, res) => res.collectionId ?? res.id,
    },
    run: async (input): Promise<UpdateArtifactResult> => {
      const existing = resolveUpdatableArtifact(hub, input);
      const linked = findCollectionForArtifact({
        hub,
        artifactId: existing.id,
        collectionId: input.collectionId,
        pageId: input.pageId,
      });
      if (input.content === undefined && input.data === undefined) {
        return runArchiveOnlyArtifactUpdate(ctx, existing, input);
      }
      const res =
        input.content === undefined
          ? runDataOnlyArtifactUpdate({
              ctx,
              existing,
              linked,
              data: input.data,
            })
          : await runContentArtifactUpdate({
              ctx,
              existing,
              linked,
              content: input.content,
              input,
            });
      if (input.archived === undefined) return res;
      await archiveTargetWithCascade(hub, existing.id, input.archived);
      const refreshed = hub.store.getArtifact(existing.id);
      return {
        ...res,
        archived: refreshed?.archived ?? input.archived,
        ...(refreshed
          ? { liveness: deriveTargetLiveness(hub.store, refreshed) }
          : {}),
      };
    },
  });
}

function resolveReadableArtifactRevision(
  hub: PairServerHandle,
  artifactId: string,
  requestedRevision?: number,
) {
  const artifact = hub.store.getArtifact(artifactId);
  if (!artifact) throw new Error(`Artifact "${artifactId}" not found.`);
  const targetRev = requestedRevision ?? artifact.currentRevision;
  const revision = artifact.revisions.find((r) => r.number === targetRev);
  if (!revision) {
    throw new Error(
      `Revision ${targetRev} not found for artifact "${artifactId}".`,
    );
  }
  return { artifact, revision };
}

function buildReadArtifactHandler(
  ctx: ToolCtx,
): (rawInput: unknown) => Promise<ReadArtifactResult> {
  const { hub } = ctx;
  return withToolLifecycle({
    ctx,
    schema: ReadArtifactToolInputSchema,
    leaseMode: "refresh",
    run: async (input): Promise<ReadArtifactResult> => {
      const { artifact, revision } = resolveReadableArtifactRevision(
        hub,
        input.artifactId,
        input.revision,
      );
      const read = hub.store.readRevision(artifact.id, revision.number);
      const urls = buildArtifactUrls(ctx.options, artifact.id);
      return {
        artifactId: artifact.id,
        title:
          read?.title ?? hub.store.readRevisionTitle(artifact, revision.number),
        kind: revision.kind,
        revision: revision.number,
        currentRevision: artifact.currentRevision,
        content: revision.kind === "url" ? null : (read?.content ?? null),
        ...(read?.hasData ? { data: read.data } : {}),
        url: urls.url,
        ...(urls.phoneUrl ? { phoneUrl: urls.phoneUrl } : {}),
        liveness: await computeCheckedArtifactLiveness(
          hub,
          artifact,
          ctx.options.upstreamTimeoutMs,
        ),
        ...(artifact.upstreamUrl ? { upstreamUrl: artifact.upstreamUrl } : {}),
      };
    },
  });
}

function buildAttachUrlHandler(
  ctx: ToolCtx,
): (rawInput: unknown) => Promise<AttachUrlResult> {
  const { hub, leases } = ctx;
  return withToolLifecycle({
    ctx,
    schema: AttachUrlToolInputSchema,
    run: async (input): Promise<AttachUrlResult> => {
      if (!isLoopbackUrl(input.url)) {
        throw new Error(
          `Upstream URL "${input.url}" must be a local loopback http or https address (127.0.0.1, localhost, or ::1).`,
        );
      }
      const reachable = await checkUpstreamReachable(
        input.url,
        ctx.options.upstreamTimeoutMs,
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
        scratch: input.scratch,
        parentTargetId: input.parentTargetId,
        lease,
      });
      const liveness = deriveTargetLiveness(hub.store, artifact, {
        upstreamReachable: reachable,
      });
      const urls = publishCreatedArtifact({ ctx, artifact, lease, liveness });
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

function buildListArtifactsHandler(
  ctx: ToolCtx,
): (rawInput?: unknown) => Promise<ListArtifactsResult> {
  const { hub } = ctx;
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
      const liveness = await computeCheckedArtifactLiveness(
        hub,
        artifact,
        ctx.options.upstreamTimeoutMs,
      );
      const urls = buildArtifactUrls(ctx.options, artifact.id);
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

export interface ToolRuntime {
  readonly handlers: PairToolHandlers;
  readonly invoke: (tool: string, rawArgs: unknown) => Promise<CallToolResult>;
}

const OPTIONAL_INPUT_TOOLS = new Set([
  "list_artifacts",
  "list_collections",
  "search_all",
]);

const toJsonToolResult = (value: unknown): CallToolResult => ({
  content: [{ type: "text", text: JSON.stringify(value, null, 2) }],
});

export function createToolRuntime(
  options: CreateToolHandlersOptions,
): ToolRuntime {
  assertValidToolOptions(options);
  const ctx: ToolCtx = {
    options,
    hub: options.hub,
    leases: createLeaseSessionManager(options),
  };
  const raw = {
    create_artifact: buildCreateArtifactHandler(ctx),
    update_artifact: buildUpdateArtifactHandler(ctx),
    create_collection: buildCreateCollectionHandler(ctx),
    update_collection: buildUpdateCollectionHandler(ctx),
    read_artifact: buildReadArtifactHandler(ctx),
    attach_url: buildAttachUrlHandler(ctx),
    read_feedback: buildReadFeedbackHandler(ctx),
    reply_feedback: buildReplyFeedbackHandler(ctx),
    read_thread: buildReadThreadHandler(ctx),
    reply_thread: buildReplyThreadHandler(ctx),
    ask_user: buildAskUserHandler(ctx),
    list_artifacts: buildListArtifactsHandler(ctx),
    list_collections: buildListCollectionsHandler(ctx),
    search_all: buildSearchAllHandler(ctx),
    set_status: buildSetStatusHandler(ctx),
  };
  const handlers: PairToolHandlers = {
    ...raw,
    releaseLeases: () => ctx.leases.releaseAll(),
  };
  const byName = new Map<string, (args: unknown) => Promise<unknown>>(
    Object.entries(raw),
  );
  return {
    handlers,
    invoke: async (tool, rawArgs): Promise<CallToolResult> => {
      if (tool === "read_feedback") {
        return { content: [...(await raw.read_feedback(rawArgs)).content] };
      }
      const fn = byName.get(tool);
      if (!fn) throw new Error(`Unknown MCP tool "${tool}".`);
      const args =
        OPTIONAL_INPUT_TOOLS.has(tool) && rawArgs === undefined ? {} : rawArgs;
      return toJsonToolResult(await fn(args));
    },
  };
}

export const createToolHandlers = (
  options: CreateToolHandlersOptions,
): PairToolHandlers => createToolRuntime(options).handlers;
