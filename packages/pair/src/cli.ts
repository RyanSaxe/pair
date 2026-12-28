#!/usr/bin/env node
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { runPairMcpCli } from "@ryansaxe/pair-mcp";
import { readPackageVersion } from "@ryansaxe/pair-server";
import {
  checkCodexRules,
  getErrorMessage,
  installCodexRules,
  listAgents,
  registerFromCliOptions,
  resolveRealPath,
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

interface ResolvedCliIo extends Omit<
  PairCliIo,
  "stdout" | "stderr" | "env" | "cwd"
> {
  readonly out: (line: string) => void;
  readonly err: (line: string) => void;
  readonly env: NodeJS.ProcessEnv;
  readonly cwd: string;
}

interface ParsedCliArgs {
  readonly positionals: readonly string[];
  readonly flags: ReadonlyMap<string, string>;
  readonly booleans: ReadonlySet<string>;
  readonly passthrough: readonly string[];
}

function parseBoolAssignment(
  key: string,
  val: string,
  booleans: Set<string>,
): void {
  const norm = val.trim().toLowerCase();
  if (norm === "true" || norm === "1") booleans.add(key);
  else if (norm === "false" || norm === "0") booleans.delete(key);
  else {
    throw new Error(
      `Invalid boolean value "${val}" for "--${key}". Expected true or false.`,
    );
  }
}

function parseFlagToken(
  token: string,
  next: string | undefined,
  state: {
    readonly flags: Map<string, string>;
    readonly booleans: Set<string>;
    readonly allowedFlags?: ReadonlySet<string>;
  },
): boolean {
  const eq = token.indexOf("=");
  if (eq > 2) {
    const key = token.slice(2, eq);
    const val = token.slice(eq + 1);
    if (BOOLEAN_FLAGS.has(key)) parseBoolAssignment(key, val, state.booleans);
    else state.flags.set(key, val);
    return false;
  }
  const key = token.slice(2);
  if (
    BOOLEAN_FLAGS.has(key) ||
    (state.allowedFlags && !state.allowedFlags.has(key))
  ) {
    state.booleans.add(key);
    return false;
  }
  if (next === undefined || next === "--") {
    throw new Error(`Flag "--${key}" requires a value.`);
  }
  state.flags.set(key, next);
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
    const token = argv[i] ?? "";
    if (token === "--") {
      passthrough.push(...argv.slice(i + 1));
      break;
    }
    if (token === "-h") booleans.add("help");
    else if (!token.startsWith("--")) positionals.push(token);
    else if (
      parseFlagToken(token, argv[i + 1], { flags, booleans, allowedFlags })
    ) {
      i += 1;
    }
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
  mcp: "Usage: pair mcp [subcommand] [options]\n\nStart the MCP stdio server with the @ryansaxe/pair hub plugin preloaded,\nor manage the detached hub daemon (hub, status, stop, restart, plugin).",
  register:
    "Usage: pair register [--name NAME] [--cli CLI] [--id ID] [--dir DIR] [--branch BRANCH] [--pid PID] [--hook]\n\nRegister this running agent process for multi-agent messaging.",
  agents: "Usage: pair agents [--json]\n\nList registered running agents.",
  message:
    "Usage: pair message --to TARGET (--text TEXT | --ack) [--from NAME]\n\nSend a message or acknowledgment to another registered agent.",
  spawn:
    "Usage: pair spawn CLI [--name NAME] [--prompt TEXT] [--dir DIR] [-- EXTRA_ARGS...]\n\nLaunch another agent CLI in a directory and register it for messaging.\n\nSupported CLIs: claude, codex, copilot, pi, opencode, agy.",
  setup:
    "Usage: pair setup [--check] [--cli CLI] [--command CMD] [--no-mcp] [--no-skill]\n\nConfigure wake hooks, hub plugin registration, MCP server config, and the bundled /pair skill.\n\nSupported CLIs: antigravity, claude-code, codex, copilot, opencode, pi.",
  "setup-codex":
    "Usage: pair setup-codex [--check]\n\nInstall or verify Codex exec rules for pair commands.",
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
  "setup-codex": new Set(["check", "help"]),
};

function hasHelpFlagBeforePassthrough(args: readonly string[]): boolean {
  for (const token of args) {
    if (token === "--") return false;
    if (token === "--help" || token === "-h") return true;
  }
  return false;
}

function redactAgentForJson(entry: RegisteredAgent): RegisteredAgent {
  if (entry.identity.token === undefined) return entry;
  const { token: _redacted, ...safeIdentity } = entry.identity;
  return { ...entry, identity: safeIdentity };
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

const COMMANDS: Readonly<
  Record<string, (args: ParsedCliArgs, io: ResolvedCliIo) => Promise<number>>
> = {
  register: (args, io) =>
    registerFromCliOptions(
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
    ),
  async agents(args, io) {
    const entries = await listAgents({
      env: io.env,
      isPidAlive: io.isPidAlive,
    });
    if (args.booleans.has("json")) {
      io.out(JSON.stringify(entries.map(redactAgentForJson), null, 2));
    } else if (entries.length === 0) {
      io.out("No registered agents.");
    } else {
      for (const e of entries) {
        io.out(`${e.name}\t${e.cli}\t${e.id}\t${e.directory}`);
      }
    }
    return 0;
  },
  async message(args, io) {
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
  },
  async spawn(args, io) {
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
    io.out(`spawned: ${result.agent ? result.agent.name : result.cli}`);
    return 0;
  },
  async "setup-codex"(args, io) {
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
  },
};

const TOP_HELP_FLAGS = new Set(["--help", "-h"]);
const VERSION_FLAGS = new Set(["--version", "-v"]);

function resolveHelpOrVersion(
  command: string | undefined,
  rest: readonly string[],
  io: ResolvedCliIo,
): number | null {
  if (!command || TOP_HELP_FLAGS.has(command)) {
    io.out(HELP_TEXT);
    return 0;
  }
  if (VERSION_FLAGS.has(command)) {
    io.out(readPackageVersion(import.meta.url));
    return 0;
  }
  if (command === "help") {
    io.out((rest[0] && COMMAND_HELP[rest[0]]) || HELP_TEXT);
    return 0;
  }
  const cmdHelp = COMMAND_HELP[command];
  if (cmdHelp && hasHelpFlagBeforePassthrough(rest)) {
    io.out(cmdHelp);
    return 0;
  }
  return null;
}

async function runSimpleCommand(
  command: string,
  rest: readonly string[],
  resolved: ResolvedCliIo,
): Promise<number> {
  const handler = COMMANDS[command];
  if (!handler) {
    resolved.err(`Unknown command "${command}". Run "pair --help" for usage.`);
    return 1;
  }
  try {
    const allowed = COMMAND_ALLOWED_FLAGS[command];
    const parsed = parseCliArgs(rest, allowed);
    const unknown =
      [...parsed.flags.keys(), ...parsed.booleans].find(
        (flag) => allowed && !allowed.has(flag),
      ) ?? null;
    if (unknown) {
      resolved.err(
        `Unknown flag "--${unknown}" for "pair ${command}". Run "pair ${command} --help".`,
      );
      return 1;
    }
    return await handler(parsed, resolved);
  } catch (error) {
    resolved.err(getErrorMessage(error));
    return 1;
  }
}

export async function runPairCli(
  argv: readonly string[],
  io: PairCliIo = {},
): Promise<number> {
  const resolved: ResolvedCliIo = {
    ...io,
    out: io.stdout ?? ((line) => process.stdout.write(`${line}\n`)),
    err: io.stderr ?? ((line) => process.stderr.write(`${line}\n`)),
    env: io.env ?? process.env,
    cwd: io.cwd ?? process.cwd(),
  };
  const [command, ...rest] = argv;
  if (command === "mcp") {
    return runPairMcpCli(rest, {
      stdout: resolved.out,
      stderr: resolved.err,
      env: resolved.env,
      configDir: resolved.configDir,
      stateDir: resolved.stateDir,
      defaultPluginFactories: [createPairAppPlugin],
      daemonEntrypoint: fileURLToPath(import.meta.url),
      daemonArgs: ["mcp", "hub"],
    });
  }
  const helpCode = resolveHelpOrVersion(command, rest, resolved);
  if (helpCode !== null) return helpCode;
  if (command === "setup") {
    return runPairSetupCli(rest, {
      stdout: resolved.out,
      stderr: resolved.err,
      env: resolved.env,
      homeDir: resolved.homeDir,
      configDir: resolved.configDir,
      mcpServer: resolved.mcpServer,
      pluginSpecifier: resolved.pluginSpecifier,
      skillSourceDir: resolved.skillSourceDir,
    });
  }
  return runSimpleCommand(command ?? "", rest, resolved);
}

const entry = process.argv[1];
if (
  entry &&
  resolveRealPath(entry) === resolveRealPath(fileURLToPath(import.meta.url))
) {
  void runPairCli(process.argv.slice(2))
    .then((exitCode) => {
      if (exitCode !== 0) process.exit(exitCode);
    })
    .catch((error: unknown) => {
      process.stderr.write(
        `@ryansaxe/pair failed to start: ${getErrorMessage(error)}\n`,
      );
      process.exit(1);
    });
}
