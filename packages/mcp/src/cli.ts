#!/usr/bin/env node
import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import type { Transport } from "@modelcontextprotocol/sdk/shared/transport.js";
import type { PairPlugin } from "@ryansaxe/pair-protocol";
import {
  addPluginToSettings,
  createPairServer,
  formatHostForUrl,
  loadConfiguredPlugins,
  loadMcpSettings,
  removePluginFromSettings,
  resolveConfigDir,
  resolveHubHost,
  resolveHubPort,
  resolveStateDir,
} from "@ryansaxe/pair-server";
import type {
  PairPluginFactory,
  PairServerHandle,
} from "@ryansaxe/pair-server";
import {
  resolveRealPath,
  runRegisterCli,
  runSetupCli,
} from "@ryansaxe/pair-wake";
import {
  checkHubDaemon,
  computeDaemonFingerprintContext,
  createEnsureFreshDaemon,
  ensureDaemonHub,
  getDaemonStatus,
  instantiatePlugins,
  preflightDaemonEntrypoint,
  probePairHealth,
  readHubStateFile,
  requestHubShutdown,
  resolveEnvWithHubUrl,
  restartDaemonHub,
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
  readonly daemonArgs?: readonly string[];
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
  readonly daemonArgs?: readonly string[];
}

type ResolvedCliIo = Required<Pick<PairMcpCliIo, "stdout" | "stderr" | "env">> &
  Omit<PairMcpCliIo, "stdout" | "stderr" | "env">;

export const shouldPrintHelp = (argv: readonly string[]): boolean =>
  argv.includes("--help") || argv.includes("-h");

export const formatPairMcpHelp = (): string =>
  `Usage: pair-mcp [command] [options]

Start the @ryansaxe/pair-mcp stdio server connected to a local pair hub,
or manage the detached hub daemon and configured hub plugins.

Commands:
  setup [--check] [--cli CLI]  Configure CLI wake hooks and MCP server entry
  register [--hook] [options]  Register the current agent process for wake
  hub                          Run the standalone HTTP hub daemon
  status [--json]              Show hub daemon status (exit 0 running, 1 stopped)
  stop                         Stop the running hub daemon
  restart                      Restart the hub daemon on the current build
  plugin list                  List configured hub plugins in settings.json
  plugin add <specifier>       Validate and enable a hub plugin package or path
  plugin remove <specifier>    Remove a configured hub plugin from settings.json

Options:
  -h, --help                   Show this help message and exit
  -v, --version                Show version and exit

Environment variables:
  PAIR_HUB_URL                 Hub HTTP URL fallback when host/port are unset
  PAIR_HUB_PORT                Hub HTTP port (default: 4747)
  PAIR_HUB_HOST                Hub bind host (default: 127.0.0.1)
  PAIR_HUB_DAEMON              Set to 0 to run the hub in-process instead of as a daemon
  PAIR_HUB_IDLE_SECONDS        Optional idle shutdown timeout for the hub daemon (default: 0)
  PAIR_HOST                    Public host for phone URLs (non-loopback)
  PAIR_WAKE                    Set to off to disable wake delivery and log to hub.log
  PAIR_STATE_DIR               Override state directory
  PAIR_CONFIG_DIR              Override config directory`;

function resolveCliHubEndpoint(
  options: Pick<StartPairMcpCliOptions, "port" | "host">,
  env: NodeJS.ProcessEnv,
  stateDir?: string,
) {
  const effectiveEnv = resolveEnvWithHubUrl(env);
  const { bindHost: envHost, publicHost } = resolveHubHost(effectiveEnv);
  const port = options.port ?? resolveHubPort(effectiveEnv);
  const bindHost = options.host ?? envHost;
  const running = stateDir ? readHubStateFile(stateDir) : null;
  const baseUrl =
    running?.port === port && running.url
      ? running.url
      : `http://${formatHostForUrl(bindHost)}:${port}`;
  return { port, bindHost, baseUrl, ...(publicHost ? { publicHost } : {}) };
}

const resolveDefaultEntrypoint = (explicit: string | undefined): string =>
  explicit ?? process.argv[1] ?? fileURLToPath(import.meta.url);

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

function onceClose(fn: () => Promise<void>): () => Promise<void> {
  let closed = false;
  return async () => {
    if (closed) return;
    closed = true;
    await fn();
  };
}

