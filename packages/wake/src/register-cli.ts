import path from "node:path";
import { parseArgs } from "node:util";
import { getErrorMessage } from "./process.ts";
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

function applyHookId(detected: AgentIdentity, hookId: string): AgentIdentity {
  const id = detected.cli === "codex" ? (detected.threadId ?? hookId) : hookId;
  const extra =
    detected.cli === "antigravity"
      ? { conversationId: detected.conversationId ?? hookId }
      : {};
  return {
    ...detected,
    id,
    sessionId: detected.sessionId ?? hookId,
    ...extra,
  };
}

function resolveBaseIdentity(
  detected: AgentIdentity | null,
  cliOptions: RegisterCliOptions,
  hookId?: string,
): AgentIdentity | null {
  if (!detected) return null;
  const cliMismatch =
    cliOptions.cli !== undefined && cliOptions.cli !== detected.cli;
  const idMismatch =
    cliOptions.id !== undefined && cliOptions.id !== detected.id;
  if (cliMismatch || idMismatch) return null;
  return !cliOptions.id && hookId ? applyHookId(detected, hookId) : detected;
}

function defaultLocalId(explicitPid: number | undefined): string {
  return `local-${explicitPid ?? (process.ppid || process.pid)}`;
}

function resolveRegisterIdentity(options: {
  readonly cliOptions: RegisterCliOptions;
  readonly hookId?: string;
  readonly io: ResolvedRegisterIo;
  readonly directory: string;
  readonly explicitPid: number | undefined;
}): AgentIdentity {
  const { cliOptions, hookId, io, directory, explicitPid } = options;
  const base = resolveBaseIdentity(
    detectCurrentAgent(io.env, { cwd: directory }),
    cliOptions,
    hookId,
  );
  const pid = explicitPid ?? base?.pid;
  const id =
    [cliOptions.id, base?.id, hookId].find(Boolean) ??
    defaultLocalId(explicitPid);
  return AgentIdentitySchema.parse({
    ...base,
    cli: AgentCliSchema.parse(cliOptions.cli ?? base?.cli ?? "generic"),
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
    const id = ["session_id", "sessionId", "conversation_id", "conversationId"]
      .map((k) => Reflect.get(parsed, k))
      .find((v): v is string => typeof v === "string" && v.trim().length > 0);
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

function parseRegisterArgv(argv: readonly string[]): {
  readonly help: boolean;
  readonly options: RegisterCliOptions;
} {
  const normalized: string[] = [];
  for (const token of argv) {
    const m = /^--(hook|help)=(.+)$/i.exec(token);
    if (!m) {
      normalized.push(token);
      continue;
    }
    const key = m[1] ?? "";
    const val = (m[2] ?? "").trim().toLowerCase();
    if (val === "true" || val === "1") normalized.push(`--${key}`);
    else if (val !== "false" && val !== "0") {
      throw new Error(
        `Invalid boolean value "${m[2]}" for "--${key}". Expected true or false.`,
      );
    }
  }
  const { values } = parseArgs({
    args: normalized,
    options: {
      help: { type: "boolean", short: "h", default: false },
      hook: { type: "boolean", default: false },
      name: { type: "string" },
      cli: { type: "string" },
      id: { type: "string" },
      dir: { type: "string" },
      branch: { type: "string" },
      pid: { type: "string" },
    },
    strict: true,
    allowPositionals: false,
  });
  return {
    help: values.help,
    options: {
      name: values.name,
      cli: values.cli,
      id: values.id,
      dir: values.dir,
      branch: values.branch,
      pid: values.pid,
      hook: values.hook,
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
    const parsed = parseRegisterArgv(argv);
    if (parsed.help) {
      resolvedIo.out(formatRegisterHelp(resolvedIo.programName));
      return 0;
    }
    return await registerFromCliOptions(parsed.options, io);
  } catch (error) {
    if (isHookHint) return 0;
    resolvedIo.err(getErrorMessage(error));
    return 1;
  }
}
