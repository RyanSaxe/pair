#!/usr/bin/env node
import { readFileSync, realpathSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  AgentCliSchema,
  AgentIdentitySchema,
  checkCodexRules,
  detectCurrentAgent,
  installCodexRules,
  listAgents,
  registerAgent,
  sendMessageToAgent,
  spawnAgent,
} from "@ryansaxe/pair-wake";
import type { AgentIdentity, RegisteredAgent } from "@ryansaxe/pair-wake";
import { parseCliArgs, resolveCliIo } from "./cli-args.ts";
import type { PairCliIo, ParsedCliArgs, ResolvedCliIo } from "./cli-args.ts";

export type { PairCliIo };

let cachedCliVersion: string | null = null;

function getPairCliVersion(): string {
  if (cachedCliVersion !== null) return cachedCliVersion;
  try {
    const here = path.dirname(fileURLToPath(import.meta.url));
    const pkgPath = path.resolve(here, "..", "package.json");
    const parsed: unknown = JSON.parse(readFileSync(pkgPath, "utf8"));
    if (typeof parsed === "object" && parsed !== null) {
      const version = Reflect.get(parsed, "version");
      if (typeof version === "string" && version.trim().length > 0) {
        cachedCliVersion = version.trim();
        return cachedCliVersion;
      }
    }
  } catch {
    // Fall back if package.json is unavailable.
  }
  cachedCliVersion = "0.0.0-v1";
  return cachedCliVersion;
}

const HELP_TEXT = [
  "Usage: pair <command> [options]",
  "",
  "OS and multi-agent terminal commands:",
  "  register [--name NAME]       Register this agent process for messaging",
  "  agents [--json]              List registered running agents",
  "  message --to NAME --text ... Send a message to another registered agent",
  "  spawn CLI [--prompt ...]     Start another agent CLI",
  "  setup-codex [--check]        Install or inspect Codex exec rules",
  "",
  "Options:",
  "  -h, --help                   Show this help message and exit",
  "  -v, --version                Show version and exit",
  "",
  'Browser sessions run through the "pair-mcp" MCP server.',
  'Run "pair <command> --help" for command options.',
].join("\n");

const COMMAND_HELP: Readonly<Record<string, string>> = {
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

function parseOptionalPidFlag(raw: string | undefined): number | undefined {
  if (raw === undefined) return undefined;
  const parsed = Number(raw);
  if (Number.isInteger(parsed) && parsed > 0) return parsed;
  throw new Error(`Invalid --pid value: "${raw}".`);
}

function defaultLocalAgentId(explicitPid: number | undefined): string {
  const pid = explicitPid ?? (process.ppid > 0 ? process.ppid : process.pid);
  return `local-${pid}`;
}

function pickDetectedIdentity(
  detected: AgentIdentity | null,
  explicitCli: string | undefined,
  explicitId: string | undefined,
): AgentIdentity | null {
  if (!detected) return null;
  if (explicitCli !== undefined && explicitCli !== detected.cli) return null;
  if (explicitId !== undefined && explicitId !== detected.id) return null;
  return detected;
}

function resolveRegisterIdentity(options: {
  readonly args: ParsedCliArgs;
  readonly io: ResolvedCliIo;
  readonly directory: string;
  readonly explicitPid: number | undefined;
}): AgentIdentity {
  const { args, io, directory, explicitPid } = options;
  const detected = detectCurrentAgent(io.env, { cwd: directory });
  const explicitCli = args.flags.get("cli");
  const explicitId = args.flags.get("id");
  const base = pickDetectedIdentity(detected, explicitCli, explicitId);
  const cli = AgentCliSchema.parse(explicitCli ?? base?.cli ?? "generic");
  const id = explicitId ?? base?.id ?? defaultLocalAgentId(explicitPid);
  const pid = explicitPid ?? base?.pid;
  return AgentIdentitySchema.parse({
    ...base,
    cli,
    id,
    ...(pid === undefined ? {} : { pid }),
    cwd: directory,
  });
}

async function readHookStdin(io: ResolvedCliIo): Promise<string> {
  if (io.stdinText !== undefined) return io.stdinText;
  if (process.stdin.isTTY) return "";
  const chunks: Buffer[] = [];
  for await (const chunk of process.stdin) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk)));
  }
  return Buffer.concat(chunks).toString("utf8");
}