async function startDaemonMcpCli(
  cliOptions: StartPairMcpCliOptions,
  env: NodeJS.ProcessEnv,
  resolved: { stateDir: string; baseUrl: string; entrypoint: string },
): Promise<StartedPairMcpCli> {
  const { stateDir, baseUrl, entrypoint } = resolved;
  const fp = await computeDaemonFingerprintContext({
    ...cliOptions,
    env,
    entrypoint,
  });
  const shared = {
    baseUrl,
    stateDir,
    configDir: cliOptions.configDir,
    env,
    entrypoint,
    daemonArgs: cliOptions.daemonArgs,
  };
  const ensured = await ensureDaemonHub({
    ...shared,
    expectedFingerprint: fp.expectedFingerprint,
  });
  const ensureFreshDaemon = createEnsureFreshDaemon({
    ...shared,
    initialBuildHash: fp.initialBuildHash,
    buildHash: cliOptions.buildHash,
    computeExpectedFingerprint: fp.computeForBuildHash,
  });
  const mcpServer = createPairMcpServer({
    baseUrl: ensured.baseUrl,
    referencesDir: cliOptions.referencesDir,
    env,
    remoteExecutor: createDaemonProxyExecutor({
      baseUrl: ensured.baseUrl,
      env,
      ensureFreshDaemon,
      getRpcToken: () => readHubStateFile(stateDir)?.rpcToken,
    }),
  });
  await mcpServer.connect(cliOptions.transport ?? new StdioServerTransport());
  return {
    mcpServer,
    baseUrl: ensured.baseUrl,
    attached: true,
    restarted: ensured.restarted,
    pid: ensured.pid,
    ensureFreshDaemon,
    close: onceClose(() => mcpServer.close()),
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
    stateDir,
  );
  const entrypoint = resolveDefaultEntrypoint(options.daemonEntrypoint);
  if (shouldUseDaemon(options, port, env)) {
    return startDaemonMcpCli(options, env, { stateDir, baseUrl, entrypoint });
  }
  const hub = createPairServer({
    ...options,
    port,
    host: bindHost,
    publicHost,
    stateDir,
    env,
    defaultPlugins: await instantiatePlugins({
      ...options,
      stateDir,
      configDir,
      env,
    }),
  });
  await hub.prepare();
  const bound = await hub.listen();
  const mcpServer = createPairMcpServer({
    hub,
    baseUrl: bound.url,
    referencesDir: options.referencesDir,
    env,
  });
  await mcpServer.connect(options.transport ?? new StdioServerTransport());
  return {
    hub,
    mcpServer,
    baseUrl: bound.url,
    attached: false,
    restarted: false,
    close: onceClose(async () => {
      await mcpServer.close();
      await hub.close();
    }),
  };
}

const pluginLoadCtx = (io: ResolvedCliIo) => ({
  stateDir: io.stateDir ?? resolveStateDir(io.env),
  configDir: io.configDir ?? resolveConfigDir(io.env),
  env: io.env,
});

