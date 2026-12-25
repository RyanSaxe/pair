import { randomUUID } from "node:crypto";
import type {
  AgentLease,
  Artifact,
  Collection,
  CollectionPage,
  PairPlugin,
  PluginCollectionPageInput,
} from "@ryansaxe/pair-protocol";
import type { PairServerHandle } from "@ryansaxe/pair-server";
import {
  canCoalesceGenericPageRevision,
  validateArtifactContent,
} from "./tool-helpers.ts";

export function slugifyPageId(title: string): string {
  const slug = title
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 64);
  return slug || `page-${randomUUID().slice(0, 8)}`;
}

export function buildGenericPageHref(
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

export function upsertBackingArtifactRecord(options: {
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
