import { randomUUID } from "node:crypto";
import { resolveNamespace } from "@ryansaxe/pair-protocol";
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
  deriveTargetLiveness,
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
import type { ToolCtx } from "./tool-helpers.ts";
import { MAX_COLLECTION_PAGE_TITLE_CHARS } from "./tool-schemas.ts";
import type {
  CreateArtifactResult,
  CreateArtifactToolInputSchema,
} from "./tool-schemas.ts";

export const getCollectionPlugin = (
  hub: PairServerHandle,
  providerId: string,
): PairPlugin | undefined =>
  providerId === "collection" ? undefined : hub.plugins.getPlugin(providerId);

const buildGenericPageHref = (
  collection: Pick<Collection, "id" | "baseHref">,
  pageId: string,
): string => {
  const base = collection.baseHref
    ? collection.baseHref.replace(/\/+$/, "")
    : `/s/${encodeURIComponent(collection.id)}`;
  return `${base}/p/${encodeURIComponent(pageId)}`;
};

function resolveCollectionPageUrl(
  page: Pick<PluginCollectionPageInput, "id" | "url" | "content">,
): string {
  const raw = (page.url ?? page.content ?? "").trim();
  if (!raw) {
    throw new Error(
      `Invalid URL for page "${page.id}": provide a valid http:// or https:// URL in "url" or "content".`,
    );
  }
  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    throw new Error(
      `Invalid URL for page "${page.id}": "${raw}" is not a valid http:// or https:// URL.`,
    );
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new Error(
      `Invalid URL for page "${page.id}": protocol "${parsed.protocol}" is not supported; use http:// or https://.`,
    );
  }
  return raw;
}

async function validateSingleCollectionPage(
  hub: PairServerHandle,
  page: PluginCollectionPageInput,
): Promise<string[]> {
  const status = page.status ?? "published";
  if (page.kind === "url") {
    const raw = (page.url ?? page.content ?? "").trim();
    if (status === "published" || raw) resolveCollectionPageUrl(page);
    return [];
  }
  return validateArtifactContent({
    hub,
    kind: page.kind === "tsx" ? "tsx" : "html",
    content: page.content ?? "",
    status,
    pageId: page.id,
  });
}

export async function validateCollectionPages(
  hub: PairServerHandle,
  pages: readonly PluginCollectionPageInput[] | undefined,
): Promise<string[]> {
  if (!pages || pages.length === 0) return [];
  const warnings: string[] = [];
  for (const page of pages) {
    warnings.push(...(await validateSingleCollectionPage(hub, page)));
  }
  return warnings;
}

