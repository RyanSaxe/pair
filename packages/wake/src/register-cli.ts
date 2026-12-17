import path from "node:path";
import { registerAgent } from "./registry.ts";
import { AgentCliSchema, AgentIdentitySchema } from "./types.ts";
import type { AgentIdentity } from "./types.ts";
import { detectCurrentAgent } from "./wake.ts";

export interface RegisterCliIo {
  readonly stdout?: (line: string) => void;
  readonly stderr?: (line: string) => void;
  readonly env?: NodeJS.ProcessEnv;
  readonly cwd?: string;
  readonly stdinText?: string;
  readonly isPidAlive?: (pid: number) => boolean;
  readonly stateDir?: string;
  readonly programName?: string;
}

export interface RegisterCliOptions {
  readonly name?: string;
  readonly cli?: string;
  readonly id?: string;
  readonly dir?: string;
  readonly branch?: string;
  readonly pid?: string;
  readonly hook?: boolean;
}

interface ResolvedRegisterIo {
  readonly out: (line: string) => void;
  readonly err: (line: string) => void;
  readonly env: NodeJS.ProcessEnv;
  readonly cwd: string;
  readonly stdinText?: string;
  readonly isPidAlive?: (pid: number) => boolean;
  readonly stateDir?: string;
  readonly programName: string;
}

const VALUE_FLAGS = new Set(["name", "cli", "id", "dir", "branch", "pid"]);
const BOOLEAN_FLAGS = new Set(["hook", "help"]);

export function formatRegisterHelp(programName = "pair-mcp"): string {
  return [
    `Usage: ${programName} register [--name NAME] [--cli CLI] [--id ID] [--dir DIR] [--branch BRANCH] [--pid PID] [--hook]`,
    "",
    "Register this running agent process for wake delivery and multi-agent messaging.",
  ].join("\n");
}

