import { randomUUID } from "node:crypto";
import { deriveLiveness } from "@ryansaxe/pair-protocol";
import type { AgentLease, Artifact, Collection } from "@ryansaxe/pair-protocol";
import type { PairServerHandle } from "@ryansaxe/pair-server";
import {
  detectCurrentAgent,
  findAgentByAncestorPids,
  getAncestorPids,
  isProcessAlive,
  isSameProcessSince,
  registerAgent,
} from "@ryansaxe/pair-wake";
import type { AgentIdentity, RegisteredAgent } from "@ryansaxe/pair-wake";
import type { CreateToolHandlersOptions } from "./tool-schemas.ts";

const DEFAULT_LEASE_TTL_MS = 30 * 60_000;
export const LEASE_HEARTBEAT_INTERVAL_MS = 5 * 60_000;

export function isTestProcess(env: NodeJS.ProcessEnv): boolean {
  return (
    env.NODE_ENV === "test" ||
    process.env.NODE_ENV === "test" ||
    process.env.NODE_TEST_CONTEXT !== undefined
  );
}

export interface ClaimTargetOptions {
  readonly onlyIfDeadOrUnowned?: boolean;
}

export interface ClaimTargetResult {
  readonly lease: AgentLease | null;
  readonly takenOverFrom?: string;
}

interface ClaimSingleContext {
  readonly hub: PairServerHandle;
  readonly holderId: string;
  readonly selfPid: number;
  readonly nextLease: AgentLease;
  readonly onlyIfDeadOrUnowned: boolean;
  readonly ownedTargetIds: Set<string>;
}

function canonicalHolderId(detected: AgentIdentity | null): string {
  if (!detected) return `mcp-${randomUUID().slice(0, 12)}`;
  const prefix = `${detected.cli}:`;
  return detected.id.startsWith(prefix)
    ? detected.id
    : `${prefix}${detected.id}`;
}

function hasWakeableTransport(identity: AgentIdentity | null): boolean {
  if (!identity) return false;
  if (identity.cli === "copilot") {
    return Boolean(identity.socket || (identity.port && identity.sdk));
  }
  return true;
}

function isLeaseOwnedByLiveOtherProcess(
  lease: AgentLease | null | undefined,
  selfPid: number,
): boolean {
  if (!lease || lease.pid === undefined || lease.pid === selfPid) return false;
  const expiresAtMs = Date.parse(lease.expiresAt);
  if (!Number.isFinite(expiresAtMs) || expiresAtMs <= Date.now()) return false;
  return isProcessAlive(lease.pid);
}

function canRefreshTargetLease(
  lease: AgentLease | null | undefined,
  holderId: string,
  selfPid: number,
): boolean {
  return (
    lease?.holderId === holderId &&
    !isLeaseOwnedByLiveOtherProcess(lease, selfPid)
  );
}

function canReleaseTargetLease(
  lease: AgentLease | null | undefined,
  holderId: string,
  selfPid: number,
): boolean {
  if (!lease || lease.holderId !== holderId) return false;
  if (lease.pid === undefined || lease.pid === selfPid) return true;
  return !isProcessAlive(lease.pid);
}

