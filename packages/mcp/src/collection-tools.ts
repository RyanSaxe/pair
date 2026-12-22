import { randomUUID } from "node:crypto";
import { deriveLiveness, resolveNamespace } from "@ryansaxe/pair-protocol";
import type {
  AgentLease,
  Collection,
  CollectionPage,
  PairPlugin,
  PluginCollectionMutationResult,
  PluginCollectionPageInput,
} from "@ryansaxe/pair-protocol";
import type { PairServerHandle } from "@ryansaxe/pair-server";
import type { z } from "zod";
import {
  buildTargetUrls,
  formatWakeResultFields,
  maybeOpenBrowser,
  resolveBaseUrl,
  runPluginAfterTool,
} from "./tool-helpers.ts";
import type { LeaseSessionManager } from "./tool-helpers.ts";
import {
  CreateCollectionToolInputSchema,
  UpdateCollectionToolInputSchema,
} from "./tool-schemas.ts";
import type {
  CreateCollectionResult,
  CreateToolHandlersOptions,
  PairToolHandlers,
  UpdateCollectionResult,
} from "./tool-schemas.ts";

export {
  createCollectionPageArtifact,
  finalizeUpdatedArtifactResult,
  findCollectionForArtifact,
  prepareLinkedCollectionPageUpdate,
  resolveCollectionPageId,
  syncArtifactToCollection,
} from "./collection-page-sync.ts";
export type {
  PreSyncedPluginPage,
  PreparedArtifactCollectionUpdate,
  SyncedCollectionPageResult,
  UpsertCollectionArtifactOptions,
} from "./collection-page-sync.ts";

async function validateTsxPages(
  hub: PairServerHandle,
  pages: readonly PluginCollectionPageInput[] | undefined,
): Promise<string[]> {
  if (!pages || pages.length === 0) return [];
  const warnings: string[] = [];
  for (const page of pages) {
    if (page.kind !== "tsx") continue;
    const content = page.content ?? "";
    if (page.status !== "published" && content.trim().length === 0) continue;
    const compiled = await hub.tsxCompiler.compile(content);
    for (const warning of compiled.warnings ?? []) {
      warnings.push(`[page:${page.id}] ${warning}`);
    }
  }
  return warnings;
}

function resolveRequiredPlugin(
  hub: PairServerHandle,
  providerId: string,
): PairPlugin | undefined {
  if (providerId === "collection") return undefined;
  const plugin = hub.plugins.getPlugin(providerId);
  if (plugin) return plugin;
  const loaded = hub.plugins.listPluginIds();
  const loadedText = loaded.length > 0 ? loaded.join(", ") : "(none)";
  throw new Error(
    `Unknown collection providerId "${providerId}". Loaded plugins: ${loadedText}. Enable a matching plugin with "pair-mcp plugin add <specifier>", or omit providerId for a generic collection.`,
  );
}

function buildGenericCollectionPageEntry(options: {
  readonly collectionId: string;
  readonly page: PluginCollectionPageInput;
  readonly artifactId: string;
  readonly status: CollectionPage["status"];
}): CollectionPage {
  const { collectionId, page, artifactId, status } = options;
  return {
    id: page.id,
    title: page.title,
    artifactId,
    href: `/s/${encodeURIComponent(collectionId)}/p/${encodeURIComponent(page.id)}`,
    status,
    ...(page.progressNote ? { progressNote: page.progressNote } : {}),
  };
}

function upsertSingleGenericPage(options: {
  readonly hub: PairServerHandle;
  readonly collectionId: string;
  readonly providerId: string;
  readonly namespace?: string;
  readonly round?: number;
  readonly lease: AgentLease | null;
  readonly prev?: CollectionPage;
  readonly page: PluginCollectionPageInput;
}): CollectionPage {
  const { hub, collectionId, providerId, namespace, round, lease, prev, page } =
    options;
  const content = page.content ?? "";
  const status = page.status ?? "published";
  const candidateId = prev?.artifactId ?? `${collectionId}--${page.id}`;
  if (status !== "published" && content.trim().length === 0) {
    return buildGenericCollectionPageEntry({
      collectionId,
      page,
      artifactId: candidateId,
      status,
    });
  }
  const kind: "html" | "tsx" = page.kind === "tsx" ? "tsx" : "html";
  const revPayload = {
    title: page.title,
    kind,
    content,
    data: page.data,
    summary: page.summary,
    ...(round === undefined ? {} : { round }),
  };
  const artifact =
    hub.store.addRevision(candidateId, revPayload) ??
    hub.store.createArtifact({
      id: candidateId,
      ...revPayload,
      providerId,
      namespace,
      lease,
    });
  hub.indexDb.upsertDocument(hub.store.buildArtifactSearchDocument(artifact));
  return buildGenericCollectionPageEntry({
    collectionId,
    page,
    artifactId: artifact.id,
    status,
  });
}

