import {
  NamespaceSchema,
  SearchDocumentSchema,
  deriveLiveness,
  isOriginRelativeHref,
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

export interface ThreadLookupStore {
  getArtifact(id: string): Artifact | null;
  getCollection(id: string): Collection | null;
  listAllThreads(): Thread[];
}

export interface ResolvedThreadMeta {
  readonly targetTitle: string;
  readonly namespace: string;
  readonly href: string;
  readonly fallbackHref: string;
  readonly providerId: string;
}

export type EnrichedThread = Thread & {
  readonly targetTitle: string;
  readonly namespace: string;
  readonly href: string;
};

export function toSafeNamespace(
  raw: string | undefined,
  fallback = "ask",
): string {
  const trimmed = raw?.trim();
  if (!trimmed) return fallback;
  if (NamespaceSchema.safeParse(trimmed).success) {
    return trimmed;
  }
  const cleaned = trimmed
    .replace(/[^a-zA-Z0-9._-]+/g, "-")
    .replace(/^[^a-zA-Z0-9]+/, "")
    .slice(0, 64);
  return NamespaceSchema.safeParse(cleaned).success ? cleaned : fallback;
}

function firstNonEmpty(values: readonly (string | undefined)[]): string {
  for (const value of values) {
    const trimmed = value?.trim();
    if (trimmed) return trimmed;
  }
  return "";
}

function firstLineSnippet(text: string | undefined, maxLen = 60): string {
  if (!text) return "";
  const line =
    text
      .split(/\r?\n/)
      .map((part) => part.trim())
      .find((part) => part.length > 0) ?? "";
  if (line.length <= maxLen) return line;
  return `${line.slice(0, maxLen - 3).trimEnd()}...`;
}

function resolveExternalThreadHref(thread: Thread): string {
  const candidate = thread.anchor.href?.trim();
  if (candidate && isOriginRelativeHref(candidate)) {
    return candidate;
  }
  return `/?inbox=1&thread=${encodeURIComponent(thread.id)}`;
}

function isAlreadyTargetRooted(route: string, targetId?: string): boolean {
  if (route.startsWith("/s/") || route.startsWith("/a/")) return true;
  if (!targetId) return false;
  const encoded = encodeURIComponent(targetId);
  return (
    route.includes(`/${encoded}/`) ||
    route.endsWith(`/${encoded}`) ||
    route.includes(`/${targetId}/`) ||
    route.endsWith(`/${targetId}`)
  );
}

export function normalizeAnchorRoute(
  route: string | undefined,
): string | undefined {
  if (!route) return undefined;
  const trimmed = route.trim();
  if (!trimmed) return undefined;
  const noHash = trimmed.split("#", 1)[0] ?? trimmed;
  const qIdx = noHash.indexOf("?");
  const rawPath = qIdx >= 0 ? noHash.slice(0, qIdx) : noHash;
  const rawQuery = qIdx >= 0 ? noHash.slice(qIdx + 1) : "";
  const revMatch = /^\/a\/([^/]+)\/rev\/\d+\/?$/.exec(rawPath);
  const normalizedPath = revMatch ? `/a/${revMatch[1]}` : rawPath;
  if (!rawQuery) return normalizedPath;
  const params = new URLSearchParams(rawQuery);
  params.delete("rev");
  const nextQuery = params.toString();
  return nextQuery ? `${normalizedPath}?${nextQuery}` : normalizedPath;
}

function resolveAnchoredBaseHref(
  baseHref: string,
  route: string | undefined,
  targetId?: string,
): string {
  const trimmed = normalizeAnchorRoute(route);
  if (!trimmed || trimmed === "/") return baseHref;
  if (!isOriginRelativeHref(trimmed)) return baseHref;
  if (
    trimmed === baseHref ||
    trimmed.startsWith(`${baseHref}/`) ||
    isAlreadyTargetRooted(trimmed, targetId)
  ) {
    return trimmed;
  }
  return `${baseHref}${trimmed}`;
}

function resolveExternalMeta(thread: Thread): ResolvedThreadMeta {
  return {
    targetTitle:
      firstNonEmpty([
        thread.anchor.label,
        thread.anchor.source,
        thread.title,
      ]) || "Question",
    namespace: thread.namespace ?? toSafeNamespace(thread.anchor.source, "ask"),
    href: resolveExternalThreadHref(thread),
    fallbackHref: "/?inbox=1",
    providerId: "ask",
  };
}

function resolveCollectionThreadMeta(
  collection: Collection,
  thread: Thread,
): ResolvedThreadMeta {
  const defaultBase =
    collection.baseHref ?? `/s/${encodeURIComponent(collection.id)}`;
  const pageId = thread.anchor.pageId ?? thread.pageId;
  const effectiveRoute =
    thread.anchor.route ??
    (pageId ? `${defaultBase}/p/${encodeURIComponent(pageId)}` : undefined);
  const baseHref = resolveAnchoredBaseHref(
    defaultBase,
    effectiveRoute,
    collection.id,
  );
  return {
    targetTitle: collection.title,
    namespace:
      thread.namespace ??
      resolveNamespace(collection.namespace, collection.providerId),
    href: `${baseHref}#thread=${encodeURIComponent(thread.id)}`,
    fallbackHref: baseHref,
    providerId: collection.providerId,
  };
}

export interface ThreadTargetCache {
  readonly artifacts: Map<string, Artifact | null>;
  readonly collections: Map<string, Collection | null>;
}

export function createThreadTargetCache(): ThreadTargetCache {
  return { artifacts: new Map(), collections: new Map() };
}

function getCachedArtifact(
  store: ThreadLookupStore,
  targetId: string,
  cache?: ThreadTargetCache,
): Artifact | null {
  if (!cache) return store.getArtifact(targetId);
  if (cache.artifacts.has(targetId)) {
    return cache.artifacts.get(targetId) ?? null;
  }
  const artifact = store.getArtifact(targetId);
  cache.artifacts.set(targetId, artifact);
  return artifact;
}

function getCachedCollection(
  store: ThreadLookupStore,
  targetId: string,
  cache?: ThreadTargetCache,
): Collection | null {
  if (!cache) return store.getCollection(targetId);
  if (cache.collections.has(targetId)) {
    return cache.collections.get(targetId) ?? null;
  }
  const collection = store.getCollection(targetId);
  cache.collections.set(targetId, collection);
  return collection;
}

export function resolveThreadMeta(
  store: ThreadLookupStore,
  thread: Thread,
  cache?: ThreadTargetCache,
): ResolvedThreadMeta {
  if (thread.anchor.type === "external") {
    return resolveExternalMeta(thread);
  }
  const artifact = getCachedArtifact(store, thread.targetId, cache);
  if (artifact) {
    const defaultBase = `/a/${encodeURIComponent(artifact.id)}`;
    const baseHref = resolveAnchoredBaseHref(
      defaultBase,
      thread.anchor.route,
      artifact.id,
    );
    return {
      targetTitle: artifact.title,
      namespace:
        thread.namespace ??
        resolveNamespace(artifact.namespace, artifact.providerId),
      href: `${baseHref}#thread=${encodeURIComponent(thread.id)}`,
      fallbackHref: baseHref,
      providerId: artifact.providerId,
    };
  }
  const collection = getCachedCollection(store, thread.targetId, cache);
  if (collection) {
    return resolveCollectionThreadMeta(collection, thread);
  }
  return {
    targetTitle:
      firstNonEmpty([thread.anchor.label, thread.title]) || thread.targetId,
    namespace: thread.namespace ?? toSafeNamespace(thread.anchor.source, "ask"),
    href: `/?inbox=1&thread=${encodeURIComponent(thread.id)}`,
    fallbackHref: "/?inbox=1",
    providerId: "ask",
  };
}

export function enrichThread(
  store: ThreadLookupStore,
  thread: Thread,
  cache?: ThreadTargetCache,
): EnrichedThread {
  const meta = resolveThreadMeta(store, thread, cache);
  return {
    ...thread,
    targetTitle: meta.targetTitle,
    namespace: meta.namespace,
    href: meta.href,
  };
}

export function listEnrichedThreads(
  store: ThreadLookupStore,
): EnrichedThread[] {
  const cache = createThreadTargetCache();
  return store
    .listAllThreads()
    .map((thread) => enrichThread(store, thread, cache));
}

export function shouldIndexThread(thread: Thread): boolean {
  return (
    thread.anchor.type === "external" || thread.messages[0]?.author === "agent"
  );
}

function collectNonEmpty(values: readonly (string | undefined)[]): string[] {
  const out: string[] = [];
  for (const value of values) {
    const trimmed = value?.trim();
    if (trimmed) out.push(trimmed);
  }
  return out;
}

function buildThreadSearchBody(thread: Thread, title: string): string {
  const messageTexts = collectNonEmpty(thread.messages.map((msg) => msg.text));
  const optionTexts = collectNonEmpty(
    (thread.options ?? []).flatMap((opt) => [opt.label, opt.description]),
  );
  const anchorTexts = collectNonEmpty([
    thread.anchor.label,
    thread.anchor.branch,
    thread.anchor.source,
  ]);
  return [...messageTexts, ...optionTexts, ...anchorTexts].join("\n") || title;
}

function buildThreadSearchSubtitle(
  thread: Thread,
  meta: ResolvedThreadMeta,
): string {
  if (thread.anchor.type === "external") {
    const bits = collectNonEmpty([thread.anchor.label, thread.anchor.branch]);
    if (bits.length > 0) return bits.join(" · ");
    return thread.anchor.source?.trim() || "Ask";
  }
  return meta.targetTitle;
}

export function buildThreadSearchDocument(
  store: ThreadLookupStore,
  thread: Thread,
  options?: {
    readonly namespace?: string;
    readonly targetCache?: ThreadTargetCache;
  },
): SearchDocument {
  const meta = resolveThreadMeta(store, thread, options?.targetCache);
  const namespace = options?.namespace
    ? toSafeNamespace(options.namespace, meta.namespace)
    : meta.namespace;
  const title =
    firstNonEmpty([thread.title, firstLineSnippet(thread.messages[0]?.text)]) ||
    meta.targetTitle;
  const subtitle = buildThreadSearchSubtitle(thread, meta);
  const body = buildThreadSearchBody(thread, title);
  const tags = [
    ...new Set(
      collectNonEmpty([
        "thread",
        "ask",
        namespace,
        thread.anchor.type,
        thread.anchor.source,
        thread.anchor.branch,
      ]),
    ),
  ];
  return SearchDocumentSchema.parse({
    id: `thread:${thread.targetId}:${thread.id}`,
    providerId: meta.providerId,
    namespace,
    targetId: thread.targetId,
    title,
    subtitle,
    body,
    href: meta.href,
    tier: thread.state === "resolved" ? "recent" : "live",
    tags,
    updatedAt: thread.updatedAt,
  });
}

function livenessToSearchTier(
  liveness: LivenessState,
  scratch?: boolean,
): SearchTier {
  if (liveness === "live") return scratch ? "recent" : "live";
  if (liveness === "archived") return "archived";
  return "recent";
}

function formatCollectionSearchSubtitle(collection: Collection): string {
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
    scratch: collection.scratch,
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
    tier: livenessToSearchTier(liveness, collection.scratch),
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

function applyPlainCollectionPageLink(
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
    scratch: artifact.scratch,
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
    tier: livenessToSearchTier(liveness, artifact.scratch),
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
  const threadTargetCache = createThreadTargetCache();
  for (const thread of threads) {
    if (shouldIndexThread(thread)) {
      docs.push(
        buildThreadSearchDocument(store, thread, {
          targetCache: threadTargetCache,
        }),
      );
    }
  }
  return docs;
}
