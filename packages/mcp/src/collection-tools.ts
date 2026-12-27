import { randomUUID } from "node:crypto";
import { resolveNamespace } from "@ryansaxe/pair-protocol";
import type {
  AgentLease,
  Collection,
  LivenessState,
  PairPlugin,
  PluginCollectionMutationResult,
} from "@ryansaxe/pair-protocol";
import {
  archiveTargetWithCascade,
  buildArchivePatch,
  deriveTargetLiveness,
  findAttachedChildIds,
  syncCollectionBackingArtifactsArchived,
} from "@ryansaxe/pair-server";
import type { PairServerHandle } from "@ryansaxe/pair-server";
import type { z } from "zod";
import {
  completePublishedPageRuns,
  createBackingPagesForGenericCollection,
  getCollectionPlugin,
  resolveRequiredPlugin,
  validateCollectionPages,
} from "./collection-pages.ts";
import {
  buildTargetUrls,
  formatWakeResultFields,
  maybeOpenBrowser,
  resolveBaseUrl,
} from "./tool-helpers.ts";
import type { LeaseSessionManager } from "./tool-helpers.ts";
import { withToolLifecycle } from "./tool-registry.ts";
import {
  CreateCollectionToolInputSchema,
  UpdateCollectionToolInputSchema,
} from "./tool-schemas.ts";
import type {
  CreateCollectionResult,
  CreateToolHandlersOptions,
  PairToolHandlers,
  PublishedCollectionPageSummary,
  UpdateCollectionResult,
} from "./tool-schemas.ts";

export {
  completePublishedPageRuns,
  createCollectionPageArtifact,
  findCollectionForArtifact,
  upsertCollectionPage,
} from "./collection-pages.ts";
export type {
  UpsertCollectionPageOptions,
  UpsertCollectionPageResult,
} from "./collection-pages.ts";

function expandPluginExtras(
  options: CreateToolHandlersOptions,
  extra: Record<string, unknown> | undefined,
): Record<string, unknown> {
  if (!extra) return {};
  const out: Record<string, unknown> = { ...extra };
  let baseUrl: string | undefined;
  for (const [key, value] of Object.entries(extra)) {
    if (
      key.length > 3 &&
      key.endsWith("Url") &&
      typeof value === "string" &&
      value.startsWith("/")
    ) {
      baseUrl ??= resolveBaseUrl(options);
      const hrefKey = `${key.slice(0, -3)}Href`;
      if (!(hrefKey in out)) out[hrefKey] = value;
      out[key] = `${baseUrl}${value}`;
    }
  }
  return out;
}

function persistPluginBaseHref(
  hub: PairServerHandle,
  collection: Collection,
  pluginHref: string | undefined,
): Collection {
  if (!pluginHref?.startsWith("/") || collection.baseHref === pluginHref) {
    return collection;
  }
  return (
    hub.store.updateCollection(collection.id, { baseHref: pluginHref }) ??
    collection
  );
}

interface PublishedCollectionBase {
  readonly id: string;
  readonly collectionId: string;
  readonly title: string;
  readonly providerId: string;
  readonly namespace: string;
  readonly round: number;
  readonly href: string;
  readonly url: string;
  readonly phoneUrl?: string;
  readonly liveness: LivenessState;
  readonly pageCount: number;
  readonly pages: readonly PublishedCollectionPageSummary[];
  readonly metadata?: Record<string, unknown>;
  readonly wakeStatus: "ready" | "unconfigured";
  readonly wakeHint?: string;
  readonly takenOverFrom?: string;
  readonly warnings?: readonly string[];
  readonly [key: string]: unknown;
}

