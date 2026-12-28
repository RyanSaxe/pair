import { randomUUID } from "node:crypto";
import {
  SEARCH_SNIPPET_MARK_CLOSE,
  SEARCH_SNIPPET_MARK_OPEN,
  resolveNamespace,
} from "@ryansaxe/pair-protocol";
import type {
  AgentLease,
  Collection,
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
  validateCollectionPages,
} from "./collection-pages.ts";
import {
  buildTargetUrls,
  formatWakeResultFields,
  maybeOpenBrowser,
  resolveBaseUrl,
  withToolLifecycle,
} from "./tool-helpers.ts";
import type { ToolCtx } from "./tool-helpers.ts";
import {
  CreateCollectionToolInputSchema,
  ListCollectionsToolInputSchema,
  SearchAllToolInputSchema,
  UpdateCollectionToolInputSchema,
} from "./tool-schemas.ts";
import type {
  CollectionResultBase,
  CreateCollectionResult,
  ListCollectionsResult,
  ListedCollectionSummary,
  SearchAllResult,
  UpdateCollectionResult,
} from "./tool-schemas.ts";

function resolveRequiredPlugin(
  hub: PairServerHandle,
  providerId: string,
): PairPlugin | undefined {
  if (providerId === "collection") return undefined;
  const plugin = hub.plugins.getPlugin(providerId);
  if (plugin) return plugin;
  const loaded = hub.plugins.listPluginIds();
  throw new Error(
    `Unknown collection providerId "${providerId}". Loaded plugins: ${loaded.length > 0 ? loaded.join(", ") : "(none)"}. Enable a matching plugin with "pair-mcp plugin add <specifier>", or omit providerId for a generic collection.`,
  );
}

function expandPluginExtras(
  ctx: ToolCtx,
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
      baseUrl ??= resolveBaseUrl(ctx.options);
      const hrefKey = `${key.slice(0, -3)}Href`;
      if (!(hrefKey in out)) out[hrefKey] = value;
      out[key] = `${baseUrl}${value}`;
    }
  }
  return out;
}

function syncCollectionBaseHref(
  hub: PairServerHandle,
  rawCollection: Collection,
  pluginHref: string | undefined,
): Collection {
  if (!pluginHref?.startsWith("/") || rawCollection.baseHref === pluginHref) {
    return rawCollection;
  }
  return (
    hub.store.updateCollection(rawCollection.id, { baseHref: pluginHref }) ??
    rawCollection
  );
}

function publishCollectionMutation(options: {
  readonly ctx: ToolCtx;
  readonly rawCollection: Collection;
  readonly pluginResult?: PluginCollectionMutationResult;
  readonly warnings: readonly string[];
  readonly takenOverFrom?: string;
}): {
  readonly collection: Collection;
  readonly urls: { url: string; phoneUrl?: string; href: string };
  readonly base: CollectionResultBase;
} {
  const { ctx, pluginResult, warnings, takenOverFrom } = options;
  const { hub, leases } = ctx;
  const collection = syncCollectionBaseHref(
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
  const urls = buildTargetUrls(ctx.options, href);
  const baseUrl = resolveBaseUrl(ctx.options);
  completePublishedPageRuns(hub, collection);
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
      pages: collection.pages.map((p) => ({
        id: p.id,
        artifactId: p.artifactId,
        href: p.href,
        url: `${baseUrl}${p.href}`,
      })),
      ...(collection.metadata === undefined
        ? {}
        : { metadata: collection.metadata }),
      ...(warnings.length > 0 ? { warnings } : {}),
      liveness,
      ...formatWakeResultFields(leases, takenOverFrom),
      ...expandPluginExtras(ctx, pluginResult?.extra),
    },
  };
}

function applyCollectionAttrs(
  hub: PairServerHandle,
  created: Collection,
  input: Pick<
    z.output<typeof CreateCollectionToolInputSchema>,
    "scratch" | "parentTargetId"
  >,
): Collection {
  const patch = {
    ...(input.scratch ? { scratch: true } : {}),
    ...(input.parentTargetId ? { parentTargetId: input.parentTargetId } : {}),
  };
  if (Object.keys(patch).length === 0) return created;
  return hub.store.updateCollection(created.id, patch) ?? created;
}

