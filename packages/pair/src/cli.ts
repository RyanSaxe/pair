#!/usr/bin/env node
import { readFileSync, realpathSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  createPairServer,
  resolveConfigDir,
  resolveHubPort,
  resolveStateDir,
} from "@ryansaxe/pair-server";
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
import type { AgentIdentity } from "@ryansaxe/pair-wake";
import {
  checkMissingPairPlugin,
  formatCheckSummary,
  parseCliArgs,
  probePortStatus,
  resolveCliIo,
  resolveEffectiveHubHost,
  runAgreedCommand,
  runPhaseCommand,
  runPlanCommand,
  runProgressCommand,
  runProposeCommand,
  runPublishCommand,
  runReadCommand,
  runReplyCommand,
  runSearchCommand,
  runStartCommand,
  runStatusCommand,
} from "./cli-client.ts";
import type { PairCliIo, ParsedCliArgs, ResolvedCliIo } from "./cli-client.ts";
import { createPairPlugin } from "./plugin.ts";
import { PairSessionStore } from "./session-store.ts";

export type { PairCliIo };

const SAFE_GUIDE_RE = /^[a-zA-Z0-9._-]+$/;

const HELP_TEXT = [
  "Usage: pair <command> [options]",
  "",
  "Standalone commands (no hub required):",
  "  hub [--port N] [--host HOST] Start the unified local pair hub",
  "  guide [FILE]                 Print the pair 1.0 guide or a named guide file",
  "  check                        Check hub port, state paths, wake mode, and Codex rules",
  "  register [--name NAME]       Register this agent process for messaging",
  "  agents [--json]              List registered running agents",
  "  message --to NAME --text ... Send a message to another registered agent",
  "  spawn CLI [--prompt ...]     Start another agent CLI",
  "  setup-codex [--check]        Install or inspect Codex exec rules",
  "",
  "Session commands (hub-backed):",
  "  start --title TITLE          Create a live pair session",
  "  status --session ID          Show session status",
  "  phase --session ID PHASE     Transition a session to iterate, plan, or build",
  "  agreed --session ID ...      Update Agreed task and alignment items",
  "  publish --session ID ...     Publish an HTML or TSX round page",
  "  progress --session ID ...    Update live progress for a session or page",
  "  propose --session ID ...     Record a work proposal",
  "  read --session ID            Read pending feedback batches and threads",
  "  reply --session ID ...       Reply to a review thread or feedback batch",
  "  plan --session ID            Export a validated Plan bundle and handoff prompt",
  "  search QUERY                 Search sessions and pages",
  "",
  'Run "pair <command> --help" for command options.',
].join("\n");