function createBackingPagesForGenericCollection(options: {
  readonly hub: PairServerHandle;
  readonly collectionId: string;
  readonly providerId: string;
  readonly namespace?: string;
  readonly round?: number;
  readonly lease: AgentLease | null;
  readonly existingPages?: readonly CollectionPage[];
  readonly replacePages?: boolean;
  readonly pages: readonly PluginCollectionPageInput[];
}): CollectionPage[] {
  const existingPages = options.existingPages ?? [];
  const existingById = new Map(existingPages.map((page) => [page.id, page]));
  const updatedById = new Map<string, CollectionPage>();
  const orderedUpserts: CollectionPage[] = [];
  const addedOrder: CollectionPage[] = [];
  for (const page of options.pages) {
    const next = upsertSingleGenericPage({
      hub: options.hub,
      collectionId: options.collectionId,
      providerId: options.providerId,
      namespace: options.namespace,
      round: options.round,
      lease: options.lease,
      prev: existingById.get(page.id),
      page,
    });
    updatedById.set(page.id, next);
    orderedUpserts.push(next);
    if (!existingById.has(page.id)) {
      addedOrder.push(next);
    }
  }
  if (options.replacePages === true || existingPages.length === 0) {
    return orderedUpserts;
  }
  return [
    ...existingPages.map((prev) => updatedById.get(prev.id) ?? prev),
    ...addedOrder,
  ];
}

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
      if (!(hrefKey in out)) {
        out[hrefKey] = value;
      }
      out[key] = `${baseUrl}${value}`;
    }
  }
  return out;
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
  let pluginResult: PluginCollectionMutationResult | undefined;
  if (plugin?.onCreateCollection) {
    const rawResult = await plugin.onCreateCollection({
      id: input.id,
      title: input.title,
      providerId: input.providerId,
      namespace: input.namespace,
      round: input.round,
      pages: input.pages,
      metadata: input.metadata,
      lease,
    });
    pluginResult = rawResult ?? undefined;
    const synced =
      pluginResult?.collection ??
      (input.id ? hub.store.getCollection(input.id) : null);
    if (synced) {
      return { collection: synced, pluginResult };
    }
  }

  const collectionId = input.id ?? `col-${randomUUID().slice(0, 12)}`;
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
    lease,
    pages,
  });
  return { collection, ...(pluginResult ? { pluginResult } : {}) };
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

function resolveCollectionHref(
  collection: Collection,
  pluginHref?: string,
): string {
  return (
    pluginHref ??
    collection.baseHref ??
    `/s/${encodeURIComponent(collection.id)}`
  );
}

function buildCollectionResultMeta(
  collection: Collection,
  urls: {
    readonly url: string;
    readonly phoneUrl?: string;
    readonly href: string;
  },
  warnings: readonly string[],
): {
  readonly id: string;
  readonly collectionId: string;
  readonly title: string;
  readonly providerId: string;
  readonly namespace: string;
  readonly round: number;
  readonly href: string;
  readonly url: string;
  readonly phoneUrl?: string;
  readonly pageCount: number;
  readonly metadata?: Record<string, unknown>;
  readonly warnings?: readonly string[];
} {
  return {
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
    ...(collection.metadata === undefined
      ? {}
      : { metadata: collection.metadata }),
    ...(warnings.length > 0 ? { warnings } : {}),
  };
}

export function buildCreateCollectionHandler(
  options: CreateToolHandlersOptions,
  leases: LeaseSessionManager,
): PairToolHandlers["create_collection"] {
  const { hub } = options;
  return async (rawInput) => {
    await leases.ensureRegistered();
    leases.refreshAll();
    const input = CreateCollectionToolInputSchema.parse(rawInput);
    const plugin = resolveRequiredPlugin(hub, input.providerId);
    const warnings = await validateTsxPages(hub, input.pages);

    const lease = leases.resolveForCreate(input.lease);
    const { collection: rawCreated, pluginResult } =
      await createCollectionViaPluginOrStore({
        hub,
        plugin,
        input,
        lease,
      });
    const collection = persistPluginBaseHref(
      hub,
      rawCreated,
      pluginResult?.href,
    );

    leases.trackOwned(collection.id, lease);
    for (const page of collection.pages) {
      if (hub.store.getArtifact(page.artifactId)) {
        leases.trackOwned(page.artifactId, lease);
      }
    }
    hub.indexDb.upsertDocument(
      hub.store.buildCollectionSearchDocument(collection),
    );
    const liveness = deriveLiveness({
      archived: collection.archived,
      lease: collection.lease,
    });
    hub.sse.broadcast("collection:updated", {
      collectionId: collection.id,
      collection,
      liveness,
    });

    const urls = buildTargetUrls(
      options,
      resolveCollectionHref(collection, pluginResult?.href),
    );
    const env = options.env ?? process.env;
    const openedBrowser = maybeOpenBrowser({
      handlerOptions: options,
      env,
      openBrowser: input.openBrowser,
      url: urls.url,
    });

    const extras = expandPluginExtras(options, pluginResult?.extra);
    const baseResult: CreateCollectionResult = {
      ...buildCollectionResultMeta(collection, urls, warnings),
      liveness,
      openedBrowser,
      ...formatWakeResultFields(leases),
      ...extras,
    };

    const guidance = await runPluginAfterTool({
      hub,
      tool: "create_collection",
      targetId: collection.id,
      providerId: collection.providerId,
      input: { ...input },
      result: { ...baseResult },
    });
    return guidance ? { ...baseResult, guidance } : baseResult;
  };
}

