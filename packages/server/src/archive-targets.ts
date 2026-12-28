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

interface ArchiveTargetHub {
  readonly store: PairStore;
  readonly indexDb: PairIndexDb;
  readonly sse: SseBroker;
  readonly plugins: PluginHost;
  readonly upstreamTimeoutMs?: number;
}

export function hasTargetActiveReviewerState(
  store: PairStore,
  targetId: string,
): boolean {
  return (
    store
      .listThreads(targetId)
      .some((t) => t.state === "unread" || t.state === "replying") ||
    readOverlaySidecar(store, targetId).notes.some((note) => !note.submittedIn)
  );
}

export function deriveTargetLiveness(
  store: PairStore,
  target: Pick<Artifact | Collection, "id" | "archived" | "scratch" | "lease">,
  options?: { readonly upstreamReachable?: boolean; readonly nowMs?: number },
): LivenessState {
  return deriveLiveness({
    archived: target.archived,
    scratch: target.scratch,
    hasActiveReviewerState:
      Boolean(target.scratch) && !target.archived
        ? hasTargetActiveReviewerState(store, target.id)
        : false,
    lease: target.lease,
    upstreamReachable: options?.upstreamReachable,
    nowMs: options?.nowMs,
  });
}

export function buildArchivePatch(
  target: Pick<Artifact | Collection, "scratch" | "lease">,
  archived: boolean,
): { readonly archived: boolean; readonly scratch?: false } {
  const clearsScratch =
    !archived &&
    Boolean(target.scratch) &&
    deriveLiveness({ scratch: true, lease: target.lease }) === "archived";
  return clearsScratch ? { archived, scratch: false } : { archived };
}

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
  for (const a of store.listArtifacts()) register(a.id, a.parentTargetId);
  for (const c of store.listCollections()) register(c.id, c.parentTargetId);
  const out: string[] = [];
  const visited = new Set<string>([parentId]);
  const queue = [parentId];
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
    if (
      artifact.archived === archived ||
      (!backingIds.has(artifact.id) && !artifact.id.startsWith(prefix))
    ) {
      continue;
    }
    const updated = hub.store.updateArtifact(artifact.id, { archived });
    if (updated) {
      hub.indexDb.upsertDocument(
        hub.store.buildArtifactSearchDocument(updated),
      );
    }
  }
}

async function setSingleTargetArchived(
  hub: ArchiveTargetHub,
  targetId: string,
  archived: boolean,
): Promise<boolean> {
  const artifact = hub.store.getArtifact(targetId);
  if (artifact) {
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
  const collection = hub.store.getCollection(targetId);
  if (!collection) return false;
  const patch = buildArchivePatch(collection, archived);
  await hub.plugins.getPlugin(collection.providerId)?.onUpdateCollection?.({
    collectionId: collection.id,
    archived: patch.archived,
    ...(patch.scratch === undefined ? {} : { scratch: patch.scratch }),
  });
  hub.store.updateCollection(collection.id, patch);
  const refreshed = hub.store.getCollection(collection.id);
  if (!refreshed) return false;
  syncCollectionBackingArtifactsArchived(hub, refreshed, patch.archived);
  hub.indexDb.upsertDocument(
    hub.store.buildCollectionSearchDocument(refreshed),
  );
  hub.sse.broadcast("collection:updated", {
    collectionId: refreshed.id,
    collection: refreshed,
    liveness: deriveTargetLiveness(hub.store, refreshed),
  });
  return true;
}

export async function archiveTargetWithCascade(
  hub: ArchiveTargetHub,
  targetId: string,
  archived: boolean,
): Promise<{
  readonly found: boolean;
  readonly updatedIds: readonly string[];
  readonly cascadedIds: readonly string[];
}> {
  if (!(await setSingleTargetArchived(hub, targetId, archived))) {
    return { found: false, updatedIds: [], cascadedIds: [] };
  }
  const updatedIds = [targetId];
  const cascadedIds: string[] = [];
  for (const childId of findAttachedChildIds(hub.store, targetId)) {
    if (await setSingleTargetArchived(hub, childId, archived)) {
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
