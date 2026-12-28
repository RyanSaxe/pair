#!/usr/bin/env node
import { realpathSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { runPairMcpCli } from "@ryansaxe/pair-mcp";
import { readPackageVersion } from "@ryansaxe/pair-server";
import {
  checkCodexRules,
  installCodexRules,
  listAgents,
  registerFromCliOptions,
  sendMessageToAgent,
  spawnAgent,
} from "@ryansaxe/pair-wake";
import type { McpServerSetupSpec, RegisteredAgent } from "@ryansaxe/pair-wake";
import { createPairAppPlugin } from "./plugin.ts";
import { PAIR_CODEX_RULES_OPTIONS, runPairSetupCli } from "./setup.ts";

const BOOLEAN_FLAGS = new Set(["json", "check", "ack", "help", "hook"]);

export interface PairCliIo {
  readonly stdout?: (line: string) => void;
  readonly stderr?: (line: string) => void;
  readonly env?: NodeJS.ProcessEnv;
  readonly cwd?: string;
  readonly homeDir?: string;
  readonly configDir?: string;
  readonly stateDir?: string;
  readonly stdinText?: string;
  readonly isPidAlive?: (pid: number) => boolean;
  readonly mcpServer?: McpServerSetupSpec;
  readonly pluginSpecifier?: string;
  readonly skillSourceDir?: string;
}

interface ResolvedCliIo {
  readonly out: (line: string) => void;
  readonly err: (line: string) => void;
  readonly env: NodeJS.ProcessEnv;
  readonly cwd: string;
  readonly homeDir?: string;
  readonly configDir?: string;
  readonly stateDir?: string;
  readonly stdinText?: string;
  readonly isPidAlive?: (pid: number) => boolean;
  readonly mcpServer?: McpServerSetupSpec;
  readonly pluginSpecifier?: string;
  readonly skillSourceDir?: string;
}

interface ParsedCliArgs {
  readonly positionals: readonly string[];
  readonly flags: ReadonlyMap<string, string>;
  readonly booleans: ReadonlySet<string>;
  readonly passthrough: readonly string[];
}

function defaultStdout(line: string): void {
  process.stdout.write(`${line}\n`);
}

function defaultStderr(line: string): void {
  process.stderr.write(`${line}\n`);
}

function resolveCliIo(io: PairCliIo = {}): ResolvedCliIo {
  return {
    out: io.stdout ?? defaultStdout,
    err: io.stderr ?? defaultStderr,
    env: io.env ?? process.env,
    cwd: io.cwd ?? process.cwd(),
    homeDir: io.homeDir,
    configDir: io.configDir,
    stateDir: io.stateDir,
    stdinText: io.stdinText,
    isPidAlive: io.isPidAlive,
    mcpServer: io.mcpServer,
    pluginSpecifier: io.pluginSpecifier,
    skillSourceDir: io.skillSourceDir,
  };
}

function parseBooleanAssignment(
  key: string,
  val: string,
  booleans: Set<string>,
): void {
  const normalized = val.trim().toLowerCase();
  if (normalized === "true" || normalized === "1") {
    booleans.add(key);
    return;
  }
  if (normalized === "false" || normalized === "0") {
    booleans.delete(key);
    return;
  }
  throw new Error(
    `Invalid boolean value "${val}" for "--${key}". Expected true or false.`,
  );
}

function parseLongFlag(options: {
  readonly token: string;
  readonly next: string | undefined;
  readonly flags: Map<string, string>;
  readonly booleans: Set<string>;
  readonly allowedFlags?: ReadonlySet<string>;
}): boolean {
  const { token, next, flags, booleans, allowedFlags } = options;
  const eq = token.indexOf("=");
  if (eq > 2) {
    const key = token.slice(2, eq);
    const val = token.slice(eq + 1);
    if (BOOLEAN_FLAGS.has(key)) {
      parseBooleanAssignment(key, val, booleans);
    } else {
      flags.set(key, val);
    }
    return false;
  }
  const key = token.slice(2);
  if (BOOLEAN_FLAGS.has(key)) {
    booleans.add(key);
    return false;
  }
  if (allowedFlags && !allowedFlags.has(key)) {
    booleans.add(key);
    return false;
  }
  if (next === undefined || next === "--") {
    throw new Error(`Flag "--${key}" requires a value.`);
  }
  flags.set(key, next);
  return true;
}

function parseCliArgs(
  argv: readonly string[],
  allowedFlags?: ReadonlySet<string>,
): ParsedCliArgs {
  const positionals: string[] = [];
  const flags = new Map<string, string>();
  const booleans = new Set<string>();
  const passthrough: string[] = [];

  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i];
    if (token === undefined) continue;
    if (token === "--") {
      passthrough.push(...argv.slice(i + 1));
      break;
    }
    if (token === "-h") {
      booleans.add("help");
      continue;
    }
    if (token.startsWith("--")) {
      const consumedNext = parseLongFlag({
        token,
        next: argv[i + 1],
        flags,
        booleans,
        allowedFlags,
      });
      if (consumedNext) i += 1;
      continue;
    }
    positionals.push(token);
  }

  return { positionals, flags, booleans, passthrough };
}

