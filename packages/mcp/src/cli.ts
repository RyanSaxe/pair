#!/usr/bin/env node
import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  addPluginToSettings,
  createPairServer,
  loadConfiguredPlugins,
  loadMcpSettings,
  removePluginFromSettings,
  resolveConfigDir,
  resolveStateDir,
} from "@ryansaxe/pair-server";
import type { PairPluginFactory } from "@ryansaxe/pair-server";
import { runRegisterCli, runSetupCli } from "@ryansaxe/pair-wake";
import {
  resolveCliHubEndpoint,
  resolveDefaultEntrypoint,
  startPairMcpCli,
} from "./cli-boot.ts";
import type { StartedPairMcpCli } from "./cli-boot.ts";
import {
  checkHubDaemon,
  computeDaemonFingerprintContext,
  getDaemonStatus,
  preflightDaemonEntrypoint,
  probePairHealth,
  requestHubShutdown,
  resolveRealPath,
  restartDaemonHub,
  runHubDaemon,
  stopDaemonHub,
} from "./daemon.ts";
import type { DaemonStatus } from "./daemon.ts";
import { getMcpPackageVersion } from "./server.ts";

export { startPairMcpCli } from "./cli-boot.ts";
export type { StartPairMcpCliOptions, StartedPairMcpCli } from "./cli-boot.ts";
export {
  createEnsureFreshDaemon,
  ensureDaemonHub,
  getDaemonStatus,
  runHubDaemon,
  stopDaemonHub,
} from "./daemon.ts";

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
  Pick<
    PairMcpCliIo,
    | "configDir"
    | "stateDir"
    | "defaultPluginFactories"
    | "daemonEntrypoint"
    | "daemonArgs"
  >;

interface PluginCliIo {
  readonly stdout: (line: string) => void;
  readonly stderr: (line: string) => void;
  readonly env: NodeJS.ProcessEnv;
  readonly configDir?: string;
  readonly stateDir?: string;
  readonly notifyRunningHub: () => Promise<boolean>;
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
    "  setup [--check] [--cli CLI]  Configure CLI wake hooks and MCP server entry",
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

async function loadPluginIdSafe(
  specifier: string,
  io: PluginCliIo,
): Promise<string | null> {
  try {
    const loaded = await loadConfiguredPlugins({
      specifiers: [specifier],
      ctx: {
        stateDir: io.stateDir ?? resolveStateDir(io.env),
        configDir: io.configDir ?? resolveConfigDir(io.env),
        env: io.env,
      },
    });
    return loaded[0]?.plugin.id ?? null;
  } catch {
    return null;
  }
}

async function resolveConfiguredPluginById(
  pluginId: string,
  io: PluginCliIo,
): Promise<string | null> {
  const settings = loadMcpSettings({ configDir: io.configDir, env: io.env });
  for (const configured of settings.plugins) {
    if ((await loadPluginIdSafe(configured, io)) === pluginId) {
      return configured;
    }
  }
  return null;
}

async function runPluginAdd(
  specifier: string | undefined,
  io: PluginCliIo,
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
  const signaled = await io.notifyRunningHub();
  const restartNote = signaled ? " (restarted running hub)" : "";
  io.stdout(
    added
      ? `Added plugin "${normalized}"${restartNote}`
      : `Plugin "${normalized}" is already configured${restartNote}`,
  );
  return 0;
}

async function runPluginRemove(
  specifier: string | undefined,
  io: PluginCliIo,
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
  const signaled = await io.notifyRunningHub();
  const restartNote = signaled ? " (restarted running hub)" : "";
  io.stdout(`Removed plugin "${target}"${restartNote}`);
  return 0;
}

async function runPluginSubcommand(
  rest: readonly string[],
  io: PluginCliIo,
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

function resolveCliTarget(io: ResolvedCliIo) {
  const endpoint = resolveCliHubEndpoint({}, io.env);
  return {
    ...endpoint,
    stateDir: io.stateDir ?? resolveStateDir(io.env),
    entrypoint: resolveDefaultEntrypoint(io.daemonEntrypoint),
  };
}

async function restartRunningHubIfPresent(io: ResolvedCliIo): Promise<boolean> {
  const target = resolveCliTarget(io);
  if (target.port === 0) return false;
  const health = await probePairHealth(target.baseUrl, 500);
  if (!health) return false;
  if (io.env.PAIR_HUB_DAEMON === "0") {
    return requestHubShutdown(target.baseUrl, 1000);
  }
  const fp = await computeDaemonFingerprintContext({
    configDir: io.configDir,
    env: io.env,
    entrypoint: target.entrypoint,
    defaultPluginFactories: io.defaultPluginFactories,
  });
  await restartDaemonHub({
    baseUrl: target.baseUrl,
    expectedFingerprint: fp.expectedFingerprint,
    stateDir: target.stateDir,
    configDir: io.configDir,
    env: io.env,
    entrypoint: target.entrypoint,
    daemonArgs: io.daemonArgs,
  });
  return true;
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

function sanitizeDaemonStatusForJson(status: DaemonStatus): unknown {
  if (!status.stateFile) return status;
  const { rpcToken: _redacted, ...safeStateFile } = status.stateFile;
  return { ...status, stateFile: safeStateFile };
}

async function runStatusSubcommand(
  rest: readonly string[],
  io: ResolvedCliIo,
): Promise<number> {
  const asJson = rest.includes("--json");
  const { baseUrl, stateDir } = resolveCliTarget(io);
  const status = await getDaemonStatus({ baseUrl, stateDir });
  if (asJson) {
    io.stdout(JSON.stringify(sanitizeDaemonStatusForJson(status), null, 2));
  } else {
    for (const line of formatStatusLines(status)) {
      io.stdout(line);
    }
  }
  return status.running ? 0 : 1;
}

async function runStopSubcommand(io: ResolvedCliIo): Promise<number> {
  const { baseUrl, stateDir } = resolveCliTarget(io);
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
  const { baseUrl, stateDir, entrypoint } = resolveCliTarget(io);
  const fp = await computeDaemonFingerprintContext({
    configDir: io.configDir,
    env: io.env,
    entrypoint,
    defaultPluginFactories: io.defaultPluginFactories,
  });
  await preflightDaemonEntrypoint({
    entrypoint,
    daemonArgs: io.daemonArgs,
    env: io.configDir ? { ...io.env, PAIR_CONFIG_DIR: io.configDir } : io.env,
  });
  const ensured = await restartDaemonHub({
    baseUrl,
    expectedFingerprint: fp.expectedFingerprint,
    stateDir,
    configDir: io.configDir,
    env: io.env,
    entrypoint,
    daemonArgs: io.daemonArgs,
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
      mcpServer: { name: "pair", command: "pair-mcp", args: [] },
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
          notifyRunningHub: () => restartRunningHubIfPresent(io),
        }),
      io.stderr,
    );
  }
  return null;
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
    daemonArgs: io.daemonArgs,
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
    daemonArgs: resolvedIo.daemonArgs,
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