function upsertBackingArtifactRecord(options: {
  readonly hub: PairServerHandle;
  readonly collectionId: string;
  readonly targetId: string;
  readonly title: string;
  readonly kind: Artifact["kind"];
  readonly content: string;
  readonly upstreamUrl?: string;
  readonly data?: unknown;
  readonly summary?: string;
  readonly round?: number;
  readonly providerId: string;
  readonly namespace?: string;
  readonly lease: AgentLease | null;
}): Artifact {
  const { hub, collectionId, targetId, round, summary, upstreamUrl } = options;
  const revPayload = {
    title: options.title,
    kind: options.kind,
    content: options.content,
    ...(upstreamUrl ? { upstreamUrl } : {}),
    data: options.data,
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

function resolvePageBackingPayload(
  page: PluginCollectionPageInput,
  status: CollectionPage["status"],
): {
  readonly kind: Artifact["kind"];
  readonly content: string;
  readonly upstreamUrl?: string;
} | null {
  if (page.kind === "url") {
    const rawUrl = (page.url ?? page.content ?? "").trim();
    if (status !== "published" && !rawUrl) return null;
    const resolved = resolveCollectionPageUrl(page);
    return { kind: "url", content: resolved, upstreamUrl: resolved };
  }
  const content = page.content ?? "";
  if (status !== "published" && !content.trim()) return null;
  return { kind: page.kind === "tsx" ? "tsx" : "html", content };
}

interface GenericPagesOptions {
  readonly hub: PairServerHandle;
  readonly collectionId: string;
  readonly providerId: string;
  readonly namespace?: string;
  readonly round?: number;
  readonly lease: AgentLease | null;
  readonly existingPages?: readonly CollectionPage[];
  readonly replacePages?: boolean;
  readonly pages: readonly PluginCollectionPageInput[];
}

function buildGenericPageEntry(
  options: GenericPagesOptions,
  page: PluginCollectionPageInput,
  prev: CollectionPage | undefined,
): CollectionPage {
  const { hub, collectionId, providerId, namespace, round, lease } = options;
  const status = page.status ?? "published";
  const candidateId = prev?.artifactId ?? `${collectionId}--${page.id}`;
  const entry: CollectionPage = {
    id: page.id,
    title: page.title,
    artifactId: candidateId,
    href: buildGenericPageHref({ id: collectionId }, page.id),
    status,
    ...(page.progressNote ? { progressNote: page.progressNote } : {}),
  };
  const payload = resolvePageBackingPayload(page, status);
  if (!payload) return entry;
  const artifact = upsertBackingArtifactRecord({
    hub,
    collectionId,
    targetId: candidateId,
    title: page.title,
    kind: payload.kind,
    content: payload.content,
    upstreamUrl: payload.upstreamUrl,
    data: page.data,
    summary: page.summary,
    round,
    providerId,
    namespace,
    lease,
  });
  hub.indexDb.upsertDocument(hub.store.buildArtifactSearchDocument(artifact));
  return { ...entry, artifactId: artifact.id };
}

export function createBackingPagesForGenericCollection(
  options: GenericPagesOptions,
): CollectionPage[] {
  const existingPages = options.existingPages ?? [];
  const existingById = new Map(existingPages.map((p) => [p.id, p]));
  const updatedById = new Map<string, CollectionPage>();
  const orderedUpserts: CollectionPage[] = [];
  const addedOrder: CollectionPage[] = [];
  for (const page of options.pages) {
    const next = buildGenericPageEntry(
      options,
      page,
      existingById.get(page.id),
    );
    updatedById.set(page.id, next);
    orderedUpserts.push(next);
    if (!existingById.has(page.id)) addedOrder.push(next);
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
    if (!collection) throw new Error(`Collection "${collectionId}" not found.`);
    const existing = collection.pages.find(
      (p) => p.artifactId === artifactId || p.id === pageId,
    );
    return { collection, pageId: pageId ?? existing?.id ?? artifactId };
  }
  for (const collection of hub.store.listCollections()) {
    const match = collection.pages.find((p) => p.artifactId === artifactId);
    if (match) return { collection, pageId: pageId ?? match.id };
  }
  return null;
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

function replaceOrAppendPage(
  pages: readonly CollectionPage[],
  entry: CollectionPage,
): CollectionPage[] {
  const idx = pages.findIndex((p) => p.id === entry.id);
  return idx >= 0
    ? pages.map((p, i) => (i === idx ? entry : p))
    : [...pages, entry];
}

const matchesSyncedPage = (
  pages: readonly CollectionPage[] | undefined,
  entry: Pick<CollectionPage, "id" | "artifactId" | "title" | "status">,
): boolean =>
  pages?.some(
    (p) =>
      p.id === entry.id &&
      p.artifactId === entry.artifactId &&
      p.title === entry.title &&
      p.status === entry.status,
  ) ?? false;

function syncCollectionPageEntryAfterWrite(options: {
  readonly hub: PairServerHandle;
  readonly collection: Collection;
  readonly pageId: string;
  readonly title: string;
  readonly artifactId: string;
  readonly status: CollectionPage["status"];
  readonly round?: number;
  readonly pluginRes?: PluginCollectionPageResult;
}): string {
  const { hub, pageId, title, artifactId, status, round, pluginRes } = options;
  const refreshed = hub.store.getCollection(options.collection.id);
  const target = refreshed ?? options.collection;
  const href = pluginRes?.href ?? buildGenericPageHref(target, pageId);
  const entry: CollectionPage = {
    id: pageId,
    title,
    artifactId,
    href,
    status,
  };
  if (matchesSyncedPage(refreshed?.pages, entry)) return href;
  const nextRound = pluginRes?.round ?? round;
  const updated = hub.store.updateCollection(target.id, {
    ...(nextRound ? { round: nextRound } : {}),
    pages: replaceOrAppendPage(target.pages, entry),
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
  return href;
}

interface UpsertCollectionPageOptions {
  readonly ctx: ToolCtx;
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

function resolveOrWritePageArtifact(
  options: UpsertCollectionPageOptions,
  activeCollection: Collection,
  pluginRes: PluginCollectionPageResult | undefined,
): Artifact | null {
  const { hub } = options.ctx;
  if ((options.status ?? "published") !== "published") {
    return hub.store.getArtifact(pluginRes?.artifactId ?? options.artifactId);
  }
  const existing =
    pluginRes?.artifactId && pluginRes.revision !== undefined
      ? hub.store.getArtifact(pluginRes.artifactId)
      : null;
  if (!existing) return options.writeArtifact(activeCollection);
  hub.sse.broadcast("artifact:updated", {
    artifact: existing,
    revision: existing.revisions.at(-1),
    liveness: deriveTargetLiveness(hub.store, existing),
    collectionId: activeCollection.id,
    pageId: options.pageId,
  });
  return existing;
}

function maybeCompleteSinglePageRun(options: {
  readonly hub: PairServerHandle;
  readonly collectionId: string;
  readonly pageId: string;
  readonly status: CollectionPage["status"];
}): void {
  if (options.status !== "published") return;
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

async function invokePluginUpsertPage(
  hub: PairServerHandle,
  activeCollection: Collection,
  options: UpsertCollectionPageOptions,
): Promise<PluginCollectionPageResult | undefined> {
  const plugin = getCollectionPlugin(hub, activeCollection.providerId);
  if (!plugin?.onUpsertCollectionPage) return undefined;
  return (
    (await plugin.onUpsertCollectionPage({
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
    })) ?? undefined
  );
}

function createPageClaimer(
  leases: ToolCtx["leases"],
  autoClaim?: boolean,
): (id?: string) => string | undefined {
  if (autoClaim === false) return () => undefined;
  return (id) => (id ? leases.claimTarget(id).takenOverFrom : undefined);
}

function reloadUpsertedPageState(options: {
  readonly hub: PairServerHandle;
  readonly active: Collection;
  readonly rawArtifact: Artifact | null;
  readonly artifactId: string;
  readonly pageId: string;
  readonly href: string;
  readonly pluginRes?: PluginCollectionPageResult;
  readonly takenOverFrom?: string;
}) {
  const { hub, active, rawArtifact, pluginRes } = options;
  return {
    artifact: rawArtifact
      ? (hub.store.getArtifact(rawArtifact.id) ?? rawArtifact)
      : null,
    artifactId: options.artifactId,
    collection: hub.store.getCollection(active.id) ?? active,
    pageId: options.pageId,
    href: options.href,
    round: pluginRes?.round,
    extra: pluginRes?.extra,
    takenOverFrom: options.takenOverFrom,
  };
}

export async function upsertCollectionPage(
  options: UpsertCollectionPageOptions,
) {
  const { hub, leases } = options.ctx;
  const { collection, pageId } = options;
  if (options.title.length > MAX_COLLECTION_PAGE_TITLE_CHARS) {
    throw new Error(
      `Collection page title must be at most ${MAX_COLLECTION_PAGE_TITLE_CHARS} characters. Keep sidebar/outline titles short and subject-first; put the full headline inside <Page title="...">.`,
    );
  }
  const claim = createPageClaimer(leases, options.autoClaim);
  const firstTakenOver = claim(collection.id);
  const active = hub.store.getCollection(collection.id) ?? collection;
  const status = options.status ?? "published";
  const pluginRes = await invokePluginUpsertPage(hub, active, options);
  const rawArtifact = resolveOrWritePageArtifact(options, active, pluginRes);
  const takenOverFrom = firstTakenOver ?? claim(rawArtifact?.id);
  const artifactId =
    rawArtifact?.id ?? pluginRes?.artifactId ?? options.artifactId;
  const href = syncCollectionPageEntryAfterWrite({
    hub,
    collection: active,
    pageId,
    title: options.title,
    artifactId,
    status,
    round: options.round,
    pluginRes,
  });
  maybeCompleteSinglePageRun({
    hub,
    collectionId: active.id,
    pageId,
    status,
  });
  claim(active.id);
  return reloadUpsertedPageState({
    hub,
    active,
    rawArtifact,
    artifactId,
    pageId,
    href,
    pluginRes,
    takenOverFrom,
  });
}

const slugifyPageTitle = (title: string): string =>
  title
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 64) || `page-${randomUUID().slice(0, 8)}`;

function writeCollectionPageBackingArtifact(options: {
  readonly ctx: ToolCtx;
  readonly active: Collection;
  readonly pageId: string;
  readonly targetArtifactId: string;
  readonly input: z.output<typeof CreateArtifactToolInputSchema>;
  readonly lease: AgentLease | null;
}): Artifact {
  const { ctx, active, pageId, targetArtifactId, input, lease } = options;
  const { hub, leases } = ctx;
  const written = upsertBackingArtifactRecord({
    hub,
    collectionId: active.id,
    targetId: targetArtifactId,
    title: input.title,
    kind: input.kind,
    content: input.content,
    data: input.data,
    summary: input.summary,
    round: input.round,
    providerId: active.providerId,
    namespace: input.namespace ?? active.namespace,
    lease,
  });
  leases.trackOwned(written.id, lease);
  if (active.providerId === "collection") {
    hub.indexDb.upsertDocument(hub.store.buildArtifactSearchDocument(written));
  }
  hub.sse.broadcast("artifact:updated", {
    artifact: written,
    revision: written.revisions.at(-1),
    liveness: deriveTargetLiveness(hub.store, written),
    collectionId: active.id,
    pageId,
  });
  return written;
}

function formatCollectionPageArtifactResult(options: {
  readonly ctx: ToolCtx;
  readonly synced: Awaited<ReturnType<typeof upsertCollectionPage>>;
  readonly warnings?: readonly string[];
}): CreateArtifactResult {
  const { ctx, synced, warnings } = options;
  const source = synced.artifact ?? synced.collection;
  const urls = buildTargetUrls(ctx.options, synced.href);
  return {
    ...synced.extra,
    ...(synced.round === undefined ? {} : { round: synced.round }),
    id: synced.artifact ? synced.artifact.id : synced.artifactId,
    revision: synced.artifact ? synced.artifact.currentRevision : 0,
    url: urls.url,
    ...(urls.phoneUrl ? { phoneUrl: urls.phoneUrl } : {}),
    href: urls.href,
    namespace: resolveNamespace(source.namespace, source.providerId),
    liveness: deriveTargetLiveness(ctx.hub.store, source),
    collectionId: synced.collection.id,
    pageId: synced.pageId,
    ...(warnings && warnings.length > 0 ? { warnings } : {}),
    ...formatWakeResultFields(ctx.leases, synced.takenOverFrom),
  };
}

export async function createCollectionPageArtifact(options: {
  readonly ctx: ToolCtx;
  readonly input: z.output<typeof CreateArtifactToolInputSchema>;
  readonly warnings?: readonly string[];
}): Promise<CreateArtifactResult> {
  const { ctx, input, warnings } = options;
  const collection = ctx.hub.store.getCollection(input.collectionId ?? "");
  if (!collection) {
    throw new Error(`Collection "${input.collectionId ?? ""}" not found.`);
  }
  const pageId = input.pageId ?? input.id ?? slugifyPageTitle(input.title);
  const existingPage = collection.pages.find((p) => p.id === pageId);
  const targetArtifactId =
    existingPage?.artifactId ?? input.id ?? `${collection.id}--${pageId}`;
  const lease = ctx.leases.resolveForCreate(input.lease);
  const synced = await upsertCollectionPage({
    ctx,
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
    writeArtifact: (active) =>
      writeCollectionPageBackingArtifact({
        ctx,
        active,
        pageId,
        targetArtifactId,
        input,
        lease,
      }),
  });
  return formatCollectionPageArtifactResult({ ctx, synced, warnings });
}
