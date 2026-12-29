import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import {
  closeSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readFileSync,
  readSync,
  rmSync,
  statSync,
  writeSync,
} from "node:fs";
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
  getErrorCode,
  isProcessAlive,
  resolveRealPath,
} from "@ryansaxe/pair-wake";
import { z } from "zod";
import {
  DEFAULT_SHUTDOWN_TIMEOUT_MS,
  POLL_INTERVAL_MS,
  createDaemonMcpRpcHandler,
  instantiatePlugins,
  parseUrlPort,
  probePairHealth,
  removeOwnHubStateFile,
  requestHubShutdown,
  resolveEnvWithHubUrl,
  stopDaemonHub,
  waitForHubDown,
} from "./daemon-rpc.ts";
import type { HubStateFile } from "./daemon-rpc.ts";

export {
  computeDaemonFingerprintContext,
  getDaemonStatus,
  instantiatePlugins,
  probePairHealth,
  readHubStateFile,
  requestHubShutdown,
  resolveEnvWithHubUrl,
  stopDaemonHub,
} from "./daemon-rpc.ts";
export type { DaemonStatus } from "./daemon-rpc.ts";

const LOCK_STALE_MS = 35_000;
const LOCK_WAIT_MS = 36_000;
const DEFAULT_START_TIMEOUT_MS = 15_000;
const DEFAULT_FRESH_CHECK_INTERVAL_MS = 2_000;
const MAX_EXCERPT_BYTES = 4096;
const DEFAULT_PREFLIGHT_TIMEOUT_MS = 10_000;

const HubLockSchema = z.object({
  pid: z.number().int().positive(),
  createdAt: z.number().finite(),
});

