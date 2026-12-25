import { randomUUID } from "node:crypto";
import { deriveLiveness } from "@ryansaxe/pair-protocol";
import type { AgentLease, Artifact, Collection } from "@ryansaxe/pair-protocol";
import type { PairServerHandle } from "@ryansaxe/pair-server";
import { isProcessAlive, isSameProcessSince } from "@ryansaxe/pair-wake";
import type { AgentIdentity } from "@ryansaxe/pair-wake";

export const DEFAULT_LEASE_TTL_MS = 30 * 60_000;
export const LEASE_HEARTBEAT_INTERVAL_MS = 5 * 60_000;

export interface ClaimTargetOptions {
  readonly onlyIfDeadOrUnowned?: boolean;
}

export interface ClaimTargetResult {
  readonly lease: AgentLease | null;
  readonly takenOverFrom?: string;
}

export interface ClaimSingleContext {
  readonly hub: PairServerHandle;
  readonly holderId: string;
  readonly selfPid: number;
  readonly nextLease: AgentLease;
  readonly onlyIfDeadOrUnowned: boolean;
  readonly ownedTargetIds: Set<string>;
}

export function canonicalHolderId(detected: AgentIdentity | null): string {
  if (!detected) return `mcp-${randomUUID().slice(0, 12)}`;
  const prefix = `${detected.cli}:`;
  return detected.id.startsWith(prefix)
    ? detected.id
    : `${prefix}${detected.id}`;
}

export function hasWakeableTransport(identity: AgentIdentity | null): boolean {
  if (!identity) return false;
  if (identity.cli === "copilot") {
    return Boolean(identity.socket || (identity.port && identity.sdk));
  }
  return true;
}

export function isLeaseOwnedByLiveOtherProcess(
  lease: AgentLease | null | undefined,
  selfPid: number,
): boolean {
  if (!lease || lease.pid === undefined || lease.pid === selfPid) return false;
  const expiresAtMs = Date.parse(lease.expiresAt);
  if (!Number.isFinite(expiresAtMs) || expiresAtMs <= Date.now()) return false;
  return isProcessAlive(lease.pid);
}

export function canRefreshTargetLease(
  lease: AgentLease | null | undefined,
  holderId: string,
  selfPid: number,
): boolean {
  return (
    lease?.holderId === holderId &&
    !isLeaseOwnedByLiveOtherProcess(lease, selfPid)
  );
}

export function canReleaseTargetLease(
  lease: AgentLease | null | undefined,
  holderId: string,
  selfPid: number,
): boolean {
  if (!lease || lease.holderId !== holderId) return false;
  if (lease.pid === undefined || lease.pid === selfPid) return true;
  return !isProcessAlive(lease.pid);
}

export function applyArtifactLeaseBroadcast(
  hub: PairServerHandle,
  targetId: string,
  lease: AgentLease | null,
): void {
  const updated = hub.store.updateArtifact(targetId, { lease });
  if (!updated) return;
  if (!hub.store.isPluginManagedPageArtifact(updated.id)) {
    hub.indexDb.upsertDocument(hub.store.buildArtifactSearchDocument(updated));
  }
  const liveness = deriveLiveness({
    archived: updated.archived,
    lease: updated.lease,
  });
  hub.sse.broadcast("artifact:updated", { artifact: updated, liveness });
}

export function applyCollectionLeaseBroadcast(
  hub: PairServerHandle,
  targetId: string,
  lease: AgentLease | null,
): void {
  const updated = hub.store.updateCollection(targetId, { lease });
  if (!updated) return;
  hub.indexDb.upsertDocument(hub.store.buildCollectionSearchDocument(updated));
  const liveness = deriveLiveness({
    archived: updated.archived,
    lease: updated.lease,
  });
  hub.sse.broadcast("collection:updated", {
    collectionId: updated.id,
    collection: updated,
    liveness,
  });
}

export function releaseSingleTargetLease(options: {
  readonly hub: PairServerHandle;
  readonly targetId: string;
  readonly holderId: string;
  readonly selfPid: number;
}): void {
  const { hub, targetId, holderId, selfPid } = options;
  const artifact = hub.store.getArtifact(targetId);
  if (canReleaseTargetLease(artifact?.lease, holderId, selfPid)) {
    applyArtifactLeaseBroadcast(hub, targetId, null);
    return;
  }
  const collection = hub.store.getCollection(targetId);
  if (canReleaseTargetLease(collection?.lease, holderId, selfPid)) {
    applyCollectionLeaseBroadcast(hub, targetId, null);
  }
}

function isLeaseLive(lease: AgentLease | null | undefined): boolean {
  if (!lease) return false;
  const expiresAtMs = Date.parse(lease.expiresAt);
  if (!Number.isFinite(expiresAtMs) || expiresAtMs <= Date.now()) {
    return false;
  }
  return lease.pid === undefined || isProcessAlive(lease.pid);
}