function publishCollectionMutation(options: {
  readonly handlerOptions: CreateToolHandlersOptions;
  readonly leases: LeaseSessionManager;
  readonly rawCollection: Collection;
  readonly pluginResult?: PluginCollectionMutationResult;
  readonly warnings: readonly string[];
  readonly takenOverFrom?: string;
}): {
  readonly collection: Collection;
  readonly urls: { url: string; phoneUrl?: string; href: string };
  readonly base: PublishedCollectionBase;
} {
  const { handlerOptions, leases, pluginResult, warnings, takenOverFrom } =
    options;
  const { hub } = handlerOptions;
  const collection = persistPluginBaseHref(
    hub,
    options.rawCollection,
    pluginResult?.href,
  );
  hub.indexDb.upsertDocument(
    hub.store.buildCollectionSearchDocument(collection),
  );
  const liveness = deriveTargetLiveness(hub.store, collection);
  hub.sse.broadcast("collection:updated", {
    collectionId: collection.id,
    collection,
    liveness,
  });
  const href =
    pluginResult?.href ??
    collection.baseHref ??
    `/s/${encodeURIComponent(collection.id)}`;
  const urls = buildTargetUrls(handlerOptions, href);
  const baseUrl = resolveBaseUrl(handlerOptions);
  const pages: PublishedCollectionPageSummary[] = collection.pages.map(
    (page) => ({
      id: page.id,
      artifactId: page.artifactId,
      href: page.href,
      url: `${baseUrl}${page.href}`,
    }),
  );
  completePublishedPageRuns(hub, collection);
  const extras = expandPluginExtras(handlerOptions, pluginResult?.extra);
  return {
    collection,
    urls,
    base: {
      id: collection.id,
      collectionId: collection.id,
      title: collection.title,
      providerId: collection.providerId,
      namespace: resolveNamespace(collection.namespace, collection.providerId),
      round: collection.round,
      href: urls.href,
      url: urls.url,
      ...(urls.phoneUrl ? { phoneUrl: urls.phoneUrl } : {}),
      pageCount: collection.pages.length,
      pages,
      ...(collection.metadata === undefined
        ? {}
        : { metadata: collection.metadata }),
      ...(warnings.length > 0 ? { warnings } : {}),
      liveness,
      ...formatWakeResultFields(leases, takenOverFrom),
      ...extras,
    },
  };
}

async function createCollectionViaPluginOrStore(options: {
  readonly hub: PairServerHandle;
  readonly plugin: PairPlugin | undefined;
  readonly input: z.output<typeof CreateCollectionToolInputSchema>;
  readonly lease: AgentLease | null;
}): Promise<{
  readonly collection: Collection;
  readonly pluginResult?: PluginCollectionMutationResult;
}> {
  const { hub, plugin, input, lease } = options;
  const collectionId = input.id ?? `col-${randomUUID().slice(0, 12)}`;
  let pluginResult: PluginCollectionMutationResult | undefined;
  if (plugin?.onCreateCollection) {
    const rawResult = await plugin.onCreateCollection({
      id: collectionId,
      title: input.title,
      providerId: input.providerId,
      namespace: input.namespace,
      round: input.round,
      pages: input.pages,
      metadata: input.metadata,
      scratch: input.scratch,
      parentTargetId: input.parentTargetId,
      lease,
    });
    pluginResult = rawResult ?? undefined;
    const synced =
      pluginResult?.collection ?? hub.store.getCollection(collectionId);
    if (synced) return { collection: synced, pluginResult };
  }

  const pages = createBackingPagesForGenericCollection({
    hub,
    collectionId,
    providerId: input.providerId,
    namespace: input.namespace,
    round: input.round,
    lease,
    pages: input.pages,
  });
  const collection = hub.store.createCollection({
    id: collectionId,
    title: input.title,
    providerId: input.providerId,
    namespace: input.namespace,
    round: input.round,
    metadata: input.metadata,
    scratch: input.scratch,
    parentTargetId: input.parentTargetId,
    lease,
    pages,
  });
  return { collection, ...(pluginResult ? { pluginResult } : {}) };
}

export function buildCreateCollectionHandler(
  options: CreateToolHandlersOptions,
  leases: LeaseSessionManager,
): PairToolHandlers["create_collection"] {
  const { hub } = options;
  return withToolLifecycle({
    hub,
    leases,
    schema: CreateCollectionToolInputSchema,
    afterTool: {
      tool: "create_collection",
      targetId: (_input, res) => res.id,
      providerId: (_input, res) => res.providerId,
    },
    run: async (input): Promise<CreateCollectionResult> => {
      const plugin = resolveRequiredPlugin(hub, input.providerId);
      const warnings = await validateCollectionPages(hub, input.pages);
      const lease = leases.resolveForCreate(input.lease);
      const { collection: created, pluginResult } =
        await createCollectionViaPluginOrStore({ hub, plugin, input, lease });
      const attrPatch = {
        ...(input.scratch ? { scratch: true } : {}),
        ...(input.parentTargetId
          ? { parentTargetId: input.parentTargetId }
          : {}),
      };
      const rawCollection =
        Object.keys(attrPatch).length > 0
          ? (hub.store.updateCollection(created.id, attrPatch) ?? created)
          : created;
      leases.trackOwned(rawCollection.id, lease);
      for (const page of rawCollection.pages) {
        if (hub.store.getArtifact(page.artifactId)) {
          leases.trackOwned(page.artifactId, lease);
        }
      }
      const published = publishCollectionMutation({
        handlerOptions: options,
        leases,
        rawCollection,
        pluginResult,
        warnings,
      });
      const openedBrowser = maybeOpenBrowser({
        handlerOptions: options,
        env: options.env ?? process.env,
        openBrowser: input.openBrowser,
        url: published.urls.url,
      });
      return { ...published.base, openedBrowser };
    },
  });
}

