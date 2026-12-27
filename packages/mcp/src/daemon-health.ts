import { spawn } from "node:child_process";
import {
  closeSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readFileSync,
  readSync,
  realpathSync,
  rmSync,
  statSync,
  writeSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import type { PairPlugin } from "@ryansaxe/pair-protocol";
import {
  computeHubFingerprint,
  formatHostForUrl,
  getHubPackageVersion,
  loadConfiguredPlugins,
  loadMcpSettings,
  resolveConfigDir,
  resolveEffectiveBuildHash,
} from "@ryansaxe/pair-server";
import type {
  PairPluginFactory,
  PluginDescriptor,
} from "@ryansaxe/pair-server";
import { getErrorCode, isProcessAlive } from "@ryansaxe/pair-wake";
import { z } from "zod";

export { formatHostForUrl };

export const POLL_INTERVAL_MS = 50;
export const DEFAULT_SHUTDOWN_TIMEOUT_MS = 5_000;
const LOCK_STALE_MS = 35_000;
const LOCK_WAIT_MS = 36_000;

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

export function resolveRealPath(filePath: string): string {
  try {
    return realpathSync(filePath);
  } catch {
    return path.resolve(filePath);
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

export function removeOwnHubStateFile(stateDir: string): void {
  const existing = readHubStateFile(stateDir);
  if (existing && existing.pid === process.pid) {
    rmSync(path.join(stateDir, "hub.json"), { force: true });
  }
}

export async function probePairHealth(
  baseUrl: string,
  timeoutMs = 1500,
): Promise<HubHealthInfo | null> {
  try {
    const res = await fetch(`${baseUrl}/health`, {
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (res.status !== 200) return null;
    const parsed: unknown = await res.json();
    const result = HealthResponseSchema.safeParse(parsed);
    return result.success ? result.data : null;
  } catch {
    return null;
  }
}

export async function requestHubShutdown(
  baseUrl: string,
  timeoutMs = 1500,
): Promise<boolean> {
  try {
    const res = await fetch(`${baseUrl}/api/system/shutdown`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Origin: baseUrl,
      },
      body: "{}",
      signal: AbortSignal.timeout(timeoutMs),
    });
    await res.arrayBuffer().catch(() => undefined);
    return res.status === 200;
  } catch {
    return false;
  }
}

export async function instantiatePlugins(options: {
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

export function parseUrlPort(parsed: URL): number {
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

export async function acquireHubLock(stateDir: string): Promise<() => void> {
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

export async function waitForHubDown(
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

export interface DaemonFingerprintContext {
  readonly expectedFingerprint: string;
  readonly initialBuildHash: string;
  readonly computeForBuildHash: (nextHash: string) => string;
}

function collectPluginDescriptors(
  plugins: readonly PairPlugin[],
  defaults: readonly PairPlugin[],
): PluginDescriptor[] {
  const byId = new Map<string, PluginDescriptor>();
  for (const plugin of plugins) {
    if (byId.has(plugin.id)) {
      throw new Error(`Duplicate plugin ID "${plugin.id}".`);
    }
    byId.set(plugin.id, {
      id: plugin.id,
      version: plugin.version ?? "0.0.0",
    });
  }
  for (const plugin of defaults) {
    if (!byId.has(plugin.id)) {
      byId.set(plugin.id, {
        id: plugin.id,
        version: plugin.version ?? "0.0.0",
      });
    }
  }
  return [...byId.values()].toSorted((a, b) => a.id.localeCompare(b.id));
}

async function loadFingerprintPluginDescriptors(options: {
  readonly configDir: string;
  readonly env: NodeJS.ProcessEnv;
  readonly specifiers: readonly string[];
  readonly plugins?: readonly PairPlugin[];
  readonly defaultPlugins?: readonly PairPlugin[];
  readonly defaultPluginFactories?: readonly PairPluginFactory[];
}): Promise<PluginDescriptor[]> {
  const needsTempState =
    options.specifiers.length > 0 ||
    (options.defaultPluginFactories?.length ?? 0) > 0;
  const tmpDir = needsTempState
    ? mkdtempSync(path.join(os.tmpdir(), "pair-daemon-fp-"))
    : null;
  try {
    const tempStateDir = tmpDir
      ? path.join(tmpDir, "state")
      : options.configDir;
    const loaded =
      options.specifiers.length > 0
        ? await loadConfiguredPlugins({
            specifiers: options.specifiers,
            ctx: {
              stateDir: tempStateDir,
              configDir: options.configDir,
              env: options.env,
            },
          })
        : [];
    const defaultPlugins = await instantiatePlugins({
      defaultPlugins: options.defaultPlugins,
      defaultPluginFactories: options.defaultPluginFactories,
      stateDir: tempStateDir,
      configDir: options.configDir,
      env: options.env,
    });
    return collectPluginDescriptors(
      [...(options.plugins ?? []), ...loaded.map((entry) => entry.plugin)],
      defaultPlugins,
    );
  } finally {
    if (tmpDir) rmSync(tmpDir, { recursive: true, force: true });
  }
}

export async function computeDaemonFingerprintContext(options: {
  readonly configDir?: string;
  readonly env: NodeJS.ProcessEnv;
  readonly entrypoint: string;
  readonly buildHash?: string;
  readonly plugins?: readonly PairPlugin[];
  readonly defaultPlugins?: readonly PairPlugin[];
  readonly defaultPluginFactories?: readonly PairPluginFactory[];
  readonly loadSettingsPlugins?: boolean;
}): Promise<DaemonFingerprintContext> {
  const configDir = options.configDir ?? resolveConfigDir(options.env);
  const initialBuildHash = resolveEffectiveBuildHash({
    buildHash: options.buildHash,
    env: options.env,
    entrypointPath: options.entrypoint,
  });
  const specifiers =
    options.loadSettingsPlugins === false
      ? []
      : loadMcpSettings({ configDir: options.configDir, env: options.env })
          .plugins;
  const version = getHubPackageVersion();
  const descriptors = await loadFingerprintPluginDescriptors({
    configDir,
    env: options.env,
    specifiers,
    plugins: options.plugins,
    defaultPlugins: options.defaultPlugins,
    defaultPluginFactories: options.defaultPluginFactories,
  });
  return {
    expectedFingerprint: computeHubFingerprint(
      version,
      descriptors,
      initialBuildHash,
    ),
    initialBuildHash,
    computeForBuildHash: (nextHash) =>
      computeHubFingerprint(version, descriptors, nextHash),
  };
}

const MAX_EXCERPT_BYTES = 4096;
const MAX_EXCERPT_LINES = 10;
const MAX_EXCERPT_CHARS = 900;
const DEFAULT_PREFLIGHT_TIMEOUT_MS = 10_000;

export function formatStartupErrorExcerpt(raw: string): string {
  const lines = raw
    .replaceAll("\r\n", "\n")
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line.length > 0);
  if (lines.length === 0) return "";
  const joined = lines.slice(0, MAX_EXCERPT_LINES).join(" | ");
  return joined.length > MAX_EXCERPT_CHARS
    ? `${joined.slice(0, MAX_EXCERPT_CHARS - 1)}…`
    : joined;
}

export function readLogOffset(logPath: string): number {
  try {
    return statSync(logPath).size;
  } catch {
    return 0;
  }
}

export function readLogSinceOffset(logPath: string, offset: number): string {
  try {
    const size = statSync(logPath).size;
    if (size <= 0) return "";
    const start =
      offset >= 0 && offset < size
        ? offset
        : Math.max(0, size - MAX_EXCERPT_BYTES);
    const length = Math.min(size - start, MAX_EXCERPT_BYTES);
    const buf = Buffer.alloc(length);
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

function runPreflightChild(options: {
  readonly entrypoint: string;
  readonly daemonArgs: readonly string[];
  readonly env: NodeJS.ProcessEnv;
  readonly timeoutMs: number;
}): Promise<{
  readonly code: number | null;
  readonly output: string;
  readonly timedOut: boolean;
}> {
  return new Promise((resolve, reject) => {
    const child = spawn(
      process.execPath,
      [options.entrypoint, ...options.daemonArgs, "--check"],
      {
        stdio: ["ignore", "pipe", "pipe"],
        cwd: os.homedir(),
        env: options.env,
      },
    );
    let output = "";
    let timedOut = false;
    const append = (chunk: Buffer): void => {
      if (output.length < MAX_EXCERPT_BYTES) {
        output += chunk.toString("utf8");
      }
    };
    child.stdout.on("data", append);
    child.stderr.on("data", append);
    const timer = setTimeout(() => {
      timedOut = true;
      child.kill("SIGKILL");
    }, options.timeoutMs);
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
}

export async function preflightDaemonEntrypoint(options: {
  readonly entrypoint: string;
  readonly daemonArgs?: readonly string[];
  readonly env: NodeJS.ProcessEnv;
  readonly timeoutMs?: number;
}): Promise<void> {
  const tempStateDir = mkdtempSync(path.join(os.tmpdir(), "pair-hub-check-"));
  try {
    const result = await runPreflightChild({
      entrypoint: options.entrypoint,
      daemonArgs: options.daemonArgs ?? ["hub"],
      env: {
        ...options.env,
        PAIR_STATE_DIR: tempStateDir,
        PAIR_HUB_PORT: "0",
        PAIR_HUB_HOST: "127.0.0.1",
        PAIR_WAKE: "off",
      },
      timeoutMs: options.timeoutMs ?? DEFAULT_PREFLIGHT_TIMEOUT_MS,
    });
    if (result.timedOut) {
      throw new Error(
        `New pair hub build timed out during startup check (${options.entrypoint}).`,
      );
    }
    if (result.code !== 0) {
      const excerpt = formatStartupErrorExcerpt(result.output);
      const detail = excerpt ? ` ${excerpt}` : "";
      throw new Error(
        `New pair hub build failed startup check (exit ${result.code ?? 1}); existing hub left running.${detail}`,
      );
    }
  } finally {
    rmSync(tempStateDir, { recursive: true, force: true });
  }
}