function updateGenericCollectionInStore(options: {
  readonly hub: PairServerHandle;
  readonly existing: Collection;
  readonly input: z.output<typeof UpdateCollectionToolInputSchema>;
}): Collection {
  const { hub, existing, input } = options;
  const targetRound = input.round ?? existing.round;
  const nextPages = input.pages
    ? createBackingPagesForGenericCollection({
        hub,
        collectionId: existing.id,
        providerId: existing.providerId,
        namespace: existing.namespace,
        round: targetRound,
        lease: existing.lease,
        existingPages: existing.pages,
        replacePages: input.replacePages,
        pages: input.pages,
      })
    : undefined;
  const mergedMetadata = input.metadata
    ? { ...existing.metadata, ...input.metadata }
    : undefined;
  const updated = hub.store.updateCollection(existing.id, {
    title: input.title,
    round: input.round,
    metadata: mergedMetadata,
    archived: input.archived,
    pages: nextPages,
  });
  if (!updated) {
    throw new Error(`Collection "${existing.id}" not found.`);
  }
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
      metadata: input.metadata,
      archived: input.archived,
    });
    pluginResult = rawResult ?? undefined;
    if (pluginResult?.collection) {
      return { collection: pluginResult.collection, pluginResult };
    }
  }
  return {
    collection: updateGenericCollectionInStore({ hub, existing, input }),
    ...(pluginResult ? { pluginResult } : {}),
  };
}

export function buildUpdateCollectionHandler(
  options: CreateToolHandlersOptions,
  leases: LeaseSessionManager,
): PairToolHandlers["update_collection"] {
  const { hub } = options;
  return async (rawInput) => {
    await leases.ensureRegistered();
    leases.refreshAll();
    const input = UpdateCollectionToolInputSchema.parse(rawInput);
    const existing = hub.store.getCollection(input.collectionId);
    if (!existing) {
      throw new Error(`Collection "${input.collectionId}" not found.`);
    }
    const warnings = await validateTsxPages(hub, input.pages);

    const plugin =
      existing.providerId === "collection"
        ? undefined
        : hub.plugins.getPlugin(existing.providerId);
    const { collection: rawCollection, pluginResult } =
      await updateCollectionViaPluginOrStore({
        hub,
        existing,
        plugin,
        input,
      });

    const claim = leases.claimTarget(rawCollection.id);
    const storedAfterClaim =
      hub.store.getCollection(rawCollection.id) ?? rawCollection;
    const collection = persistPluginBaseHref(
      hub,
      storedAfterClaim,
      pluginResult?.href,
    );

    hub.indexDb.upsertDocument(
      hub.store.buildCollectionSearchDocument(collection),
    );
    const liveness = deriveLiveness({
      archived: collection.archived,
      lease: collection.lease,
    });
    hub.sse.broadcast("collection:updated", {
      collectionId: collection.id,
      collection,
      liveness,
    });

    const urls = buildTargetUrls(
      options,
      resolveCollectionHref(collection, pluginResult?.href),
    );
    const extras = expandPluginExtras(options, pluginResult?.extra);
    const baseResult: UpdateCollectionResult = {
      ...buildCollectionResultMeta(collection, urls, warnings),
      liveness,
      archived: collection.archived,
      ...formatWakeResultFields(leases, claim.takenOverFrom),
      ...extras,
    };

    const guidance = await runPluginAfterTool({
      hub,
      tool: "update_collection",
      targetId: collection.id,
      providerId: collection.providerId,
      input: { ...input },
      result: { ...baseResult },
    });
    return guidance ? { ...baseResult, guidance } : baseResult;
  };
}
