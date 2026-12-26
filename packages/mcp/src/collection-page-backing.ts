import type {
  AgentLease,
  Artifact,
  Collection,
  CollectionPage,
  PluginCollectionPageInput,
} from "@ryansaxe/pair-protocol";
import type { PairServerHandle } from "@ryansaxe/pair-server";
import {
  canCoalesceGenericPageRevision,
  validateArtifactContent,
} from "./tool-helpers.ts";

export function buildGenericPageHref(
  collection: Pick<Collection, "id" | "baseHref">,
  pageId: string,
): string {
  const base = collection.baseHref
    ? collection.baseHref.replace(/\/+$/, "")
    : `/s/${encodeURIComponent(collection.id)}`;
  return `${base}/p/${encodeURIComponent(pageId)}`;
}

export function resolveCollectionPageUrl(
  page: Pick<PluginCollectionPageInput, "id" | "url" | "content">,
): string {
  const raw = (page.url ?? page.content ?? "").trim();
  if (raw.length === 0) {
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

function validateSingleCollectionPage(
  hub: PairServerHandle,
  page: PluginCollectionPageInput,
): Promise<string[]> {
  const status = page.status ?? "published";
  if (page.kind === "url") {
    const rawUrl = (page.url ?? page.content ?? "").trim();
    if (status === "published" || rawUrl.length > 0) {
      resolveCollectionPageUrl(page);
    }
    return Promise.resolve([]);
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

export function upsertBackingArtifactRecord(options: {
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
  const {
    hub,
    collectionId,
    targetId,
    title,
    kind,
    content,
    upstreamUrl,
    data,
    summary,
    round,
  } = options;
  const revPayload = {
    title,
    kind,
    content,
    ...(upstreamUrl ? { upstreamUrl } : {}),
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
    if (status !== "published" && rawUrl.length === 0) return null;
    const resolved = resolveCollectionPageUrl(page);
    return { kind: "url", content: resolved, upstreamUrl: resolved };
  }
  const content = page.content ?? "";
  if (status !== "published" && content.trim().length === 0) return null;
  return { kind: page.kind === "tsx" ? "tsx" : "html", content };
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
  const status = page.status ?? "published";
  const candidateId = prev?.artifactId ?? `${collectionId}--${page.id}`;
  const baseEntry: CollectionPage = {
    id: page.id,
    title: page.title,
    artifactId: candidateId,
    href: buildGenericPageHref({ id: collectionId }, page.id),
    status,
    ...(page.progressNote ? { progressNote: page.progressNote } : {}),
  };
  const payload = resolvePageBackingPayload(page, status);
  if (!payload) return baseEntry;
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