async function createCollectionViaPluginOrStore(options: {
  readonly hub: PairServerHandle;
  readonly plugin: PairPlugin | undefined;
  readonly collectionId: string;
  readonly input: z.output<typeof CreateCollectionToolInputSchema>;
  readonly lease: AgentLease | null;
}): Promise<{
  readonly collection: Collection;
  readonly pluginResult?: PluginCollectionMutationResult;
}> {
  const { hub, plugin, collectionId, input, lease } = options;
  let pluginResult: PluginCollectionMutationResult | undefined;
  let created: Collection | undefined;
  if (plugin?.onCreateCollection) {
    pluginResult =
      (await plugin.onCreateCollection({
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
      })) ?? undefined;
    created =
      pluginResult?.collection ??
      hub.store.getCollection(collectionId) ??
      undefined;
  }
  created ??= hub.store.createCollection({
    id: collectionId,
    title: input.title,
    providerId: input.providerId,
    namespace: input.namespace,
    round: input.round,
    metadata: input.metadata,
    scratch: input.scratch,
    parentTargetId: input.parentTargetId,
    lease,
    pages: createBackingPagesForGenericCollection({
      hub,
      collectionId,
      providerId: input.providerId,
      namespace: input.namespace,
      round: input.round,
      lease,
      pages: input.pages,
    }),
  });
  return {
    collection: applyCollectionAttrs(hub, created, input),
    pluginResult,
  };
}

export function buildCreateCollectionHandler(
  ctx: ToolCtx,
): (rawInput: unknown) => Promise<CreateCollectionResult> {
  const { hub, leases } = ctx;
  return withToolLifecycle({
    ctx,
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
      const collectionId = input.id ?? `col-${randomUUID().slice(0, 12)}`;
      const { collection, pluginResult } =
        await createCollectionViaPluginOrStore({
          hub,
          plugin,
          collectionId,
          input,
          lease,
        });
      leases.trackOwned(collection.id, lease);
      for (const page of collection.pages) {
        if (hub.store.getArtifact(page.artifactId)) {
          leases.trackOwned(page.artifactId, lease);
        }
      }
      const published = publishCollectionMutation({
        ctx,
        rawCollection: collection,
        pluginResult,
        warnings,
      });
      const openedBrowser = maybeOpenBrowser({
        handlerOptions: ctx.options,
        env: ctx.options.env ?? process.env,
        openBrowser: input.openBrowser,
        url: published.urls.url,
      });
      return { ...published.base, openedBrowser };
    },
  });
}

function updateGenericCollectionRecord(
  hub: PairServerHandle,
  existing: Collection,
  input: z.output<typeof UpdateCollectionToolInputSchema>,
): Collection | null {
  return hub.store.updateCollection(existing.id, {
    title: input.title,
    round: input.round,
    metadata: input.metadata
      ? { ...existing.metadata, ...input.metadata }
      : undefined,
    archived: input.archived,
    pages: input.pages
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
      : undefined,
  });
}

async function mutateCollectionViaPluginOrStore(options: {
  readonly hub: PairServerHandle;
  readonly existing: Collection;
  readonly input: z.output<typeof UpdateCollectionToolInputSchema>;
}): Promise<{
  readonly mutated: Collection;
  readonly pluginResult?: PluginCollectionMutationResult;
}> {
  const { hub, existing, input } = options;
  const plugin = getCollectionPlugin(hub, existing.providerId);
  const pluginResult = plugin?.onUpdateCollection
    ? ((await plugin.onUpdateCollection({
        collectionId: existing.id,
        title: input.title,
        round: input.round,
        pages: input.pages,
        ...(input.replacePages === undefined
          ? {}
          : { replacePages: input.replacePages }),
        metadata: input.metadata,
        archived: input.archived,
      })) ?? undefined)
    : undefined;
  const mutated =
    pluginResult?.collection ??
    updateGenericCollectionRecord(hub, existing, input);
  if (!mutated) throw new Error(`Collection "${existing.id}" not found.`);
  return { mutated, pluginResult };
}

