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
  buildGenericPageHref,
  getCollectionPlugin,
  slugifyPageId,
  upsertBackingArtifactRecord,
} from "./collection-backing.ts";
import { buildTargetUrls, formatWakeResultFields } from "./tool-helpers.ts";
import type { LeaseSessionManager } from "./tool-helpers.ts";
import { MAX_COLLECTION_PAGE_TITLE_CHARS } from "./tool-schemas.ts";
import type {
  CreateArtifactResult,
  CreateArtifactToolInputSchema,
  CreateToolHandlersOptions,
} from "./tool-schemas.ts";

export interface UpsertCollectionPageOptions {
  readonly hub: PairServerHandle;
  readonly leases: LeaseSessionManager;
  readonly collection: Collection;
  readonly pageId: string;
  readonly artifactId: string;
  readonly title: string;
  readonly kind: "html" | "tsx";
  readonly content: string;
  readonly data?: unknown;
  readonly summary?: string;
  readonly round?: number;
  readonly status?: CollectionPage["status"];
  readonly autoClaim?: boolean;
  readonly writeArtifact: (activeCollection: Collection) => Artifact;
}

export interface UpsertCollectionPageResult {
  readonly artifact: Artifact | null;
  readonly artifactId: string;
  readonly collection: Collection;
  readonly pageId: string;
  readonly href: string;
  readonly round?: number;
  readonly extra?: Readonly<Record<string, unknown>>;
  readonly takenOverFrom?: string;
}

function upsertGenericCollectionPageEntry(options: {
  readonly hub: PairServerHandle;
  readonly collection: Collection;
  readonly pageId: string;
  readonly title: string;
  readonly artifactId: string;
  readonly status?: CollectionPage["status"];
  readonly href: string;
  readonly round?: number;
}): void {
  const { hub, collection, pageId, artifactId, href } = options;
  const entry: CollectionPage = {
    id: pageId,
    title: options.title,
    artifactId,
    href,
    status: options.status ?? "published",
  };
  const idx = collection.pages.findIndex((p) => p.id === pageId);
  const nextPages =
    idx >= 0
      ? collection.pages.map((p, i) => (i === idx ? entry : p))
      : [...collection.pages, entry];
  const updated = hub.store.updateCollection(collection.id, {
    ...(options.round ? { round: options.round } : {}),
    pages: nextPages,
  });
  if (!updated) return;
  hub.indexDb.upsertDocument(hub.store.buildCollectionSearchDocument(updated));
  hub.sse.broadcast("collection:updated", {
    collectionId: updated.id,
    collection: updated,
  });
}

function syncCollectionPageEntryAfterWrite(options: {
  readonly hub: PairServerHandle;
  readonly collection: Collection;
  readonly pageId: string;
  readonly title: string;
  readonly artifactId: string;
  readonly status?: CollectionPage["status"];
  readonly round?: number;
  readonly pluginRes?: PluginCollectionPageResult;
}): { readonly href: string } {
  const refreshed = options.hub.store.getCollection(options.collection.id);
  const target = refreshed ?? options.collection;
  const href =
    options.pluginRes?.href ?? buildGenericPageHref(target, options.pageId);
  const expectedStatus = options.status ?? "published";
  const alreadySynced =
    refreshed?.pages.some(
      (p) =>
        p.id === options.pageId &&
        p.artifactId === options.artifactId &&
        p.title === options.title &&
        p.status === expectedStatus,
    ) ?? false;
  if (!alreadySynced) {
    upsertGenericCollectionPageEntry({
      hub: options.hub,
      collection: target,
      pageId: options.pageId,
      title: options.title,
      artifactId: options.artifactId,
      status: options.status,
      href,
      round: options.pluginRes?.round ?? options.round,
    });
  }
  return { href };
}