function parseHookPayload(raw: string): { id?: string; cwd?: string } {
  const trimmed = raw.trim();
  if (!trimmed) return {};
  try {
    const parsed: unknown = JSON.parse(trimmed);
    if (typeof parsed !== "object" || parsed === null) return {};
    const idCandidates = [
      Reflect.get(parsed, "session_id"),
      Reflect.get(parsed, "sessionId"),
      Reflect.get(parsed, "conversation_id"),
      Reflect.get(parsed, "conversationId"),
    ];
    const id = idCandidates.find(
      (v): v is string => typeof v === "string" && v.trim().length > 0,
    );
    const rawCwd: unknown = Reflect.get(parsed, "cwd");
    const cwd =
      typeof rawCwd === "string" && rawCwd.trim().length > 0
        ? rawCwd
        : undefined;
    return { ...(id ? { id } : {}), ...(cwd ? { cwd } : {}) };
  } catch {
    return {};
  }
}

async function runRegisterCommand(
  args: ParsedCliArgs,
  io: ResolvedCliIo,
): Promise<number> {
  const isHook = args.booleans.has("hook");
  try {
    const hookInput = isHook ? parseHookPayload(await readHookStdin(io)) : {};
    const explicitPid = parseOptionalPidFlag(args.flags.get("pid"));
    const dirFlag = args.flags.get("dir") ?? hookInput.cwd;
    const directory = dirFlag ? path.resolve(io.cwd, dirFlag) : io.cwd;
    const mergedArgs =
      hookInput.id && !args.flags.has("id")
        ? {
            ...args,
            flags: new Map([...args.flags, ["id", hookInput.id]]),
          }
        : args;
    const identity = resolveRegisterIdentity({
      args: mergedArgs,
      io,
      directory,
      explicitPid,
    });
    const entry = await registerAgent({
      identity,
      name: args.flags.get("name"),
      directory,
      branch: args.flags.get("branch"),
      ...(explicitPid === undefined ? {} : { pid: explicitPid }),
      env: io.env,
      isPidAlive: io.isPidAlive,
    });
    if (!isHook) {
      io.out(`registered: ${entry.name} (${entry.id})`);
    }
    return 0;
  } catch (error) {
    if (isHook) return 0;
    throw error;
  }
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
  if (args.booleans.has("check")) {
    const status = await checkCodexRules({ env: io.env });
    io.out(
      status.upToDate
        ? `installed: ${status.rulesPath}`
        : `missing: ${status.rulesPath}`,
    );
    return status.upToDate ? 0 : 1;
  }
  const result = await installCodexRules({ env: io.env });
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
    io.out(getPairCliVersion());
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

export async function runPairCli(
  argv: readonly string[],
  io?: PairCliIo,
): Promise<number> {
  const resolvedIo = resolveCliIo(io);
  const [command, ...rest] = argv;
  const helpCode = resolveHelpCommand(command, rest, resolvedIo);
  if (helpCode !== null) return helpCode;

  const handler = command ? COMMAND_MAP[command] : undefined;
  if (!handler) {
    resolvedIo.err(
      `Unknown command "${command}". Run "pair --help" for usage.`,
    );
    return 1;
  }

  try {
    const allowed = command ? COMMAND_ALLOWED_FLAGS[command] : undefined;
    const parsed = parseCliArgs(rest, allowed);
    const unknownFlag = command ? findUnknownFlag(command, parsed) : null;
    if (unknownFlag) {
      resolvedIo.err(
        `Unknown flag "--${unknownFlag}" for "pair ${command}". Run "pair ${command} --help".`,
      );
      return 1;
    }
    return await handler(parsed, resolvedIo);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    resolvedIo.err(message);
    return 1;
  }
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
  const exitCode = await runPairCli(process.argv.slice(2));
  process.exitCode = exitCode;
}
