import {
  ArchiveBatchRequestSchema,
  deriveLiveness,
} from "@ryansaxe/pair-protocol";
import type {
  Artifact,
  Collection,
  LivenessState,
} from "@ryansaxe/pair-protocol";
import { readJsonBody, sendJson } from "./http-utils.ts";
import type { PairIndexDb } from "./index-db.ts";
import type { PluginHost } from "./plugins.ts";
import { computeArtifactLiveness } from "./routes-system.ts";
import type { ServerRouteContext } from "./routes-system.ts";
import type { SseBroker } from "./sse.ts";
import type { PairStore } from "./storage.ts";
import { readOverlaySidecar } from "./target-state.ts";

const MAX_ARCHIVE_BATCH_BYTES = 64 * 1024;

export interface ArchiveTargetHub {
  readonly store: PairStore;
  readonly indexDb: PairIndexDb;
  readonly sse: SseBroker;
  readonly plugins: PluginHost;
  readonly upstreamTimeoutMs?: number;
}

/** True when unread threads/replies or unsent drafts keep a target active. */
export function hasTargetActiveReviewerState(
  store: PairStore,
  targetId: string,
): boolean {
  const threads = store.listThreads(targetId);
  if (threads.some((t) => t.state === "unread" || t.state === "replying")) {
    return true;
  }
  const sidecar = readOverlaySidecar(store, targetId);
  return sidecar.notes.some((note) => !note.submittedIn);
}

/** Derives target liveness with computed scratch auto-archive awareness. */
export function deriveTargetLiveness(
  store: PairStore,
  target: Pick<Artifact | Collection, "id" | "archived" | "scratch" | "lease">,
  options?: { readonly upstreamReachable?: boolean; readonly nowMs?: number },
): LivenessState {
  const active =
    Boolean(target.scratch) && !target.archived
      ? hasTargetActiveReviewerState(store, target.id)
      : false;
  return deriveLiveness({
    archived: target.archived,
    scratch: target.scratch,
    hasActiveReviewerState: active,
    lease: target.lease,
    upstreamReachable: options?.upstreamReachable,
    nowMs: options?.nowMs,
  });
}

/** Restoring an unheld scratch target clears scratch so it stays visible. */
export function buildArchivePatch(
  target: Pick<Artifact | Collection, "scratch" | "lease">,
  archived: boolean,
): { readonly archived: boolean; readonly scratch?: false } {
  const { scratch, lease } = target;
  const clearsScratch =
    !archived &&
    Boolean(scratch) &&
    deriveLiveness({ scratch: true, lease }) === "archived";
  return clearsScratch ? { archived, scratch: false } : { archived };
}

/** Finds all attached descendant target IDs (cycle-safe) for a parent target. */
export function findAttachedChildIds(
  store: PairStore,
  parentId: string,
): string[] {
  const childrenByParent = new Map<string, string[]>();
  const register = (id: string, parent: string | undefined): void => {
    if (!parent) return;
    const list = childrenByParent.get(parent) ?? [];
    list.push(id);
    childrenByParent.set(parent, list);
  };
  for (const artifact of store.listArtifacts()) {
    register(artifact.id, artifact.parentTargetId);
  }
  for (const collection of store.listCollections()) {
    register(collection.id, collection.parentTargetId);
  }
  const out: string[] = [];
  const visited = new Set<string>([parentId]);
  const queue: string[] = [parentId];
  while (queue.length > 0) {
    const current = queue.shift();
    if (!current) continue;
    for (const childId of childrenByParent.get(current) ?? []) {
      if (visited.has(childId)) continue;
      visited.add(childId);
      out.push(childId);
      queue.push(childId);
    }
  }
  return out;
}

async function setSingleArtifactArchived(
  hub: ArchiveTargetHub,
  artifact: Artifact,
  archived: boolean,
): Promise<boolean> {
  const updated = hub.store.updateArtifact(
    artifact.id,
    buildArchivePatch(artifact, archived),
  );
  if (!updated) return false;
  hub.indexDb.upsertDocument(hub.store.buildArtifactSearchDocument(updated));
  const liveness = await computeArtifactLiveness(
    updated,
    hub.upstreamTimeoutMs,
    {
      hasActiveReviewerState: updated.scratch
        ? hasTargetActiveReviewerState(hub.store, updated.id)
        : false,
    },
  );
  hub.sse.broadcast("artifact:updated", { artifact: updated, liveness });
  return true;
}

