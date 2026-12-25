import {
  SearchDocumentSchema,
  deriveLiveness,
  resolveNamespace,
} from "@ryansaxe/pair-protocol";
import type {
  Artifact,
  Collection,
  LivenessState,
  SearchDocument,
  SearchTier,
  Thread,
} from "@ryansaxe/pair-protocol";
import type { RevisionReadResult } from "./storage-schemas.ts";
import {
  extractIndexableText,
  extractJsonIndexableText,
} from "./text-extract.ts";
import { buildThreadSearchDocument, shouldIndexThread } from "./thread-meta.ts";
import type { ThreadLookupStore } from "./thread-meta.ts";

export function livenessToSearchTier(liveness: LivenessState): SearchTier {
  if (liveness === "live") return "live";
  if (liveness === "archived") return "archived";
  return "recent";
}

export function formatCollectionSearchSubtitle(collection: Collection): string {
  const custom = collection.metadata?.searchSubtitle;
  if (typeof custom === "string" && custom.trim().length > 0) {
    return custom.trim();
  }
  const n = collection.pages.length;
  return `${n} ${n === 1 ? "page" : "pages"}`;
}

export function buildCollectionSearchDoc(
  collection: Collection,
  nowMs?: number,
): SearchDocument {
  const liveness = deriveLiveness({
    archived: collection.archived,
    lease: collection.lease,
    nowMs,
  });
  const namespace = resolveNamespace(
    collection.namespace,
    collection.providerId,
  );
  const pageTitles = collection.pages
    .map((p) => p.title.trim())
    .filter((title) => title.length > 0)
    .join(" · ");
  return SearchDocumentSchema.parse({
    id: `collection:${collection.id}`,
    providerId: collection.providerId,
    namespace,
    targetId: collection.id,
    title: collection.title,
    subtitle: formatCollectionSearchSubtitle(collection),
    body: pageTitles || collection.title,
    href: collection.baseHref ?? `/s/${collection.id}`,
    tier: livenessToSearchTier(liveness),
    tags: [namespace, liveness],
    updatedAt: collection.updatedAt,
  });
}

export function collectPluginPageArtifactIds(
  collections: readonly Collection[],
): Set<string> {
  const ids = new Set<string>();
  for (const col of collections) {
    if (col.providerId === "collection") continue;
    for (const page of col.pages) ids.add(page.artifactId);
  }
  return ids;
}

export function buildPlainCollectionPageMap(
  collections: readonly Collection[],
): ReadonlyMap<string, { readonly id: string; readonly pageId: string }> {
  const map = new Map<
    string,
    { readonly id: string; readonly pageId: string }
  >();
  for (const col of collections) {
    if (col.providerId !== "collection") continue;
    for (const page of col.pages) {
      map.set(page.artifactId, { id: col.id, pageId: page.id });
    }
  }
  return map;
}

export function applyPlainCollectionPageLink(
  doc: SearchDocument,
  pageMap: ReadonlyMap<
    string,
    { readonly id: string; readonly pageId: string }
  >,
): SearchDocument {
  const owner = pageMap.get(doc.targetId);
  if (!owner) return doc;
  return {
    ...doc,
    targetId: owner.id,
    href: `/s/${encodeURIComponent(owner.id)}/p/${encodeURIComponent(owner.pageId)}`,
  };
}

export function buildArtifactSearchDoc(options: {
  readonly artifact: Artifact;
  readonly rev: RevisionReadResult | null;
  readonly nowMs?: number;
  readonly plainPageMap: ReadonlyMap<
    string,
    { readonly id: string; readonly pageId: string }
  >;
}): SearchDocument {
  const { artifact, rev, nowMs, plainPageMap } = options;
  let rawText = "";
  if (rev) {
    const contentText =
      rev.revision.kind === "url"
        ? rev.content.trim()
        : extractIndexableText(rev.content, rev.revision.kind);
    const dataText = extractJsonIndexableText(rev.data);
    rawText = [contentText, dataText].filter(Boolean).join(" ").trim();
  }
  const liveness = deriveLiveness({
    archived: artifact.archived,
    lease: artifact.lease,
    nowMs,
  });
  const namespace = resolveNamespace(artifact.namespace, artifact.providerId);
  const subtitle =
    rev?.revision.summary ?? `${artifact.kind} rev ${artifact.currentRevision}`;
  const doc = SearchDocumentSchema.parse({
    id: `artifact:${artifact.id}`,
    providerId: artifact.providerId,
    namespace,
    targetId: artifact.id,
    title: artifact.title,
    subtitle,
    body: rawText || artifact.title,
    href: `/a/${artifact.id}`,
    tier: livenessToSearchTier(liveness),
    tags: [artifact.kind, namespace, liveness],
    updatedAt: artifact.updatedAt,
  });
  return applyPlainCollectionPageLink(doc, plainPageMap);
}

export function collectStoreSearchDocuments(options: {
  readonly artifacts: readonly Artifact[];
  readonly collections: readonly Collection[];
  readonly threads: readonly Thread[];
  readonly store: ThreadLookupStore;
  readonly readLatestRevision: (
    artifact: Artifact,
  ) => RevisionReadResult | null;
  readonly nowMs?: number;
}): SearchDocument[] {
  const { artifacts, collections, threads, store, readLatestRevision, nowMs } =
    options;
  const docs: SearchDocument[] = [];
  const pluginPageIds = collectPluginPageArtifactIds(collections);
  const plainPageMap = buildPlainCollectionPageMap(collections);
  for (const artifact of artifacts) {
    if (pluginPageIds.has(artifact.id)) continue;
    docs.push(
      buildArtifactSearchDoc({
        artifact,
        rev: readLatestRevision(artifact),
        nowMs,
        plainPageMap,
      }),
    );
  }
  for (const collection of collections) {
    docs.push(buildCollectionSearchDoc(collection, nowMs));
  }
  for (const thread of threads) {
    if (shouldIndexThread(thread)) {
      docs.push(buildThreadSearchDocument(store, thread));
    }
  }
  return docs;
}
