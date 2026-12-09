#!/usr/bin/env node
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { resolveHubHost, resolveHubPort } from "@pair/server";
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
} from "@pair/wake";
import type { AgentIdentity } from "@pair/wake";
import {
  formatCheckSummary,
  parseCliArgs,
  probePortStatus,
  resolveCliIo,
  runPlanCommand,
  runProgressCommand,
  runProposeCommand,
  runPublishCommand,
  runSearchCommand,
  runStartCommand,
  runStatusCommand,
} from "./cli-client.ts";
import type { PairCliIo, ParsedCliArgs, ResolvedCliIo } from "./cli-client.ts";

export type { PairCliIo };

const SAFE_GUIDE_RE = /^[a-zA-Z0-9._-]+$/;

const HELP_TEXT = [
  "Usage: pair <command> [options]",
  "",
  "Standalone commands (no hub required):",
  "  guide [FILE]                 Print the pair 1.0 guide or a named guide file",
  "  check                        Check hub port, state paths, wake mode, and Codex rules",
  "  register [--name NAME]       Register this agent process for messaging",
  "  agents [--json]              List registered running agents",
  "  message --to NAME --text ... Send a message to another registered agent",
  "  spawn CLI [--prompt ...]     Start another agent CLI",
  "  setup-codex [--check]        Install or inspect Codex exec rules",
  "",
  "Session commands (hub-backed):",
  "  start --title TITLE          Create a pair session",
  "  status --session ID          Show session status",
  "  publish --session ID ...     Publish a round page",
  "  progress --session ID ...    Update live progress for a session or page",
  "  propose --session ID ...     Record a work proposal",
  "  plan --session ID            Export a validated Plan bundle and handoff prompt",
  "  search QUERY                 Search sessions and pages",
].join("\n");

function resolveGuideDir(): string {
  const here = path.dirname(fileURLToPath(import.meta.url));
  return path.resolve(here, "..", "guide");
}

function runGuideCommand(args: ParsedCliArgs, io: ResolvedCliIo): number {
  const requested = args.positionals[0] ?? "pair.md";
  if (
    !SAFE_GUIDE_RE.test(requested) ||
    requested === "." ||
    requested === ".."
  ) {
    io.err(`Invalid guide file name "${requested}".`);
    return 1;
  }
  const filename = requested.endsWith(".md") ? requested : `${requested}.md`;
  const target = path.join(resolveGuideDir(), filename);
  try {
    const content = readFileSync(target, "utf8");
    io.out(content.trimEnd());
    return 0;
  } catch {
    io.err(`Guide file "${filename}" not found.`);
    return 1;
  }
}

async function runCheckCommand(io: ResolvedCliIo): Promise<number> {
  const host = resolveHubHost(io.env).bindHost;
  const port = resolveHubPort(io.env);
  const portStatus = await probePortStatus(host, port);
  const codex = await checkCodexRules({ env: io.env });
  const codexStatus = codex.upToDate
    ? `installed (${codex.rulesPath})`
    : `not installed (${codex.rulesPath})`;
  for (const line of formatCheckSummary({
    env: io.env,
    portStatus,
    codexStatus,
  })) {
    io.out(line);
  }
  return 0;
}

function resolveRegisterIdentity(
  args: ParsedCliArgs,
  io: ResolvedCliIo,
): AgentIdentity {
  const detected = detectCurrentAgent(io.env, { cwd: io.cwd });
  const cliFlag = args.flags.get("cli");
  const idFlag = args.flags.get("id");
  const dirFlag = args.flags.get("dir");
  const cwd = dirFlag ? path.resolve(io.cwd, dirFlag) : io.cwd;
  const baseCli = detected ? detected.cli : "generic";
  const baseId = detected ? detected.id : `local-${process.pid}`;
  return AgentIdentitySchema.parse({
    ...detected,
    cli: AgentCliSchema.parse(cliFlag ?? baseCli),
    id: idFlag ?? baseId,
    pid: process.pid,
    cwd,
  });
}

async function runRegisterCommand(
  args: ParsedCliArgs,
  io: ResolvedCliIo,
): Promise<number> {
  const identity = resolveRegisterIdentity(args, io);
  const entry = await registerAgent({
    identity,
    name: args.flags.get("name"),
    directory: args.flags.get("dir")
      ? path.resolve(io.cwd, args.flags.get("dir") ?? "")
      : io.cwd,
    branch: args.flags.get("branch") ?? null,
    env: io.env,
    isPidAlive: io.isPidAlive,
  });
  io.out(`registered: ${entry.name} (${entry.id})`);
  return 0;
}

async function runAgentsCommand(
  args: ParsedCliArgs,
  io: ResolvedCliIo,
): Promise<number> {
  const entries = await listAgents({ env: io.env, isPidAlive: io.isPidAlive });
  if (args.booleans.has("json")) {
    io.out(JSON.stringify(entries, null, 2));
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
    io.err("Usage: pair spawn CLI [--name NAME] [--prompt TEXT] [--dir DIR]");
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
  guide: runGuideCommand,
  check: (_args, io) => runCheckCommand(io),
  register: runRegisterCommand,
  agents: runAgentsCommand,
  message: runMessageCommand,
  spawn: runSpawnCommand,
  "setup-codex": runSetupCodexCommand,
  start: runStartCommand,
  status: runStatusCommand,
  publish: runPublishCommand,
  progress: runProgressCommand,
  propose: runProposeCommand,
  plan: runPlanCommand,
  search: runSearchCommand,
};

export async function runPairCli(
  argv: readonly string[],
  io?: PairCliIo,
): Promise<number> {
  const resolvedIo = resolveCliIo(io);
  const [command, ...rest] = argv;
  if (
    !command ||
    command === "--help" ||
    command === "-h" ||
    command === "help"
  ) {
    resolvedIo.out(HELP_TEXT);
    return 0;
  }

  const handler = COMMAND_MAP[command];
  if (!handler) {
    resolvedIo.err(
      `Unknown command "${command}". Run "pair --help" for usage.`,
    );
    return 1;
  }

  try {
    const parsed = parseCliArgs(rest);
    return await handler(parsed, resolvedIo);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    resolvedIo.err(message);
    return 1;
  }
}

function isDirectExecution(): boolean {
  const entry = process.argv[1];
  if (!entry) return false;
  return path.resolve(entry) === path.resolve(fileURLToPath(import.meta.url));
}

if (isDirectExecution()) {
  const exitCode = await runPairCli(process.argv.slice(2));
  process.exitCode = exitCode;
}