const COMMAND_HELP: Readonly<Record<string, string>> = {
  hub: [
    "Usage: pair hub [--port PORT] [--host HOST] [--state-dir DIR] [--config-dir DIR]",
    "",
    "Start the unified local pair hub serving sessions, artifacts, overlay, and vendor assets.",
    "Respects PAIR_HUB_PORT, PAIR_HUB_HOST, PAIR_HOST, PAIR_STATE_DIR, and PAIR_CONFIG_DIR.",
  ].join("\n"),
  serve: [
    "Usage: pair serve [--port PORT] [--host HOST] [--state-dir DIR] [--config-dir DIR]",
    "",
    'Alias for "pair hub". Starts the unified local pair hub.',
  ].join("\n"),
  guide: [
    "Usage: pair guide [FILE]",
    "",
    "Print the pair 1.0 guide (pair.md) or a named guide file such as build-review.md.",
  ].join("\n"),
  check: [
    "Usage: pair check",
    "",
    "Check hub host/port availability, state and config paths, wake mode, and Codex exec rules.",
  ].join("\n"),
  register: [
    "Usage: pair register [--name NAME] [--cli CLI] [--id ID] [--dir DIR] [--branch BRANCH] [--pid PID]",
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
  ].join("\n"),
  "setup-codex": [
    "Usage: pair setup-codex [--check]",
    "",
    "Install or verify Codex exec rules for pair commands.",
  ].join("\n"),
  start: [
    "Usage: pair start --title TITLE [--id ID] [--phase iterate|plan|build] [--namespace NS] [--cli CLI] [--offline]",
    "",
    "Create a new pair session on the hub with an active agent lease by default.",
  ].join("\n"),
  status: [
    "Usage: pair status --session ID [--json]",
    "",
    "Show current liveness, round, phase, and title for a session.",
  ].join("\n"),
  phase: [
    "Usage: pair phase --session ID (<iterate|plan|build> | --phase iterate|plan|build) [--round N] [--json]",
    "",
    "Transition a session (or specific round) to iterate, plan, or build phase.",
  ].join("\n"),
  agreed: [
    "Usage: pair agreed --session ID [--task-title TITLE] [--task-summary TEXT] [--item-title TITLE [--item-detail TEXT] [--item-badge New|Updated]] [--replace]",
    "",
    "Update the Agreed task and alignment items for a session.",
  ].join("\n"),
  publish: [
    "Usage: pair publish --session ID --page PAGE_ID [--title TITLE] (--file PATH | --html HTML | --tsx TSX) [--kind html|tsx] [--round N] [--phase iterate|plan|build] [--status published|started|pending]",
    "",
    "Publish an HTML or TSX page to a session round. Files ending in .tsx default to --kind tsx.",
  ].join("\n"),
  progress: [
    "Usage: pair progress --session ID --note TEXT [--page PAGE_ID] [--status running|done|queued]",
    "",
    "Update live progress for a session or a specific page.",
  ].join("\n"),
  propose: [
    "Usage: pair propose --session ID --title TITLE --delivers TEXT [--step STEP ...] [--recommend here|sub-session|new-agent] [--plan-first]",
    "",
    "Record a work proposal on the session Work page.",
  ].join("\n"),
  read: [
    "Usage: pair read --session ID [--thread THREAD_ID] [--all] [--json]",
    "",
    "Read pending feedback batches and review threads for a session.",
  ].join("\n"),
  reply: [
    "Usage: pair reply --session ID (--thread THREAD_ID (--text TEXT | --html HTML | --tsx TSX | --tsx-file PATH | --ack) | --feedback BATCH_ID [--outcome updated|answered|acknowledged] [--summary TEXT | --text TEXT])",
    "",
    "Post an agent reply to a review thread or record an outcome on a feedback batch.",
  ].join("\n"),
  plan: [
    "Usage: pair plan --session ID [--json]",
    "",
    "Verify zero open decisions in a Plan round and output the standalone handoff prompt.",
  ].join("\n"),
  search: [
    "Usage: pair search [QUERY...] [--namespace NS] [--limit N] [--json]",
    "",
    "Search indexed sessions, pages, and artifacts across the hub.",
  ].join("\n"),
};

const COMMAND_ALLOWED_FLAGS: Readonly<Record<string, ReadonlySet<string>>> = {
  hub: new Set(["port", "host", "state-dir", "config-dir", "help"]),
  serve: new Set(["port", "host", "state-dir", "config-dir", "help"]),
  guide: new Set(["help"]),
  check: new Set(["help"]),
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
  start: new Set([
    "title",
    "id",
    "phase",
    "namespace",
    "cli",
    "offline",
    "help",
  ]),
  status: new Set(["session", "json", "help"]),
  phase: new Set(["session", "phase", "round", "json", "help"]),
  agreed: new Set([
    "session",
    "task-title",
    "task-summary",
    "item-title",
    "item-detail",
    "item-badge",
    "replace",
    "help",
  ]),
  publish: new Set([
    "session",
    "page",
    "title",
    "file",
    "html",
    "tsx",
    "kind",
    "round",
    "phase",
    "status",
    "help",
  ]),
  progress: new Set(["session", "note", "detail", "page", "status", "help"]),
  propose: new Set([
    "session",
    "title",
    "delivers",
    "step",
    "recommend",
    "plan-first",
    "help",
  ]),
  read: new Set(["session", "thread", "all", "json", "help"]),
  reply: new Set([
    "session",
    "thread",
    "feedback",
    "text",
    "html",
    "tsx",
    "tsx-file",
    "ack",
    "outcome",
    "summary",
    "help",
  ]),
  plan: new Set(["session", "json", "help"]),
  search: new Set(["namespace", "limit", "json", "help"]),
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
  const host = resolveEffectiveHubHost(io.env).bindHost;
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
  if (portStatus === "in-use") {
    const pluginHint = await checkMissingPairPlugin(io);
    if (pluginHint) {
      io.out(`hub plugin warning: ${pluginHint}`);
    }
  }
  return 0;
}

