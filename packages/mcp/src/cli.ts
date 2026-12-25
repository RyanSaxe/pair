#!/usr/bin/env node
import { fileURLToPath } from "node:url";
import { startPairMcpCli } from "./cli-boot.ts";
import type { StartedPairMcpCli } from "./cli-boot.ts";
import {
  dispatchSubcommand,
  formatPairMcpHelp,
  shouldPrintHelp,
} from "./cli-commands.ts";
import type { PairMcpCliIo, ResolvedCliIo } from "./cli-commands.ts";
import { resolveRealPath } from "./daemon.ts";
import { getMcpPackageVersion } from "./server.ts";

export { startPairMcpCli } from "./cli-boot.ts";
export type { StartPairMcpCliOptions, StartedPairMcpCli } from "./cli-boot.ts";
export { formatPairMcpHelp, shouldPrintHelp } from "./cli-commands.ts";
export type { PairMcpCliIo } from "./cli-commands.ts";
export {
  createEnsureFreshDaemon,
  ensureDaemonHub,
  getDaemonStatus,
  runHubDaemon,
  stopDaemonHub,
} from "./daemon.ts";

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
