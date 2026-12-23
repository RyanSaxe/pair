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
  computeHubFingerprint,
  createPairServer,
  getHubPackageVersion,
  loadConfiguredPlugins,
  loadMcpSettings,
  resolveConfigDir,
  resolveEffectiveBuildHash,
  resolveHubHost,
  resolveHubPort,
  resolveStateDir,
} from "@ryansaxe/pair-server";
import type {
  PairPluginFactory,
  PairServerHandle,
  PluginDescriptor,
} from "@ryansaxe/pair-server";
import { runRegisterCli, runSetupCli } from "@ryansaxe/pair-wake";
import { runPluginSubcommand } from "./cli-plugins.ts";
import { preflightDaemonEntrypoint } from "./daemon-preflight.ts";
import {
  checkHubDaemon,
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
  readonly hub?: PairServerHandle;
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
}): void {
  const payload = JSON.stringify({ event: options.event, data: options.data });
  const targetUrl = new URL("/api/system/broadcast", options.baseUrl);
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
  });
  req.on("error", () => undefined);
  req.end(payload);
}

function resolveDefaultEntrypoint(explicit: string | undefined): string {
  return explicit ?? process.argv[1] ?? fileURLToPath(import.meta.url);
}

interface DaemonBootResult {
  readonly baseUrl: string;
  readonly attached: boolean;
  readonly restarted: boolean;
  readonly pid?: number;
}

interface DaemonFingerprintContext {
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
    const defaultPlugins = await instantiateDefaultPlugins({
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

async function computeDaemonFingerprintContext(options: {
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
  if (!boot.attached) return null;
  return hub.sse.subscribe((event, data) => {
    sendRelayPost({ baseUrl: boot.baseUrl, event, data });
  });
}

async function startDaemonMcpCli(options: {
  readonly cliOptions: StartPairMcpCliOptions;
  readonly env: NodeJS.ProcessEnv;
  readonly stateDir: string;
  readonly bindHost: string;
  readonly port: number;
  readonly entrypoint: string;
}): Promise<StartedPairMcpCli> {
  const { cliOptions, env, stateDir, bindHost, port, entrypoint } = options;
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
  const baseUrl = `http://${formatHostForUrl(bindHost)}:${port}`;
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
  const { port, bindHost, publicHost } = resolveCliHubEndpoint(options, env);
  const useDaemon = shouldUseDaemon(options, port, env);
  const entrypoint = resolveDefaultEntrypoint(options.daemonEntrypoint);

  if (useDaemon) {
    return startDaemonMcpCli({
      cliOptions: options,
      env,
      stateDir,
      bindHost,
      port,
      entrypoint,
    });
  }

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

async function runRestartSubcommand(io: ResolvedCliIo): Promise<number> {
  const { port, bindHost } = resolveCliHubEndpoint({}, io.env);
  const baseUrl = `http://${formatHostForUrl(bindHost)}:${port}`;
  const stateDir = io.stateDir ?? resolveStateDir(io.env);
  const entrypoint = resolveDefaultEntrypoint(io.daemonEntrypoint);

  const fp = await computeDaemonFingerprintContext({
    configDir: io.configDir,
    env: io.env,
    entrypoint,
    defaultPluginFactories: io.defaultPluginFactories,
  });
  await preflightDaemonEntrypoint({
    entrypoint,
    env: io.configDir ? { ...io.env, PAIR_CONFIG_DIR: io.configDir } : io.env,
  });
  await stopDaemonHub({ baseUrl, stateDir });
  const ensured = await ensureDaemonHub({
    baseUrl,
    expectedFingerprint: fp.expectedFingerprint,
    stateDir,
    configDir: io.configDir,
    env: io.env,
    entrypoint,
  });
  const pidNote = ensured.pid === undefined ? "" : ` (PID ${ensured.pid})`;
  io.stdout(`Pair hub running at ${ensured.baseUrl}${pidNote}.`);
  return 0;
}

async function runHubSubcommand(
  args: readonly string[],
  io: ResolvedCliIo,
): Promise<number> {
  const common = {
    env: io.env,
    stateDir: io.stateDir,
    configDir: io.configDir,
    defaultPluginFactories: io.defaultPluginFactories,
    entrypoint: resolveDefaultEntrypoint(io.daemonEntrypoint),
  };
  if (args.includes("--check")) {
    await checkHubDaemon(common);
    return 0;
  }
  await runHubDaemon({
    ...common,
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
    return runSubcommandCatching(
      () => runHubSubcommand(argv.slice(1), io),
      io.stderr,
    );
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
      () =>
        runPluginSubcommand(argv.slice(1), {
          stdout: io.stdout,
          stderr: io.stderr,
          env: io.env,
          configDir: io.configDir,
          stateDir: io.stateDir,
          notifyRunningHub: () => notifyRunningHubIfPresent(io.env),
        }),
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
