import { randomUUID } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import type { PairPlugin } from "@ryansaxe/pair-protocol";
import {
  computeHubFingerprint,
  getHubPackageVersion,
  loadConfiguredPlugins,
  loadMcpSettings,
  resolveConfigDir,
  resolveEffectiveBuildHash,
} from "@ryansaxe/pair-server";
import type {
  HubRpcHandler,
  HubRpcRequest,
  HubRpcResponse,
  PairPluginFactory,
  PairServerHandle,
  PluginDescriptor,
} from "@ryansaxe/pair-server";
import {
  getAncestorPids,
  getErrorCode,
  isProcessAlive,
} from "@ryansaxe/pair-wake";
import { z } from "zod";
import { createToolRuntime } from "./artifact-tools.ts";
import type { ToolRuntime } from "./artifact-tools.ts";
import {
  LEASE_HEARTBEAT_INTERVAL_MS,
  renewRunningAgentLeases,
} from "./lease-manager.ts";
import {
  HANDLER_TOOL_NAMES,
  buildComponentReference,
  defaultReferencesDir,
} from "./server.ts";
import type { DaemonRpcExecutor } from "./server.ts";

export const POLL_INTERVAL_MS = 50;
export const DEFAULT_SHUTDOWN_TIMEOUT_MS = 5_000;
const RPC_TIMEOUT_MS = 60_000;
const SESSION_REAP_INTERVAL_MS = 60_000;

const HealthResponseSchema = z.object({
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

type HubHealthInfo = z.infer<typeof HealthResponseSchema>;

const HubStateFileSchema = z.object({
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

export function readHubStateFile(stateDir: string): HubStateFile | null {
  try {
    const parsed: unknown = JSON.parse(
      readFileSync(path.join(stateDir, "hub.json"), "utf8"),
    );
    const res = HubStateFileSchema.safeParse(parsed);
    return res.success ? res.data : null;
  } catch {
    return null;
  }
}

export function removeOwnHubStateFile(stateDir: string): void {
  const existing = readHubStateFile(stateDir);
  if (existing?.pid === process.pid) {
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
    const result = HealthResponseSchema.safeParse(await res.json());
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
      headers: { "Content-Type": "application/json", Origin: baseUrl },
      body: "{}",
      signal: AbortSignal.timeout(timeoutMs),
    });
    await res.arrayBuffer().catch(() => undefined);
    return res.status === 200;
  } catch {
    return false;
  }
}

export async function waitForHubDown(
  baseUrl: string,
  timeoutMs: number,
  expectedPid?: number,
): Promise<boolean> {
  const trackPid =
    expectedPid !== undefined && expectedPid > 0 && expectedPid !== process.pid;
  const isDown = async (): Promise<boolean> => {
    if (await probePairHealth(baseUrl, 500)) return false;
    return !trackPid || !isProcessAlive(expectedPid);
  };
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await isDown()) return true;
    await delay(POLL_INTERVAL_MS);
  }
  return isDown();
}

export async function getDaemonStatus(options: {
  readonly baseUrl: string;
  readonly stateDir?: string;
  readonly timeoutMs?: number;
}): Promise<DaemonStatus> {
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
  const startedAt =
    stateFile && health.pid === stateFile.pid ? stateFile.startedAt : undefined;
  return {
    running: true,
    baseUrl: options.baseUrl,
    pid: health.pid,
    port: health.port,
    version: health.version,
    buildHash: health.buildHash,
    fingerprint: health.fingerprint,
    plugins: health.plugins ?? [],
    uptimeMs: health.uptimeMs,
    startedAt,
    stateFile,
  };
}

export async function stopDaemonHub(options: {
  readonly baseUrl: string;
  readonly stateDir?: string;
  readonly timeoutMs?: number;
}): Promise<{
  readonly stopped: boolean;
  readonly wasRunning: boolean;
  readonly pid?: number;
}> {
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
  if (!(await waitForHubDown(options.baseUrl, timeoutMs, health.pid))) {
    throw new Error(
      `Pair hub at ${options.baseUrl} did not shut down within ${timeoutMs}ms.`,
    );
  }
  return { stopped: true, wasRunning: true, pid: health.pid };
}

