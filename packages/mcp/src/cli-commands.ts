import { resolveStateDir } from "@ryansaxe/pair-server";
import type { PairPluginFactory } from "@ryansaxe/pair-server";
import { runRegisterCli, runSetupCli } from "@ryansaxe/pair-wake";
import {
  computeDaemonFingerprintContext,
  resolveCliHubEndpoint,
  resolveDefaultEntrypoint,
} from "./cli-boot.ts";
import { runPluginSubcommand } from "./cli-plugins.ts";
import { preflightDaemonEntrypoint } from "./daemon-preflight.ts";
import {
  checkHubDaemon,
  ensureDaemonHub,
  getDaemonStatus,
  probePairHealth,
  requestHubShutdown,
  runHubDaemon,
  stopDaemonHub,
} from "./daemon.ts";
import type { DaemonStatus } from "./daemon.ts";

export interface PairMcpCliIo {
  readonly stdout?: (line: string) => void;
  readonly stderr?: (line: string) => void;
  readonly env?: NodeJS.ProcessEnv;
  readonly configDir?: string;
  readonly stateDir?: string;
  readonly defaultPluginFactories?: readonly PairPluginFactory[];
  readonly daemonEntrypoint?: string;
}

export type ResolvedCliIo = Required<
  Pick<PairMcpCliIo, "stdout" | "stderr" | "env">
> &
  Pick<
    PairMcpCliIo,
    "configDir" | "stateDir" | "defaultPluginFactories" | "daemonEntrypoint"
  >;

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
  await stopDaemonHub({ baseUrl: target.baseUrl, stateDir: target.stateDir });
  await ensureDaemonHub({
    baseUrl: target.baseUrl,
    expectedFingerprint: fp.expectedFingerprint,
    stateDir: target.stateDir,
    configDir: io.configDir,
    env: io.env,
    entrypoint: target.entrypoint,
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

export async function dispatchSubcommand(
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
          notifyRunningHub: () => restartRunningHubIfPresent(io),
        }),
      io.stderr,
    );
  }
  return null;
}