/** Syncs archived state onto every backing page artifact owned by a collection. */
export function syncCollectionBackingArtifactsArchived(
  hub: Pick<ArchiveTargetHub, "store" | "indexDb">,
  collection: Collection,
  archived: boolean,
): void {
  const backingIds = new Set<string>();
  const prefix = `${collection.id}--`;
  for (const page of collection.pages) {
    backingIds.add(page.artifactId);
    backingIds.add(`${prefix}${page.id}`);
  }
  for (const artifact of hub.store.listArtifacts()) {
    const isBacking =
      backingIds.has(artifact.id) || artifact.id.startsWith(prefix);
    if (!isBacking || artifact.archived === archived) continue;
    const updated = hub.store.updateArtifact(artifact.id, { archived });
    if (updated) {
      hub.indexDb.upsertDocument(
        hub.store.buildArtifactSearchDocument(updated),
      );
    }
  }
}

async function setSingleCollectionArchived(
  hub: ArchiveTargetHub,
  collection: Collection,
  archived: boolean,
): Promise<boolean> {
  const plugin = hub.plugins.getPlugin(collection.providerId);
  const patch = buildArchivePatch(collection, archived);
  if (plugin?.onUpdateCollection) {
    await plugin.onUpdateCollection({
      collectionId: collection.id,
      archived: patch.archived,
      ...(patch.scratch === undefined ? {} : { scratch: patch.scratch }),
    });
  }
  hub.store.updateCollection(collection.id, patch);
  const refreshed = hub.store.getCollection(collection.id);
  if (!refreshed) return false;
  syncCollectionBackingArtifactsArchived(hub, refreshed, patch.archived);
  hub.indexDb.upsertDocument(
    hub.store.buildCollectionSearchDocument(refreshed),
  );
  const liveness = deriveTargetLiveness(hub.store, refreshed);
  hub.sse.broadcast("collection:updated", {
    collectionId: refreshed.id,
    collection: refreshed,
    liveness,
  });
  return true;
}

export async function setSingleTargetArchived(
  hub: ArchiveTargetHub,
  targetId: string,
  archived: boolean,
): Promise<boolean> {
  const artifact = hub.store.getArtifact(targetId);
  if (artifact) {
    return setSingleArtifactArchived(hub, artifact, archived);
  }
  const collection = hub.store.getCollection(targetId);
  if (collection) {
    return setSingleCollectionArchived(hub, collection, archived);
  }
  return false;
}

export interface ArchiveCascadeResult {
  readonly found: boolean;
  readonly updatedIds: readonly string[];
  readonly cascadedIds: readonly string[];
}

export async function archiveTargetWithCascade(
  hub: ArchiveTargetHub,
  targetId: string,
  archived: boolean,
): Promise<ArchiveCascadeResult> {
  const applied = await setSingleTargetArchived(hub, targetId, archived);
  if (!applied) {
    return { found: false, updatedIds: [], cascadedIds: [] };
  }
  const updatedIds: string[] = [targetId];
  const cascadedIds: string[] = [];
  for (const childId of findAttachedChildIds(hub.store, targetId)) {
    const childOk = await setSingleTargetArchived(hub, childId, archived);
    if (childOk) {
      updatedIds.push(childId);
      cascadedIds.push(childId);
    }
  }
  return { found: true, updatedIds, cascadedIds };
}

export async function handleArchiveBatch(
  ctx: ServerRouteContext,
): Promise<void> {
  const body = ArchiveBatchRequestSchema.parse(
    await readJsonBody(ctx.req, MAX_ARCHIVE_BATCH_BYTES),
  );
  const updatedSet = new Set<string>();
  const cascadedSet = new Set<string>();
  const skippedIds: string[] = [];

  for (const targetId of body.targetIds) {
    if (updatedSet.has(targetId)) continue;
    if (
      body.archived &&
      body.skipActive &&
      hasTargetActiveReviewerState(ctx.store, targetId)
    ) {
      skippedIds.push(targetId);
      continue;
    }
    const res = await archiveTargetWithCascade(ctx, targetId, body.archived);
    if (!res.found) {
      skippedIds.push(targetId);
      continue;
    }
    for (const id of res.updatedIds) updatedSet.add(id);
    for (const id of res.cascadedIds) cascadedSet.add(id);
  }

  sendJson(ctx.res, 200, {
    ok: true,
    archived: body.archived,
    updatedIds: [...updatedSet],
    skippedIds,
    cascadedIds: [...cascadedSet],
  });
}