export function parseUrlPort(parsed: URL): number {
  if (parsed.port) {
    const port = Number(parsed.port);
    if (Number.isInteger(port) && port >= 0 && port <= 65535) return port;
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

const toPluginDescriptor = (p: PairPlugin): PluginDescriptor => ({
  id: p.id,
  version: p.version ?? "0.0.0",
});

function collectPluginDescriptors(
  plugins: readonly PairPlugin[],
  defaults: readonly PairPlugin[],
): PluginDescriptor[] {
  const byId = new Map<string, PluginDescriptor>();
  for (const plugin of plugins) {
    if (byId.has(plugin.id)) {
      throw new Error(`Duplicate plugin ID "${plugin.id}".`);
    }
    byId.set(plugin.id, toPluginDescriptor(plugin));
  }
  for (const plugin of defaults) {
    if (!byId.has(plugin.id)) byId.set(plugin.id, toPluginDescriptor(plugin));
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
  const needsTemp =
    options.specifiers.length > 0 ||
    (options.defaultPluginFactories?.length ?? 0) > 0;
  const tmpDir = needsTemp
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
      [...(options.plugins ?? []), ...loaded.map((e) => e.plugin)],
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
}) {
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
    computeForBuildHash: (nextHash: string) =>
      computeHubFingerprint(version, descriptors, nextHash),
  };
}

const RpcCallerSchema = z.object({
  clientId: z.string().min(1),
  pid: z.number().int().positive(),
  cwd: z.string().min(1),
  ancestorPids: z.array(z.number().int().positive()),
  env: z.record(z.string(), z.string()),
  baseUrl: z.string().optional(),
  phoneBaseUrl: z.string().optional(),
});

const RpcToolCallParamsSchema = z.object({
  tool: z.string().min(1),
  args: z.unknown().optional(),
  caller: RpcCallerSchema,
});

const RpcCloseParamsSchema = z.object({ clientId: z.string().min(1) });
const RpcComponentRefParamsSchema = z.object({
  component: z.string().optional(),
});
const RpcCallToolResultSchema = z.object({
  isError: z.boolean().optional(),
  content: z.array(
    z.discriminatedUnion("type", [
      z.object({ type: z.literal("text"), text: z.string() }),
      z.object({
        type: z.literal("image"),
        data: z.string(),
        mimeType: z.string(),
      }),
    ]),
  ),
});

type RpcCallerContext = z.infer<typeof RpcCallerSchema>;

interface DaemonRpcSession {
  readonly pid: number;
  readonly runtime: ToolRuntime;
}

const serializeEnv = (env: NodeJS.ProcessEnv): Record<string, string> =>
  Object.fromEntries(
    Object.entries(env).filter(
      (entry): entry is [string, string] => typeof entry[1] === "string",
    ),
  );

export function createDaemonMcpRpcHandler(options: {
  readonly hub: PairServerHandle;
  readonly referencesDir?: string;
  readonly upstreamTimeoutMs?: number;
  readonly unconfiguredWakeHint?: string;
}): { readonly rpcHandler: HubRpcHandler; readonly stop: () => void } {
  const sessions = new Map<string, DaemonRpcSession>();
  const componentsPath = path.join(
    options.referencesDir ?? defaultReferencesDir(),
    "components.md",
  );
  const reapTimer = setInterval(() => {
    for (const [clientId, session] of sessions) {
      if (!isProcessAlive(session.pid)) {
        session.runtime.handlers.releaseLeases();
        sessions.delete(clientId);
      }
    }
  }, SESSION_REAP_INTERVAL_MS);
  reapTimer.unref();

  renewRunningAgentLeases(options.hub);
  const renewTimer = setInterval(
    () => renewRunningAgentLeases(options.hub),
    LEASE_HEARTBEAT_INTERVAL_MS,
  );
  renewTimer.unref();

  const getOrCreateSession = (caller: RpcCallerContext): DaemonRpcSession => {
    const existing = sessions.get(caller.clientId);
    if (existing) return existing;
    const runtime = createToolRuntime({
      hub: options.hub,
      baseUrl: caller.baseUrl ?? options.hub.url,
      phoneBaseUrl: caller.phoneBaseUrl,
      upstreamTimeoutMs: options.upstreamTimeoutMs,
      env: caller.env,
      ancestorPids: caller.ancestorPids,
      callerPid: caller.pid,
      callerCwd: caller.cwd,
      allowDefaultAgentsFallback: true,
      unconfiguredWakeHint: options.unconfiguredWakeHint,
    });
    const created: DaemonRpcSession = { pid: caller.pid, runtime };
    sessions.set(caller.clientId, created);
    return created;
  };

  const handleRequest = async (
    request: HubRpcRequest,
  ): Promise<HubRpcResponse> => {
    if (request.method === "mcp/call") {
      const parsed = RpcToolCallParamsSchema.parse(request.params);
      if (!HANDLER_TOOL_NAMES.has(parsed.tool)) {
        return {
          ok: false,
          statusCode: 200,
          error: `Unknown MCP RPC tool "${parsed.tool}".`,
        };
      }
      const session = getOrCreateSession(parsed.caller);
      return {
        ok: true,
        result: await session.runtime.invoke(parsed.tool, parsed.args),
      };
    }
    if (request.method === "mcp/component_reference") {
      const parsed = RpcComponentRefParamsSchema.parse(request.params ?? {});
      return {
        ok: true,
        result: buildComponentReference(
          readFileSync(componentsPath, "utf8"),
          parsed.component,
        ),
      };
    }
    if (request.method === "mcp/close") {
      const parsed = RpcCloseParamsSchema.parse(request.params);
      const session = sessions.get(parsed.clientId);
      if (session) {
        session.runtime.handlers.releaseLeases();
        sessions.delete(parsed.clientId);
      }
      return { ok: true, result: { closed: true } };
    }
    return {
      ok: false,
      statusCode: 400,
      error: `Unknown RPC method "${request.method}".`,
    };
  };

  const rpcHandler: HubRpcHandler = async (request) => {
    try {
      return await handleRequest(request);
    } catch (error) {
      return {
        ok: false,
        statusCode: 200,
        error: error instanceof Error ? error.message : String(error),
      };
    }
  };

  return {
    rpcHandler,
    stop: () => {
      clearInterval(reapTimer);
      clearInterval(renewTimer);
      sessions.clear();
    },
  };
}

interface RawHttpRpcResult {
  readonly statusCode: number;
  readonly body: unknown;
}

async function postSystemRpc(options: {
  readonly baseUrl: string;
  readonly token?: string;
  readonly method: string;
  readonly params: unknown;
  readonly timeoutMs?: number;
}): Promise<RawHttpRpcResult> {
  const headers: Record<string, string> = {
    "content-type": "application/json",
    ...(options.token ? { "x-pair-rpc-token": options.token } : {}),
  };
  let res: Response;
  try {
    res = await fetch(new URL("/api/system/rpc", options.baseUrl), {
      method: "POST",
      headers,
      body: JSON.stringify({ method: options.method, params: options.params }),
      signal: AbortSignal.timeout(options.timeoutMs ?? RPC_TIMEOUT_MS),
    });
  } catch (error) {
    if (error instanceof DOMException && error.name === "TimeoutError") {
      throw new Error(`Pair hub RPC "${options.method}" timed out.`, {
        cause: error,
      });
    }
    throw error;
  }
  const text = await res.text();
  let parsed: unknown = null;
  try {
    parsed = text.length > 0 ? JSON.parse(text) : null;
  } catch {
    parsed = { ok: false, error: text || "Invalid JSON RPC response." };
  }
  return { statusCode: res.status, body: parsed };
}

const RETRYABLE_RPC_CODES = new Set([
  "ECONNREFUSED",
  "ECONNRESET",
  "EPIPE",
  "UND_ERR_SOCKET",
  "UND_ERR_CLOSED",
]);

function isRetryableRpcTransportError(error: unknown): boolean {
  const code =
    getErrorCode(error) ??
    getErrorCode(error instanceof Error ? error.cause : undefined);
  return code !== undefined && RETRYABLE_RPC_CODES.has(code);
}

function unwrapRpcResult(raw: RawHttpRpcResult): unknown {
  const rec = raw.body && typeof raw.body === "object" ? raw.body : null;
  const errText = rec ? Reflect.get(rec, "error") : undefined;
  if (raw.statusCode >= 400 || !rec || Reflect.get(rec, "ok") !== true) {
    const fallback =
      raw.statusCode >= 400
        ? `Pair hub RPC failed with HTTP ${raw.statusCode}.`
        : "Pair hub RPC failed.";
    throw new Error(typeof errText === "string" ? errText : fallback);
  }
  return Reflect.get(rec, "result");
}

export function createDaemonProxyExecutor(options: {
  readonly baseUrl: string;
  readonly phoneBaseUrl?: string;
  readonly env: NodeJS.ProcessEnv;
  readonly ensureFreshDaemon: (force?: boolean) => Promise<void>;
  readonly getRpcToken: () => string | undefined;
  readonly ancestorPids?: readonly number[];
  readonly callerPid?: number;
  readonly callerCwd?: string;
}): DaemonRpcExecutor {
  const clientId = `rpc-${randomUUID().slice(0, 12)}`;
  const callerPid = options.callerPid ?? process.pid;
  const caller: RpcCallerContext = {
    clientId,
    pid: callerPid,
    cwd: options.callerCwd ?? process.cwd(),
    ancestorPids: options.ancestorPids
      ? [...options.ancestorPids]
      : [...getAncestorPids(callerPid)],
    env: serializeEnv(options.env),
    baseUrl: options.baseUrl,
    ...(options.phoneBaseUrl ? { phoneBaseUrl: options.phoneBaseUrl } : {}),
  };

  const executeRpc = async (
    method: string,
    params: unknown,
  ): Promise<unknown> => {
    await options.ensureFreshDaemon();
    const attempt = () =>
      postSystemRpc({
        baseUrl: options.baseUrl,
        token: options.getRpcToken(),
        method,
        params,
      });
    try {
      const res = await attempt();
      if (res.statusCode === 401) {
        await options.ensureFreshDaemon(true);
        return unwrapRpcResult(await attempt());
      }
      return unwrapRpcResult(res);
    } catch (error) {
      if (!isRetryableRpcTransportError(error)) throw error;
      await options.ensureFreshDaemon(true);
      return unwrapRpcResult(await attempt());
    }
  };

  return {
    callTool: async (tool, args): Promise<CallToolResult> =>
      RpcCallToolResultSchema.parse(
        await executeRpc("mcp/call", { tool, args, caller }),
      ),
    getComponentReference: async (component): Promise<string> =>
      z
        .string()
        .parse(await executeRpc("mcp/component_reference", { component })),
    close: async (): Promise<void> => {
      try {
        await postSystemRpc({
          baseUrl: options.baseUrl,
          token: options.getRpcToken(),
          method: "mcp/close",
          params: { clientId },
          timeoutMs: 1_500,
        });
      } catch {
        // Best-effort lease release on client close.
      }
    },
  };
}
