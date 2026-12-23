import {
  deriveLiveness,
  type Artifact,
  type Collection,
  type Thread,
} from "@ryansaxe/pair-protocol";
import type {
  ArtifactIndexDraftSummary,
  ArtifactIndexEntry,
  ArtifactIndexPageSummary,
  ArtifactIndexThreadSummary,
} from "@ryansaxe/pair-protocol/overlay-types";
import {
  readOverlaySidecar,
  resolveAckMessageId,
  type OverlaySidecar,
} from "./overlay-store.ts";
import type { PairStore } from "./storage.ts";
import { enrichThread, type EnrichedThread } from "./thread-meta.ts";

const MAX_RECENT_THREADS = 3;
const MAX_EXCERPT_LEN = 120;

function formatProviderKindLabel(
  providerId: string,
  resolveKindLabel?: (providerId: string) => string | undefined,
): string {
  const custom = resolveKindLabel?.(providerId)?.trim();
  if (custom) return custom;
  const trimmed = providerId.trim();
  if (!trimmed || trimmed.toLowerCase() === "collection") return "Collection";
  return trimmed.charAt(0).toUpperCase() + trimmed.slice(1);
}

function formatArtifactKindLabel(kind: "html" | "tsx" | "url"): string {
  if (kind === "tsx") return "TSX";
  if (kind === "url") return "URL";
  return "HTML";
}

function collapseExcerpt(raw: string | undefined): string | undefined {
  if (!raw) return undefined;
  const cleaned = raw.replace(/\s+/g, " ").trim();
  if (!cleaned) return undefined;
  return cleaned.length > MAX_EXCERPT_LEN
    ? `${cleaned.slice(0, MAX_EXCERPT_LEN - 1).trimEnd()}…`
    : cleaned;
}

function resolveThreadTitle(thread: Thread): string {
  const titled = thread.title?.trim();
  if (titled) return titled;
  const quote = collapseExcerpt(thread.anchor.quote);
  if (quote) return quote;
  return collapseExcerpt(thread.messages[0]?.text) ?? "Thread";
}

function summarizeThread(thread: Thread): ArtifactIndexThreadSummary {
  const latest = thread.messages.at(-1);
  const title = resolveThreadTitle(thread);
  const excerpt = collapseExcerpt(latest?.text);
  const summary: ArtifactIndexThreadSummary = {
    id: thread.id,
    title,
    state: thread.state,
    updatedAt: thread.updatedAt,
  };
  if (latest?.author) summary.author = latest.author;
  if (excerpt && excerpt !== title) summary.excerpt = excerpt;
  return summary;
}

function summarizeRecentThreads(
  threads: readonly Thread[],
): ArtifactIndexThreadSummary[] {
  return [...threads]
    .toSorted((a, b) => b.updatedAt.localeCompare(a.updatedAt))
    .slice(0, MAX_RECENT_THREADS)
    .map(summarizeThread);
}

function extractLiveRunActivity(
  sidecar: OverlaySidecar,
  liveness: "live" | "offline" | "archived",
): { readonly activeRunCount: number; readonly statusText?: string } {
  if (liveness !== "live") return { activeRunCount: 0 };
  const running = Object.values(sidecar.runs ?? {}).filter(
    (run) => run.state === "running",
  );
  const statusRunning = sidecar.status?.state === "running";
  const count = Math.max(running.length, statusRunning ? 1 : 0);
  if (count === 0) return { activeRunCount: 0 };
  const statusText =
    collapseExcerpt(sidecar.status?.text) ??
    collapseExcerpt(running.at(-1)?.label);
  return statusText
    ? { activeRunCount: count, statusText }
    : { activeRunCount: count };
}

function summarizeDrafts(
  notes: OverlaySidecar["notes"],
): ArtifactIndexDraftSummary[] {
  return notes
    .filter((note) => !note.submittedIn)
    .toSorted((a, b) => b.updatedAt.localeCompare(a.updatedAt))
    .slice(0, MAX_RECENT_THREADS)
    .map((note) => ({
      id: note.id,
      text: collapseExcerpt(note.text) ?? "Attachment draft",
      updatedAt: note.updatedAt,
    }));
}