function updateGenericCollectionRecord(options: {
  readonly hub: PairServerHandle;
  readonly existing: Collection;
  readonly input: z.output<typeof UpdateCollectionToolInputSchema>;
}): Collection {
  const { hub, existing, input } = options;
  const nextPages = input.pages
    ? createBackingPagesForGenericCollection({
        hub,
        collectionId: existing.id,
        providerId: existing.providerId,
        namespace: existing.namespace,
        round: input.round ?? existing.round,
        lease: existing.lease,
        existingPages: existing.pages,
        replacePages: input.replacePages,
        pages: input.pages,
      })
    : undefined;
  const updated = hub.store.updateCollection(existing.id, {
    title: input.title,
    round: input.round,
    metadata: input.metadata
      ? { ...existing.metadata, ...input.metadata }
      : undefined,
    archived: input.archived,
    pages: nextPages,
  });
  if (!updated) throw new Error(`Collection "${existing.id}" not found.`);
  return updated;
}

async function updateCollectionViaPluginOrStore(options: {
  readonly hub: PairServerHandle;
  readonly existing: Collection;
  readonly plugin: PairPlugin | undefined;
  readonly input: z.output<typeof UpdateCollectionToolInputSchema>;
}): Promise<{
  readonly collection: Collection;
  readonly pluginResult?: PluginCollectionMutationResult;
}> {
  const { hub, existing, plugin, input } = options;
  let pluginResult: PluginCollectionMutationResult | undefined;
  if (plugin?.onUpdateCollection) {
    const rawResult = await plugin.onUpdateCollection({
      collectionId: existing.id,
      title: input.title,
      round: input.round,
      pages: input.pages,
      ...(input.replacePages === undefined
        ? {}
        : { replacePages: input.replacePages }),
      metadata: input.metadata,
      archived: input.archived,
    });
    pluginResult = rawResult ?? undefined;
    if (pluginResult?.collection) {
      return { collection: pluginResult.collection, pluginResult };
    }
  }
  return {
    collection: updateGenericCollectionRecord({ hub, existing, input }),
    ...(pluginResult ? { pluginResult } : {}),
  };
}

export function buildUpdateCollectionHandler(
  options: CreateToolHandlersOptions,
  leases: LeaseSessionManager,
): PairToolHandlers["update_collection"] {
  const { hub } = options;
  return withToolLifecycle({
    hub,
    leases,
    schema: UpdateCollectionToolInputSchema,
    afterTool: {
      tool: "update_collection",
      targetId: (_input, res) => res.id,
      providerId: (_input, res) => res.providerId,
    },
    run: async (input): Promise<UpdateCollectionResult> => {
      const existing = hub.store.getCollection(input.collectionId);
      if (!existing) {
        throw new Error(`Collection "${input.collectionId}" not found.`);
      }
      const warnings = await validateCollectionPages(hub, input.pages);
      const plugin = getCollectionPlugin(hub, existing.providerId);
      const { collection: mutated, pluginResult } =
        await updateCollectionViaPluginOrStore({
          hub,
          existing,
          plugin,
          input,
        });
      const claim = leases.claimTarget(mutated.id);
      if (input.archived !== undefined) {
        const archivePatch = buildArchivePatch(existing, input.archived);
        if (archivePatch.scratch === false) {
          hub.store.updateCollection(mutated.id, archivePatch);
        }
        syncCollectionBackingArtifactsArchived(hub, existing, input.archived);
        for (const childId of findAttachedChildIds(hub.store, mutated.id)) {
          await archiveTargetWithCascade(hub, childId, input.archived);
        }
      }
      const rawCollection = hub.store.getCollection(mutated.id) ?? mutated;
      const published = publishCollectionMutation({
        handlerOptions: options,
        leases,
        rawCollection,
        pluginResult,
        warnings,
        takenOverFrom: claim.takenOverFrom,
      });
      return { ...published.base, archived: published.collection.archived };
    },
  });
}