const HELP_TEXT = [
  "Usage: pair <command> [options]",
  "",
  "OS, setup, and MCP commands:",
  "  mcp [subcommand] [options]   Start pair-mcp with the @ryansaxe/pair plugin preloaded",
  "  register [--name NAME]       Register this agent process for messaging",
  "  agents [--json]              List registered running agents",
  "  message --to NAME --text ... Send a message to another registered agent",
  "  spawn CLI [--prompt ...]     Start another agent CLI",
  "  setup [--check] [--cli CLI]  Configure wake hooks, hub plugin, MCP server, and /pair skill",
  "  setup-codex [--check]        Install or inspect Codex exec rules",
  "",
  "Options:",
  "  -h, --help                   Show this help message and exit",
  "  -v, --version                Show version and exit",
  "",
  'Browser sessions run through "pair-mcp" (or "pair mcp").',
  'Run "pair <command> --help" for command options.',
].join("\n");

const COMMAND_HELP: Readonly<Record<string, string>> = {
  mcp: [
    "Usage: pair mcp [subcommand] [options]",
    "",
    "Start the MCP stdio server with the @ryansaxe/pair hub plugin preloaded,",
    "or manage the detached hub daemon (hub, status, stop, restart, plugin).",
  ].join("\n"),
  register: [
    "Usage: pair register [--name NAME] [--cli CLI] [--id ID] [--dir DIR] [--branch BRANCH] [--pid PID] [--hook]",
    "",
    "Register this running agent process for multi-agent messaging.",
  ].join("\n"),
  agents: [
    "Usage: pair agents [--json]",
    "",
    "List registered running agents.",
  ].join("\n"),
  message: [
    "Usage: pair message --to TARGET (--text TEXT | --ack) [--from NAME]",
    "",
    "Send a message or acknowledgment to another registered agent.",
  ].join("\n"),
  spawn: [
    "Usage: pair spawn CLI [--name NAME] [--prompt TEXT] [--dir DIR] [-- EXTRA_ARGS...]",
    "",
    "Launch another agent CLI in a directory and register it for messaging.",
    "",
    "Supported CLIs: claude, codex, copilot, pi, opencode, agy.",
  ].join("\n"),
  setup: [
    "Usage: pair setup [--check] [--cli CLI] [--command CMD] [--no-mcp] [--no-skill]",
    "",
    "Configure wake hooks, hub plugin registration, MCP server config, and the bundled /pair skill.",
    "",
    "Supported CLIs: antigravity, claude-code, codex, copilot, opencode, pi.",
  ].join("\n"),
  "setup-codex": [
    "Usage: pair setup-codex [--check]",
    "",
    "Install or verify Codex exec rules for pair commands.",
  ].join("\n"),
};

const COMMAND_ALLOWED_FLAGS: Readonly<Record<string, ReadonlySet<string>>> = {
  register: new Set([
    "name",
    "cli",
    "id",
    "dir",
    "branch",
    "pid",
    "hook",
    "help",
  ]),
  agents: new Set(["json", "help"]),
  message: new Set(["to", "text", "ack", "from", "help"]),
  spawn: new Set(["name", "prompt", "dir", "help"]),
  setup: new Set(["check", "cli", "command", "help"]),
  "setup-codex": new Set(["check", "help"]),
};

function findUnknownFlag(command: string, args: ParsedCliArgs): string | null {
  const allowed = COMMAND_ALLOWED_FLAGS[command];
  if (!allowed) return null;
  for (const flag of args.flags.keys()) {
    if (!allowed.has(flag)) return flag;
  }
  for (const flag of args.booleans) {
    if (!allowed.has(flag)) return flag;
  }
  return null;
}