function countTargetActivity(
  store: PairStore,
  targetId: string,
  liveness: "live" | "offline" | "archived",
): {
  readonly unreadCount: number;
  readonly openThreadCount: number;
  readonly draftCount: number;
  readonly activeRunCount: number;
  readonly statusText?: string;
  readonly recentThreads: ArtifactIndexThreadSummary[];
  readonly drafts: ArtifactIndexDraftSummary[];
} {
  const sidecar = readOverlaySidecar(store, targetId);
  const threads = store.listThreads(targetId);
  const activity = extractLiveRunActivity(sidecar, liveness);
  const unsent = sidecar.notes.filter((n) => !n.submittedIn);
  return {
    unreadCount: threads.filter((t) => t.state === "unread").length,
    openThreadCount: threads.filter((t) => t.state !== "resolved").length,
    draftCount: unsent.length,
    activeRunCount: activity.activeRunCount,
    statusText: activity.statusText,
    recentThreads: summarizeRecentThreads(threads),
    drafts: summarizeDrafts(unsent),
  };
}

function attachActivityExtras(
  entry: ArtifactIndexEntry,
  meta: ReturnType<typeof countTargetActivity>,
): ArtifactIndexEntry {
  if (meta.activeRunCount > 0) entry.activeRunCount = meta.activeRunCount;
  if (meta.statusText) entry.statusText = meta.statusText;
  if (meta.recentThreads.length > 0) entry.recentThreads = meta.recentThreads;
  if (meta.drafts.length > 0) entry.drafts = meta.drafts;
  return entry;
}

function buildCollectionIndexEntry(
  store: PairStore,
  collection: Collection,
  resolveKindLabel?: (providerId: string) => string | undefined,
): ArtifactIndexEntry {
  const liveness = deriveLiveness({
    archived: collection.archived,
    lease: collection.lease,
  });
  const meta = countTargetActivity(store, collection.id, liveness);
  const pages: ArtifactIndexPageSummary[] = collection.pages.map((page) => {
    const backing = store.getArtifact(page.artifactId);
    const summary: ArtifactIndexPageSummary = {
      id: page.id,
      title: page.title,
      href: page.href,
    };
    if (backing) {
      summary.latestRevision = backing.currentRevision;
      if (backing.updatedAt) summary.updatedAt = backing.updatedAt;
    }
    return summary;
  });
  const entry: ArtifactIndexEntry = {
    artifactId: collection.id,
    title: collection.title,
    format: "html",
    url: collection.baseHref ?? `/s/${encodeURIComponent(collection.id)}`,
    updatedAt: collection.updatedAt,
    revision: collection.round,
    round: collection.round,
    pageCount: collection.pages.length,
    unreadCount: meta.unreadCount,
    draftCount: meta.draftCount,
    openThreadCount: meta.openThreadCount,
    archived: collection.archived,
    liveness,
    kindLabel: formatProviderKindLabel(collection.providerId, resolveKindLabel),
    targetKind: "collection",
  };
  if (pages.length > 0) entry.pages = pages;
  return attachActivityExtras(entry, meta);
}

function buildArtifactIndexEntry(
  store: PairStore,
  artifact: Artifact,
): ArtifactIndexEntry {
  const liveness = deriveLiveness({
    archived: artifact.archived,
    lease: artifact.lease,
  });
  const meta = countTargetActivity(store, artifact.id, liveness);
  const latestSummary = collapseExcerpt(artifact.revisions.at(-1)?.summary);
  const entry: ArtifactIndexEntry = {
    artifactId: artifact.id,
    title: artifact.title,
    format: artifact.kind === "url" ? "proxy" : artifact.kind,
    url: `/a/${encodeURIComponent(artifact.id)}`,
    updatedAt: artifact.updatedAt,
    revision: artifact.currentRevision,
    unreadCount: meta.unreadCount,
    draftCount: meta.draftCount,
    openThreadCount: meta.openThreadCount,
    archived: artifact.archived,
    liveness,
    kindLabel: formatArtifactKindLabel(artifact.kind),
    targetKind: "artifact",
  };
  if (artifact.upstreamUrl) entry.proxyTarget = artifact.upstreamUrl;
  if (latestSummary) entry.revisionSummary = latestSummary;
  return attachActivityExtras(entry, meta);
}

