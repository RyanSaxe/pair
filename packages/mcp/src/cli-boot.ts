import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import type { Transport } from "@modelcontextprotocol/sdk/shared/transport.js";
import type { PairPlugin } from "@ryansaxe/pair-protocol";
import {
  createPairServer,
  formatHostForUrl,
  resolveConfigDir,
  resolveHubHost,
  resolveHubPort,
  resolveStateDir,
} from "@ryansaxe/pair-server";
import type {
  PairPluginFactory,
  PairServerHandle,
} from "@ryansaxe/pair-server";
import { getErrorCode } from "@ryansaxe/pair-wake";
import { computeDaemonFingerprintContext } from "./daemon-fingerprint.ts";
import { createDaemonProxyExecutor } from "./daemon-rpc.ts";
import {
  createEnsureFreshDaemon,
  ensureDaemonHub,
  instantiatePlugins,
  probePairHealth,
  readHubStateFile,
  requestHubShutdown,
  resolveEnvWithHubUrl,
} from "./daemon.ts";
import { createPairMcpServer } from "./server.ts";

export interface StartPairMcpCliOptions {
  readonly env?: NodeJS.ProcessEnv;
  readonly port?: number;
  readonly host?: string;
  readonly stateDir?: string;
  readonly configDir?: string;
  readonly referencesDir?: string;
  readonly plugins?: readonly PairPlugin[];
  readonly defaultPlugins?: readonly PairPlugin[];
  readonly defaultPluginFactories?: readonly PairPluginFactory[];
  readonly loadSettingsPlugins?: boolean;
  readonly transport?: Transport;
  readonly daemon?: boolean;
  readonly daemonEntrypoint?: string;
  readonly buildHash?: string;
}

export interface StartedPairMcpCli {
  readonly hub?: PairServerHandle;
  readonly mcpServer: McpServer;
  readonly baseUrl: string;
  readonly attached: boolean;
  readonly restarted: boolean;
  readonly pid?: number;
  readonly ensureFreshDaemon?: (force?: boolean) => Promise<void>;
  readonly close: () => Promise<void>;
}

interface DaemonBootResult {
  readonly baseUrl: string;
  readonly attached: boolean;
  readonly restarted: boolean;
  readonly pid?: number;
}

export { computeDaemonFingerprintContext } from "./daemon-fingerprint.ts";
export type { DaemonFingerprintContext } from "./daemon-fingerprint.ts";

function isAddrInUseError(error: unknown): boolean {
  return getErrorCode(error) === "EADDRINUSE";
}

export function resolveCliHubEndpoint(
  options: Pick<StartPairMcpCliOptions, "port" | "host">,
  env: NodeJS.ProcessEnv,
): { port: number; bindHost: string; publicHost?: string; baseUrl: string } {
  const effectiveEnv = resolveEnvWithHubUrl(env);
  const resolvedHost = resolveHubHost(effectiveEnv);
  const port = options.port ?? resolveHubPort(effectiveEnv);
  const bindHost = options.host ?? resolvedHost.bindHost;
  return {
    port,
    bindHost,
    baseUrl: `http://${formatHostForUrl(bindHost)}:${port}`,
    ...(resolvedHost.publicHost ? { publicHost: resolvedHost.publicHost } : {}),
  };
}

export function resolveDefaultEntrypoint(explicit: string | undefined): string {
  if (explicit) return explicit;
  if (process.argv[1]) return process.argv[1];
  return fileURLToPath(import.meta.url).replace(
    /cli-boot(\.[cm]?[jt]s)$/,
    "cli$1",
  );
}

async function retryListenAfterShutdown(
  hub: PairServerHandle,
  existingUrl: string,
): Promise<{ url: string; port: number }> {
  const maxAttempts = 40;
  for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
    await delay(50);
    try {
      return await hub.listen();
    } catch (error) {
      if (!isAddrInUseError(error) || attempt === maxAttempts - 1) {
        throw new Error(
          `Failed to restart stale pair hub at ${existingUrl}: port remained in use after shutdown request.`,
          { cause: error },
        );
      }
    }
  }
  throw new Error(`Failed to restart stale pair hub at ${existingUrl}.`);
}

async function bootOrAttachHub(options: {
  hub: PairServerHandle;
  bindHost: string;
  port: number;
}): Promise<{ baseUrl: string; attached: boolean; restarted: boolean }> {
  await options.hub.prepare();
  try {
    const bound = await options.hub.listen();
    return { baseUrl: bound.url, attached: false, restarted: false };
  } catch (error) {
    if (!isAddrInUseError(error) || options.port === 0) {
      throw error;
    }
    const existingUrl = `http://${formatHostForUrl(options.bindHost)}:${options.port}`;
    const health = await probePairHealth(existingUrl);
    if (!health) {
      throw new Error(
        `Port ${options.port} on ${options.bindHost} is in use by another process that is not a pair hub.`,
        { cause: error },
      );
    }
    if (health.fingerprint === options.hub.fingerprint) {
      return { baseUrl: existingUrl, attached: true, restarted: false };
    }
    const stopped = await requestHubShutdown(existingUrl);
    if (!stopped) {
      throw new Error(
        `Running pair hub at ${existingUrl} has stale fingerprint "${health.fingerprint ?? "unknown"}" (expected "${options.hub.fingerprint}") and refused shutdown.`,
        { cause: error },
      );
    }
    const bound = await retryListenAfterShutdown(options.hub, existingUrl);
    return { baseUrl: bound.url, attached: false, restarted: true };
  }
}

