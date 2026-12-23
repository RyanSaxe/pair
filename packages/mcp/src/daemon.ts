import { spawn } from "node:child_process";
import { randomBytes, randomUUID } from "node:crypto";
import {
  closeSync,
  mkdirSync,
  openSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
  writeSync,
} from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import type { PairPlugin } from "@ryansaxe/pair-protocol";
import {
  createPairServer,
  resolveConfigDir,
  resolveEffectiveBuildHash,
  resolveHubHost,
  resolveHubPort,
  resolveStateDir,
} from "@ryansaxe/pair-server";
import type {
  PairPluginFactory,
  PairServerHandle,
} from "@ryansaxe/pair-server";
import { z } from "zod";
import {
  preflightDaemonEntrypoint,
  readLogOffset,
  readLogSinceOffset,
} from "./daemon-preflight.ts";
import { createDaemonMcpRpcHandler } from "./daemon-rpc.ts";

const LOCK_STALE_MS = 15_000;
const LOCK_WAIT_MS = 16_000;
const DEFAULT_SHUTDOWN_TIMEOUT_MS = 5_000;
const DEFAULT_START_TIMEOUT_MS = 15_000;
const POLL_INTERVAL_MS = 50;
const DEFAULT_FRESH_CHECK_INTERVAL_MS = 2_000;

export const HealthResponseSchema = z.object({
  ok: z.literal(true),
  status: z.string().optional(),
  pid: z.number().int().positive().optional(),
  port: z.number().int().nonnegative().optional(),
  uptimeMs: z.number().nonnegative().optional(),
  version: z.string().optional(),
  buildHash: z.string().optional(),
  plugins: z.array(z.string()).optional(),
  fingerprint: z.string().optional(),
});

export type HubHealthInfo = z.infer<typeof HealthResponseSchema>;

export const HubStateFileSchema = z.object({
  pid: z.number().int().positive(),
  port: z.number().int().nonnegative(),
  host: z.string(),
  url: z.string(),
  fingerprint: z.string(),
  buildHash: z.string(),
  startedAt: z.string(),
  entrypoint: z.string(),
  rpcToken: z.string().min(1).optional(),
});

export type HubStateFile = z.infer<typeof HubStateFileSchema>;

const HubLockSchema = z.object({
  pid: z.number().int().positive(),
  createdAt: z.number().finite(),
});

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

export interface DaemonStatusOptions {
  readonly baseUrl: string;
  readonly stateDir?: string;
  readonly timeoutMs?: number;
}

export interface DaemonStatus {
  readonly running: boolean;
  readonly baseUrl: string;
  readonly pid?: number;
  readonly port?: number;
  readonly version?: string;
  readonly buildHash?: string;
  readonly fingerprint?: string;
  readonly plugins: readonly string[];
  readonly uptimeMs?: number;
  readonly startedAt?: string;
  readonly stateFile: HubStateFile | null;
}

export interface StopDaemonHubOptions {
  readonly baseUrl: string;
  readonly stateDir?: string;
  readonly timeoutMs?: number;
}

export interface StopDaemonHubResult {
  readonly stopped: boolean;
  readonly wasRunning: boolean;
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

function noop(): void {
  // Placeholder replaced synchronously before use.
}

function noopAsync(): Promise<void> {
  return Promise.resolve();
}

function getErrorCode(error: unknown): string | undefined {
  if (typeof error !== "object" || error === null) return undefined;
  const code = Reflect.get(error, "code");
  return typeof code === "string" ? code : undefined;
}

export function resolveRealPath(filePath: string): string {
  try {
    return realpathSync(filePath);
  } catch {
    return path.resolve(filePath);
  }
}

export function formatHostForUrl(host: string): string {
  if (host === "0.0.0.0") return "127.0.0.1";
  if (host === "::" || host === "[::]") return "[::1]";
  return host.includes(":") && !host.startsWith("[") ? `[${host}]` : host;
}

function isProcessAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return getErrorCode(error) === "EPERM";
  }
}

