#!/usr/bin/env node
import { mkdtempSync, rmSync } from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import type { Transport } from "@modelcontextprotocol/sdk/shared/transport.js";
import type { PairPlugin } from "@ryansaxe/pair-protocol";
import {
  addPluginToSettings,
  createPairServer,
  loadConfiguredPlugins,
  loadMcpSettings,
  removePluginFromSettings,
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
import { runRegisterCli, runSetupCli } from "@ryansaxe/pair-wake";
import {
  createEnsureFreshDaemon,
  ensureDaemonHub,
  formatHostForUrl,
  getDaemonStatus,
  probePairHealth,
  readHubStateFile,
  requestHubShutdown,
  resolveEnvWithHubUrl,
  resolveRealPath,
  runHubDaemon,
  stopDaemonHub,
} from "./daemon.ts";
import type { DaemonStatus } from "./daemon.ts";
import { createDaemonProxyExecutor } from "./daemon-rpc.ts";
import type { DaemonRpcExecutor } from "./daemon-rpc.ts";
import { createPairMcpServer, getMcpPackageVersion } from "./server.ts";

export {
  createEnsureFreshDaemon,
  ensureDaemonHub,
  getDaemonStatus,
  runHubDaemon,
  stopDaemonHub,
} from "./daemon.ts";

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
  readonly hub: PairServerHandle;
  readonly mcpServer: McpServer;
  readonly baseUrl: string;
  readonly attached: boolean;
  readonly restarted: boolean;
  readonly pid?: number;
  readonly ensureFreshDaemon?: (force?: boolean) => Promise<void>;
  readonly close: () => Promise<void>;
}

export interface PairMcpCliIo {
  readonly stdout?: (line: string) => void;
  readonly stderr?: (line: string) => void;
  readonly env?: NodeJS.ProcessEnv;
  readonly configDir?: string;
  readonly stateDir?: string;
  readonly defaultPluginFactories?: readonly PairPluginFactory[];
  readonly daemonEntrypoint?: string;
}

type ResolvedCliIo = Required<Pick<PairMcpCliIo, "stdout" | "stderr" | "env">> &
  Pick<
    PairMcpCliIo,
    "configDir" | "stateDir" | "defaultPluginFactories" | "daemonEntrypoint"
  >;

function isAddrInUseError(error: unknown): boolean {
  if (typeof error !== "object" || error === null) return false;
  if (!("code" in error)) return false;
  return error.code === "EADDRINUSE";
}

