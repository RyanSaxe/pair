import { deriveLiveness, resolveNamespace } from "@ryansaxe/pair-protocol";
import type { Artifact, Collection } from "@ryansaxe/pair-protocol";
import {
  checkUpstreamReachable,
  computeArtifactLiveness,
  isLoopbackUrl,
  updateTargetStatus,
} from "@ryansaxe/pair-server";
import type { PairServerHandle } from "@ryansaxe/pair-server";
import type { z } from "zod";
import {
  buildCreateCollectionHandler,
  buildUpdateCollectionHandler,
  createCollectionPageArtifact,
  findCollectionForArtifact,
  upsertCollectionPage,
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
} from "./tool-helpers.ts";
import type { LeaseSessionManager } from "./tool-helpers.ts";
import { withToolLifecycle } from "./tool-registry.ts";
import {
  AttachUrlToolInputSchema,
  CreateArtifactToolInputSchema,
  ListArtifactsToolInputSchema,
  ListCollectionsToolInputSchema,
  ReadArtifactToolInputSchema,
  SearchAllToolInputSchema,
  UpdateArtifactToolInputSchema,
} from "./tool-schemas.ts";
import type {
  CreateArtifactResult,
  CreateToolHandlersOptions,
  ListedArtifactSummary,
  ListedCollectionSummary,
  PairToolHandlers,
  ReadArtifactResult,
  UpdateArtifactResult,
} from "./tool-schemas.ts";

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
        ...(input.collectionId ? { pageId: input.pageId ?? input.id } : {}),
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
  if (!collection) {
    updateTargetStatus(hub, added.id, {
      text: "Updated artifact",
      state: "done",
      runId: "main",
    });
  }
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
      const linked = findCollectionForArtifact({
        hub,
        artifactId: existing.id,
        collectionId: input.collectionId,
        pageId: input.pageId,
      });
      const warnings = await validateArtifactContent({
        hub,
        kind: nextKind,
        content: input.content,
        status: input.status,
        pageId: linked?.pageId ?? input.pageId,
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
