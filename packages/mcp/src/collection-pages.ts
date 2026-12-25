import { randomUUID } from "node:crypto";
import { deriveLiveness, resolveNamespace } from "@ryansaxe/pair-protocol";
import type {
  AgentLease,
  Artifact,
  Collection,
  CollectionPage,
  PairPlugin,
  PluginCollectionPageInput,
  PluginCollectionPageResult,
} from "@ryansaxe/pair-protocol";
import {
  readTargetLiveStatus,
  updateTargetStatus,
} from "@ryansaxe/pair-server";
import type { PairServerHandle } from "@ryansaxe/pair-server";
import type { z } from "zod";
import {
  buildTargetUrls,
  canCoalesceGenericPageRevision,
  formatWakeResultFields,
  validateArtifactContent,
} from "./tool-helpers.ts";
import type { LeaseSessionManager } from "./tool-helpers.ts";
import { MAX_COLLECTION_PAGE_TITLE_CHARS } from "./tool-schemas.ts";
import type {
  CreateArtifactResult,
  CreateArtifactToolInputSchema,
  CreateToolHandlersOptions,
} from "./tool-schemas.ts";

function slugifyPageId(title: string): string {
  const slug = title
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 64);
  return slug || `page-${randomUUID().slice(0, 8)}`;
}

function buildGenericPageHref(
  collection: Pick<Collection, "id" | "baseHref">,
  pageId: string,
): string {
  const base = collection.baseHref
    ? collection.baseHref.replace(/\/+$/, "")
    : `/s/${encodeURIComponent(collection.id)}`;
  return `${base}/p/${encodeURIComponent(pageId)}`;
}

export function getCollectionPlugin(
  hub: PairServerHandle,
  providerId: string,
): PairPlugin | undefined {
  return providerId === "collection"
    ? undefined
    : hub.plugins.getPlugin(providerId);
}

export function resolveRequiredPlugin(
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

export async function validateCollectionPages(
  hub: PairServerHandle,
  pages: readonly PluginCollectionPageInput[] | undefined,
): Promise<string[]> {
  if (!pages || pages.length === 0) return [];
  const warnings: string[] = [];
  for (const page of pages) {
    const pageWarnings = await validateArtifactContent({
      hub,
      kind: page.kind === "tsx" ? "tsx" : "html",
      content: page.content ?? "",
      status: page.status ?? "published",
      pageId: page.id,
    });
    warnings.push(...pageWarnings);
  }
  return warnings;
}

function upsertBackingArtifactRecord(options: {
  readonly hub: PairServerHandle;
  readonly collectionId: string;
  readonly targetId: string;
  readonly title: string;
  readonly kind: "html" | "tsx";
  readonly content: string;
  readonly data?: unknown;
  readonly summary?: string;
  readonly round?: number;
  readonly providerId: string;
  readonly namespace?: string;
  readonly lease: AgentLease | null;
}): Artifact {
  const {
    hub,
    collectionId,
    targetId,
    title,
    kind,
    content,
    data,
    summary,
    round,
  } = options;
  const revPayload = {
    title,
    kind,
    content,
    data,
    summary,
    ...(round === undefined ? {} : { round }),
  };
  const updated = canCoalesceGenericPageRevision(hub, {
    collectionId,
    targetId,
    round,
    summary,
  })
    ? hub.store.replaceLatestRevision(targetId, revPayload)
    : hub.store.addRevision(targetId, revPayload);
  return (
    updated ??
    hub.store.createArtifact({
      id: targetId,
      ...revPayload,
      providerId: options.providerId,
      namespace: options.namespace,
      lease: options.lease,
    })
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
  const content = page.content ?? "";
  const status = page.status ?? "published";
  const candidateId = prev?.artifactId ?? `${collectionId}--${page.id}`;
  const href = buildGenericPageHref({ id: collectionId }, page.id);
  const baseEntry: CollectionPage = {
    id: page.id,
    title: page.title,
    artifactId: candidateId,
    href,
    status,
    ...(page.progressNote ? { progressNote: page.progressNote } : {}),
  };
  if (status !== "published" && content.trim().length === 0) {
    return baseEntry;
  }
  const artifact = upsertBackingArtifactRecord({
    hub,
    collectionId,
    targetId: candidateId,
    title: page.title,
    kind: page.kind === "tsx" ? "tsx" : "html",
    content,
    data: page.data,
    summary: page.summary,
    round,
    providerId,
    namespace,
    lease,
  });
  hub.indexDb.upsertDocument(hub.store.buildArtifactSearchDocument(artifact));
  return { ...baseEntry, artifactId: artifact.id };
}

export function createBackingPagesForGenericCollection(options: {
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
    if (match) return { collection, pageId: pageId ?? match.id };
  }
  return null;
}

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

export function completePublishedPageRuns(
  hub: PairServerHandle,
  collection: Collection,
): void {
  const runs = readTargetLiveStatus(hub.store, collection.id).runs;
  for (const page of collection.pages) {
    if (page.status === "published" && runs[page.id]?.state === "running") {
      updateTargetStatus(hub, collection.id, {
        text: "Published page",
        state: "done",
        runId: page.id,
      });
    }
  }
}

function maybeCompletePublishedPageRun(options: {
  readonly hub: PairServerHandle;
  readonly collectionId: string;
  readonly pageId: string;
  readonly status?: CollectionPage["status"];
}): void {
  if ((options.status ?? "published") !== "published") return;
  const run = readTargetLiveStatus(options.hub.store, options.collectionId)
    .runs[options.pageId];
  if (run?.state === "running") {
    updateTargetStatus(options.hub, options.collectionId, {
      text: "Published page",
      state: "done",
      runId: options.pageId,
    });
  }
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
  maybeCompletePublishedPageRun({
    hub,
    collectionId: activeCollection.id,
    pageId,
    status: options.status,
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
      hub.sse.broadcast("artifact:updated", {
        artifact: written,
        revision: written.revisions[written.revisions.length - 1],
        liveness: deriveLiveness({
          archived: written.archived,
          lease: written.lease,
        }),
        collectionId: activeCollection.id,
        pageId,
      });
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