export function buildArtifactIndexEntries(
  store: PairStore,
  options?: {
    readonly resolveKindLabel?: (providerId: string) => string | undefined;
  },
): ArtifactIndexEntry[] {
  const collections = store.listCollections();
  const backingPageIds = new Set<string>();
  const collectionPrefixes: string[] = [];
  const entries: ArtifactIndexEntry[] = [];

  for (const collection of collections) {
    collectionPrefixes.push(`${collection.id}--`);
    for (const page of collection.pages) {
      backingPageIds.add(page.artifactId);
      backingPageIds.add(`${collection.id}--${page.id}`);
    }
    entries.push(
      buildCollectionIndexEntry(store, collection, options?.resolveKindLabel),
    );
  }

  for (const artifact of store.listArtifacts()) {
    const isBacking =
      backingPageIds.has(artifact.id) ||
      collectionPrefixes.some((prefix) => artifact.id.startsWith(prefix));
    if (!isBacking) {
      entries.push(buildArtifactIndexEntry(store, artifact));
    }
  }

  return entries.toSorted((a, b) => b.updatedAt.localeCompare(a.updatedAt));
}

export type OverlayEnrichedThread = EnrichedThread & {
  readonly activeStatusText?: string;
  readonly acknowledgedMessageId?: string;
};

function resolveRunningStepText(
  threadId: string,
  sidecar: OverlaySidecar,
): string | undefined {
  const run = sidecar.runs?.[`thread:${threadId}`];
  if (!run || run.state !== "running") return undefined;
  for (let i = run.steps.length - 1; i >= 0; i -= 1) {
    const text = run.steps[i]?.text.trim();
    if (text) return text;
  }
  return run.label.trim() || "Working";
}

function isThreadRunDone(threadId: string, sidecar: OverlaySidecar): boolean {
  if (sidecar.runs?.[`thread:${threadId}`]?.state === "done") return true;
  return (
    sidecar.status?.targetId === threadId && sidecar.status.state === "done"
  );
}

function resolveDirectSidecarStatusText(
  thread: Thread,
  sidecar: OverlaySidecar,
): string | undefined {
  const status = sidecar.status;
  if (!status || (status.state !== undefined && status.state !== "running")) {
    return undefined;
  }
  const lastAuthor = thread.messages.at(-1)?.author;
  if (lastAuthor === "agent") return undefined;
  const matchesTarget =
    status.targetId === thread.id ||
    (status.targetId === thread.targetId && lastAuthor === "reviewer");
  return matchesTarget ? status.text.trim() || undefined : undefined;
}

function resolveDeliveredFallbackText(
  thread: Thread,
  sidecar: OverlaySidecar,
): string | undefined {
  const last = thread.messages.at(-1);
  if (last?.author !== "reviewer") return undefined;
  const deliveryState =
    sidecar.threadExtras[thread.id]?.messageDeliveries?.[last.id]?.state;
  return deliveryState === "delivered" || deliveryState === "waking"
    ? "Sent to agent"
    : undefined;
}

function resolveOverlayThreadActiveStatus(
  thread: Thread,
  sidecar: OverlaySidecar,
): string | undefined {
  const runText = resolveRunningStepText(thread.id, sidecar);
  if (runText) return runText;
  if (isThreadRunDone(thread.id, sidecar)) return undefined;
  return (
    resolveDirectSidecarStatusText(thread, sidecar) ??
    resolveDeliveredFallbackText(thread, sidecar)
  );
}

function readCachedSidecar(
  store: PairStore,
  targetId: string,
  cache?: Map<string, OverlaySidecar>,
): OverlaySidecar {
  const hit = cache?.get(targetId);
  if (hit) return hit;
  const loaded = readOverlaySidecar(store, targetId);
  cache?.set(targetId, loaded);
  return loaded;
}

export function enrichOverlayThread(
  store: PairStore,
  thread: Thread,
  sidecarCache?: Map<string, OverlaySidecar>,
): OverlayEnrichedThread {
  const base = enrichThread(store, thread);
  const sidecar = readCachedSidecar(store, thread.targetId, sidecarCache);
  const activeStatusText = resolveOverlayThreadActiveStatus(thread, sidecar);
  const extra = sidecar.threadExtras[thread.id];
  const acknowledgedMessageId = resolveAckMessageId(thread, extra);
  const deliveries = extra?.messageDeliveries;
  const messages = base.messages.map((msg) => {
    const delivery = deliveries?.[msg.id];
    return delivery ? { ...msg, delivery } : msg;
  });
  return {
    ...base,
    messages,
    ...(activeStatusText ? { activeStatusText } : {}),
    ...(acknowledgedMessageId ? { acknowledgedMessageId } : {}),
  };
}

export function listEnrichedOverlayThreads(
  store: PairStore,
): OverlayEnrichedThread[] {
  const cache = new Map<string, OverlaySidecar>();
  return store
    .listAllThreads()
    .map((thread) => enrichOverlayThread(store, thread, cache));
}