function resolveIo(io: RegisterCliIo = {}): ResolvedRegisterIo {
  return {
    out: io.stdout ?? ((line: string) => process.stdout.write(`${line}\n`)),
    err: io.stderr ?? ((line: string) => process.stderr.write(`${line}\n`)),
    env: io.env ?? process.env,
    cwd: io.cwd ?? process.cwd(),
    stdinText: io.stdinText,
    isPidAlive: io.isPidAlive,
    stateDir: io.stateDir,
    programName: io.programName ?? "pair-mcp",
  };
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

function mergeHookIdIntoDetected(
  base: AgentIdentity | null,
  hookId: string | undefined,
): AgentIdentity | null {
  if (!base || !hookId) return base;
  const id = base.cli === "codex" ? (base.threadId ?? hookId) : hookId;
  return {
    ...base,
    id,
    sessionId: base.sessionId ?? hookId,
    ...(base.cli === "antigravity"
      ? { conversationId: base.conversationId ?? hookId }
      : {}),
  };
}

function resolveBaseIdentity(
  detected: AgentIdentity | null,
  cliOptions: RegisterCliOptions,
  hookId: string | undefined,
): AgentIdentity | null {
  const picked = pickDetectedIdentity(detected, cliOptions.cli, cliOptions.id);
  if (cliOptions.id) return picked;
  return mergeHookIdIntoDetected(picked, hookId);
}

function resolveIdentityId(
  cliOptions: RegisterCliOptions,
  base: AgentIdentity | null,
  fallback: { readonly hookId?: string; readonly explicitPid?: number },
): string {
  return (
    cliOptions.id ??
    base?.id ??
    fallback.hookId ??
    defaultLocalAgentId(fallback.explicitPid)
  );
}

function resolveRegisterIdentity(options: {
  readonly cliOptions: RegisterCliOptions;
  readonly hookId?: string;
  readonly io: ResolvedRegisterIo;
  readonly directory: string;
  readonly explicitPid: number | undefined;
}): AgentIdentity {
  const { cliOptions, hookId, io, directory, explicitPid } = options;
  const detected = detectCurrentAgent(io.env, { cwd: directory });
  const base = resolveBaseIdentity(detected, cliOptions, hookId);
  const cli = AgentCliSchema.parse(cliOptions.cli ?? base?.cli ?? "generic");
  const id = resolveIdentityId(cliOptions, base, { hookId, explicitPid });
  const pid = explicitPid ?? base?.pid;
  return AgentIdentitySchema.parse({
    ...base,
    cli,
    id,
    ...(pid === undefined ? {} : { pid }),
    cwd: directory,
  });
}

async function readHookStdin(io: ResolvedRegisterIo): Promise<string> {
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

export async function registerFromCliOptions(
  cliOptions: RegisterCliOptions,
  io?: RegisterCliIo,
): Promise<number> {
  const resolvedIo = resolveIo(io);
  const isHook = cliOptions.hook === true;
  try {
    const hookInput = isHook
      ? parseHookPayload(await readHookStdin(resolvedIo))
      : {};
    const explicitPid = parseOptionalPidFlag(cliOptions.pid);
    const dirFlag = cliOptions.dir ?? hookInput.cwd;
    const directory = dirFlag
      ? path.resolve(resolvedIo.cwd, dirFlag)
      : resolvedIo.cwd;
    const identity = resolveRegisterIdentity({
      cliOptions,
      hookId: hookInput.id,
      io: resolvedIo,
      directory,
      explicitPid,
    });
    const entry = await registerAgent({
      identity,
      name: cliOptions.name,
      directory,
      branch: cliOptions.branch,
      ...(explicitPid === undefined ? {} : { pid: explicitPid }),
      ...(resolvedIo.stateDir ? { stateDir: resolvedIo.stateDir } : {}),
      env: resolvedIo.env,
      isPidAlive: resolvedIo.isPidAlive,
    });
    if (!isHook) {
      resolvedIo.out(`registered: ${entry.name} (${entry.id})`);
    }
    return 0;
  } catch (error) {
    if (isHook) return 0;
    throw error;
  }
}

function parseBooleanValue(key: string, val: string): boolean {
  const normalized = val.trim().toLowerCase();
  if (normalized === "true" || normalized === "1") return true;
  if (normalized === "false" || normalized === "0") return false;
  throw new Error(
    `Invalid boolean value "${val}" for "--${key}". Expected true or false.`,
  );
}

interface ParsedRegisterArgv {
  readonly help: boolean;
  readonly options: RegisterCliOptions;
}

function applyRegisterFlag(state: {
  readonly key: string;
  readonly inlineValue?: string;
  readonly nextToken?: string;
  readonly values: Map<string, string>;
  readonly booleans: Set<string>;
  readonly programName: string;
}): boolean {
  const { key, inlineValue, nextToken, values, booleans, programName } = state;
  if (BOOLEAN_FLAGS.has(key)) {
    const enabled =
      inlineValue === undefined ? true : parseBooleanValue(key, inlineValue);
    if (enabled) booleans.add(key);
    else booleans.delete(key);
    return false;
  }
  if (!VALUE_FLAGS.has(key)) {
    throw new Error(
      `Unknown flag "--${key}" for "${programName} register". Run "${programName} register --help".`,
    );
  }
  if (inlineValue !== undefined) {
    values.set(key, inlineValue);
    return false;
  }
  if (nextToken === undefined || nextToken === "--") {
    throw new Error(`Flag "--${key}" requires a value.`);
  }
  values.set(key, nextToken);
  return true;
}

function parseRegisterArgv(
  argv: readonly string[],
  programName: string,
): ParsedRegisterArgv {
  const values = new Map<string, string>();
  const booleans = new Set<string>();
  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i];
    if (token === undefined) continue;
    if (token === "-h" || token === "--help") {
      booleans.add("help");
      continue;
    }
    if (!token.startsWith("--")) {
      throw new Error(
        `Unexpected argument "${token}" for "${programName} register". Run "${programName} register --help".`,
      );
    }
    const eq = token.indexOf("=");
    const key = eq > 2 ? token.slice(2, eq) : token.slice(2);
    const inlineValue = eq > 2 ? token.slice(eq + 1) : undefined;
    const consumedNext = applyRegisterFlag({
      key,
      inlineValue,
      nextToken: argv[i + 1],
      values,
      booleans,
      programName,
    });
    if (consumedNext) i += 1;
  }
  return {
    help: booleans.has("help"),
    options: {
      name: values.get("name"),
      cli: values.get("cli"),
      id: values.get("id"),
      dir: values.get("dir"),
      branch: values.get("branch"),
      pid: values.get("pid"),
      hook: booleans.has("hook"),
    },
  };
}

export async function runRegisterCli(
  argv: readonly string[],
  io?: RegisterCliIo,
): Promise<number> {
  const resolvedIo = resolveIo(io);
  const isHookHint = argv.some(
    (token) => token === "--hook" || token === "--hook=true",
  );
  try {
    const parsed = parseRegisterArgv(argv, resolvedIo.programName);
    if (parsed.help) {
      resolvedIo.out(formatRegisterHelp(resolvedIo.programName));
      return 0;
    }
    return await registerFromCliOptions(parsed.options, io);
  } catch (error) {
    if (isHookHint) return 0;
    const message = error instanceof Error ? error.message : String(error);
    resolvedIo.err(message);
    return 1;
  }
}