function hasHelpFlagBeforePassthrough(args: readonly string[]): boolean {
  for (const token of args) {
    if (token === "--") return false;
    if (token === "--help" || token === "-h") return true;
  }
  return false;
}

function runRegisterCommand(
  args: ParsedCliArgs,
  io: ResolvedCliIo,
): Promise<number> {
  return registerFromCliOptions(
    {
      name: args.flags.get("name"),
      cli: args.flags.get("cli"),
      id: args.flags.get("id"),
      dir: args.flags.get("dir"),
      branch: args.flags.get("branch"),
      pid: args.flags.get("pid"),
      hook: args.booleans.has("hook"),
    },
    {
      stdout: io.out,
      stderr: io.err,
      env: io.env,
      cwd: io.cwd,
      stdinText: io.stdinText,
      isPidAlive: io.isPidAlive,
      programName: "pair",
    },
  );
}

function redactAgentForJson(entry: RegisteredAgent): RegisteredAgent {
  if (entry.identity.token === undefined) return entry;
  const { token: _redacted, ...safeIdentity } = entry.identity;
  return { ...entry, identity: safeIdentity };
}

async function runAgentsCommand(
  args: ParsedCliArgs,
  io: ResolvedCliIo,
): Promise<number> {
  const entries = await listAgents({ env: io.env, isPidAlive: io.isPidAlive });
  if (args.booleans.has("json")) {
    io.out(JSON.stringify(entries.map(redactAgentForJson), null, 2));
    return 0;
  }
  if (entries.length === 0) {
    io.out("No registered agents.");
    return 0;
  }
  for (const entry of entries) {
    io.out(`${entry.name}\t${entry.cli}\t${entry.id}\t${entry.directory}`);
  }
  return 0;
}

async function runMessageCommand(
  args: ParsedCliArgs,
  io: ResolvedCliIo,
): Promise<number> {
  const to = args.flags.get("to");
  const text = args.flags.get("text");
  const ack = args.booleans.has("ack");
  if (!to || (!text && !ack)) {
    io.err(
      "Usage: pair message --to TARGET (--text TEXT | --ack) [--from NAME]",
    );
    return 1;
  }
  const result = await sendMessageToAgent({
    to,
    ...(text === undefined ? {} : { text }),
    ...(ack ? { ack: true } : {}),
    from: args.flags.get("from"),
    env: io.env,
    isPidAlive: io.isPidAlive,
  });
  io.out(`sent (${result.wake.mode}) to ${result.agent.name}`);
  return 0;
}

function resolvePairLaunchScript(env: NodeJS.ProcessEnv): string {
  const configHome =
    env.XDG_CONFIG_HOME?.trim() || path.join(os.homedir(), ".config");
  return path.join(
    configHome,
    "pair",
    process.platform === "win32" ? "spawn.ps1" : "spawn",
  );
}

async function runSpawnCommand(
  args: ParsedCliArgs,
  io: ResolvedCliIo,
): Promise<number> {
  const cli = args.positionals[0];
  if (!cli) {
    io.err(
      "Usage: pair spawn CLI [--name NAME] [--prompt TEXT] [--dir DIR] [-- EXTRA_ARGS...]",
    );
    return 1;
  }
  const dirFlag = args.flags.get("dir");
  const result = await spawnAgent({
    cli,
    name: args.flags.get("name"),
    prompt: args.flags.get("prompt"),
    dir: dirFlag ? path.resolve(io.cwd, dirFlag) : io.cwd,
    args: args.passthrough,
    launchScript: resolvePairLaunchScript(io.env),
    registerCommand: "pair register",
    env: io.env,
    isPidAlive: io.isPidAlive,
  });
  const label = result.agent ? result.agent.name : result.cli;
  io.out(`spawned: ${label}`);
  return 0;
}

async function runSetupCodexCommand(
  args: ParsedCliArgs,
  io: ResolvedCliIo,
): Promise<number> {
  const codexOpts = { ...PAIR_CODEX_RULES_OPTIONS, env: io.env };
  if (args.booleans.has("check")) {
    const status = await checkCodexRules(codexOpts);
    io.out(
      status.upToDate
        ? `installed: ${status.rulesPath}`
        : `missing: ${status.rulesPath}`,
    );
    return status.upToDate ? 0 : 1;
  }
  const result = await installCodexRules(codexOpts);
  io.out(
    result.status === "unchanged"
      ? `Codex rules already installed: ${result.rulesPath}`
      : `installed Codex rules (${result.status}): ${result.rulesPath}`,
  );
  return 0;
}

