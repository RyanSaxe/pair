import { randomUUID } from "node:crypto";
import { deriveLiveness, resolveNamespace } from "@ryansaxe/pair-protocol";
import type {
  AgentLease,
  Artifact,
  Collection,
  CollectionPage,
  PairPlugin,
  PluginCollectionMutationResult,
  PluginCollectionPageInput,
  PluginCollectionPageResult,
} from "@ryansaxe/pair-protocol";
import type { PairServerHandle } from "@ryansaxe/pair-server";
import type { z } from "zod";
import {
  buildArtifactUrls,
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
  CreateArtifactResult,
  CreateArtifactToolInputSchema,
  CreateCollectionResult,
  CreateToolHandlersOptions,
  PairToolHandlers,
  UpdateArtifactResult,
  UpdateArtifactToolInputSchema,
  UpdateCollectionResult,
} from "./tool-schemas.ts";

function slugifyPageId(title: string): string {
  const slug = title
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 64);
  return slug || `page-${randomUUID().slice(0, 8)}`;
}

async function validateTsxPages(
  hub: PairServerHandle,
  pages: readonly PluginCollectionPageInput[] | undefined,
): Promise<void> {
  if (!pages || pages.length === 0) return;
  for (const page of pages) {
    if (page.kind !== "tsx") continue;
    const content = page.content ?? "";
    if (page.status !== "published" && content.trim().length === 0) continue;
    await hub.tsxCompiler.compile(content);
  }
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
  const kind: "html" | "tsx" = page.kind === "tsx" ? "tsx" : "html";
  const content = page.content ?? "";
  const revPayload = {
    title: page.title,
    kind,
    content,
    data: page.data,
    summary: page.summary,
    ...(round === undefined ? {} : { round }),
  };
  const candidateId = prev?.artifactId ?? `${collectionId}--${page.id}`;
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
  return {
    id: page.id,
    title: page.title,
    artifactId: artifact.id,
    href: `/s/${encodeURIComponent(collectionId)}/p/${encodeURIComponent(page.id)}`,
    status: page.status ?? "published",
    ...(page.progressNote ? { progressNote: page.progressNote } : {}),
  };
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
    await validateTsxPages(hub, input.pages);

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
      id: collection.id,
      collectionId: collection.id,
      title: collection.title,
      providerId: collection.providerId,
      namespace: resolveNamespace(collection.namespace, collection.providerId),
      round: collection.round,
      href: urls.href,
      url: urls.url,
      ...(urls.phoneUrl ? { phoneUrl: urls.phoneUrl } : {}),
      liveness,
      pageCount: collection.pages.length,
      ...(collection.metadata === undefined
        ? {}
        : { metadata: collection.metadata }),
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
    await validateTsxPages(hub, input.pages);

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
      id: collection.id,
      collectionId: collection.id,
      title: collection.title,
      providerId: collection.providerId,
      namespace: resolveNamespace(collection.namespace, collection.providerId),
      round: collection.round,
      href: urls.href,
      url: urls.url,
      ...(urls.phoneUrl ? { phoneUrl: urls.phoneUrl } : {}),
      liveness,
      pageCount: collection.pages.length,
      ...(collection.metadata === undefined
        ? {}
        : { metadata: collection.metadata }),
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

export interface UpsertCollectionArtifactOptions {
  readonly hub: PairServerHandle;
  readonly collection: Collection;
  readonly pageId: string;
  readonly title: string;
  readonly kind: "html" | "tsx";
  readonly content: string;
  readonly data?: unknown;
  readonly summary?: string;
  readonly round?: number;
  readonly status?: CollectionPage["status"];
  readonly artifact: Artifact;
}

function buildGenericPageHref(collection: Collection, pageId: string): string {
  const base = collection.baseHref
    ? collection.baseHref.replace(/\/+$/, "")
    : `/s/${encodeURIComponent(collection.id)}`;
  return `${base}/p/${encodeURIComponent(pageId)}`;
}

function upsertGenericCollectionPage(
  options: UpsertCollectionArtifactOptions,
  overrides?: { readonly href?: string; readonly round?: number },
): { readonly href: string } {
  const { hub, collection, pageId, artifact } = options;
  const pageHref = overrides?.href ?? buildGenericPageHref(collection, pageId);
  const entry: CollectionPage = {
    id: pageId,
    title: options.title,
    artifactId: artifact.id,
    href: pageHref,
    status: options.status ?? "published",
  };
  const existingIdx = collection.pages.findIndex((p) => p.id === pageId);
  const nextPages =
    existingIdx >= 0
      ? collection.pages.map((p, i) => (i === existingIdx ? entry : p))
      : [...collection.pages, entry];
  const nextRound = overrides?.round ?? options.round;
  const updated = hub.store.updateCollection(collection.id, {
    ...(nextRound ? { round: nextRound } : {}),
    pages: nextPages,
  });
  if (updated) {
    hub.indexDb.upsertDocument(
      hub.store.buildCollectionSearchDocument(updated),
    );
    hub.sse.broadcast("collection:updated", {
      collectionId: updated.id,
      collection: updated,
    });
  }
  return { href: pageHref };
}

export interface SyncedCollectionPageResult {
  readonly href: string;
  readonly round?: number;
  readonly extra?: Readonly<Record<string, unknown>>;
}

function hasSyncedPageEntry(
  collection: Collection | null,
  options: UpsertCollectionArtifactOptions,
): boolean {
  if (!collection) return false;
  const expectedStatus = options.status ?? "published";
  return collection.pages.some(
    (p) =>
      p.id === options.pageId &&
      p.artifactId === options.artifact.id &&
      p.title === options.title &&
      p.status === expectedStatus,
  );
}

function finalizePluginPageSync(
  options: UpsertCollectionArtifactOptions,
  pageRes: PluginCollectionPageResult | void,
): SyncedCollectionPageResult {
  const refreshed = options.hub.store.getCollection(options.collection.id);
  const target = refreshed ?? options.collection;
  const href = pageRes?.href ?? buildGenericPageHref(target, options.pageId);
  if (!hasSyncedPageEntry(refreshed, options)) {
    upsertGenericCollectionPage(
      { ...options, collection: target },
      { href, round: pageRes?.round },
    );
  }
  return {
    href,
    ...(pageRes?.round === undefined ? {} : { round: pageRes.round }),
    ...(pageRes?.extra ? { extra: pageRes.extra } : {}),
  };
}

export async function syncArtifactToCollection(
  options: UpsertCollectionArtifactOptions,
): Promise<SyncedCollectionPageResult> {
  const { hub, collection, pageId, artifact } = options;
  const plugin =
    collection.providerId === "collection"
      ? undefined
      : hub.plugins.getPlugin(collection.providerId);

  if (!plugin?.onUpsertCollectionPage) {
    return upsertGenericCollectionPage(options);
  }
  const pageRes = await plugin.onUpsertCollectionPage({
    collectionId: collection.id,
    pageId,
    title: options.title,
    kind: options.kind,
    content: options.content,
    data: options.data,
    summary: options.summary,
    round: options.round,
    status: options.status ?? "published",
    artifactId: artifact.id,
  });
  return finalizePluginPageSync(options, pageRes);
}

export function resolveCollectionPageId(options: {
  readonly pageId?: string;
  readonly id?: string;
  readonly title: string;
}): string {
  return options.pageId ?? options.id ?? slugifyPageId(options.title);
}

export function findCollectionForArtifact(options: {
  readonly hub: PairServerHandle;
  readonly artifactId: string;
  readonly collectionId?: string;
  readonly pageId?: string;
}): { readonly collection: Collection; readonly pageId: string } | null {
  const { hub, artifactId, collectionId, pageId } = options;
  if (collectionId) {
    const collection = hub.store.getCollection(collectionId);
    if (!collection) {
      throw new Error(`Collection "${collectionId}" not found.`);
    }
    const existingPage = collection.pages.find(
      (p) => p.artifactId === artifactId || p.id === pageId,
    );
    return {
      collection,
      pageId: pageId ?? existingPage?.id ?? artifactId,
    };
  }
  for (const collection of hub.store.listCollections()) {
    const match = collection.pages.find((p) => p.artifactId === artifactId);
    if (match) {
      return { collection, pageId: pageId ?? match.id };
    }
  }
  return null;
}

function upsertBackingPageArtifact(options: {
  readonly hub: PairServerHandle;
  readonly leases: LeaseSessionManager;
  readonly collectionId: string;
  readonly collectionProviderId: string;
  readonly collectionNamespace?: string;
  readonly existingArtifactId?: string;
  readonly pageId: string;
  readonly input: z.output<typeof CreateArtifactToolInputSchema>;
}): Artifact {
  const { hub, leases, collectionId, pageId, input } = options;
  const lease = leases.resolveForCreate(input.lease);
  const candidateId = `${collectionId}--${pageId}`;
  const targetId = options.existingArtifactId ?? input.id ?? candidateId;
  const existing = hub.store.getArtifact(targetId);
  if (existing) {
    const rev = hub.store.addRevision(existing.id, {
      title: input.title,
      kind: input.kind,
      content: input.content,
      data: input.data,
      summary: input.summary,
    });
    if (!rev) {
      throw new Error(`Failed to update artifact "${existing.id}".`);
    }
    leases.trackOwned(rev.id, lease);
    return rev;
  }
  const created = hub.store.createArtifact({
    id: targetId,
    title: input.title,
    kind: input.kind,
    content: input.content,
    data: input.data,
    summary: input.summary,
    namespace: input.namespace ?? options.collectionNamespace,
    providerId: options.collectionProviderId,
    lease,
  });
  leases.trackOwned(created.id, lease);
  return created;
}

function maybeClaimTargets(
  leases: LeaseSessionManager,
  enabled: boolean,
  targetIds: readonly string[],
): string | undefined {
  if (!enabled) return undefined;
  let takenOverFrom: string | undefined;
  for (const id of targetIds) {
    takenOverFrom ??= leases.claimTarget(id).takenOverFrom;
  }
  return takenOverFrom;
}

function requireCollection(
  hub: PairServerHandle,
  collectionId?: string,
): Collection {
  const id = collectionId ?? "";
  const collection = hub.store.getCollection(id);
  if (!collection) {
    throw new Error(`Collection "${id}" not found.`);
  }
  return collection;
}

function buildSyncedPageExtras(
  synced: SyncedCollectionPageResult,
): Record<string, unknown> {
  return {
    ...synced.extra,
    ...(synced.round === undefined ? {} : { round: synced.round }),
  };
}

export async function createCollectionPageArtifact(options: {
  readonly handlerOptions: CreateToolHandlersOptions;
  readonly leases: LeaseSessionManager;
  readonly input: z.output<typeof CreateArtifactToolInputSchema>;
}): Promise<CreateArtifactResult> {
  const { handlerOptions, leases, input } = options;
  const { hub } = handlerOptions;
  const collection = requireCollection(hub, input.collectionId);
  const autoClaim = input.lease === undefined;
  const initialTakenOver = maybeClaimTargets(leases, autoClaim, [
    collection.id,
  ]);
  const activeCollection = hub.store.getCollection(collection.id) ?? collection;
  const pageId = resolveCollectionPageId({
    pageId: input.pageId,
    id: input.id,
    title: input.title,
  });
  const existingPage = activeCollection.pages.find((p) => p.id === pageId);
  const rawArtifact = upsertBackingPageArtifact({
    hub,
    leases,
    collectionId: activeCollection.id,
    collectionProviderId: activeCollection.providerId,
    collectionNamespace: activeCollection.namespace,
    existingArtifactId: existingPage?.artifactId,
    pageId,
    input,
  });
  const artTakenOver = maybeClaimTargets(leases, autoClaim, [rawArtifact.id]);
  const artifact = hub.store.getArtifact(rawArtifact.id) ?? rawArtifact;
  if (activeCollection.providerId === "collection") {
    hub.indexDb.upsertDocument(hub.store.buildArtifactSearchDocument(artifact));
  }
  const synced = await syncArtifactToCollection({
    hub,
    collection: activeCollection,
    pageId,
    title: input.title,
    kind: input.kind,
    content: input.content,
    data: input.data,
    summary: input.summary,
    round: input.round,
    status: input.status,
    artifact,
  });
  maybeClaimTargets(leases, autoClaim, [activeCollection.id]);
  const finalArtifact = hub.store.getArtifact(artifact.id) ?? artifact;
  const liveness = deriveLiveness({
    archived: finalArtifact.archived,
    lease: finalArtifact.lease,
  });
  hub.sse.broadcast("artifact:updated", { artifact: finalArtifact, liveness });
  const urls = buildTargetUrls(handlerOptions, synced.href);
  const baseResult: CreateArtifactResult = {
    ...buildSyncedPageExtras(synced),
    id: finalArtifact.id,
    revision: finalArtifact.currentRevision,
    url: urls.url,
    ...(urls.phoneUrl ? { phoneUrl: urls.phoneUrl } : {}),
    href: urls.href,
    namespace: resolveNamespace(
      finalArtifact.namespace,
      finalArtifact.providerId,
    ),
    liveness,
    collectionId: activeCollection.id,
    pageId,
    ...formatWakeResultFields(leases, initialTakenOver ?? artTakenOver),
  };
  const guidance = await runPluginAfterTool({
    hub,
    tool: "create_artifact",
    targetId: activeCollection.id,
    providerId: activeCollection.providerId,
    input: { ...input },
    result: { ...baseResult },
  });
  return guidance ? { ...baseResult, guidance } : baseResult;
}

function formatUpdateArtifactResultPayload(options: {
  readonly baseUrl: string;
  readonly updated: Artifact;
  readonly urls: { url: string; phoneUrl?: string; href: string };
  readonly linked: {
    readonly collection: Collection;
    readonly pageId: string;
  } | null;
  readonly leases: LeaseSessionManager;
  readonly takenOverFrom?: string;
}): UpdateArtifactResult {
  const { baseUrl, updated, urls, linked, leases, takenOverFrom } = options;
  const latest = updated.revisions[updated.revisions.length - 1];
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
    ...(linked
      ? { collectionId: linked.collection.id, pageId: linked.pageId }
      : {}),
    ...formatWakeResultFields(leases, takenOverFrom),
  };
}