function resolveCliHubEndpoint(
  options: StartPairMcpCliOptions,
  env: NodeJS.ProcessEnv,
): { port: number; bindHost: string; publicHost?: string } {
  const effectiveEnv = resolveEnvWithHubUrl(env);
  const resolvedHost = resolveHubHost(effectiveEnv);
  return {
    port: options.port ?? resolveHubPort(effectiveEnv),
    bindHost: options.host ?? resolvedHost.bindHost,
    ...(resolvedHost.publicHost ? { publicHost: resolvedHost.publicHost } : {}),
  };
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

async function instantiateDefaultPlugins(options: {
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

function sendRelayPost(options: {
  readonly baseUrl: string;
  readonly event: string;
  readonly data: unknown;
  readonly onError?: () => void;
}): void {
  const payload = JSON.stringify({ event: options.event, data: options.data });
  const targetUrl = new URL("/api/system/broadcast", options.baseUrl);
  let errored = false;
  const triggerError = (): void => {
    if (errored) return;
    errored = true;
    options.onError?.();
  };
  const req = http.request(
    targetUrl,
    {
      method: "POST",
      timeout: 2_000,
      headers: {
        "content-type": "application/json",
        "content-length": Buffer.byteLength(payload),
      },
    },
    (res) => {
      res.resume();
    },
  );
  req.on("timeout", () => {
    req.destroy();
    triggerError();
  });
  req.on("error", triggerError);
  req.end(payload);
}

async function relaySseWithFreshDaemon(options: {
  readonly baseUrl: string;
  readonly event: string;
  readonly data: unknown;
  readonly ensureFreshDaemon: (force?: boolean) => Promise<void>;
}): Promise<void> {
  try {
    await options.ensureFreshDaemon();
  } catch {
    // Best-effort refresh; proceed to attempt relay.
  }
  sendRelayPost({
    baseUrl: options.baseUrl,
    event: options.event,
    data: options.data,
    onError: () => {
      void options
        .ensureFreshDaemon(true)
        .then(() => {
          sendRelayPost({
            baseUrl: options.baseUrl,
            event: options.event,
            data: options.data,
          });
        })
        .catch(() => {
          // Daemon could not be restarted; drop relay event.
        });
    },
  });
}

function resolveDefaultEntrypoint(explicit: string | undefined): string {
  return explicit ?? process.argv[1] ?? fileURLToPath(import.meta.url);
}

interface DaemonBootResult {
  readonly baseUrl: string;
  readonly attached: boolean;
  readonly restarted: boolean;
  readonly pid?: number;
  readonly ensureFreshDaemon?: (force?: boolean) => Promise<void>;
}

async function connectHubForMcp(options: {
  readonly hub: PairServerHandle;
  readonly useDaemon: boolean;
  readonly bindHost: string;
  readonly port: number;
  readonly stateDir: string;
  readonly configDir?: string;
  readonly env: NodeJS.ProcessEnv;
  readonly entrypoint: string;
  readonly buildHash?: string;
  readonly initialBuildHash: string;
}): Promise<DaemonBootResult> {
  if (!options.useDaemon) {
    return bootOrAttachHub({
      hub: options.hub,
      bindHost: options.bindHost,
      port: options.port,
    });
  }
  await options.hub.prepare();
  const baseUrl = `http://${formatHostForUrl(options.bindHost)}:${options.port}`;
  const ensured = await ensureDaemonHub({
    baseUrl,
    expectedFingerprint: options.hub.fingerprint,
    stateDir: options.stateDir,
    configDir: options.configDir,
    env: options.env,
    entrypoint: options.entrypoint,
  });
  const ensureFreshDaemon = createEnsureFreshDaemon({
    baseUrl,
    stateDir: options.stateDir,
    configDir: options.configDir,
    env: options.env,
    entrypoint: options.entrypoint,
    initialBuildHash: options.initialBuildHash,
    buildHash: options.buildHash,
    computeExpectedFingerprint: (nextHash) =>
      options.hub.plugins.computeFingerprint(options.hub.version, nextHash),
  });
  return {
    baseUrl: ensured.baseUrl,
    attached: true,
    restarted: ensured.restarted,
    pid: ensured.pid,
    ensureFreshDaemon,
  };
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

function subscribeSseRelay(
  hub: PairServerHandle,
  boot: DaemonBootResult,
): (() => void) | null {
  if (boot.ensureFreshDaemon) {
    const refresh = boot.ensureFreshDaemon;
    return hub.sse.subscribe((event, data) => {
      void relaySseWithFreshDaemon({
        baseUrl: boot.baseUrl,
        event,
        data,
        ensureFreshDaemon: refresh,
      });
    });
  }
  if (boot.attached) {
    return hub.sse.subscribe((event, data) => {
      sendRelayPost({ baseUrl: boot.baseUrl, event, data });
    });
  }
  return null;
}

function buildOptionalDaemonProxy(options: {
  readonly useDaemon: boolean;
  readonly boot: DaemonBootResult;
  readonly stateDir: string;
  readonly env: NodeJS.ProcessEnv;
}): DaemonRpcExecutor | undefined {
  if (!options.useDaemon || !options.boot.ensureFreshDaemon) return undefined;
  return createDaemonProxyExecutor({
    baseUrl: options.boot.baseUrl,
    env: options.env,
    ensureFreshDaemon: options.boot.ensureFreshDaemon,
    getRpcToken: () => readHubStateFile(options.stateDir)?.rpcToken,
  });
}

export async function startPairMcpCli(
  options: StartPairMcpCliOptions = {},
): Promise<StartedPairMcpCli> {
  const env = options.env ?? process.env;
  const stateDir = options.stateDir ?? resolveStateDir(env);
  const configDir = options.configDir ?? resolveConfigDir(env);
  const { port, bindHost, publicHost } = resolveCliHubEndpoint(options, env);
  const useDaemon = shouldUseDaemon(options, port, env);
  const entrypoint = resolveDefaultEntrypoint(options.daemonEntrypoint);
  const initialBuildHash = useDaemon
    ? resolveEffectiveBuildHash({
        buildHash: options.buildHash,
        env,
        entrypointPath: entrypoint,
      })
    : options.buildHash;

  const defaultPlugins = await instantiateDefaultPlugins({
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
    buildHash: initialBuildHash,
    plugins: options.plugins,
    defaultPlugins,
    loadSettingsPlugins: options.loadSettingsPlugins,
  });

  const boot = await connectHubForMcp({
    hub,
    useDaemon,
    bindHost,
    port,
    stateDir,
    configDir: options.configDir,
    env,
    entrypoint,
    buildHash: options.buildHash,
    initialBuildHash: hub.buildHash,
  });

  const remoteExecutor = buildOptionalDaemonProxy({
    useDaemon,
    boot,
    stateDir,
    env,
  });
  const stopRelay = remoteExecutor ? null : subscribeSseRelay(hub, boot);
  const mcpServer = createPairMcpServer({
    hub,
    baseUrl: boot.baseUrl,
    referencesDir: options.referencesDir,
    env,
    onBeforeToolCall: remoteExecutor ? undefined : boot.ensureFreshDaemon,
    remoteExecutor,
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
    pid: boot.pid,
    ensureFreshDaemon: boot.ensureFreshDaemon,
    close,
  };
}

export function shouldPrintHelp(argv: readonly string[]): boolean {
  return argv.includes("--help") || argv.includes("-h");
}

export function formatPairMcpHelp(): string {
  return [
    "Usage: pair-mcp [command] [options]",
    "",
    "Start the @ryansaxe/pair-mcp stdio server connected to a local pair hub,",
    "or manage the detached hub daemon and configured hub plugins.",
    "",
    "Commands:",
    "  setup [--check] [--cli CLI]  Install or inspect CLI wake hooks and listeners",
    "  register [--hook] [options]  Register the current agent process for wake",
    "  hub                          Run the standalone HTTP hub daemon",
    "  status [--json]              Show hub daemon status (exit 0 running, 1 stopped)",
    "  stop                         Stop the running hub daemon",
    "  restart                      Restart the hub daemon on the current build",
    "  plugin list                  List configured hub plugins in settings.json",
    "  plugin add <specifier>       Validate and enable a hub plugin package or path",
    "  plugin remove <specifier>    Remove a configured hub plugin from settings.json",
    "",
    "Options:",
    "  -h, --help                   Show this help message and exit",
    "  -v, --version                Show version and exit",
    "",
    "Environment variables:",
    "  PAIR_HUB_URL                 Hub HTTP URL fallback when host/port are unset",
    "  PAIR_HUB_PORT                Hub HTTP port (default: 4747)",
    "  PAIR_HUB_HOST                Hub bind host (default: 127.0.0.1)",
    "  PAIR_HUB_DAEMON              Set to 0 to run the hub in-process instead of as a daemon",
    "  PAIR_HUB_IDLE_SECONDS        Optional idle shutdown timeout for the hub daemon (default: 0)",
    "  PAIR_HOST                    Public host for phone URLs (non-loopback)",
    "  PAIR_WAKE                    Set to off to disable wake delivery and log to hub.log",
    "  PAIR_STATE_DIR               Override state directory",
    "  PAIR_CONFIG_DIR              Override config directory",
  ].join("\n");
}

async function notifyRunningHubIfPresent(
  env: NodeJS.ProcessEnv,
): Promise<boolean> {
  const { port, bindHost } = resolveCliHubEndpoint({}, env);
  if (port === 0) return false;
  const baseUrl = `http://${formatHostForUrl(bindHost)}:${port}`;
  const health = await probePairHealth(baseUrl, 500);
  if (!health) return false;
  return requestHubShutdown(baseUrl, 1000);
}

async function validatePluginSetBeforeAdd(options: {
  readonly specifiers: readonly string[];
  readonly stateDir: string;
  readonly configDir: string;
  readonly env: NodeJS.ProcessEnv;
}): Promise<void> {
  const loaded = await loadConfiguredPlugins({
    specifiers: options.specifiers,
    ctx: {
      stateDir: options.stateDir,
      configDir: options.configDir,
      env: options.env,
    },
  });
  const tmpDir = mkdtempSync(path.join(os.tmpdir(), "pair-plugin-validate-"));
  const tempHub = createPairServer({
    port: 0,
    host: "127.0.0.1",
    stateDir: path.join(tmpDir, "state"),
    configDir: path.join(tmpDir, "config"),
    env: options.env,
    loadSettingsPlugins: false,
    heartbeatMs: 0,
  });
  try {
    await tempHub.prepare();
    for (const entry of loaded) {
      await tempHub.plugins.registerPlugin(entry.plugin, {
        specifier: entry.specifier,
      });
    }
  } finally {
    await tempHub.close();
    rmSync(tmpDir, { recursive: true, force: true });
  }
}

function isRelativePluginPath(specifier: string): boolean {
  if (specifier.startsWith("file://") || path.isAbsolute(specifier)) {
    return false;
  }
  if (specifier.startsWith("@")) return false;
  return (
    specifier.startsWith(".") ||
    specifier.includes("/") ||
    specifier.includes("\\")
  );
}

function normalizePluginSpecifier(raw: string): string {
  const trimmed = raw.trim();
  return isRelativePluginPath(trimmed)
    ? path.resolve(process.cwd(), trimmed)
    : trimmed;
}

function formatPluginAddValidationError(
  error: unknown,
  specifier: string,
): Error {
  const raw = error instanceof Error ? error.message : String(error);
  const removeHint = `Run "pair-mcp plugin remove ${specifier}" to disable it.`;
  const cleaned = raw.replace(removeHint, "").trim();
  return new Error(
    `${cleaned} Plugin "${specifier}" failed validation and was not saved.`,
    { cause: error },
  );
}

async function runPluginAdd(
  specifier: string | undefined,
  io: ResolvedCliIo,
): Promise<number> {
  if (!specifier?.trim()) {
    io.stderr("Usage: pair-mcp plugin add <specifier>");
    return 1;
  }
  const normalized = normalizePluginSpecifier(specifier);
  const current = loadMcpSettings({ configDir: io.configDir, env: io.env });
  const alreadyConfigured = current.plugins.includes(normalized);
  const candidateList = alreadyConfigured
    ? current.plugins
    : [...current.plugins, normalized];
  try {
    await validatePluginSetBeforeAdd({
      specifiers: candidateList,
      stateDir: io.stateDir ?? resolveStateDir(io.env),
      configDir: io.configDir ?? resolveConfigDir(io.env),
      env: io.env,
    });
  } catch (error) {
    throw alreadyConfigured
      ? error
      : formatPluginAddValidationError(error, normalized);
  }
  const { added } = addPluginToSettings(normalized, {
    configDir: io.configDir,
    env: io.env,
  });
  const signaled = await notifyRunningHubIfPresent(io.env);
  const restartNote = signaled ? " (signaled running hub to restart)" : "";
  io.stdout(
    added
      ? `Added plugin "${normalized}"${restartNote}`
      : `Plugin "${normalized}" is already configured${restartNote}`,
  );
  return 0;
}

async function resolveConfiguredPluginById(
  pluginId: string,
  io: ResolvedCliIo,
): Promise<string | null> {
  const settings = loadMcpSettings({ configDir: io.configDir, env: io.env });
  if (settings.plugins.length === 0) return null;
  const ctx = {
    stateDir: io.stateDir ?? resolveStateDir(io.env),
    configDir: io.configDir ?? resolveConfigDir(io.env),
    env: io.env,
  };
  for (const configured of settings.plugins) {
    try {
      const loaded = await loadConfiguredPlugins({
        specifiers: [configured],
        ctx,
      });
      if (loaded[0]?.plugin.id === pluginId) return configured;
    } catch {
      // Ignore broken plugins when scanning for an ID match.
    }
  }
  return null;
}

async function runPluginRemove(
  specifier: string | undefined,
  io: ResolvedCliIo,
): Promise<number> {
  if (!specifier?.trim()) {
    io.stderr("Usage: pair-mcp plugin remove <specifier-or-id>");
    return 1;
  }
  const trimmed = specifier.trim();
  const normalized = normalizePluginSpecifier(trimmed);
  let target = trimmed;
  let { removed } = removePluginFromSettings(trimmed, {
    configDir: io.configDir,
    env: io.env,
  });
  if (!removed && normalized !== trimmed) {
    target = normalized;
    ({ removed } = removePluginFromSettings(normalized, {
      configDir: io.configDir,
      env: io.env,
    }));
  }
  if (!removed) {
    const matchedById = await resolveConfiguredPluginById(trimmed, io);
    if (matchedById) {
      target = matchedById;
      ({ removed } = removePluginFromSettings(matchedById, {
        configDir: io.configDir,
        env: io.env,
      }));
    }
  }
  if (!removed) {
    io.stderr(`Plugin "${trimmed}" is not configured.`);
    return 1;
  }
  const signaled = await notifyRunningHubIfPresent(io.env);
  const restartNote = signaled ? " (signaled running hub to restart)" : "";
  io.stdout(`Removed plugin "${target}"${restartNote}`);
  return 0;
}

async function runPluginSubcommand(
  rest: readonly string[],
  io: ResolvedCliIo,
): Promise<number> {
  const [action, specifier] = rest;
  if (action === "list") {
    const settings = loadMcpSettings({ configDir: io.configDir, env: io.env });
    if (settings.plugins.length === 0) {
      io.stdout("No plugins configured.");
      return 0;
    }
    for (const entry of settings.plugins) {
      io.stdout(entry);
    }
    return 0;
  }
  if (action === "add") {
    return runPluginAdd(specifier, io);
  }
  if (action === "remove") {
    return runPluginRemove(specifier, io);
  }
  io.stderr(
    "Usage: pair-mcp plugin <list | add <specifier> | remove <specifier>>",
  );
  return 1;
}

function formatUptimeMs(uptimeMs: number): string {
  const seconds = Math.floor(uptimeMs / 1000);
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.floor(seconds / 60);
  const remSeconds = seconds % 60;
  if (minutes < 60) return `${minutes}m ${remSeconds}s`;
  const hours = Math.floor(minutes / 60);
  const remMinutes = minutes % 60;
  return `${hours}h ${remMinutes}m`;
}

function formatStatusLines(status: DaemonStatus): string[] {
  if (!status.running) {
    return [`Pair hub: stopped (${status.baseUrl})`];
  }
  const lines: string[] = ["Pair hub: running", `URL: ${status.baseUrl}`];
  if (status.pid !== undefined) lines.push(`PID: ${status.pid}`);
  if (status.version) lines.push(`Version: ${status.version}`);
  if (status.buildHash) lines.push(`Build: ${status.buildHash}`);
  if (status.fingerprint) lines.push(`Fingerprint: ${status.fingerprint}`);
  const pluginList =
    status.plugins.length > 0 ? status.plugins.join(", ") : "(none)";
  lines.push(`Plugins: ${pluginList}`);
  if (status.uptimeMs !== undefined) {
    lines.push(`Uptime: ${formatUptimeMs(status.uptimeMs)}`);
  }
  return lines;
}

async function runStatusSubcommand(
  rest: readonly string[],
  io: ResolvedCliIo,
): Promise<number> {
  const asJson = rest.includes("--json");
  const { port, bindHost } = resolveCliHubEndpoint({}, io.env);
  const baseUrl = `http://${formatHostForUrl(bindHost)}:${port}`;
  const stateDir = io.stateDir ?? resolveStateDir(io.env);
  const status = await getDaemonStatus({ baseUrl, stateDir });
  if (asJson) {
    io.stdout(JSON.stringify(status, null, 2));
  } else {
    for (const line of formatStatusLines(status)) {
      io.stdout(line);
    }
  }
  return status.running ? 0 : 1;
}

async function runStopSubcommand(io: ResolvedCliIo): Promise<number> {
  const { port, bindHost } = resolveCliHubEndpoint({}, io.env);
  const baseUrl = `http://${formatHostForUrl(bindHost)}:${port}`;
  const stateDir = io.stateDir ?? resolveStateDir(io.env);
  const result = await stopDaemonHub({ baseUrl, stateDir });
  if (!result.wasRunning) {
    io.stdout(`Pair hub is not running (${baseUrl}).`);
    return 0;
  }
  const pidNote = result.pid === undefined ? "" : ` (PID ${result.pid})`;
  io.stdout(`Stopped pair hub at ${baseUrl}${pidNote}.`);
  return 0;
}

async function computeExpectedDaemonFingerprint(
  io: ResolvedCliIo,
  entrypoint: string,
): Promise<string> {
  const stateDir = io.stateDir ?? resolveStateDir(io.env);
  const configDir = io.configDir ?? resolveConfigDir(io.env);
  const defaultPlugins = await instantiateDefaultPlugins({
    defaultPluginFactories: io.defaultPluginFactories,
    stateDir,
    configDir,
    env: io.env,
  });
  const buildHash = resolveEffectiveBuildHash({
    env: io.env,
    entrypointPath: entrypoint,
  });
  const tempHub = createPairServer({
    port: 0,
    host: "127.0.0.1",
    stateDir,
    configDir: io.configDir,
    env: io.env,
    buildHash,
    defaultPlugins,
  });
  try {
    await tempHub.prepare();
    return tempHub.fingerprint;
  } finally {
    await tempHub.close();
  }
}

async function runRestartSubcommand(io: ResolvedCliIo): Promise<number> {
  const { port, bindHost } = resolveCliHubEndpoint({}, io.env);
  const baseUrl = `http://${formatHostForUrl(bindHost)}:${port}`;
  const stateDir = io.stateDir ?? resolveStateDir(io.env);
  const entrypoint = resolveDefaultEntrypoint(io.daemonEntrypoint);

  await stopDaemonHub({ baseUrl, stateDir });
  const expectedFingerprint = await computeExpectedDaemonFingerprint(
    io,
    entrypoint,
  );
  const ensured = await ensureDaemonHub({
    baseUrl,
    expectedFingerprint,
    stateDir,
    configDir: io.configDir,
    env: io.env,
    entrypoint,
  });
  const pidNote = ensured.pid === undefined ? "" : ` (PID ${ensured.pid})`;
  io.stdout(`Pair hub running at ${ensured.baseUrl}${pidNote}.`);
  return 0;
}

async function runHubSubcommand(io: ResolvedCliIo): Promise<number> {
  await runHubDaemon({
    env: io.env,
    stateDir: io.stateDir,
    configDir: io.configDir,
    defaultPluginFactories: io.defaultPluginFactories,
    entrypoint: resolveDefaultEntrypoint(io.daemonEntrypoint),
    onLog: (line) => io.stderr(line),
  });
  return 0;
}

function attachStdioShutdown(started: StartedPairMcpCli): void {
  let shuttingDown = false;
  const shutdown = (): void => {
    if (shuttingDown) return;
    shuttingDown = true;
    void started.close().finally(() => {
      process.exit(0);
    });
  };
  process.once("SIGINT", shutdown);
  process.once("SIGTERM", shutdown);
  if (process.stdin.readableEnded) {
    shutdown();
    return;
  }
  process.stdin.once("end", shutdown);
  process.stdin.once("close", shutdown);
}

function isVersionRequest(argv: readonly string[]): boolean {
  return argv.length === 1 && (argv[0] === "--version" || argv[0] === "-v");
}

async function runSubcommandCatching(
  task: () => Promise<number>,
  stderr: (line: string) => void,
): Promise<number> {
  try {
    return await task();
  } catch (error) {
    stderr(error instanceof Error ? error.message : String(error));
    return 1;
  }
}

async function dispatchSubcommand(
  argv: readonly string[],
  io: ResolvedCliIo,
): Promise<number | null> {
  const command = argv[0];
  if (command === "hub") {
    return runSubcommandCatching(() => runHubSubcommand(io), io.stderr);
  }
  if (command === "status") {
    return runSubcommandCatching(
      () => runStatusSubcommand(argv.slice(1), io),
      io.stderr,
    );
  }
  if (command === "stop") {
    return runSubcommandCatching(() => runStopSubcommand(io), io.stderr);
  }
  if (command === "restart") {
    return runSubcommandCatching(() => runRestartSubcommand(io), io.stderr);
  }
  if (command === "setup") {
    return runSetupCli(argv.slice(1), {
      stdout: io.stdout,
      stderr: io.stderr,
      env: io.env,
      programName: "pair-mcp",
    });
  }
  if (command === "register") {
    return runRegisterCli(argv.slice(1), {
      stdout: io.stdout,
      stderr: io.stderr,
      env: io.env,
      stateDir: io.stateDir,
      programName: "pair-mcp",
    });
  }
  if (command === "plugin") {
    return runSubcommandCatching(
      () => runPluginSubcommand(argv.slice(1), io),
      io.stderr,
    );
  }
  return null;
}

function isTopLevelHelpRequest(argv: readonly string[]): boolean {
  if (argv[0] === "setup" || argv[0] === "register") return false;
  return shouldPrintHelp(argv);
}

export async function runPairMcpCli(
  argv: readonly string[],
  io: PairMcpCliIo = {},
): Promise<number> {
  const resolvedIo: ResolvedCliIo = {
    stdout: io.stdout ?? ((line: string) => process.stdout.write(`${line}\n`)),
    stderr: io.stderr ?? ((line: string) => process.stderr.write(`${line}\n`)),
    env: io.env ?? process.env,
    configDir: io.configDir,
    stateDir: io.stateDir,
    defaultPluginFactories: io.defaultPluginFactories,
    daemonEntrypoint: io.daemonEntrypoint,
  };

  if (isTopLevelHelpRequest(argv)) {
    resolvedIo.stdout(formatPairMcpHelp());
    return 0;
  }
  if (isVersionRequest(argv)) {
    resolvedIo.stdout(getMcpPackageVersion());
    return 0;
  }

  const subcommandResult = await dispatchSubcommand(argv, resolvedIo);
  if (subcommandResult !== null) {
    return subcommandResult;
  }

  if (argv.length > 0) {
    resolvedIo.stderr(
      `Unknown command or option "${argv[0]}". Run "pair-mcp --help" for usage.`,
    );
    return 1;
  }

  const started = await startPairMcpCli({
    env: resolvedIo.env,
    configDir: resolvedIo.configDir,
    stateDir: resolvedIo.stateDir,
    defaultPluginFactories: resolvedIo.defaultPluginFactories,
    daemonEntrypoint: resolvedIo.daemonEntrypoint,
  });
  attachStdioShutdown(started);
  return 0;
}

function isDirectEntrypoint(): boolean {
  const entry = process.argv[1];
  if (!entry) return false;
  return (
    resolveRealPath(entry) === resolveRealPath(fileURLToPath(import.meta.url))
  );
}

if (isDirectEntrypoint()) {
  void runPairMcpCli(process.argv.slice(2))
    .then((code) => {
      if (code !== 0) process.exit(code);
    })
    .catch((error: unknown) => {
      const message = error instanceof Error ? error.message : String(error);
      process.stderr.write(`@ryansaxe/pair-mcp failed to start: ${message}\n`);
      process.exit(1);
    });
}