function shouldTransferLease(
  ctx: ClaimSingleContext,
  existing: AgentLease | null | undefined,
): boolean {
  if (!existing || !isLeaseLive(existing)) return true;
  if (ctx.onlyIfDeadOrUnowned) return false;
  return existing.holderId !== ctx.holderId || existing.pid !== ctx.selfPid;
}

function claimRecordLease(
  ctx: ClaimSingleContext,
  record: { readonly id: string; readonly lease: AgentLease | null },
  apply: (hub: PairServerHandle, id: string, lease: AgentLease) => void,
): ClaimTargetResult {
  const existing = record.lease;
  if (!shouldTransferLease(ctx, existing)) {
    if (canRefreshTargetLease(existing, ctx.holderId, ctx.selfPid)) {
      ctx.ownedTargetIds.add(record.id);
    }
    return { lease: existing };
  }
  apply(ctx.hub, record.id, ctx.nextLease);
  ctx.ownedTargetIds.add(record.id);
  const prev = existing?.holderId;
  return prev && prev !== ctx.holderId
    ? { lease: ctx.nextLease, takenOverFrom: prev }
    : { lease: ctx.nextLease };
}

function claimCollectionAndPages(
  ctx: ClaimSingleContext,
  collection: Collection,
): ClaimTargetResult {
  const result = claimRecordLease(
    ctx,
    collection,
    applyCollectionLeaseBroadcast,
  );
  for (const page of collection.pages) {
    const pageArt = ctx.hub.store.getArtifact(page.artifactId);
    if (pageArt) claimRecordLease(ctx, pageArt, applyArtifactLeaseBroadcast);
  }
  return result;
}

export function claimTargetRecord(
  ctx: ClaimSingleContext,
  targetId: string,
): ClaimTargetResult {
  const collection = ctx.hub.store.getCollection(targetId);
  if (collection) return claimCollectionAndPages(ctx, collection);
  const artifact = ctx.hub.store.getArtifact(targetId);
  if (!artifact) return { lease: null };
  const result = claimRecordLease(ctx, artifact, applyArtifactLeaseBroadcast);
  let takenOverFrom = result.takenOverFrom;
  for (const parent of ctx.hub.store.listCollections()) {
    if (parent.pages.some((page) => page.artifactId === artifact.id)) {
      takenOverFrom ??= claimCollectionAndPages(ctx, parent).takenOverFrom;
    }
  }
  return takenOverFrom
    ? { lease: result.lease, takenOverFrom }
    : { lease: result.lease };
}

export function upgradeSingleTargetLease(options: {
  readonly hub: PairServerHandle;
  readonly targetId: string;
  readonly previousHolderId: string;
  readonly selfPid: number;
  readonly nextLease: AgentLease;
}): void {
  const { hub, targetId, previousHolderId, selfPid, nextLease } = options;
  const artifact = hub.store.getArtifact(targetId);
  if (canRefreshTargetLease(artifact?.lease, previousHolderId, selfPid)) {
    applyArtifactLeaseBroadcast(hub, targetId, nextLease);
    return;
  }
  const collection = hub.store.getCollection(targetId);
  if (canRefreshTargetLease(collection?.lease, previousHolderId, selfPid)) {
    applyCollectionLeaseBroadcast(hub, targetId, nextLease);
  }
}

/**
 * Renews every lease whose agent process is still running. A restarted hub has
 * no session for an agent until that agent calls a tool, so without this an
 * idle agent goes offline while it waits for the reviewer.
 */
export function renewRunningAgentLeases(hub: PairServerHandle): void {
  const running = new Map<string, boolean>();
  const isRunning = (pid: number, startedAt: string): boolean => {
    const key = `${pid} ${startedAt}`;
    const known = running.get(key);
    if (known !== undefined) return known;
    const result = isSameProcessSince(pid, Date.parse(startedAt));
    running.set(key, result);
    return result;
  };
  const renew = (
    target: Artifact | Collection,
    update: (id: string, patch: { readonly lease: AgentLease }) => unknown,
    broadcast: (
      hub: PairServerHandle,
      id: string,
      lease: AgentLease | null,
    ) => void,
  ): void => {
    const { archived, id, lease } = target;
    if (archived || lease?.pid === undefined) return;
    if (!isRunning(lease.pid, lease.startedAt)) return;
    const expiresAt = new Date(Date.now() + DEFAULT_LEASE_TTL_MS).toISOString();
    const next = { ...lease, expiresAt };
    if (deriveLiveness({ archived, lease }) === "live") {
      update(id, { lease: next });
    } else {
      broadcast(hub, id, next);
    }
  };
  for (const artifact of hub.store.listArtifacts()) {
    renew(
      artifact,
      (id, patch) => hub.store.updateArtifact(id, patch),
      applyArtifactLeaseBroadcast,
    );
  }
  for (const collection of hub.store.listCollections()) {
    renew(
      collection,
      (id, patch) => hub.store.updateCollection(id, patch),
      applyCollectionLeaseBroadcast,
    );
  }
}
