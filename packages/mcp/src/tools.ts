import { deriveLiveness, resolveNamespace } from "@ryansaxe/pair-protocol";
import { computeArtifactLiveness } from "@ryansaxe/pair-server";
import {
  buildAttachUrlHandler,
  buildCreateArtifactHandler,
  buildReadArtifactHandler,
  buildUpdateArtifactHandler,
} from "./artifact-tools.ts";
import { buildAskUserHandler } from "./ask-user.ts";
import {
  buildCreateCollectionHandler,
  buildUpdateCollectionHandler,
} from "./collection-tools.ts";
import {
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
} from "./tool-helpers.ts";
import type { LeaseSessionManager } from "./tool-helpers.ts";
import {
  ListArtifactsToolInputSchema,
  ListCollectionsToolInputSchema,
  SearchAllToolInputSchema,
} from "./tool-schemas.ts";
import type {
  CreateToolHandlersOptions,
  ListedArtifactSummary,
  ListedCollectionSummary,
  PairToolHandlers,
} from "./tool-schemas.ts";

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
