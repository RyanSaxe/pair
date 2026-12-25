import { spawn } from "node:child_process";
import { closeSync, mkdirSync, openSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import {
  formatHostForUrl,
  resolveEffectiveBuildHash,
} from "@ryansaxe/pair-server";
import {
  DEFAULT_SHUTDOWN_TIMEOUT_MS,
  POLL_INTERVAL_MS,
  acquireHubLock,
  parseUrlPort,
  probePairHealth,
  requestHubShutdown,
  resolveRealPath,
  waitForHubDown,
} from "./daemon-health.ts";
import type { HubHealthInfo } from "./daemon-health.ts";
import {
  preflightDaemonEntrypoint,
  readLogOffset,
  readLogSinceOffset,
} from "./daemon-preflight.ts";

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

export async function ensureDaemonHub(
  options: EnsureDaemonHubOptions,
): Promise<EnsureDaemonHubResult> {
  const initialHealth = await probePairHealth(options.baseUrl);
  if (initialHealth?.fingerprint === options.expectedFingerprint) {
    return buildEnsureResult(options.baseUrl, false, initialHealth.pid);
  }

  const releaseLock = await acquireHubLock(options.stateDir);
  try {
    const rechecked = await probePairHealth(options.baseUrl);
    if (rechecked?.fingerprint === options.expectedFingerprint) {
      return buildEnsureResult(options.baseUrl, false, rechecked.pid);
    }

    const entrypoint = requireEntrypoint(options.entrypoint);
    const daemonArgs = options.daemonArgs ?? ["hub"];
    const daemonEnv = buildDaemonEnv(options);
    const hadStaleHub = rechecked !== null;
    if (rechecked) {
      if (daemonArgs.length === 1 && daemonArgs[0] === "hub") {
        await preflightDaemonEntrypoint({ entrypoint, env: daemonEnv });
      }
      await stopStaleHubForRestart(options, rechecked);
    }

    const monitor = spawnDetachedHub({
      entrypoint,
      daemonArgs,
      stateDir: options.stateDir,
      env: daemonEnv,
    });

    return await waitForDaemonReady({
      baseUrl: options.baseUrl,
      expectedFingerprint: options.expectedFingerprint,
      hadStaleHub,
      startTimeoutMs: options.startTimeoutMs ?? DEFAULT_START_TIMEOUT_MS,
      monitor,
    });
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