function writeJsonAtomic(
  filePath: string,
  value: unknown,
  mode?: number,
): void {
  mkdirSync(path.dirname(filePath), { recursive: true });
  const tmpPath = `${filePath}.${process.pid}.${randomUUID()}.tmp`;
  try {
    writeFileSync(tmpPath, `${JSON.stringify(value, null, 2)}\n`, {
      encoding: "utf8",
      ...(mode === undefined ? {} : { mode }),
    });
    renameSync(tmpPath, filePath);
  } catch (error) {
    rmSync(tmpPath, { force: true });
    throw error;
  }
}

export function readHubStateFile(stateDir: string): HubStateFile | null {
  const filePath = path.join(stateDir, "hub.json");
  try {
    const parsed: unknown = JSON.parse(readFileSync(filePath, "utf8"));
    const result = HubStateFileSchema.safeParse(parsed);
    return result.success ? result.data : null;
  } catch {
    return null;
  }
}

function removeOwnHubStateFile(stateDir: string): void {
  const existing = readHubStateFile(stateDir);
  if (existing && existing.pid === process.pid) {
    rmSync(path.join(stateDir, "hub.json"), { force: true });
  }
}

export function probePairHealth(
  baseUrl: string,
  timeoutMs = 1500,
): Promise<HubHealthInfo | null> {
  return new Promise((resolve) => {
    let settled = false;
    const done = (info: HubHealthInfo | null): void => {
      if (settled) return;
      settled = true;
      resolve(info);
    };
    const req = http.get(
      `${baseUrl}/health`,
      { timeout: timeoutMs, agent: false },
      (res) => {
        const chunks: Buffer[] = [];
        res.on("data", (chunk: Buffer | string) => {
          chunks.push(typeof chunk === "string" ? Buffer.from(chunk) : chunk);
        });
        res.on("end", () => {
          if (res.statusCode !== 200) {
            done(null);
            return;
          }
          try {
            const parsed: unknown = JSON.parse(
              Buffer.concat(chunks).toString("utf8"),
            );
            const result = HealthResponseSchema.safeParse(parsed);
            done(result.success ? result.data : null);
          } catch {
            done(null);
          }
        });
        res.on("error", () => done(null));
      },
    );
    req.on("timeout", () => {
      req.destroy();
      done(null);
    });
    req.on("error", () => done(null));
  });
}

