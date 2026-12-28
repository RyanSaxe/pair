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

interface ThreadLookupStore {
  getArtifact(id: string): Artifact | null;
  getCollection(id: string): Collection | null;
  listAllThreads(): Thread[];
}

interface ResolvedThreadMeta {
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

export interface ThreadTargetCache {
  readonly artifacts: Map<string, Artifact | null>;
  readonly collections: Map<string, Collection | null>;
}

export const createThreadTargetCache = (): ThreadTargetCache => ({
  artifacts: new Map(),
  collections: new Map(),
});

export function toSafeNamespace(
  raw: string | undefined,
  fallback = "ask",
): string {
  const trimmed = raw?.trim();
  if (!trimmed) return fallback;
  if (NamespaceSchema.safeParse(trimmed).success) return trimmed;
  const cleaned = trimmed
    .replace(/[^a-zA-Z0-9._-]+/g, "-")
    .replace(/^[^a-zA-Z0-9]+/, "")
    .slice(0, 64);
  return NamespaceSchema.safeParse(cleaned).success ? cleaned : fallback;
}

const collectNonEmpty = (values: readonly (string | undefined)[]): string[] =>
  values.map((v) => v?.trim() ?? "").filter((v) => v.length > 0);

const firstNonEmpty = (values: readonly (string | undefined)[]): string =>
  collectNonEmpty(values)[0] ?? "";

function firstLineSnippet(text: string | undefined, maxLen = 60): string {
  if (!text) return "";
  const line =
    text
      .split(/\r?\n/)
      .map((p) => p.trim())
      .find((p) => p.length > 0) ?? "";
  return line.length <= maxLen
    ? line
    : `${line.slice(0, maxLen - 3).trimEnd()}...`;
}

export function normalizeAnchorRoute(
  route: string | undefined,
): string | undefined {
  const trimmed = route?.trim();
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

function isTargetRooted(route: string, targetId?: string): boolean {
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

function resolveAnchoredBaseHref(
  baseHref: string,
  route: string | undefined,
  targetId?: string,
): string {
  const trimmed = normalizeAnchorRoute(route);
  if (!trimmed || trimmed === "/" || !isOriginRelativeHref(trimmed)) {
    return baseHref;
  }
  if (
    trimmed === baseHref ||
    trimmed.startsWith(`${baseHref}/`) ||
    isTargetRooted(trimmed, targetId)
  ) {
    return trimmed;
  }
  return `${baseHref}${trimmed}`;
}

function lookupCached<T>(
  map: Map<string, T | null> | undefined,
  key: string,
  load: () => T | null,
): T | null {
  if (!map) return load();
  if (map.has(key)) return map.get(key) ?? null;
  const val = load();
  map.set(key, val);
  return val;
}

function resolveExternalMeta(thread: Thread): ResolvedThreadMeta {
  const candidate = thread.anchor.href?.trim();
  return {
    targetTitle:
      firstNonEmpty([
        thread.anchor.label,
        thread.anchor.source,
        thread.title,
      ]) || "Question",
    namespace: thread.namespace ?? toSafeNamespace(thread.anchor.source, "ask"),
    href:
      candidate && isOriginRelativeHref(candidate)
        ? candidate
        : `/?inbox=1&thread=${encodeURIComponent(thread.id)}`,
    fallbackHref: "/?inbox=1",
    providerId: "ask",
  };
}

function resolveCollectionMeta(
  collection: Collection,
  thread: Thread,
): ResolvedThreadMeta {
  const defaultBase =
    collection.baseHref ?? `/s/${encodeURIComponent(collection.id)}`;
  const pageId = thread.anchor.pageId ?? thread.pageId;
  const baseHref = resolveAnchoredBaseHref(
    defaultBase,
    thread.anchor.route ??
      (pageId ? `${defaultBase}/p/${encodeURIComponent(pageId)}` : undefined),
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

export function resolveThreadMeta(
  store: ThreadLookupStore,
  thread: Thread,
  cache?: ThreadTargetCache,
): ResolvedThreadMeta {
  if (thread.anchor.type === "external") return resolveExternalMeta(thread);
  const artifact = lookupCached(cache?.artifacts, thread.targetId, () =>
    store.getArtifact(thread.targetId),
  );
  if (artifact) {
    const baseHref = resolveAnchoredBaseHref(
      `/a/${encodeURIComponent(artifact.id)}`,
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
  const collection = lookupCached(cache?.collections, thread.targetId, () =>
    store.getCollection(thread.targetId),
  );
  if (collection) return resolveCollectionMeta(collection, thread);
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

export function shouldIndexThread(thread: Thread): boolean {
  return (
    thread.anchor.type === "external" || thread.messages[0]?.author === "agent"
  );
}

function buildThreadSubtitle(thread: Thread, meta: ResolvedThreadMeta): string {
  if (thread.anchor.type !== "external") return meta.targetTitle;
  const bits = collectNonEmpty([thread.anchor.label, thread.anchor.branch]);
  return bits.join(" · ") || thread.anchor.source?.trim() || "Ask";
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
  const body =
    [
      ...collectNonEmpty(thread.messages.map((m) => m.text)),
      ...collectNonEmpty(
        (thread.options ?? []).flatMap((o) => [o.label, o.description]),
      ),
      ...collectNonEmpty([
        thread.anchor.label,
        thread.anchor.branch,
        thread.anchor.source,
      ]),
    ].join("\n") || title;
  return SearchDocumentSchema.parse({
    id: `thread:${thread.targetId}:${thread.id}`,
    providerId: meta.providerId,
    namespace,
    targetId: thread.targetId,
    title,
    subtitle: buildThreadSubtitle(thread, meta),
    body,
    href: meta.href,
    tier: thread.state === "resolved" ? "recent" : "live",
    tags: [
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
    ],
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
  const customSub = collection.metadata?.searchSubtitle;
  const n = collection.pages.length;
  const subtitle =
    typeof customSub === "string" && customSub.trim().length > 0
      ? customSub.trim()
      : `${n} ${n === 1 ? "page" : "pages"}`;
  const pageTitles = collectNonEmpty(collection.pages.map((p) => p.title)).join(
    " · ",
  );
  return SearchDocumentSchema.parse({
    id: `collection:${collection.id}`,
    providerId: collection.providerId,
    namespace,
    targetId: collection.id,
    title: collection.title,
    subtitle,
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
    rawText = [contentText, extractJsonIndexableText(rev.data)]
      .filter(Boolean)
      .join(" ")
      .trim();
  }
  const liveness = deriveLiveness({
    archived: artifact.archived,
    scratch: artifact.scratch,
    lease: artifact.lease,
    nowMs,
  });
  const namespace = resolveNamespace(artifact.namespace, artifact.providerId);
  const owner = plainPageMap.get(artifact.id);
  return SearchDocumentSchema.parse({
    id: `artifact:${artifact.id}`,
    providerId: artifact.providerId,
    namespace,
    targetId: owner ? owner.id : artifact.id,
    title: artifact.title,
    subtitle:
      rev?.revision.summary ??
      `${artifact.kind} rev ${artifact.currentRevision}`,
    body: rawText || artifact.title,
    href: owner
      ? `/s/${encodeURIComponent(owner.id)}/p/${encodeURIComponent(owner.pageId)}`
      : `/a/${artifact.id}`,
    tier: livenessToSearchTier(liveness, artifact.scratch),
    tags: [artifact.kind, namespace, liveness],
    updatedAt: artifact.updatedAt,
  });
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
  const pluginPageIds = collectPluginPageArtifactIds(collections);
  const plainPageMap = buildPlainCollectionPageMap(collections);
  const docs: SearchDocument[] = [];
  for (const artifact of artifacts) {
    if (!pluginPageIds.has(artifact.id)) {
      docs.push(
        buildArtifactSearchDoc({
          artifact,
          rev: readLatestRevision(artifact),
          nowMs,
          plainPageMap,
        }),
      );
    }
  }
  for (const col of collections) {
    docs.push(buildCollectionSearchDoc(col, nowMs));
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