async function applyCollectionArchiveCascade(
  hub: PairServerHandle,
  existing: Collection,
  archived: boolean,
): Promise<void> {
  const archivePatch = buildArchivePatch(existing, archived);
  if (archivePatch.scratch === false) {
    hub.store.updateCollection(existing.id, archivePatch);
  }
  syncCollectionBackingArtifactsArchived(hub, existing, archived);
  for (const childId of findAttachedChildIds(hub.store, existing.id)) {
    await archiveTargetWithCascade(hub, childId, archived);
  }
}

export function buildUpdateCollectionHandler(
  ctx: ToolCtx,
): (rawInput: unknown) => Promise<UpdateCollectionResult> {
  const { hub, leases } = ctx;
  return withToolLifecycle({
    ctx,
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
      const { mutated, pluginResult } = await mutateCollectionViaPluginOrStore({
        hub,
        existing,
        input,
      });
      const claim = leases.claimTarget(mutated.id);
      if (input.archived !== undefined) {
        await applyCollectionArchiveCascade(hub, existing, input.archived);
      }
      const published = publishCollectionMutation({
        ctx,
        rawCollection: hub.store.getCollection(mutated.id) ?? mutated,
        pluginResult,
        warnings,
        takenOverFrom: claim.takenOverFrom,
      });
      return { ...published.base, archived: published.collection.archived };
    },
  });
}

export function buildListCollectionsHandler(
  ctx: ToolCtx,
): (rawInput?: unknown) => Promise<ListCollectionsResult> {
  const { hub } = ctx;
  return async (rawInput = {}) => {
    const input = ListCollectionsToolInputSchema.parse(rawInput);
    const collections: ListedCollectionSummary[] = [];
    for (const col of hub.store.listCollections()) {
      const namespace = resolveNamespace(col.namespace, col.providerId);
      if (input.namespace && namespace !== input.namespace) continue;
      const urls = buildTargetUrls(
        ctx.options,
        col.baseHref ?? `/s/${encodeURIComponent(col.id)}`,
      );
      collections.push({
        id: col.id,
        collectionId: col.id,
        title: col.title,
        namespace,
        round: col.round,
        ...(col.metadata === undefined ? {} : { metadata: col.metadata }),
        liveness: deriveTargetLiveness(hub.store, col),
        href: urls.href,
        url: urls.url,
        ...(urls.phoneUrl ? { phoneUrl: urls.phoneUrl } : {}),
        pageCount: col.pages.length,
        pages: col.pages.map((p) => ({
          id: p.id,
          artifactId: p.artifactId,
          title: p.title,
          kind: hub.store.getArtifact(p.artifactId)?.kind ?? "html",
          status: p.status,
        })),
        updatedAt: col.updatedAt,
      });
    }
    return { collections, total: collections.length };
  };
}

export function buildSearchAllHandler(
  ctx: ToolCtx,
): (rawInput?: unknown) => Promise<SearchAllResult> {
  const { hub } = ctx;
  return async (rawInput = {}) => {
    const input = SearchAllToolInputSchema.parse(rawInput);
    hub.indexDb.upsertDocuments(await hub.plugins.collectSearchDocuments());
    const match = input.namespace
      ? null
      : /(?:^|\s)in:([a-z0-9][a-z0-9._-]{0,63})(?=\s|$)/i.exec(input.text);
    const namespace = input.namespace ?? match?.[1]?.toLowerCase();
    const query = match
      ? input.text
          .replace(/(?:^|\s)in:[a-z0-9][a-z0-9._-]{0,63}(?=\s|$)/gi, " ")
          .replace(/\s+/g, " ")
          .trim()
      : input.text;
    const hits = hub.indexDb
      .search({
        text: query,
        namespace,
        includeExcluded: input.includeExcluded,
        limit: input.limit,
      })
      .map((hit) =>
        Object.assign({}, hit, {
          snippet: hit.snippet
            .replaceAll(SEARCH_SNIPPET_MARK_OPEN, "")
            .replaceAll(SEARCH_SNIPPET_MARK_CLOSE, ""),
        }),
      );
    return {
      query,
      ...(namespace ? { namespace } : {}),
      includeExcluded: input.includeExcluded,
      total: hits.length,
      hits,
    };
  };
}