async function validatePluginSetBeforeAdd(
  specifiers: readonly string[],
  io: ResolvedCliIo,
): Promise<void> {
  const loaded = await loadConfiguredPlugins({
    specifiers,
    ctx: pluginLoadCtx(io),
  });
  const tmpDir = mkdtempSync(path.join(os.tmpdir(), "pair-plugin-validate-"));
  const tempHub = createPairServer({
    port: 0,
    host: "127.0.0.1",
    stateDir: path.join(tmpDir, "state"),
    configDir: path.join(tmpDir, "config"),
    env: io.env,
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

function normalizePluginSpecifier(raw: string): string {
  const t = raw.trim();
  const isRelative =
    !t.startsWith("file://") &&
    !path.isAbsolute(t) &&
    !t.startsWith("@") &&
    (t.startsWith(".") || t.includes("/") || t.includes("\\"));
  return isRelative ? path.resolve(process.cwd(), t) : t;
}

async function loadPluginIdSafe(
  specifier: string,
  io: ResolvedCliIo,
): Promise<string | null> {
  try {
    const loaded = await loadConfiguredPlugins({
      specifiers: [specifier],
      ctx: pluginLoadCtx(io),
    });
    return loaded[0]?.plugin.id ?? null;
  } catch {
    return null;
  }
}

async function resolveConfiguredPluginById(
  pluginId: string,
  io: ResolvedCliIo,
): Promise<string | null> {
  const settings = loadMcpSettings({ configDir: io.configDir, env: io.env });
  for (const configured of settings.plugins) {
    if ((await loadPluginIdSafe(configured, io)) === pluginId) {
      return configured;
    }
  }
  return null;
}

const wrapPluginValidationError = (
  error: unknown,
  normalized: string,
): Error => {
  const raw = error instanceof Error ? error.message : String(error);
  const cleaned = raw
    .replace(`Run "pair-mcp plugin remove ${normalized}" to disable it.`, "")
    .trim();
  return new Error(
    `${cleaned} Plugin "${normalized}" failed validation and was not saved.`,
    { cause: error },
  );
};

async function runPluginAdd(
  specifier: string | undefined,
  io: ResolvedCliIo,
): Promise<number> {
  if (!specifier?.trim()) {
    io.stderr("Usage: pair-mcp plugin add <specifier>");
    return 1;
  }
  const normalized = normalizePluginSpecifier(specifier);
  const settingsOpts = { configDir: io.configDir, env: io.env };
  const current = loadMcpSettings(settingsOpts);
  const exists = current.plugins.includes(normalized);
  try {
    await validatePluginSetBeforeAdd(
      exists ? current.plugins : [...current.plugins, normalized],
      io,
    );
  } catch (error) {
    throw exists ? error : wrapPluginValidationError(error, normalized);
  }
  const { added } = addPluginToSettings(normalized, settingsOpts);
  const note = (await restartRunningHubIfPresent(io))
    ? " (restarted running hub)"
    : "";
  io.stdout(
    added
      ? `Added plugin "${normalized}"${note}`
      : `Plugin "${normalized}" is already configured${note}`,
  );
  return 0;
}

async function removeConfiguredPlugin(
  trimmed: string,
  io: ResolvedCliIo,
): Promise<string | null> {
  const opts = { configDir: io.configDir, env: io.env };
  const normalized = normalizePluginSpecifier(trimmed);
  for (const candidate of new Set([trimmed, normalized])) {
    if (removePluginFromSettings(candidate, opts).removed) return candidate;
  }
  const matched = await resolveConfiguredPluginById(trimmed, io);
  return matched && removePluginFromSettings(matched, opts).removed
    ? matched
    : null;
}

async function runPluginRemove(
  specifier: string | undefined,
  io: ResolvedCliIo,
): Promise<number> {
  const trimmed = specifier?.trim();
  if (!trimmed) {
    io.stderr("Usage: pair-mcp plugin remove <specifier-or-id>");
    return 1;
  }
  const target = await removeConfiguredPlugin(trimmed, io);
  if (!target) {
    io.stderr(`Plugin "${trimmed}" is not configured.`);
    return 1;
  }
  const note = (await restartRunningHubIfPresent(io))
    ? " (restarted running hub)"
    : "";
  io.stdout(`Removed plugin "${target}"${note}`);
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
      const id = await loadPluginIdSafe(entry, io);
      io.stdout(id ? `${id}  ${entry}` : entry);
    }
    return 0;
  }
  if (action === "add") return runPluginAdd(specifier, io);
  if (action === "remove") return runPluginRemove(specifier, io);
  io.stderr(
    "Usage: pair-mcp plugin <list | add <specifier> | remove <specifier>>",
  );
  return 1;
}

const resolveCliTarget = (io: ResolvedCliIo) => {
  const stateDir = io.stateDir ?? resolveStateDir(io.env);
  return {
    ...resolveCliHubEndpoint({}, io.env, stateDir),
    stateDir,
    entrypoint: resolveDefaultEntrypoint(io.daemonEntrypoint),
  };
};

async function restartDaemonForIo(io: ResolvedCliIo, preflight: boolean) {
  const { baseUrl, stateDir, entrypoint } = resolveCliTarget(io);
  const fp = await computeDaemonFingerprintContext({
    configDir: io.configDir,
    env: io.env,
    entrypoint,
    defaultPluginFactories: io.defaultPluginFactories,
  });
  if (preflight) {
    await preflightDaemonEntrypoint({
      entrypoint,
      daemonArgs: io.daemonArgs,
      env: io.configDir ? { ...io.env, PAIR_CONFIG_DIR: io.configDir } : io.env,
    });
  }
  return restartDaemonHub({
    baseUrl,
    expectedFingerprint: fp.expectedFingerprint,
    stateDir,
    configDir: io.configDir,
    env: io.env,
    entrypoint,
    daemonArgs: io.daemonArgs,
  });
}

async function restartRunningHubIfPresent(io: ResolvedCliIo): Promise<boolean> {
  const target = resolveCliTarget(io);
  if (target.port === 0 || !(await probePairHealth(target.baseUrl, 500))) {
    return false;
  }
  if (io.env.PAIR_HUB_DAEMON === "0") {
    return requestHubShutdown(target.baseUrl, 1000);
  }
  await restartDaemonForIo(io, false);
  return true;
}

function formatUptimeMs(uptimeMs: number): string {
  const s = Math.floor(uptimeMs / 1000);
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  return m < 60 ? `${m}m ${s % 60}s` : `${Math.floor(m / 60)}h ${m % 60}m`;
}

function formatStatusLines(status: DaemonStatus): string[] {
  if (!status.running) return [`Pair hub: stopped (${status.baseUrl})`];
  return [
    "Pair hub: running",
    `URL: ${status.baseUrl}`,
    status.pid === undefined ? "" : `PID: ${status.pid}`,
    status.version ? `Version: ${status.version}` : "",
    status.buildHash ? `Build: ${status.buildHash}` : "",
    status.fingerprint ? `Fingerprint: ${status.fingerprint}` : "",
    `Plugins: ${status.plugins.length > 0 ? status.plugins.join(", ") : "(none)"}`,
    status.uptimeMs === undefined
      ? ""
      : `Uptime: ${formatUptimeMs(status.uptimeMs)}`,
  ].filter(Boolean);
}

async function runStatusSubcommand(
  rest: readonly string[],
  io: ResolvedCliIo,
): Promise<number> {
  const { baseUrl, stateDir } = resolveCliTarget(io);
  const status = await getDaemonStatus({ baseUrl, stateDir });
  if (rest.includes("--json")) {
    const safeState = status.stateFile
      ? (({ rpcToken: _r, ...f }) => f)(status.stateFile)
      : null;
    io.stdout(JSON.stringify({ ...status, stateFile: safeState }, null, 2));
  } else {
    for (const line of formatStatusLines(status)) io.stdout(line);
  }
  return status.running ? 0 : 1;
}

const fmtPid = (pid: number | undefined): string =>
  pid === undefined ? "" : ` (PID ${pid})`;

async function runStopSubcommand(io: ResolvedCliIo): Promise<number> {
  const { baseUrl, stateDir } = resolveCliTarget(io);
  const res = await stopDaemonHub({ baseUrl, stateDir });
  io.stdout(
    res.wasRunning
      ? `Stopped pair hub at ${baseUrl}${fmtPid(res.pid)}.`
      : `Pair hub is not running (${baseUrl}).`,
  );
  return 0;
}

async function runRestartSubcommand(io: ResolvedCliIo): Promise<number> {
  const ensured = await restartDaemonForIo(io, true);
  io.stdout(`Pair hub running at ${ensured.baseUrl}${fmtPid(ensured.pid)}.`);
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
  if (args.includes("--check")) await checkHubDaemon(common);
  else await runHubDaemon({ ...common, onLog: (line) => io.stderr(line) });
  return 0;
}

async function runCatching(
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

function dispatchSubcommand(
  argv: readonly string[],
  io: ResolvedCliIo,
): Promise<number> | null {
  const [command, ...rest] = argv;
  const wrapped: Readonly<Record<string, () => Promise<number>>> = {
    hub: () => runHubSubcommand(rest, io),
    status: () => runStatusSubcommand(rest, io),
    stop: () => runStopSubcommand(io),
    restart: () => runRestartSubcommand(io),
    plugin: () => runPluginSubcommand(rest, io),
  };
  const task = command ? wrapped[command] : undefined;
  if (task) return runCatching(task, io.stderr);
  if (command === "setup") {
    return runSetupCli(rest, {
      stdout: io.stdout,
      stderr: io.stderr,
      env: io.env,
      programName: "pair-mcp",
      mcpServer: { name: "pair", command: "pair-mcp", args: [] },
    });
  }
  if (command === "register") {
    return runRegisterCli(rest, {
      stdout: io.stdout,
      stderr: io.stderr,
      env: io.env,
      stateDir: io.stateDir,
      programName: "pair-mcp",
    });
  }
  return null;
}

function attachStdioShutdown(started: StartedPairMcpCli): void {
  let shuttingDown = false;
  const shutdown = (): void => {
    if (shuttingDown) return;
    shuttingDown = true;
    void started.close().finally(() => process.exit(0));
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

const isTopLevelHelp = (argv: readonly string[]): boolean =>
  argv[0] !== "setup" && argv[0] !== "register" && shouldPrintHelp(argv);

const isVersionFlag = (argv: readonly string[]): boolean =>
  argv.length === 1 && (argv[0] === "--version" || argv[0] === "-v");

export async function runPairMcpCli(
  argv: readonly string[],
  io: PairMcpCliIo = {},
): Promise<number> {
  const resolvedIo: ResolvedCliIo = {
    ...io,
    stdout: io.stdout ?? ((line: string) => process.stdout.write(`${line}\n`)),
    stderr: io.stderr ?? ((line: string) => process.stderr.write(`${line}\n`)),
    env: io.env ?? process.env,
  };
  if (isTopLevelHelp(argv)) {
    resolvedIo.stdout(formatPairMcpHelp());
    return 0;
  }
  if (isVersionFlag(argv)) {
    resolvedIo.stdout(getMcpPackageVersion());
    return 0;
  }
  const subcommand = dispatchSubcommand(argv, resolvedIo);
  if (subcommand !== null) return subcommand;
  if (argv.length > 0) {
    resolvedIo.stderr(
      `Unknown command or option "${argv[0]}". Run "pair-mcp --help" for usage.`,
    );
    return 1;
  }
  attachStdioShutdown(await startPairMcpCli(resolvedIo));
  return 0;
}

const entry = process.argv[1];
if (
  entry &&
  resolveRealPath(entry) === resolveRealPath(fileURLToPath(import.meta.url))
) {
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
