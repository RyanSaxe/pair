import { randomUUID } from "node:crypto";
import { deriveLiveness, resolveNamespace } from "@ryansaxe/pair-protocol";
import type {
  Artifact,
  Collection,
  CollectionPage,
  PluginCollectionPageResult,
} from "@ryansaxe/pair-protocol";
import type { PairServerHandle } from "@ryansaxe/pair-server";
import type { z } from "zod";
import {
  buildArtifactUrls,
  buildTargetUrls,
  formatWakeResultFields,
  resolveBaseUrl,
  runPluginAfterTool,
} from "./tool-helpers.ts";
import type { LeaseSessionManager } from "./tool-helpers.ts";
import type {
  CreateArtifactResult,
  CreateArtifactToolInputSchema,
  CreateToolHandlersOptions,
  UpdateArtifactResult,
  UpdateArtifactToolInputSchema,
} from "./tool-schemas.ts";
import { MAX_COLLECTION_PAGE_TITLE_CHARS } from "./tool-schemas.ts";

function slugifyPageId(title: string): string {
  const slug = title
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 64);
  return slug || `page-${randomUUID().slice(0, 8)}`;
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

export interface SyncedCollectionPageResult {
  readonly href: string;
  readonly round?: number;
  readonly extra?: Readonly<Record<string, unknown>>;
}

export interface PreSyncedPluginPage {
  readonly invoked: true;
  readonly pageRes: PluginCollectionPageResult | void;
}