function readHubLock(lockPath: string) {
  try {
    const parsed = HubLockSchema.safeParse(
      JSON.parse(readFileSync(lockPath, "utf8")),
    );
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

function isStaleLockFile(lockPath: string): boolean {
  const lock = readHubLock(lockPath);
  if (lock) {
    return (
      Date.now() - lock.createdAt > LOCK_STALE_MS || !isProcessAlive(lock.pid)
    );
  }
  try {
    return Date.now() - statSync(lockPath).mtimeMs > LOCK_STALE_MS;
  } catch {
    return false;
  }
}

function releaseLockFile(lockPath: string): void {
  const lock = readHubLock(lockPath);
  if (lock && lock.pid !== process.pid) return;
  rmSync(lockPath, { force: true });
}

async function acquireHubLock(stateDir: string): Promise<() => void> {
  mkdirSync(stateDir, { recursive: true });
  const lockPath = path.join(stateDir, "hub.lock");
  const deadline = Date.now() + LOCK_WAIT_MS;
  while (Date.now() < deadline) {
    try {
      const fd = openSync(lockPath, "wx");
      try {
        const line = `${JSON.stringify({ pid: process.pid, createdAt: Date.now() })}\n`;
        writeSync(fd, line, null, "utf8");
      } finally {
        closeSync(fd);
      }
      return () => releaseLockFile(lockPath);
    } catch (error) {
      if (getErrorCode(error) !== "EEXIST") throw error;
      if (isStaleLockFile(lockPath)) {
        rmSync(lockPath, { force: true });
        continue;
      }
      await delay(POLL_INTERVAL_MS);
    }
  }
  throw new Error(`Timed out waiting for pair hub lock at ${lockPath}.`);
}

function formatStartupErrorExcerpt(raw: string): string {
  const lines = raw
    .replaceAll("\r\n", "\n")
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean);
  if (lines.length === 0) return "";
  const joined = lines.slice(0, 10).join(" | ");
  return joined.length > 900 ? `${joined.slice(0, 899)}…` : joined;
}

const readLogSize = (logPath: string): number => {
  try {
    return statSync(logPath).size;
  } catch {
    return 0;
  }
};

function readLogSinceOffset(logPath: string, offset: number): string {
  const size = readLogSize(logPath);
  if (size <= 0) return "";
  const start =
    offset >= 0 && offset < size
      ? offset
      : Math.max(0, size - MAX_EXCERPT_BYTES);
  const length = Math.min(size - start, MAX_EXCERPT_BYTES);
  const buf = Buffer.alloc(length);
  try {
    const fd = openSync(logPath, "r");
    try {
      readSync(fd, buf, 0, length, start);
    } finally {
      closeSync(fd);
    }
    return formatStartupErrorExcerpt(buf.toString("utf8"));
  } catch {
    return "";
  }
}

export async function preflightDaemonEntrypoint(options: {
  readonly entrypoint: string;
  readonly daemonArgs?: readonly string[];
  readonly env: NodeJS.ProcessEnv;
  readonly timeoutMs?: number;
}): Promise<void> {
  const tempStateDir = mkdtempSync(path.join(os.tmpdir(), "pair-hub-check-"));
  const env: NodeJS.ProcessEnv = {
    ...options.env,
    PAIR_STATE_DIR: tempStateDir,
    PAIR_HUB_PORT: "0",
    PAIR_HUB_HOST: "127.0.0.1",
    PAIR_WAKE: "off",
  };
  try {
    const result = await new Promise<{
      readonly code: number | null;
      readonly output: string;
      readonly timedOut: boolean;
    }>((resolve, reject) => {
      const child = spawn(
        process.execPath,
        [options.entrypoint, ...(options.daemonArgs ?? ["hub"]), "--check"],
        { stdio: ["ignore", "pipe", "pipe"], cwd: os.homedir(), env },
      );
      let output = "";
      let timedOut = false;
      const append = (chunk: Buffer): void => {
        if (output.length < MAX_EXCERPT_BYTES) output += chunk.toString("utf8");
      };
      child.stdout.on("data", append);
      child.stderr.on("data", append);
      const timer = setTimeout(() => {
        timedOut = true;
        child.kill("SIGKILL");
      }, options.timeoutMs ?? DEFAULT_PREFLIGHT_TIMEOUT_MS);
      timer.unref();
      child.once("error", (err) => {
        clearTimeout(timer);
        reject(err);
      });
      child.once("exit", (code) => {
        clearTimeout(timer);
        resolve({ code, output, timedOut });
      });
    });
    if (result.timedOut) {
      throw new Error(
        `New pair hub build timed out during startup check (${options.entrypoint}).`,
      );
    }
    if (result.code !== 0) {
      const excerpt = formatStartupErrorExcerpt(result.output);
      throw new Error(
        `New pair hub build failed startup check (exit ${result.code ?? 1}); existing hub left running.${excerpt ? ` ${excerpt}` : ""}`,
      );
    }
  } finally {
    rmSync(tempStateDir, { recursive: true, force: true });
  }
}

interface RunHubDaemonOptions {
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

function parseIdleSeconds(raw: string | undefined): number {
  const parsed = Number(raw?.trim() || "0");
  return Number.isInteger(parsed) && parsed > 0 ? parsed : 0;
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
  const timer = setInterval(
    () => {
      if (hub.sse.clientCount() > 0) lastActivityMs = Date.now();
      else if (Date.now() - lastActivityMs >= idleMs) onIdle();
    },
    Math.min(1000, Math.max(50, Math.floor(idleMs / 4))),
  );
  timer.unref();
  return timer;
}

async function resolveDaemonSetup(options: RunHubDaemonOptions) {
  const env = resolveEnvWithHubUrl(options.env ?? process.env);
  const resolvedHost = resolveHubHost(env);
  const stateDir = options.stateDir ?? resolveStateDir(env);
  const configDir = options.configDir ?? resolveConfigDir(env);
  const rawEntry = options.entrypoint ?? process.argv[1];
  return {
    env,
    stateDir,
    bindHost: options.host ?? resolvedHost.bindHost,
    publicHost: options.publicHost ?? resolvedHost.publicHost,
    port: options.port ?? resolveHubPort(env),
    idleSeconds:
      options.idleSeconds ?? parseIdleSeconds(env.PAIR_HUB_IDLE_SECONDS),
    entrypoint: rawEntry ? resolveRealPath(rawEntry) : "",
    defaultPlugins: await instantiatePlugins({
      defaultPlugins: options.defaultPlugins,
      defaultPluginFactories: options.defaultPluginFactories,
      stateDir,
      configDir,
      env,
    }),
  };
}

function createDaemonHubServer(
  cfg: Awaited<ReturnType<typeof resolveDaemonSetup>>,
  options: RunHubDaemonOptions,
  overrides: {
    readonly port: number;
    readonly host: string;
    readonly publicHost?: string;
    readonly onShutdown?: () => void;
  },
): PairServerHandle {
  return createPairServer({
    port: overrides.port,
    host: overrides.host,
    publicHost: overrides.publicHost,
    stateDir: cfg.stateDir,
    configDir: options.configDir,
    env: cfg.env,
    buildHash: options.buildHash,
    plugins: options.plugins,
    defaultPlugins: cfg.defaultPlugins,
    loadSettingsPlugins: options.loadSettingsPlugins,
    onShutdown: overrides.onShutdown,
  });
}

export async function checkHubDaemon(
  options: RunHubDaemonOptions = {},
): Promise<void> {
  const cfg = await resolveDaemonSetup(options);
  const hub = createDaemonHubServer(cfg, options, {
    port: 0,
    host: "127.0.0.1",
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
  let resolveDone: (() => void) | null = null;
  const donePromise = new Promise<void>((resolve) => {
    resolveDone = resolve;
  });
  let shuttingDown = false;
  let idleTimer: NodeJS.Timeout | null = null;
  let finalizeShutdown: (() => Promise<void>) | null = null;
  const onSignal = (): void => {
    void finalizeShutdown?.();
  };
  const rpcToken = randomBytes(24).toString("hex");
  const hub = createDaemonHubServer(cfg, options, {
    port: cfg.port,
    host: cfg.bindHost,
    publicHost: cfg.publicHost,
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
      resolveDone?.();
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

interface EnsureDaemonHubOptions {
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

interface EnsureDaemonHubResult {
  readonly baseUrl: string;
  readonly attached: true;
  readonly restarted: boolean;
  readonly pid?: number;
}

function buildDaemonEnv(options: EnsureDaemonHubOptions): NodeJS.ProcessEnv {
  const parsed = new URL(options.baseUrl);
  const urlHost = parsed.hostname.replace(/^\[(.*)\]$/, "$1");
  const env: NodeJS.ProcessEnv = { ...(options.env ?? process.env) };
  const existing = env.PAIR_HUB_HOST?.trim();
  const keep =
    existing && formatHostForUrl(existing) === formatHostForUrl(urlHost);
  env.PAIR_HUB_PORT = String(parseUrlPort(parsed));
  env.PAIR_HUB_HOST = keep ? existing : urlHost;
  env.PAIR_STATE_DIR = options.stateDir;
  if (options.configDir !== undefined) env.PAIR_CONFIG_DIR = options.configDir;
  return env;
}

function spawnDetachedHub(options: {
  readonly entrypoint: string;
  readonly daemonArgs: readonly string[];
  readonly stateDir: string;
  readonly env: NodeJS.ProcessEnv;
}) {
  mkdirSync(options.stateDir, { recursive: true });
  const logPath = path.join(options.stateDir, "hub.log");
  const logOffset = readLogSize(logPath);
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

const buildEnsureResult = (
  baseUrl: string,
  restarted: boolean,
  pid: number | undefined,
): EnsureDaemonHubResult => ({
  baseUrl,
  attached: true,
  restarted,
  ...(pid === undefined ? {} : { pid }),
});

async function waitForDaemonReady(options: {
  readonly baseUrl: string;
  readonly expectedFingerprint: string;
  readonly hadStaleHub: boolean;
  readonly startTimeoutMs: number;
  readonly monitor: ReturnType<typeof spawnDetachedHub>;
}): Promise<EnsureDaemonHubResult> {
  const { baseUrl, expectedFingerprint, hadStaleHub, monitor } = options;
  const deadline = Date.now() + options.startTimeoutMs;
  let lastFp: string | undefined;
  const formatLog = () => {
    const excerpt = readLogSinceOffset(monitor.logPath, monitor.logOffset);
    return `${excerpt ? ` Log: ${excerpt}` : ""} (See ${monitor.logPath})`;
  };
  while (Date.now() < deadline) {
    const spawnErr = monitor.getSpawnError();
    if (spawnErr) {
      throw new Error(`Failed to spawn pair hub daemon: ${spawnErr.message}`, {
        cause: spawnErr,
      });
    }
    const health = await probePairHealth(baseUrl, 500);
    if (health) {
      lastFp = health.fingerprint;
      if (health.fingerprint === expectedFingerprint) {
        monitor.detach();
        return buildEnsureResult(baseUrl, hadStaleHub, health.pid);
      }
    }
    const exitCode = monitor.getEarlyExitCode();
    if (exitCode !== null) {
      throw new Error(
        `Pair hub daemon exited early with code ${exitCode} before becoming healthy at ${baseUrl}.${formatLog()}`,
      );
    }
    await delay(POLL_INTERVAL_MS);
  }
  monitor.detach();
  const seen = lastFp ? ` (last fingerprint: "${lastFp}")` : "";
  throw new Error(
    `Timed out waiting for pair hub daemon at ${baseUrl} with fingerprint "${expectedFingerprint}"${seen}.${formatLog()}`,
  );
}

async function shutdownStaleHub(
  options: EnsureDaemonHubOptions,
  pid: number | undefined,
  fingerprint: string | undefined,
): Promise<void> {
  await requestHubShutdown(options.baseUrl);
  const timeout = options.shutdownTimeoutMs ?? DEFAULT_SHUTDOWN_TIMEOUT_MS;
  if (!(await waitForHubDown(options.baseUrl, timeout, pid))) {
    throw new Error(
      `Running pair hub at ${options.baseUrl} has stale fingerprint "${fingerprint ?? "unknown"}" (expected "${options.expectedFingerprint}") and did not shut down in time.`,
    );
  }
}

async function ensureDaemonHubLocked(
  options: EnsureDaemonHubOptions,
): Promise<EnsureDaemonHubResult> {
  const rechecked = await probePairHealth(options.baseUrl);
  if (rechecked?.fingerprint === options.expectedFingerprint) {
    return buildEnsureResult(options.baseUrl, false, rechecked.pid);
  }
  const rawEntry = options.entrypoint ?? process.argv[1];
  if (!rawEntry?.trim()) {
    throw new Error(
      "Cannot spawn pair hub daemon: unable to resolve CLI entrypoint path.",
    );
  }
  const entrypoint = resolveRealPath(rawEntry);
  const daemonArgs = options.daemonArgs ?? ["hub"];
  const daemonEnv = buildDaemonEnv(options);
  if (rechecked) {
    if (daemonArgs.at(-1) === "hub") {
      await preflightDaemonEntrypoint({
        entrypoint,
        daemonArgs,
        env: daemonEnv,
      });
    }
    await shutdownStaleHub(options, rechecked.pid, rechecked.fingerprint);
  }
  return waitForDaemonReady({
    baseUrl: options.baseUrl,
    expectedFingerprint: options.expectedFingerprint,
    hadStaleHub: rechecked !== null,
    startTimeoutMs: options.startTimeoutMs ?? DEFAULT_START_TIMEOUT_MS,
    monitor: spawnDetachedHub({
      entrypoint,
      daemonArgs,
      stateDir: options.stateDir,
      env: daemonEnv,
    }),
  });
}

async function withHubLock<T>(
  stateDir: string,
  task: () => Promise<T>,
): Promise<T> {
  const release = await acquireHubLock(stateDir);
  try {
    return await task();
  } finally {
    release();
  }
}

export async function ensureDaemonHub(
  options: EnsureDaemonHubOptions,
): Promise<EnsureDaemonHubResult> {
  const initialHealth = await probePairHealth(options.baseUrl);
  if (initialHealth?.fingerprint === options.expectedFingerprint) {
    return buildEnsureResult(options.baseUrl, false, initialHealth.pid);
  }
  return withHubLock(options.stateDir, () => ensureDaemonHubLocked(options));
}

export async function restartDaemonHub(
  options: EnsureDaemonHubOptions,
): Promise<EnsureDaemonHubResult> {
  return withHubLock(options.stateDir, async () => {
    await stopDaemonHub({
      baseUrl: options.baseUrl,
      stateDir: options.stateDir,
      timeoutMs: options.shutdownTimeoutMs,
    });
    return ensureDaemonHubLocked(options);
  });
}

export function createEnsureFreshDaemon(options: {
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
}): (force?: boolean) => Promise<void> {
  const minIntervalMs =
    options.minIntervalMs ?? DEFAULT_FRESH_CHECK_INTERVAL_MS;
  let lastCheckAt = 0;
  let lastKnownBuildHash = options.initialBuildHash;
  let inFlight: Promise<void> | null = null;
  const ensureWithFp = (expectedFingerprint: string) =>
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
    if (lastKnownBuildHash.length > 0 && diskBuildHash.length === 0) return;
    const expectedFp = options.computeExpectedFingerprint(diskBuildHash);
    if (diskBuildHash !== lastKnownBuildHash) {
      await ensureWithFp(expectedFp);
      lastKnownBuildHash = diskBuildHash;
      return;
    }
    const health = await probePairHealth(options.baseUrl, 500);
    if (!health || health.fingerprint !== expectedFp) {
      await ensureWithFp(expectedFp);
    }
  };
  return (force = false): Promise<void> => {
    if (inFlight) return inFlight;
    if (!force && Date.now() - lastCheckAt < minIntervalMs) {
      return Promise.resolve();
    }
    inFlight = checkAndRefresh().finally(() => {
      inFlight = null;
    });
    return inFlight;
  };
}