function applyArtifactLeaseBroadcast(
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

function applyCollectionLeaseBroadcast(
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

function releaseSingleTargetLease(options: {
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

function claimTargetRecord(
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

function upgradeSingleTargetLease(options: {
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

const DEFAULT_UNCONFIGURED_WAKE_HINT =
  'CLI wake is not configured for this process. Run "pair-mcp setup" or configure a wake provider so the hub can wake this agent on browser feedback and thread replies.';

export interface WakeDiagnostics {
  readonly wakeStatus: "ready" | "unconfigured";
  readonly holderId: string;
  readonly cli: string;
  readonly wakeHint?: string;
}

export interface LeaseSessionManager {
  readonly detectedIdentity: AgentIdentity | null;
  resolveForCreate(explicit: AgentLease | null | undefined): AgentLease | null;
  ensureRegistered(branch?: string): Promise<void>;
  trackOwned(targetId: string, lease: AgentLease | null): void;
  claimTarget(targetId: string, opts?: ClaimTargetOptions): ClaimTargetResult;
  getWakeDiagnostics(): WakeDiagnostics;
  refreshAll(): void;
  releaseAll(): void;
}

export function formatWakeResultFields(
  leases: LeaseSessionManager,
  takenOverFrom?: string,
): {
  readonly wakeStatus: "ready" | "unconfigured";
  readonly wakeHint?: string;
  readonly takenOverFrom?: string;
} {
  const diag = leases.getWakeDiagnostics();
  return {
    wakeStatus: diag.wakeStatus,
    ...(diag.wakeHint ? { wakeHint: diag.wakeHint } : {}),
    ...(takenOverFrom ? { takenOverFrom } : {}),
  };
}

function shouldUseDefaultAgentsFallback(
  options: CreateToolHandlersOptions,
  env: NodeJS.ProcessEnv,
): boolean {
  if (options.allowDefaultAgentsFallback !== undefined) {
    return options.allowDefaultAgentsFallback;
  }
  const disabled =
    env.PAIR_DISABLE_DEFAULT_AGENTS_FALLBACK?.trim().toLowerCase();
  if (disabled === "1" || disabled === "true") {
    return false;
  }
  if (options.env !== undefined && options.env !== process.env) {
    return Boolean(options.env.XDG_STATE_HOME?.trim());
  }
  return !isTestProcess(env);
}

async function mirrorDiscoveredAgent(options: {
  readonly agent: RegisteredAgent;
  readonly stateDir: string;
  readonly env: NodeJS.ProcessEnv;
  readonly branch?: string;
}): Promise<void> {
  const base = {
    identity: options.agent.identity,
    stateDir: options.stateDir,
    env: options.env,
    pid: options.agent.pid,
    directory: options.agent.directory,
    branch: options.branch ?? options.agent.branch ?? null,
  };
  try {
    await registerAgent({ ...base, name: options.agent.name });
  } catch {
    await registerAgent(base);
  }
}

export function createLeaseSessionManager(
  options: CreateToolHandlersOptions,
): LeaseSessionManager {
  const { hub } = options;
  const env = options.env ?? process.env;
  const selfPid = options.callerPid ?? process.pid;
  const callerCwd = options.callerCwd ?? process.cwd();
  const envDetected = detectCurrentAgent(env);
  const hasCompleteEnvIdentity = hasWakeableTransport(envDetected);
  let detected: AgentIdentity | null = envDetected;
  let discoveredAgent: RegisteredAgent | null = null;
  let alreadyInPrimaryDir = false;
  let holderId = canonicalHolderId(detected);
  let cli = detected?.cli ?? "mcp";
  const startedAt = new Date().toISOString();
  const ownedTargetIds = new Set<string>();
  let cachedAncestorPids: readonly number[] | null = null;
  let lookupPromise: Promise<void> | null = null;
  let registerPromise: Promise<void> | null = null;
  let heartbeatTimer: ReturnType<typeof setInterval> | null = null;
  let released = false;

  const buildLease = (): AgentLease => ({
    holderId,
    cli,
    pid: selfPid,
    startedAt,
    expiresAt: new Date(Date.now() + DEFAULT_LEASE_TTL_MS).toISOString(),
  });

  const refreshAll = (): void => {
    if (ownedTargetIds.size === 0) return;
    const nextLease = buildLease();
    for (const targetId of ownedTargetIds) {
      const artifact = hub.store.getArtifact(targetId);
      if (canRefreshTargetLease(artifact?.lease, holderId, selfPid)) {
        hub.store.updateArtifact(targetId, { lease: nextLease });
        continue;
      }
      const collection = hub.store.getCollection(targetId);
      if (canRefreshTargetLease(collection?.lease, holderId, selfPid)) {
        hub.store.updateCollection(targetId, { lease: nextLease });
      }
    }
  };

  const ensureHeartbeat = (): void => {
    if (heartbeatTimer !== null) return;
    heartbeatTimer = setInterval(refreshAll, LEASE_HEARTBEAT_INTERVAL_MS);
    heartbeatTimer.unref();
  };

  const upgradeOwnedTargetLeases = (previousHolderId: string): void => {
    if (previousHolderId === holderId || ownedTargetIds.size === 0) return;
    const nextLease = buildLease();
    for (const targetId of ownedTargetIds) {
      upgradeSingleTargetLease({
        hub,
        targetId,
        previousHolderId,
        selfPid,
        nextLease,
      });
    }
    ensureHeartbeat();
  };

  const reclaimExistingOwned = (): void => {
    if (!detected) return;
    const candidates = [
      ...hub.store.listArtifacts(),
      ...hub.store.listCollections(),
    ];
    for (const target of candidates) {
      if (
        !target.archived &&
        target.lease?.holderId === holderId &&
        !isLeaseOwnedByLiveOtherProcess(target.lease, selfPid)
      ) {
        ownedTargetIds.add(target.id);
      }
    }
    if (ownedTargetIds.size > 0) {
      refreshAll();
      ensureHeartbeat();
    }
  };

  const adoptDiscoveredAgent = (
    found: RegisteredAgent,
    fromPrimary: boolean,
  ): void => {
    if (released || hasCompleteEnvIdentity) return;
    const identityChanged =
      found.id !== holderId || !hasWakeableTransport(detected);
    if (!identityChanged && alreadyInPrimaryDir === fromPrimary) return;
    const previousHolderId = holderId;
    detected = found.identity;
    discoveredAgent = found;
    alreadyInPrimaryDir = fromPrimary;
    holderId = found.id;
    cli = found.cli;
    registerPromise = null;
    upgradeOwnedTargetLeases(previousHolderId);
    reclaimExistingOwned();
  };

  const lookupAncestorIn = (
    pids: readonly number[],
    fallbackDefaultDir: boolean,
  ): Promise<RegisteredAgent | null> =>
    findAgentByAncestorPids(pids, {
      stateDir: hub.store.stateDir,
      env,
      cwd: callerCwd,
      fallbackDefaultDir,
    }).catch(() => null);

  const resolveBestAncestorAgent = async (
    pids: readonly number[],
  ): Promise<{ agent: RegisteredAgent; fromPrimary: boolean } | null> => {
    const fromPrimary = await lookupAncestorIn(pids, false);
    if (released || !shouldUseDefaultAgentsFallback(options, env)) {
      return fromPrimary ? { agent: fromPrimary, fromPrimary: true } : null;
    }
    const best = await lookupAncestorIn(pids, true);
    if (!best) return null;
    const alreadyMirrored =
      fromPrimary?.id === best.id &&
      hasWakeableTransport(fromPrimary.identity) &&
      fromPrimary.registeredAt === best.registeredAt;
    return { agent: best, fromPrimary: alreadyMirrored };
  };

  const discoverAncestorAgent = async (): Promise<void> => {
    if (released || hasCompleteEnvIdentity) return;
    const pids = (cachedAncestorPids ??=
      options.ancestorPids ?? getAncestorPids(process.pid));
    if (pids.length === 0) return;
    const found = await resolveBestAncestorAgent(pids);
    if (found) {
      adoptDiscoveredAgent(found.agent, found.fromPrimary);
    }
  };

  const persistRegistration = (branch?: string): Promise<void> => {
    if (!detected || alreadyInPrimaryDir) return Promise.resolve();
    const activeIdentity = detected;
    const activeDiscovered = discoveredAgent;
    registerPromise ??= (
      activeDiscovered
        ? mirrorDiscoveredAgent({
            agent: activeDiscovered,
            stateDir: hub.store.stateDir,
            env,
            branch,
          })
        : registerAgent({
            identity: activeIdentity,
            stateDir: hub.store.stateDir,
            env,
            branch: branch ?? null,
          }).then(() => undefined)
    ).catch(() => {
      registerPromise = null;
    });
    return registerPromise;
  };

  const runAncestorDiscovery = async (): Promise<void> => {
    if (lookupPromise !== null) {
      await lookupPromise;
    }
    if (released || hasCompleteEnvIdentity) return;
    lookupPromise = discoverAncestorAgent().finally(() => {
      lookupPromise = null;
    });
    await lookupPromise;
  };

  const ensureRegistered = async (branch?: string): Promise<void> => {
    if (released) return;
    if (!hasCompleteEnvIdentity) {
      await runAncestorDiscovery();
    }
    if (released || !detected) return;
    await persistRegistration(branch);
  };

  if (hasCompleteEnvIdentity) {
    reclaimExistingOwned();
    if (ownedTargetIds.size > 0) {
      void persistRegistration();
    }
  } else {
    lookupPromise = discoverAncestorAgent()
      .then(() => {
        if (!released && detected && !alreadyInPrimaryDir) {
          return persistRegistration();
        }
        return undefined;
      })
      .catch(() => undefined)
      .finally(() => {
        lookupPromise = null;
      });
  }

  const claimTarget = (
    targetId: string,
    opts?: ClaimTargetOptions,
  ): ClaimTargetResult => {
    if (released) return { lease: null };
    const result = claimTargetRecord(
      {
        hub,
        holderId,
        selfPid,
        nextLease: buildLease(),
        onlyIfDeadOrUnowned: opts?.onlyIfDeadOrUnowned ?? false,
        ownedTargetIds,
      },
      targetId,
    );
    if (ownedTargetIds.size > 0) ensureHeartbeat();
    return result;
  };

  const getWakeDiagnostics = (): WakeDiagnostics => {
    if (hasWakeableTransport(detected)) {
      return { wakeStatus: "ready", holderId, cli };
    }
    return {
      wakeStatus: "unconfigured",
      holderId,
      cli,
      wakeHint: options.unconfiguredWakeHint ?? DEFAULT_UNCONFIGURED_WAKE_HINT,
    };
  };

  return {
    get detectedIdentity(): AgentIdentity | null {
      return detected;
    },
    resolveForCreate(explicit): AgentLease | null {
      if (explicit !== undefined) return explicit;
      return buildLease();
    },
    ensureRegistered,
    trackOwned(targetId, lease): void {
      if (lease?.holderId === holderId) {
        ownedTargetIds.add(targetId);
        ensureHeartbeat();
      }
    },
    claimTarget,
    getWakeDiagnostics,
    refreshAll,
    releaseAll(): void {
      released = true;
      if (heartbeatTimer !== null) {
        clearInterval(heartbeatTimer);
        heartbeatTimer = null;
      }
      for (const targetId of ownedTargetIds) {
        releaseSingleTargetLease({ hub, targetId, holderId, selfPid });
      }
      ownedTargetIds.clear();
    },
  };
}