function parseHubPortFlag(
  raw: string | undefined,
  env: NodeJS.ProcessEnv,
): number {
  if (!raw) return resolveHubPort(env);
  const parsed = Number(raw);
  if (Number.isInteger(parsed) && parsed >= 0 && parsed <= 65535) {
    return parsed;
  }
  throw new Error(`Invalid --port value: "${raw}".`);
}

async function runHubCommand(
  args: ParsedCliArgs,
  io: ResolvedCliIo,
): Promise<number> {
  const stateDir = args.flags.get("state-dir")
    ? path.resolve(io.cwd, args.flags.get("state-dir") ?? "")
    : resolveStateDir(io.env);
  const configDir = args.flags.get("config-dir")
    ? path.resolve(io.cwd, args.flags.get("config-dir") ?? "")
    : resolveConfigDir(io.env);
  const hostInfo = resolveEffectiveHubHost(io.env);
  const bindHost = args.flags.get("host") ?? hostInfo.bindHost;
  const port = parseHubPortFlag(args.flags.get("port"), io.env);

  const sessions = new PairSessionStore({ stateDir });
  const plugin = createPairPlugin({ sessions, configDir });
  const server = createPairServer({
    port,
    host: bindHost,
    publicHost: hostInfo.publicHost,
    stateDir,
    configDir,
    env: io.env,
    plugins: [plugin],
  });
  plugin.attachServer(server);
  const bound = await server.listen();
  io.out(`pair hub listening: ${bound.url}`);
  if (hostInfo.publicHost && hostInfo.publicHost !== bindHost) {
    io.out(`phone url: http://${hostInfo.publicHost}:${bound.port}`);
  }

  await new Promise<void>((resolve) => {
    const shutdown = (): void => {
      process.off("SIGINT", shutdown);
      process.off("SIGTERM", shutdown);
      void server.close().finally(resolve);
    };
    process.on("SIGINT", shutdown);
    process.on("SIGTERM", shutdown);
  });
  return 0;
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

function resolveRegisterIdentity(options: {
  readonly args: ParsedCliArgs;
  readonly io: ResolvedCliIo;
  readonly directory: string;
  readonly explicitPid: number | undefined;
}): AgentIdentity {
  const { args, io, directory, explicitPid } = options;
  const detected = detectCurrentAgent(io.env, { cwd: directory });
  const cli = AgentCliSchema.parse(
    args.flags.get("cli") ?? detected?.cli ?? "generic",
  );
  const id =
    args.flags.get("id") ?? detected?.id ?? defaultLocalAgentId(explicitPid);
  const pid = explicitPid ?? detected?.pid;
  return AgentIdentitySchema.parse({
    ...detected,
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
  hub: runHubCommand,
  serve: runHubCommand,
  guide: runGuideCommand,
  check: (_args, io) => runCheckCommand(io),
  register: runRegisterCommand,
  agents: runAgentsCommand,
  message: runMessageCommand,
  spawn: runSpawnCommand,
  "setup-codex": runSetupCodexCommand,
  start: runStartCommand,
  status: runStatusCommand,
  phase: runPhaseCommand,
  agreed: runAgreedCommand,
  publish: runPublishCommand,
  progress: runProgressCommand,
  propose: runProposeCommand,
  read: runReadCommand,
  reply: runReplyCommand,
  plan: runPlanCommand,
  search: runSearchCommand,
};

function resolveHelpCommand(
  command: string | undefined,
  rest: readonly string[],
  io: ResolvedCliIo,
): number | null {
  if (!command || command === "--help" || command === "-h") {
    io.out(HELP_TEXT);
    return 0;
  }
  if (command === "help") {
    const sub = rest[0];
    if (sub && COMMAND_HELP[sub]) {
      io.out(COMMAND_HELP[sub]);
      return 0;
    }
    io.out(HELP_TEXT);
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
    const parsed = parseCliArgs(rest);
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