async function syncLinkedCollectionOnArtifactUpdate(options: {
  readonly handlerOptions: CreateToolHandlersOptions;
  readonly leases: LeaseSessionManager;
  readonly linked: { readonly collection: Collection; readonly pageId: string };
  readonly updated: Artifact;
  readonly nextKind: "html" | "tsx";
  readonly input: z.output<typeof UpdateArtifactToolInputSchema>;
}): Promise<{
  readonly urls: { url: string; phoneUrl?: string; href: string };
  readonly takenOverFrom?: string;
}> {
  const { handlerOptions, leases, linked, updated, nextKind, input } = options;
  const { hub } = handlerOptions;
  const colClaim = leases.claimTarget(linked.collection.id);
  const freshCollection =
    hub.store.getCollection(linked.collection.id) ?? linked.collection;
  const synced = await syncArtifactToCollection({
    hub,
    collection: freshCollection,
    pageId: linked.pageId,
    title: input.title ?? updated.title,
    kind: nextKind,
    content: input.content,
    data: input.data,
    summary: input.summary,
    round: input.round,
    status: input.status,
    artifact: updated,
  });
  leases.claimTarget(freshCollection.id);
  return {
    urls: buildTargetUrls(handlerOptions, synced.href),
    takenOverFrom: colClaim.takenOverFrom,
  };
}