async function invokePluginPageUpsert(
  options: UpsertCollectionPageOptions,
  activeCollection: Collection,
): Promise<PluginCollectionPageResult | undefined> {
  const plugin = getCollectionPlugin(options.hub, activeCollection.providerId);
  if (!plugin?.onUpsertCollectionPage) return undefined;
  const res = await plugin.onUpsertCollectionPage({
    collectionId: activeCollection.id,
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
  return res ?? undefined;
}

function buildUpsertPageResult(options: {
  readonly artifact: Artifact | null;
  readonly artifactId: string;
  readonly collection: Collection;
  readonly pageId: string;
  readonly href: string;
  readonly pluginRes?: PluginCollectionPageResult;
  readonly takenOverFrom?: string;
}): UpsertCollectionPageResult {
  const {
    artifact,
    artifactId,
    collection,
    pageId,
    href,
    pluginRes,
    takenOverFrom,
  } = options;
  return {
    artifact,
    artifactId,
    collection,
    pageId,
    href,
    ...(pluginRes?.round === undefined ? {} : { round: pluginRes.round }),
    ...(pluginRes?.extra ? { extra: pluginRes.extra } : {}),
    ...(takenOverFrom ? { takenOverFrom } : {}),
  };
}

function resolveOrWriteCollectionPageArtifact(options: {
  readonly hub: PairServerHandle;
  readonly activeCollection: Collection;
  readonly pageId: string;
  readonly artifactId: string;
  readonly status?: CollectionPage["status"];
  readonly pluginRes?: PluginCollectionPageResult;
  readonly writeArtifact: (activeCollection: Collection) => Artifact;
}): Artifact | null {
  const {
    hub,
    activeCollection,
    pageId,
    artifactId,
    status,
    pluginRes,
    writeArtifact,
  } = options;
  if ((status ?? "published") !== "published") {
    return hub.store.getArtifact(pluginRes?.artifactId ?? artifactId);
  }
  const existing =
    pluginRes?.artifactId && pluginRes.revision !== undefined
      ? hub.store.getArtifact(pluginRes.artifactId)
      : null;
  if (!existing) return writeArtifact(activeCollection);
  const liveness = deriveLiveness({
    archived: existing.archived,
    lease: existing.lease,
  });
  hub.sse.broadcast("artifact:updated", {
    artifact: existing,
    revision: existing.revisions[existing.revisions.length - 1],
    liveness,
    collectionId: activeCollection.id,
    pageId,
  });
  return existing;
}

function refreshArtifact(
  hub: PairServerHandle,
  artifact: Artifact | null,
): Artifact | null {
  if (!artifact) return null;
  return hub.store.getArtifact(artifact.id) ?? artifact;
}

function claimIfEnabled(
  leases: LeaseSessionManager,
  autoClaim: boolean,
  targetId: string | undefined,
): string | undefined {
  if (!autoClaim || !targetId) return undefined;
  return leases.claimTarget(targetId).takenOverFrom;
}

export async function upsertCollectionPage(
  options: UpsertCollectionPageOptions,
): Promise<UpsertCollectionPageResult> {
  const { hub, leases, collection, pageId } = options;
  if (options.title.length > MAX_COLLECTION_PAGE_TITLE_CHARS) {
    throw new Error(
      `Collection page title must be at most ${MAX_COLLECTION_PAGE_TITLE_CHARS} characters. Keep sidebar/outline titles short and subject-first; put the full headline inside <Page title="...">.`,
    );
  }
  const autoClaim = options.autoClaim !== false;
  const firstTakenOver = claimIfEnabled(leases, autoClaim, collection.id);
  const activeCollection = hub.store.getCollection(collection.id) ?? collection;
  const pluginRes = await invokePluginPageUpsert(options, activeCollection);
  const rawArtifact = resolveOrWriteCollectionPageArtifact({
    hub,
    activeCollection,
    pageId,
    artifactId: options.artifactId,
    status: options.status,
    pluginRes,
    writeArtifact: options.writeArtifact,
  });
  const takenOverFrom =
    firstTakenOver ?? claimIfEnabled(leases, autoClaim, rawArtifact?.id);
  const resolvedArtifactId =
    rawArtifact?.id ?? pluginRes?.artifactId ?? options.artifactId;
  const { href } = syncCollectionPageEntryAfterWrite({
    hub,
    collection: activeCollection,
    pageId,
    title: options.title,
    artifactId: resolvedArtifactId,
    status: options.status,
    round: options.round,
    pluginRes,
  });
  claimIfEnabled(leases, autoClaim, activeCollection.id);
  return buildUpsertPageResult({
    artifact: refreshArtifact(hub, rawArtifact),
    artifactId: resolvedArtifactId,
    collection:
      hub.store.getCollection(activeCollection.id) ?? activeCollection,
    pageId,
    href,
    pluginRes,
    takenOverFrom,
  });
}

function resolvePageResultMeta(synced: UpsertCollectionPageResult): {
  readonly id: string;
  readonly revision: number;
  readonly namespace: string;
  readonly liveness: ReturnType<typeof deriveLiveness>;
} {
  const { artifact, collection } = synced;
  const source = artifact ?? collection;
  return {
    id: artifact ? artifact.id : synced.artifactId,
    revision: artifact ? artifact.currentRevision : 0,
    namespace: resolveNamespace(source.namespace, source.providerId),
    liveness: deriveLiveness({
      archived: source.archived,
      lease: source.lease,
    }),
  };
}

function formatCreateCollectionPageResult(options: {
  readonly handlerOptions: CreateToolHandlersOptions;
  readonly leases: LeaseSessionManager;
  readonly synced: UpsertCollectionPageResult;
  readonly warnings?: readonly string[];
}): CreateArtifactResult {
  const { handlerOptions, leases, synced, warnings } = options;
  const meta = resolvePageResultMeta(synced);
  if (synced.artifact) {
    handlerOptions.hub.sse.broadcast("artifact:updated", {
      artifact: synced.artifact,
      liveness: meta.liveness,
    });
  }
  const urls = buildTargetUrls(handlerOptions, synced.href);
  return {
    ...synced.extra,
    ...(synced.round === undefined ? {} : { round: synced.round }),
    id: meta.id,
    revision: meta.revision,
    url: urls.url,
    ...(urls.phoneUrl ? { phoneUrl: urls.phoneUrl } : {}),
    href: urls.href,
    namespace: meta.namespace,
    liveness: meta.liveness,
    collectionId: synced.collection.id,
    pageId: synced.pageId,
    ...(warnings && warnings.length > 0 ? { warnings } : {}),
    ...formatWakeResultFields(leases, synced.takenOverFrom),
  };
}

export async function createCollectionPageArtifact(options: {
  readonly handlerOptions: CreateToolHandlersOptions;
  readonly leases: LeaseSessionManager;
  readonly input: z.output<typeof CreateArtifactToolInputSchema>;
  readonly warnings?: readonly string[];
}): Promise<CreateArtifactResult> {
  const { handlerOptions, leases, input, warnings } = options;
  const { hub } = handlerOptions;
  const collectionId = input.collectionId ?? "";
  const collection = hub.store.getCollection(collectionId);
  if (!collection) throw new Error(`Collection "${collectionId}" not found.`);
  const pageId = input.pageId ?? input.id ?? slugifyPageId(input.title);
  const existingPage = collection.pages.find((p) => p.id === pageId);
  const targetArtifactId =
    existingPage?.artifactId ?? input.id ?? `${collection.id}--${pageId}`;
  const lease = leases.resolveForCreate(input.lease);

  const synced = await upsertCollectionPage({
    hub,
    leases,
    collection,
    pageId,
    artifactId: targetArtifactId,
    title: input.title,
    kind: input.kind,
    content: input.content,
    data: input.data,
    summary: input.summary,
    round: input.round,
    status: input.status,
    autoClaim: input.lease === undefined,
    writeArtifact: (activeCollection) => {
      const written = upsertBackingArtifactRecord({
        hub,
        collectionId: activeCollection.id,
        targetId: targetArtifactId,
        title: input.title,
        kind: input.kind,
        content: input.content,
        data: input.data,
        summary: input.summary,
        round: input.round,
        providerId: activeCollection.providerId,
        namespace: input.namespace ?? activeCollection.namespace,
        lease,
      });
      leases.trackOwned(written.id, lease);
      if (activeCollection.providerId === "collection") {
        hub.indexDb.upsertDocument(
          hub.store.buildArtifactSearchDocument(written),
        );
      }
      return written;
    },
  });

  return formatCreateCollectionPageResult({
    handlerOptions,
    leases,
    synced,
    warnings,
  });
}