export function requestHubShutdown(
  baseUrl: string,
  timeoutMs = 1500,
): Promise<boolean> {
  return new Promise((resolve) => {
    let settled = false;
    const done = (ok: boolean): void => {
      if (settled) return;
      settled = true;
      resolve(ok);
    };
    const target = new URL(`${baseUrl}/api/system/shutdown`);
    const req = http.request(
      target,
      {
        method: "POST",
        timeout: timeoutMs,
        headers: {
          "Content-Type": "application/json",
          "Content-Length": 2,
          Origin: baseUrl,
        },
      },
      (res) => {
        res.resume();
        res.on("end", () => done(res.statusCode === 200));
        res.on("error", () => done(false));
      },
    );
    req.on("timeout", () => {
      req.destroy();
      done(false);
    });
    req.on("error", () => done(false));
    req.end("{}");
  });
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

async function instantiatePlugins(options: {
  readonly defaultPlugins?: readonly PairPlugin[];
  readonly defaultPluginFactories?: readonly PairPluginFactory[];
  readonly stateDir: string;
  readonly configDir: string;
  readonly env: NodeJS.ProcessEnv;
}): Promise<PairPlugin[]> {
  const plugins: PairPlugin[] = [...(options.defaultPlugins ?? [])];
  for (const factory of options.defaultPluginFactories ?? []) {
    plugins.push(
      await factory({
        stateDir: options.stateDir,
        configDir: options.configDir,
        env: options.env,
      }),
    );
  }
  return plugins;
}

function parseUrlPort(parsed: URL): number {
  if (parsed.port) {
    const port = Number(parsed.port);
    if (Number.isInteger(port) && port >= 0 && port <= 65535) {
      return port;
    }
  }
  return parsed.protocol === "https:" ? 443 : 80;
}

function parseHubUrlFallback(
  raw: string | undefined,
): { host: string; port: number } | null {
  const trimmed = raw?.trim();
  if (!trimmed) return null;
  try {
    const parsed = new URL(trimmed);
    const isHttp = parsed.protocol === "http:" || parsed.protocol === "https:";
    if (!isHttp || !parsed.hostname) return null;
    return {
      host: parsed.hostname.replace(/^\[(.*)\]$/, "$1"),
      port: parseUrlPort(parsed),
    };
  } catch {
    return null;
  }
}

export function resolveEnvWithHubUrl(
  env: NodeJS.ProcessEnv,
): NodeJS.ProcessEnv {
  const fallback = parseHubUrlFallback(env.PAIR_HUB_URL);
  if (!fallback) return env;
  return {
    ...env,
    PAIR_HUB_HOST: env.PAIR_HUB_HOST?.trim() || fallback.host,
    PAIR_HUB_PORT: env.PAIR_HUB_PORT?.trim() || String(fallback.port),
  };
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

function resolveDaemonConfig(options: RunHubDaemonOptions): {
  readonly env: NodeJS.ProcessEnv;
  readonly stateDir: string;
  readonly configDir: string;
  readonly bindHost: string;
  readonly publicHost?: string;
  readonly port: number;
  readonly idleSeconds: number;
  readonly entrypoint: string;
} {
  const env = resolveEnvWithHubUrl(options.env ?? process.env);
  const resolvedHost = resolveHubHost(env);
  return {
    env,
    stateDir: options.stateDir ?? resolveStateDir(env),
    configDir: options.configDir ?? resolveConfigDir(env),
    bindHost: options.host ?? resolvedHost.bindHost,
    publicHost: options.publicHost ?? resolvedHost.publicHost,
    port: options.port ?? resolveHubPort(env),
    idleSeconds:
      options.idleSeconds ?? parseIdleSeconds(env.PAIR_HUB_IDLE_SECONDS),
    entrypoint: resolveDaemonEntrypoint(options.entrypoint),
  };
}

export async function checkHubDaemon(
  options: RunHubDaemonOptions = {},
): Promise<void> {
  const cfg = resolveDaemonConfig(options);
  const defaultPlugins = await instantiatePlugins({
    defaultPlugins: options.defaultPlugins,
    defaultPluginFactories: options.defaultPluginFactories,
    stateDir: cfg.stateDir,
    configDir: cfg.configDir,
    env: cfg.env,
  });
  const hub = createPairServer({
    port: 0,
    host: "127.0.0.1",
    stateDir: cfg.stateDir,
    configDir: options.configDir,
    env: cfg.env,
    buildHash: options.buildHash,
    plugins: options.plugins,
    defaultPlugins,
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
  const cfg = resolveDaemonConfig(options);
  const defaultPlugins = await instantiatePlugins({
    defaultPlugins: options.defaultPlugins,
    defaultPluginFactories: options.defaultPluginFactories,
    stateDir: cfg.stateDir,
    configDir: cfg.configDir,
    env: cfg.env,
  });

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
    defaultPlugins,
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

function isStaleLockFile(lockPath: string): boolean {
  let raw: string;
  try {
    raw = readFileSync(lockPath, "utf8");
  } catch {
    return false;
  }
  try {
    const parsed = HubLockSchema.safeParse(JSON.parse(raw));
    if (parsed.success) {
      const expired = Date.now() - parsed.data.createdAt > LOCK_STALE_MS;
      return expired || !isProcessAlive(parsed.data.pid);
    }
  } catch {
    // Fall through to mtime check for partially written or corrupt lock files.
  }
  try {
    return Date.now() - statSync(lockPath).mtimeMs > LOCK_STALE_MS;
  } catch {
    return false;
  }
}

function releaseLockFile(lockPath: string): void {
  try {
    const parsed = HubLockSchema.safeParse(
      JSON.parse(readFileSync(lockPath, "utf8")),
    );
    if (parsed.success && parsed.data.pid !== process.pid) {
      return;
    }
  } catch {
    // Remove lock if unreadable.
  }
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
        const payload = JSON.stringify({
          pid: process.pid,
          createdAt: Date.now(),
        });
        writeSync(fd, `${payload}\n`, null, "utf8");
      } finally {
        closeSync(fd);
      }
      return (): void => {
        releaseLockFile(lockPath);
      };
    } catch (error) {
      if (getErrorCode(error) !== "EEXIST") {
        throw error;
      }
      if (isStaleLockFile(lockPath)) {
        rmSync(lockPath, { force: true });
        continue;
      }
      await delay(POLL_INTERVAL_MS);
    }
  }
  throw new Error(`Timed out waiting for pair hub lock at ${lockPath}.`);
}

async function waitForHubDown(
  baseUrl: string,
  timeoutMs: number,
  expectedPid?: number,
): Promise<boolean> {
  const trackPid =
    expectedPid !== undefined && expectedPid > 0 && expectedPid !== process.pid;
  const isDown = async (): Promise<boolean> => {
    const health = await probePairHealth(baseUrl, 500);
    if (health) return false;
    return !trackPid || !isProcessAlive(expectedPid);
  };
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await isDown()) return true;
    await delay(POLL_INTERVAL_MS);
  }
  return isDown();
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

function buildRunningStatus(
  baseUrl: string,
  health: HubHealthInfo,
  stateFile: HubStateFile | null,
): DaemonStatus {
  const matchingStartedAt =
    stateFile && health.pid === stateFile.pid ? stateFile.startedAt : undefined;
  return {
    running: true,
    baseUrl,
    pid: health.pid,
    port: health.port,
    version: health.version,
    buildHash: health.buildHash,
    fingerprint: health.fingerprint,
    plugins: health.plugins ?? [],
    uptimeMs: health.uptimeMs,
    startedAt: matchingStartedAt,
    stateFile,
  };
}

export async function getDaemonStatus(
  options: DaemonStatusOptions,
): Promise<DaemonStatus> {
  const stateFile = options.stateDir
    ? readHubStateFile(options.stateDir)
    : null;
  const health = await probePairHealth(options.baseUrl, options.timeoutMs);
  if (!health) {
    return {
      running: false,
      baseUrl: options.baseUrl,
      plugins: [],
      stateFile,
    };
  }
  return buildRunningStatus(options.baseUrl, health, stateFile);
}

export async function stopDaemonHub(
  options: StopDaemonHubOptions,
): Promise<StopDaemonHubResult> {
  const health = await probePairHealth(options.baseUrl, 1000);
  if (!health) {
    if (options.stateDir) {
      const stale = readHubStateFile(options.stateDir);
      if (stale && !isProcessAlive(stale.pid)) {
        rmSync(path.join(options.stateDir, "hub.json"), { force: true });
      }
    }
    return { stopped: false, wasRunning: false };
  }

  await requestHubShutdown(options.baseUrl);
  const timeoutMs = options.timeoutMs ?? DEFAULT_SHUTDOWN_TIMEOUT_MS;
  const wentDown = await waitForHubDown(options.baseUrl, timeoutMs, health.pid);
  if (!wentDown) {
    throw new Error(
      `Pair hub at ${options.baseUrl} did not shut down within ${timeoutMs}ms.`,
    );
  }
  return {
    stopped: true,
    wasRunning: true,
    pid: health.pid,
  };
}

export function createEnsureFreshDaemon(
  options: EnsureFreshDaemonOptions,
): (force?: boolean) => Promise<void> {
  const minIntervalMs =
    options.minIntervalMs ?? DEFAULT_FRESH_CHECK_INTERVAL_MS;
  let lastCheckAt = 0;
  let lastKnownBuildHash = options.initialBuildHash;
  let inFlight: Promise<void> | null = null;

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
      await ensureDaemonHub({
        baseUrl: options.baseUrl,
        expectedFingerprint,
        stateDir: options.stateDir,
        configDir: options.configDir,
        env: options.env,
        entrypoint: options.entrypoint,
        daemonArgs: options.daemonArgs,
      });
      lastKnownBuildHash = diskBuildHash;
      return;
    }
    const health = await probePairHealth(options.baseUrl, 500);
    if (!health || health.fingerprint !== expectedFingerprint) {
      await ensureDaemonHub({
        baseUrl: options.baseUrl,
        expectedFingerprint,
        stateDir: options.stateDir,
        configDir: options.configDir,
        env: options.env,
        entrypoint: options.entrypoint,
        daemonArgs: options.daemonArgs,
      });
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