export interface PreparedArtifactCollectionUpdate {
  readonly linked: { readonly collection: Collection; readonly pageId: string };
  readonly preSynced: PreSyncedPluginPage | null;
  readonly takenOverFrom?: string;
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

async function runPluginPageUpsertHook(options: {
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
  readonly artifactId: string;
}): Promise<PreSyncedPluginPage | null> {
  const { hub, collection } = options;
  const plugin =
    collection.providerId === "collection"
      ? undefined
      : hub.plugins.getPlugin(collection.providerId);
  if (!plugin?.onUpsertCollectionPage) return null;
  const pageRes = await plugin.onUpsertCollectionPage({
    collectionId: collection.id,
    pageId: options.pageId,
    title: options.title,
    kind: options.kind,
    content: options.content,
    data: options.data,
    summary: options.summary,
    round: options.round,
    status: options.status ?? "published",
    artifactId: options.artifactId,
  });
  return { invoked: true, pageRes };
}

export async function syncArtifactToCollection(
  options: UpsertCollectionArtifactOptions,
  preSynced?: PreSyncedPluginPage | null,
): Promise<SyncedCollectionPageResult> {
  if (preSynced?.invoked) {
    return finalizePluginPageSync(options, preSynced.pageRes);
  }
  const hookResult = await runPluginPageUpsertHook({
    ...options,
    artifactId: options.artifact.id,
  });
  if (!hookResult) {
    return upsertGenericCollectionPage(options);
  }
  return finalizePluginPageSync(options, hookResult.pageRes);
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
      ...(input.round === undefined ? {} : { round: input.round }),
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
    ...(input.round === undefined ? {} : { round: input.round }),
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

function buildCreateCollectionPageResult(options: {
  readonly handlerOptions: CreateToolHandlersOptions;
  readonly leases: LeaseSessionManager;
  readonly collectionId: string;
  readonly pageId: string;
  readonly artifact: Artifact;
  readonly synced: SyncedCollectionPageResult;
  readonly takenOverFrom?: string;
}): CreateArtifactResult {
  const {
    handlerOptions,
    leases,
    collectionId,
    pageId,
    artifact,
    synced,
    takenOverFrom,
  } = options;
  const liveness = deriveLiveness({
    archived: artifact.archived,
    lease: artifact.lease,
  });
  handlerOptions.hub.sse.broadcast("artifact:updated", { artifact, liveness });
  const urls = buildTargetUrls(handlerOptions, synced.href);
  return {
    ...buildSyncedPageExtras(synced),
    id: artifact.id,
    revision: artifact.currentRevision,
    url: urls.url,
    ...(urls.phoneUrl ? { phoneUrl: urls.phoneUrl } : {}),
    href: urls.href,
    namespace: resolveNamespace(artifact.namespace, artifact.providerId),
    liveness,
    collectionId,
    pageId,
    ...formatWakeResultFields(leases, takenOverFrom),
  };
}

function resolvePageTargetArtifactId(options: {
  readonly collection: Collection;
  readonly pageId: string;
  readonly explicitId?: string;
}): {
  readonly existingArtifactId?: string;
  readonly targetArtifactId: string;
} {
  const existingPage = options.collection.pages.find(
    (p) => p.id === options.pageId,
  );
  const existingArtifactId = existingPage?.artifactId;
  const targetArtifactId =
    existingArtifactId ??
    options.explicitId ??
    `${options.collection.id}--${options.pageId}`;
  return { existingArtifactId, targetArtifactId };
}

export async function createCollectionPageArtifact(options: {
  readonly handlerOptions: CreateToolHandlersOptions;
  readonly leases: LeaseSessionManager;
  readonly input: z.output<typeof CreateArtifactToolInputSchema>;
  readonly warnings?: readonly string[];
}): Promise<CreateArtifactResult> {
  const { handlerOptions, leases, input, warnings } = options;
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
  const { existingArtifactId, targetArtifactId } = resolvePageTargetArtifactId({
    collection: activeCollection,
    pageId,
    explicitId: input.id,
  });
  const preSynced = await runPluginPageUpsertHook({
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
    artifactId: targetArtifactId,
  });
  const rawArtifact = upsertBackingPageArtifact({
    hub,
    leases,
    collectionId: activeCollection.id,
    collectionProviderId: activeCollection.providerId,
    collectionNamespace: activeCollection.namespace,
    existingArtifactId,
    pageId,
    input,
  });
  const artTakenOver = maybeClaimTargets(leases, autoClaim, [rawArtifact.id]);
  const artifact = hub.store.getArtifact(rawArtifact.id) ?? rawArtifact;
  if (activeCollection.providerId === "collection") {
    hub.indexDb.upsertDocument(hub.store.buildArtifactSearchDocument(artifact));
  }
  const synced = await syncArtifactToCollection(
    {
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
    },
    preSynced,
  );
  maybeClaimTargets(leases, autoClaim, [activeCollection.id]);
  const finalArtifact = hub.store.getArtifact(artifact.id) ?? artifact;
  const baseResult: CreateArtifactResult = {
    ...buildCreateCollectionPageResult({
      handlerOptions,
      leases,
      collectionId: activeCollection.id,
      pageId,
      artifact: finalArtifact,
      synced,
      takenOverFrom: initialTakenOver ?? artTakenOver,
    }),
    ...(warnings && warnings.length > 0 ? { warnings } : {}),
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
  readonly warnings?: readonly string[];
}): UpdateArtifactResult {
  const { baseUrl, updated, urls, linked, leases, takenOverFrom, warnings } =
    options;
  const latest = updated.revisions[updated.revisions.length - 1];
  return {
    id: updated.id,
    revision: updated.currentRevision,
    url: urls.url,
    ...(urls.phoneUrl ? { phoneUrl: urls.phoneUrl } : {}),
    revisionUrl: `${urls.url}?rev=${updated.currentRevision}`,
    ...(latest?.dataPath
      ? { dataUrl: `${baseUrl}/a/${updated.id}/data.json` }
      : {}),
    createdAt: latest?.createdAt ?? updated.updatedAt,
    ...(linked
      ? { collectionId: linked.collection.id, pageId: linked.pageId }
      : {}),
    ...(warnings && warnings.length > 0 ? { warnings } : {}),
    ...formatWakeResultFields(leases, takenOverFrom),
  };
}

export async function prepareLinkedCollectionPageUpdate(options: {
  readonly hub: PairServerHandle;
  readonly leases: LeaseSessionManager;
  readonly artifact: Artifact;
  readonly nextKind: Artifact["kind"];
  readonly input: z.output<typeof UpdateArtifactToolInputSchema>;
}): Promise<PreparedArtifactCollectionUpdate | null> {
  const { hub, leases, artifact, nextKind, input } = options;
  const linked = findCollectionForArtifact({
    hub,
    artifactId: artifact.id,
    collectionId: input.collectionId,
    pageId: input.pageId,
  });
  if (!linked || nextKind === "url") return null;
  if (input.title && input.title.length > MAX_COLLECTION_PAGE_TITLE_CHARS) {
    throw new Error(
      `Collection page title must be at most ${MAX_COLLECTION_PAGE_TITLE_CHARS} characters. Keep sidebar/outline titles short and subject-first; put the full headline inside <Page title="...">.`,
    );
  }
  const colClaim = leases.claimTarget(linked.collection.id);
  const freshCollection =
    hub.store.getCollection(linked.collection.id) ?? linked.collection;
  const preSynced = await runPluginPageUpsertHook({
    hub,
    collection: freshCollection,
    pageId: linked.pageId,
    title: input.title ?? artifact.title,
    kind: nextKind,
    content: input.content,
    data: input.data,
    summary: input.summary,
    round: input.round,
    status: input.status,
    artifactId: artifact.id,
  });
  return {
    linked: { collection: freshCollection, pageId: linked.pageId },
    preSynced,
    takenOverFrom: colClaim.takenOverFrom,
  };
}

async function resolveUpdatedArtifactUrls(options: {
  readonly handlerOptions: CreateToolHandlersOptions;
  readonly leases: LeaseSessionManager;
  readonly updated: Artifact;
  readonly nextKind: Artifact["kind"];
  readonly input: z.output<typeof UpdateArtifactToolInputSchema>;
  readonly prepared?: PreparedArtifactCollectionUpdate | null;
}): Promise<{ url: string; phoneUrl?: string; href: string }> {
  const { handlerOptions, leases, updated, nextKind, input, prepared } =
    options;
  const linked = prepared?.linked ?? null;
  if (!linked || nextKind === "url") {
    return buildArtifactUrls(handlerOptions, updated.id);
  }
  const { hub } = handlerOptions;
  const freshCollection =
    hub.store.getCollection(linked.collection.id) ?? linked.collection;
  const synced = await syncArtifactToCollection(
    {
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
    },
    prepared?.preSynced,
  );
  leases.claimTarget(freshCollection.id);
  return buildTargetUrls(handlerOptions, synced.href);
}

export async function finalizeUpdatedArtifactResult(options: {
  readonly handlerOptions: CreateToolHandlersOptions;
  readonly leases: LeaseSessionManager;
  readonly updated: Artifact;
  readonly nextKind: Artifact["kind"];
  readonly input: z.output<typeof UpdateArtifactToolInputSchema>;
  readonly takenOverFrom?: string;
  readonly prepared?: PreparedArtifactCollectionUpdate | null;
  readonly warnings?: readonly string[];
}): Promise<UpdateArtifactResult> {
  const { handlerOptions, leases, updated, input, prepared, warnings } =
    options;
  const { hub } = handlerOptions;
  const linked = prepared?.linked ?? null;
  const takenOverFrom = options.takenOverFrom ?? prepared?.takenOverFrom;
  const urls = await resolveUpdatedArtifactUrls(options);
  const baseResult = formatUpdateArtifactResultPayload({
    baseUrl: resolveBaseUrl(handlerOptions),
    updated,
    urls,
    linked,
    leases,
    takenOverFrom,
    warnings,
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