export async function finalizeUpdatedArtifactResult(options: {
  readonly handlerOptions: CreateToolHandlersOptions;
  readonly leases: LeaseSessionManager;
  readonly updated: Artifact;
  readonly nextKind: Artifact["kind"];
  readonly input: z.output<typeof UpdateArtifactToolInputSchema>;
  readonly takenOverFrom?: string;
}): Promise<UpdateArtifactResult> {
  const { handlerOptions, leases, updated, nextKind, input } = options;
  const { hub } = handlerOptions;
  const linked = findCollectionForArtifact({
    hub,
    artifactId: updated.id,
    collectionId: input.collectionId,
    pageId: input.pageId,
  });
  let takenOverFrom = options.takenOverFrom;
  let urls = buildArtifactUrls(handlerOptions, updated.id);
  if (linked && nextKind !== "url") {
    const syncRes = await syncLinkedCollectionOnArtifactUpdate({
      handlerOptions,
      leases,
      linked,
      updated,
      nextKind,
      input,
    });
    urls = syncRes.urls;
    takenOverFrom ??= syncRes.takenOverFrom;
  }
  const baseResult = formatUpdateArtifactResultPayload({
    baseUrl: resolveBaseUrl(handlerOptions),
    updated,
    urls,
    linked,
    leases,
    takenOverFrom,
  });
  const guidance = await runPluginAfterTool({
    hub,
    tool: "update_artifact",
    targetId: linked?.collection.id ?? updated.id,
    providerId: linked?.collection.providerId ?? updated.providerId,
    input: { ...input },
    result: { ...baseResult },
  });
  return guidance ? { ...baseResult, guidance } : baseResult;
}