type CommandHandler = (
  args: ParsedCliArgs,
  io: ResolvedCliIo,
) => Promise<number> | number;

const COMMAND_MAP: Readonly<Record<string, CommandHandler>> = {
  register: runRegisterCommand,
  agents: runAgentsCommand,
  message: runMessageCommand,
  spawn: runSpawnCommand,
  "setup-codex": runSetupCodexCommand,
};

const TOP_LEVEL_HELP = new Set(["--help", "-h"]);
const TOP_LEVEL_VERSION = new Set(["--version", "-v"]);

function resolveHelpCommand(
  command: string | undefined,
  rest: readonly string[],
  io: ResolvedCliIo,
): number | null {
  if (!command || TOP_LEVEL_HELP.has(command)) {
    io.out(HELP_TEXT);
    return 0;
  }
  if (TOP_LEVEL_VERSION.has(command)) {
    io.out(readPackageVersion(import.meta.url));
    return 0;
  }
  if (command === "help") {
    const sub = rest[0];
    io.out((sub && COMMAND_HELP[sub]) || HELP_TEXT);
    return 0;
  }
  if (hasHelpFlagBeforePassthrough(rest) && COMMAND_HELP[command]) {
    io.out(COMMAND_HELP[command]);
    return 0;
  }
  return null;
}

function dispatchDelegatedCommand(
  command: string | undefined,
  rest: readonly string[],
  io: ResolvedCliIo,
): Promise<number> | null {
  if (command === "mcp") {
    return runPairMcpCli(rest, {
      stdout: io.out,
      stderr: io.err,
      env: io.env,
      configDir: io.configDir,
      stateDir: io.stateDir,
      defaultPluginFactories: [createPairAppPlugin],
      daemonEntrypoint: fileURLToPath(import.meta.url),
      daemonArgs: ["mcp", "hub"],
    });
  }
  if (command === "setup") {
    return runPairSetupCli(rest, {
      stdout: io.out,
      stderr: io.err,
      env: io.env,
      homeDir: io.homeDir,
      configDir: io.configDir,
      mcpServer: io.mcpServer,
      pluginSpecifier: io.pluginSpecifier,
      skillSourceDir: io.skillSourceDir,
    });
  }
  return null;
}

async function runMappedCommand(
  command: string,
  rest: readonly string[],
  io: ResolvedCliIo,
): Promise<number> {
  const handler = COMMAND_MAP[command];
  if (!handler) {
    io.err(`Unknown command "${command}". Run "pair --help" for usage.`);
    return 1;
  }
  try {
    const parsed = parseCliArgs(rest, COMMAND_ALLOWED_FLAGS[command]);
    const unknownFlag = findUnknownFlag(command, parsed);
    if (unknownFlag) {
      io.err(
        `Unknown flag "--${unknownFlag}" for "pair ${command}". Run "pair ${command} --help".`,
      );
      return 1;
    }
    return await handler(parsed, io);
  } catch (error) {
    io.err(error instanceof Error ? error.message : String(error));
    return 1;
  }
}

export async function runPairCli(
  argv: readonly string[],
  io?: PairCliIo,
): Promise<number> {
  const resolvedIo = resolveCliIo(io);
  const [command, ...rest] = argv;
  if (command === "mcp") {
    return dispatchDelegatedCommand(command, rest, resolvedIo) ?? 1;
  }
  const helpCode = resolveHelpCommand(command, rest, resolvedIo);
  if (helpCode !== null) return helpCode;

  const delegated = dispatchDelegatedCommand(command, rest, resolvedIo);
  if (delegated !== null) return delegated;

  return runMappedCommand(command ?? "", rest, resolvedIo);
}

function resolveRealPath(filePath: string): string {
  try {
    return realpathSync(filePath);
  } catch {
    return path.resolve(filePath);
  }
}

function isDirectExecution(): boolean {
  const entry = process.argv[1];
  if (!entry) return false;
  return (
    resolveRealPath(entry) === resolveRealPath(fileURLToPath(import.meta.url))
  );
}

if (isDirectExecution()) {
  void runPairCli(process.argv.slice(2))
    .then((exitCode) => {
      if (exitCode !== 0) process.exit(exitCode);
    })
    .catch((error: unknown) => {
      const message = error instanceof Error ? error.message : String(error);
      process.stderr.write(`@ryansaxe/pair failed to start: ${message}\n`);
      process.exit(1);
    });
}
