import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { closeSync, mkdirSync, openSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import type { PairPlugin } from "@ryansaxe/pair-protocol";
import {
  createPairServer,
  formatHostForUrl,
  resolveConfigDir,
  resolveEffectiveBuildHash,
  resolveHubHost,
  resolveHubPort,
  resolveStateDir,
  writeJsonAtomic,
} from "@ryansaxe/pair-server";
import type {
  PairPluginFactory,
  PairServerHandle,
} from "@ryansaxe/pair-server";
import {
  DEFAULT_SHUTDOWN_TIMEOUT_MS,
  POLL_INTERVAL_MS,
  acquireHubLock,
  instantiatePlugins,
  parseUrlPort,
  preflightDaemonEntrypoint,
  probePairHealth,
  readLogOffset,
  readLogSinceOffset,
  removeOwnHubStateFile,
  requestHubShutdown,
  resolveEnvWithHubUrl,
  resolveRealPath,
  stopDaemonHub,
  waitForHubDown,
} from "./daemon-health.ts";
import type { HubHealthInfo, HubStateFile } from "./daemon-health.ts";
import { createDaemonMcpRpcHandler } from "./daemon-rpc.ts";

export {
  HealthResponseSchema,
  HubStateFileSchema,
  computeDaemonFingerprintContext,
  formatHostForUrl,
  getDaemonStatus,
  instantiatePlugins,
  preflightDaemonEntrypoint,
  probePairHealth,
  readHubStateFile,
  requestHubShutdown,
  resolveEnvWithHubUrl,
  resolveRealPath,
  stopDaemonHub,
} from "./daemon-health.ts";
export type {
  DaemonFingerprintContext,
  DaemonStatus,
  DaemonStatusOptions,
  HubHealthInfo,
  HubStateFile,
  StopDaemonHubOptions,
  StopDaemonHubResult,
} from "./daemon-health.ts";

export interface RunHubDaemonOptions {
  readonly env?: NodeJS.ProcessEnv;
  readonly port?: number;
  readonly host?: string;
  readonly publicHost?: string;
  readonly stateDir?: string;
  readonly configDir?: string;
  readonly buildHash?: string;
  readonly plugins?: readonly PairPlugin[];
  readonly defaultPlugins?: readonly PairPlugin[];
  readonly defaultPluginFactories?: readonly PairPluginFactory[];
  readonly loadSettingsPlugins?: boolean;
  readonly entrypoint?: string;
  readonly idleSeconds?: number;
  readonly registerSignals?: boolean;
  readonly onReady?: (state: HubStateFile) => void;
  readonly onLog?: (line: string) => void;
}

function noop(): void {
  // Placeholder replaced synchronously before use.
}

function noopAsync(): Promise<void> {
  return Promise.resolve();
}

function parseIdleSeconds(raw: string | undefined): number {
  const trimmed = raw?.trim();
  if (!trimmed) return 0;
  const parsed = Number(trimmed);
  if (Number.isInteger(parsed) && parsed > 0) {
    return parsed;
  }
  return 0;
}

function resolveDaemonEntrypoint(explicit: string | undefined): string {
  const raw = explicit ?? process.argv[1];
  return raw ? resolveRealPath(raw) : "";
}

function startIdleMonitor(
  hub: PairServerHandle,
  idleSeconds: number,
  onIdle: () => void,
): NodeJS.Timeout | null {
  if (idleSeconds <= 0) return null;
  const idleMs = idleSeconds * 1000;
  let lastActivityMs = Date.now();
  hub.server.on("request", () => {
    lastActivityMs = Date.now();
  });
  const checkMs = Math.min(1000, Math.max(50, Math.floor(idleMs / 4)));
  const timer = setInterval(() => {
    if (hub.sse.clientCount() > 0) {
      lastActivityMs = Date.now();
      return;
    }
    if (Date.now() - lastActivityMs >= idleMs) {
      onIdle();
    }
  }, checkMs);
  timer.unref();
  return timer;
}

async function resolveDaemonSetup(options: RunHubDaemonOptions) {
  const env = resolveEnvWithHubUrl(options.env ?? process.env);
  const resolvedHost = resolveHubHost(env);
  const stateDir = options.stateDir ?? resolveStateDir(env);
  const configDir = options.configDir ?? resolveConfigDir(env);
  const defaultPlugins = await instantiatePlugins({
    defaultPlugins: options.defaultPlugins,
    defaultPluginFactories: options.defaultPluginFactories,
    stateDir,
    configDir,
    env,
  });
  return {
    env,
    stateDir,
    configDir,
    bindHost: options.host ?? resolvedHost.bindHost,
    publicHost: options.publicHost ?? resolvedHost.publicHost,
    port: options.port ?? resolveHubPort(env),
    idleSeconds:
      options.idleSeconds ?? parseIdleSeconds(env.PAIR_HUB_IDLE_SECONDS),
    entrypoint: resolveDaemonEntrypoint(options.entrypoint),
    defaultPlugins,
  };
}

export async function checkHubDaemon(
  options: RunHubDaemonOptions = {},
): Promise<void> {
  const cfg = await resolveDaemonSetup(options);
  const hub = createPairServer({
    port: 0,
    host: "127.0.0.1",
    stateDir: cfg.stateDir,
    configDir: options.configDir,
    env: cfg.env,
    buildHash: options.buildHash,
    plugins: options.plugins,
    defaultPlugins: cfg.defaultPlugins,
    loadSettingsPlugins: options.loadSettingsPlugins,
  });
  try {
    await hub.prepare();
  } finally {
    await hub.close();
  }
}

export async function runHubDaemon(
  options: RunHubDaemonOptions = {},
): Promise<void> {
  const cfg = await resolveDaemonSetup(options);

  let resolveDone: () => void = noop;
  const donePromise = new Promise<void>((resolve) => {
    resolveDone = resolve;
  });

  let shuttingDown = false;
  let idleTimer: NodeJS.Timeout | null = null;
  let finalizeShutdown: () => Promise<void> = noopAsync;
  const onSignal = (): void => {
    void finalizeShutdown();
  };

  const rpcToken = randomBytes(24).toString("hex");
  const hub = createPairServer({
    port: cfg.port,
    host: cfg.bindHost,
    publicHost: cfg.publicHost,
    stateDir: cfg.stateDir,
    configDir: options.configDir,
    env: cfg.env,
    buildHash: options.buildHash,
    plugins: options.plugins,
    defaultPlugins: cfg.defaultPlugins,
    loadSettingsPlugins: options.loadSettingsPlugins,
    onShutdown: onSignal,
  });
  const rpcController = createDaemonMcpRpcHandler({ hub });
  hub.setRpcHandler(rpcController.rpcHandler, rpcToken);

  finalizeShutdown = async (): Promise<void> => {
    if (shuttingDown) return;
    shuttingDown = true;
    rpcController.stop();
    if (idleTimer) {
      clearInterval(idleTimer);
      idleTimer = null;
    }
    if (options.registerSignals !== false) {
      process.removeListener("SIGINT", onSignal);
      process.removeListener("SIGTERM", onSignal);
    }
    try {
      await hub.close();
    } finally {
      removeOwnHubStateFile(cfg.stateDir);
      resolveDone();
    }
  };

  const bound = await hub.listen();
  const stateFile: HubStateFile = {
    pid: process.pid,
    port: bound.port,
    host: cfg.bindHost,
    url: bound.url,
    fingerprint: hub.fingerprint,
    buildHash: hub.buildHash,
    startedAt: new Date().toISOString(),
    entrypoint: cfg.entrypoint,
    rpcToken,
  };
  writeJsonAtomic(path.join(cfg.stateDir, "hub.json"), stateFile, 0o600);

  if (options.registerSignals !== false) {
    process.once("SIGINT", onSignal);
    process.once("SIGTERM", onSignal);
  }
  idleTimer = startIdleMonitor(hub, cfg.idleSeconds, onSignal);

  options.onLog?.(
    `[pair-hub] listening url=${bound.url} pid=${process.pid} fingerprint=${hub.fingerprint}`,
  );
  options.onReady?.(stateFile);
  await donePromise;
}

const DEFAULT_START_TIMEOUT_MS = 15_000;
const DEFAULT_FRESH_CHECK_INTERVAL_MS = 2_000;

export interface EnsureDaemonHubOptions {
  readonly baseUrl: string;
  readonly expectedFingerprint: string;
  readonly stateDir: string;
  readonly configDir?: string;
  readonly env?: NodeJS.ProcessEnv;
  readonly entrypoint?: string;
  readonly daemonArgs?: readonly string[];
  readonly shutdownTimeoutMs?: number;
  readonly startTimeoutMs?: number;
}

export interface EnsureDaemonHubResult {
  readonly baseUrl: string;
  readonly attached: true;
  readonly restarted: boolean;
  readonly pid?: number;
}

export interface EnsureFreshDaemonOptions {
  readonly baseUrl: string;
  readonly stateDir: string;
  readonly configDir?: string;
  readonly env?: NodeJS.ProcessEnv;
  readonly entrypoint: string;
  readonly daemonArgs?: readonly string[];
  readonly initialBuildHash: string;
  readonly buildHash?: string;
  readonly computeExpectedFingerprint: (buildHash: string) => string;
  readonly minIntervalMs?: number;
}

function buildDaemonEnv(options: EnsureDaemonHubOptions): NodeJS.ProcessEnv {
  const parsed = new URL(options.baseUrl);
  const urlPort = parseUrlPort(parsed);
  const urlHost = parsed.hostname.replace(/^\[(.*)\]$/, "$1");
  const baseEnv: NodeJS.ProcessEnv = { ...(options.env ?? process.env) };
  const existingHost = baseEnv.PAIR_HUB_HOST?.trim();
  const keepExistingHost =
    existingHost &&
    formatHostForUrl(existingHost) === formatHostForUrl(urlHost);

  baseEnv.PAIR_HUB_PORT = String(urlPort);
  baseEnv.PAIR_HUB_HOST = keepExistingHost ? existingHost : urlHost;
  baseEnv.PAIR_STATE_DIR = options.stateDir;
  if (options.configDir !== undefined) {
    baseEnv.PAIR_CONFIG_DIR = options.configDir;
  }
  return baseEnv;
}

interface SpawnedDaemonMonitor {
  readonly logPath: string;
  readonly logOffset: number;
  readonly getSpawnError: () => Error | null;
  readonly getEarlyExitCode: () => number | null;
  readonly detach: () => void;
}

function spawnDetachedHub(options: {
  readonly entrypoint: string;
  readonly daemonArgs: readonly string[];
  readonly stateDir: string;
  readonly env: NodeJS.ProcessEnv;
}): SpawnedDaemonMonitor {
  mkdirSync(options.stateDir, { recursive: true });
  const logPath = path.join(options.stateDir, "hub.log");
  const logOffset = readLogOffset(logPath);
  const logFd = openSync(logPath, "a");
  let spawnError: Error | null = null;
  let earlyExitCode: number | null = null;

  let child: ReturnType<typeof spawn>;
  try {
    child = spawn(
      process.execPath,
      [options.entrypoint, ...options.daemonArgs],
      {
        detached: true,
        stdio: ["ignore", logFd, logFd],
        cwd: os.homedir(),
        env: options.env,
      },
    );
  } finally {
    closeSync(logFd);
  }
  child.once("error", (error) => {
    spawnError = error;
  });
  child.once("exit", (code) => {
    earlyExitCode = code ?? 1;
  });
  child.unref();

  return {
    logPath,
    logOffset,
    getSpawnError: () => spawnError,
    getEarlyExitCode: () => earlyExitCode,
    detach: () => {
      child.removeAllListeners();
    },
  };
}

function buildEnsureResult(
  baseUrl: string,
  restarted: boolean,
  pid: number | undefined,
): EnsureDaemonHubResult {
  if (pid === undefined) {
    return { baseUrl, attached: true, restarted };
  }
  return { baseUrl, attached: true, restarted, pid };
}

async function waitForDaemonReady(options: {
  readonly baseUrl: string;
  readonly expectedFingerprint: string;
  readonly hadStaleHub: boolean;
  readonly startTimeoutMs: number;
  readonly monitor: SpawnedDaemonMonitor;
}): Promise<EnsureDaemonHubResult> {
  const { baseUrl, expectedFingerprint, hadStaleHub, monitor } = options;
  const deadline = Date.now() + options.startTimeoutMs;
  let lastFingerprint: string | undefined;

  while (Date.now() < deadline) {
    const spawnErr = monitor.getSpawnError();
    if (spawnErr) {
      throw new Error(`Failed to spawn pair hub daemon: ${spawnErr.message}`, {
        cause: spawnErr,
      });
    }
    const health = await probePairHealth(baseUrl, 500);
    if (health) {
      lastFingerprint = health.fingerprint;
      if (health.fingerprint === expectedFingerprint) {
        monitor.detach();
        return buildEnsureResult(baseUrl, hadStaleHub, health.pid);
      }
    }
    const exitCode = monitor.getEarlyExitCode();
    if (exitCode !== null) {
      const logExcerpt = readLogSinceOffset(monitor.logPath, monitor.logOffset);
      const detail = logExcerpt ? ` Log: ${logExcerpt}` : "";
      throw new Error(
        `Pair hub daemon exited early with code ${exitCode} before becoming healthy at ${baseUrl}.${detail} (See ${monitor.logPath})`,
      );
    }
    await delay(POLL_INTERVAL_MS);
  }

  monitor.detach();
  const logExcerpt = readLogSinceOffset(monitor.logPath, monitor.logOffset);
  const seen = lastFingerprint
    ? ` (last fingerprint: "${lastFingerprint}")`
    : "";
  const detail = logExcerpt ? ` Log: ${logExcerpt}` : "";
  throw new Error(
    `Timed out waiting for pair hub daemon at ${baseUrl} with fingerprint "${expectedFingerprint}"${seen}.${detail} (See ${monitor.logPath})`,
  );
}

async function stopStaleHubForRestart(
  options: EnsureDaemonHubOptions,
  staleHealth: HubHealthInfo,
): Promise<void> {
  await requestHubShutdown(options.baseUrl);
  const wentDown = await waitForHubDown(
    options.baseUrl,
    options.shutdownTimeoutMs ?? DEFAULT_SHUTDOWN_TIMEOUT_MS,
    staleHealth.pid,
  );
  if (!wentDown) {
    throw new Error(
      `Running pair hub at ${options.baseUrl} has stale fingerprint "${staleHealth.fingerprint ?? "unknown"}" (expected "${options.expectedFingerprint}") and did not shut down in time.`,
    );
  }
}

function requireEntrypoint(entrypoint: string | undefined): string {
  const raw = entrypoint ?? process.argv[1];
  if (!raw?.trim()) {
    throw new Error(
      "Cannot spawn pair hub daemon: unable to resolve CLI entrypoint path.",
    );
  }
  return resolveRealPath(raw);
}

async function ensureDaemonHubLocked(
  options: EnsureDaemonHubOptions,
): Promise<EnsureDaemonHubResult> {
  const rechecked = await probePairHealth(options.baseUrl);
  if (rechecked?.fingerprint === options.expectedFingerprint) {
    return buildEnsureResult(options.baseUrl, false, rechecked.pid);
  }

  const entrypoint = requireEntrypoint(options.entrypoint);
  const daemonArgs = options.daemonArgs ?? ["hub"];
  const daemonEnv = buildDaemonEnv(options);
  const hadStaleHub = rechecked !== null;
  if (rechecked) {
    if (daemonArgs.at(-1) === "hub") {
      await preflightDaemonEntrypoint({
        entrypoint,
        daemonArgs,
        env: daemonEnv,
      });
    }
    await stopStaleHubForRestart(options, rechecked);
  }

  const monitor = spawnDetachedHub({
    entrypoint,
    daemonArgs,
    stateDir: options.stateDir,
    env: daemonEnv,
  });

  return waitForDaemonReady({
    baseUrl: options.baseUrl,
    expectedFingerprint: options.expectedFingerprint,
    hadStaleHub,
    startTimeoutMs: options.startTimeoutMs ?? DEFAULT_START_TIMEOUT_MS,
    monitor,
  });
}

export async function ensureDaemonHub(
  options: EnsureDaemonHubOptions,
): Promise<EnsureDaemonHubResult> {
  const initialHealth = await probePairHealth(options.baseUrl);
  if (initialHealth?.fingerprint === options.expectedFingerprint) {
    return buildEnsureResult(options.baseUrl, false, initialHealth.pid);
  }

  const releaseLock = await acquireHubLock(options.stateDir);
  try {
    return await ensureDaemonHubLocked(options);
  } finally {
    releaseLock();
  }
}

export async function restartDaemonHub(
  options: EnsureDaemonHubOptions,
): Promise<EnsureDaemonHubResult> {
  const releaseLock = await acquireHubLock(options.stateDir);
  try {
    await stopDaemonHub({
      baseUrl: options.baseUrl,
      stateDir: options.stateDir,
      timeoutMs: options.shutdownTimeoutMs,
    });
    return await ensureDaemonHubLocked(options);
  } finally {
    releaseLock();
  }
}

export function createEnsureFreshDaemon(
  options: EnsureFreshDaemonOptions,
): (force?: boolean) => Promise<void> {
  const minIntervalMs =
    options.minIntervalMs ?? DEFAULT_FRESH_CHECK_INTERVAL_MS;
  let lastCheckAt = 0;
  let lastKnownBuildHash = options.initialBuildHash;
  let inFlight: Promise<void> | null = null;

  const ensureWithFingerprint = (expectedFingerprint: string) =>
    ensureDaemonHub({
      baseUrl: options.baseUrl,
      expectedFingerprint,
      stateDir: options.stateDir,
      configDir: options.configDir,
      env: options.env,
      entrypoint: options.entrypoint,
      daemonArgs: options.daemonArgs,
    });

  const checkAndRefresh = async (): Promise<void> => {
    lastCheckAt = Date.now();
    const diskBuildHash = resolveEffectiveBuildHash({
      buildHash: options.buildHash,
      env: options.env,
      entrypointPath: options.entrypoint,
    });
    if (lastKnownBuildHash.length > 0 && diskBuildHash.length === 0) {
      // dist/ is likely mid-rebuild; defer restart until the new build finishes.
      return;
    }
    const expectedFingerprint =
      options.computeExpectedFingerprint(diskBuildHash);
    if (diskBuildHash !== lastKnownBuildHash) {
      await ensureWithFingerprint(expectedFingerprint);
      lastKnownBuildHash = diskBuildHash;
      return;
    }
    const health = await probePairHealth(options.baseUrl, 500);
    if (!health || health.fingerprint !== expectedFingerprint) {
      await ensureWithFingerprint(expectedFingerprint);
    }
  };

  return (force = false): Promise<void> => {
    if (inFlight) return inFlight;
    if (!force && Date.now() - lastCheckAt < minIntervalMs) {
      return Promise.resolve();
    }
    const next = checkAndRefresh().finally(() => {
      inFlight = null;
    });
    inFlight = next;
    return next;
  };
}