function sendRelayPost(options: {
  readonly baseUrl: string;
  readonly event: string;
  readonly data: unknown;
}): void {
  const targetUrl = new URL("/api/system/broadcast", options.baseUrl);
  void fetch(targetUrl, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ event: options.event, data: options.data }),
    signal: AbortSignal.timeout(2_000),
  }).catch(() => undefined);
}

function subscribeSseRelay(
  hub: PairServerHandle,
  boot: DaemonBootResult,
): (() => void) | null {
  if (!boot.attached) return null;
  return hub.sse.subscribe((event, data) => {
    sendRelayPost({ baseUrl: boot.baseUrl, event, data });
  });
}

function shouldUseDaemon(
  options: StartPairMcpCliOptions,
  port: number,
  env: NodeJS.ProcessEnv,
): boolean {
  if (options.daemon !== undefined) return options.daemon;
  return (
    options.transport === undefined && port !== 0 && env.PAIR_HUB_DAEMON !== "0"
  );
}

async function startDaemonMcpCli(options: {
  readonly cliOptions: StartPairMcpCliOptions;
  readonly env: NodeJS.ProcessEnv;
  readonly stateDir: string;
  readonly baseUrl: string;
  readonly entrypoint: string;
}): Promise<StartedPairMcpCli> {
  const { cliOptions, env, stateDir, baseUrl, entrypoint } = options;
  const fp = await computeDaemonFingerprintContext({
    configDir: cliOptions.configDir,
    env,
    entrypoint,
    buildHash: cliOptions.buildHash,
    plugins: cliOptions.plugins,
    defaultPlugins: cliOptions.defaultPlugins,
    defaultPluginFactories: cliOptions.defaultPluginFactories,
    loadSettingsPlugins: cliOptions.loadSettingsPlugins,
  });
  const ensured = await ensureDaemonHub({
    baseUrl,
    expectedFingerprint: fp.expectedFingerprint,
    stateDir,
    configDir: cliOptions.configDir,
    env,
    entrypoint,
  });
  const ensureFreshDaemon = createEnsureFreshDaemon({
    baseUrl,
    stateDir,
    configDir: cliOptions.configDir,
    env,
    entrypoint,
    initialBuildHash: fp.initialBuildHash,
    buildHash: cliOptions.buildHash,
    computeExpectedFingerprint: fp.computeForBuildHash,
  });
  const remoteExecutor = createDaemonProxyExecutor({
    baseUrl: ensured.baseUrl,
    env,
    ensureFreshDaemon,
    getRpcToken: () => readHubStateFile(stateDir)?.rpcToken,
  });
  const mcpServer = createPairMcpServer({
    baseUrl: ensured.baseUrl,
    referencesDir: cliOptions.referencesDir,
    env,
    remoteExecutor,
  });

  const transport = cliOptions.transport ?? new StdioServerTransport();
  await mcpServer.connect(transport);

  let closed = false;
  const close = async (): Promise<void> => {
    if (closed) return;
    closed = true;
    await mcpServer.close();
  };

  return {
    mcpServer,
    baseUrl: ensured.baseUrl,
    attached: true,
    restarted: ensured.restarted,
    pid: ensured.pid,
    ensureFreshDaemon,
    close,
  };
}

export async function startPairMcpCli(
  options: StartPairMcpCliOptions = {},
): Promise<StartedPairMcpCli> {
  const env = options.env ?? process.env;
  const stateDir = options.stateDir ?? resolveStateDir(env);
  const configDir = options.configDir ?? resolveConfigDir(env);
  const { port, bindHost, publicHost, baseUrl } = resolveCliHubEndpoint(
    options,
    env,
  );
  const entrypoint = resolveDefaultEntrypoint(options.daemonEntrypoint);

  if (shouldUseDaemon(options, port, env)) {
    return startDaemonMcpCli({
      cliOptions: options,
      env,
      stateDir,
      baseUrl,
      entrypoint,
    });
  }

  const defaultPlugins = await instantiatePlugins({
    defaultPlugins: options.defaultPlugins,
    defaultPluginFactories: options.defaultPluginFactories,
    stateDir,
    configDir,
    env,
  });

  const hub = createPairServer({
    port,
    host: bindHost,
    publicHost,
    stateDir,
    configDir: options.configDir,
    env,
    buildHash: options.buildHash,
    plugins: options.plugins,
    defaultPlugins,
    loadSettingsPlugins: options.loadSettingsPlugins,
  });

  const boot = await bootOrAttachHub({ hub, bindHost, port });
  const stopRelay = subscribeSseRelay(hub, boot);
  const mcpServer = createPairMcpServer({
    hub,
    baseUrl: boot.baseUrl,
    referencesDir: options.referencesDir,
    env,
  });

  const transport = options.transport ?? new StdioServerTransport();
  await mcpServer.connect(transport);

  let closed = false;
  const close = async (): Promise<void> => {
    if (closed) return;
    closed = true;
    stopRelay?.();
    await mcpServer.close();
    await hub.close();
  };

  return {
    hub,
    mcpServer,
    baseUrl: boot.baseUrl,
    attached: boot.attached,
    restarted: boot.restarted,
    close,
  };
}
