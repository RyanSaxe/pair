import { randomBytes } from "node:crypto";
import path from "node:path";
import type { PairPlugin } from "@ryansaxe/pair-protocol";
import {
  createPairServer,
  resolveConfigDir,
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
  instantiatePlugins,
  removeOwnHubStateFile,
  resolveEnvWithHubUrl,
  resolveRealPath,
} from "./daemon-health.ts";
import type { HubStateFile } from "./daemon-health.ts";
import { createDaemonMcpRpcHandler } from "./daemon-rpc.ts";

export {
  HealthResponseSchema,
  HubStateFileSchema,
  formatHostForUrl,
  getDaemonStatus,
  instantiatePlugins,
  probePairHealth,
  readHubStateFile,
  requestHubShutdown,
  resolveEnvWithHubUrl,
  resolveRealPath,
  stopDaemonHub,
} from "./daemon-health.ts";
export type {
  DaemonStatus,
  DaemonStatusOptions,
  HubHealthInfo,
  HubStateFile,
  StopDaemonHubOptions,
  StopDaemonHubResult,
} from "./daemon-health.ts";
export { createEnsureFreshDaemon, ensureDaemonHub } from "./daemon-ensure.ts";
export type {
  EnsureDaemonHubOptions,
  EnsureDaemonHubResult,
  EnsureFreshDaemonOptions,
} from "./daemon-ensure.ts";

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
