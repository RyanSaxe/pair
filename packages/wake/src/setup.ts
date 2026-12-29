import path from "node:path";
import { parseArgs } from "node:util";
import {
  getErrorMessage,
  normalizeBooleanFlags,
  parsePositivePid,
  pathExists,
  resolveHomeDir,
} from "./process.ts";
import { registerAgent } from "./registry.ts";
import {
  parseHookPayload,
  resolveAntigravityHookMessage,
} from "./setup-hook.ts";
import type { InstallCodexRulesOptions } from "./setup-codex.ts";
import {
  CLI_SETUP_SPECS,
  SUPPORTED_SETUP_CLIS,
  readJsonConfig,
  resolveCliDetectDir,
  runMcpSetupForCli,
  writeJsonConfigSafe,
} from "./setup-targets.ts";
import type {
  CliSetupContext,
  JsonSetupSpec,
  McpCliContext,
  McpServerSetupSpec,
  SetupCli,
  WakeSetupResult,
  WakeSetupStatus,
} from "./setup-targets.ts";
import { AgentCliSchema, AgentIdentitySchema } from "./types.ts";
import type { AgentIdentity } from "./types.ts";
import { detectCurrentAgent } from "./wake.ts";

export { SUPPORTED_SETUP_CLIS } from "./setup-targets.ts";
export type {
  McpServerSetupSpec,
  SetupCli,
  WakeSetupResult,
  WakeSetupStatus,
} from "./setup-targets.ts";

export const DEFAULT_WAKE_HOOK_COMMAND = "pair-mcp register --hook";

export interface SetupWakeHooksOptions {
  readonly homeDir?: string;
  readonly env?: NodeJS.ProcessEnv;
  readonly command?: string;
  readonly clis?: readonly string[];
  readonly checkOnly?: boolean;
  readonly codexRules?: InstallCodexRulesOptions;
}

export interface SetupMcpConfigsOptions {
  readonly server: McpServerSetupSpec;
  readonly homeDir?: string;
  readonly env?: NodeJS.ProcessEnv;
  readonly clis?: readonly SetupCli[];
  readonly explicit?: boolean;
  readonly checkOnly?: boolean;
}

export interface SetupExtraStepContext {
  readonly homeDir: string;
  readonly env: NodeJS.ProcessEnv;
  readonly clis: readonly SetupCli[];
  readonly explicit: boolean;
  readonly checkOnly: boolean;
  readonly flags: Readonly<Record<string, boolean>>;
}

export interface SetupExtraStepReport {
  readonly heading?: string;
  readonly lines?: readonly string[];
  readonly results?: readonly WakeSetupResult[];
  readonly statuses?: readonly WakeSetupStatus[];
}

export interface SetupCliIo {
  readonly stdout?: (line: string) => void;
  readonly stderr?: (line: string) => void;
  readonly env?: NodeJS.ProcessEnv;
  readonly homeDir?: string;
  readonly programName?: string;
  readonly helpText?: string;
  readonly defaultCommand?: string;
  readonly codexRules?: InstallCodexRulesOptions;
  readonly mcpServer?: McpServerSetupSpec;
  readonly extraBooleanFlags?: readonly string[];
  readonly extraSteps?: readonly ((
    ctx: SetupExtraStepContext,
  ) => Promise<SetupExtraStepReport | null>)[];
  readonly postRun?: (
    ctx: SetupExtraStepContext & {
      readonly wakeResults: readonly WakeSetupResult[];
      readonly mcpResults: readonly WakeSetupResult[];
    },
  ) => Promise<void> | void;
}

const CLI_ALIASES: Readonly<Record<string, SetupCli>> = {
  antigravity: "antigravity",
  agy: "antigravity",
  "claude-code": "claude-code",
  claude: "claude-code",
  codex: "codex",
  copilot: "copilot",
  opencode: "opencode",
  pi: "pi",
};

export function normalizeSetupClis(clis: readonly string[] | undefined): {
  readonly list: readonly SetupCli[];
  readonly explicit: boolean;
} {
  if (!clis || clis.length === 0) {
    return { list: SUPPORTED_SETUP_CLIS, explicit: false };
  }
  const seen = new Set<SetupCli>();
  const list: SetupCli[] = [];
  for (const raw of clis) {
    const matched = CLI_ALIASES[raw.trim().toLowerCase()];
    if (!matched) {
      throw new Error(
        `Unknown CLI "${raw}". Supported CLIs: ${SUPPORTED_SETUP_CLIS.join(", ")}.`,
      );
    }
    if (!seen.has(matched)) {
      seen.add(matched);
      list.push(matched);
    }
  }
  return { list, explicit: true };
}

async function runJsonFileSetup(
  spec: JsonSetupSpec,
  ctx: CliSetupContext,
): Promise<WakeSetupResult> {
  const configPath = spec.configPath(ctx);
  if (
    !ctx.explicit &&
    !(await pathExists(resolveCliDetectDir(ctx.homeDir, spec.cli)))
  ) {
    return { cli: spec.cli, status: "not-installed", configPath };
  }
  const snippet = spec.snippet(ctx);
  const read = await readJsonConfig(configPath);
  let result: WakeSetupResult;
  if (!read.ok) {
    result = {
      cli: spec.cli,
      status: "skipped",
      configPath,
      detail: read.detail,
      snippet,
    };
  } else if (spec.isConfigured(read.data, ctx)) {
    result = { cli: spec.cli, status: "already-configured", configPath };
  } else if (ctx.checkOnly) {
    result = {
      cli: spec.cli,
      status: "missing",
      configPath,
      detail: spec.missingDetail(ctx),
      snippet,
    };
  } else {
    const { nextData, status } = spec.apply(read.data, ctx);
    const written = await writeJsonConfigSafe(configPath, nextData);
    result = written.ok
      ? { cli: spec.cli, status, configPath }
      : {
          cli: spec.cli,
          status: "skipped",
          configPath,
          detail: written.detail,
          snippet,
        };
  }
  return spec.postRun ? spec.postRun(result, ctx) : result;
}

export async function setupWakeHooks(
  options?: SetupWakeHooksOptions,
): Promise<WakeSetupResult[]> {
  const { list, explicit } = normalizeSetupClis(options?.clis);
  const ctx: CliSetupContext = {
    homeDir: resolveHomeDir(options),
    env: options?.env ?? process.env,
    command: options?.command?.trim() || DEFAULT_WAKE_HOOK_COMMAND,
    checkOnly: options?.checkOnly === true,
    explicit,
    codexRules: options?.codexRules,
  };
  const results: WakeSetupResult[] = [];
  for (const cli of list) {
    results.push(await runJsonFileSetup(CLI_SETUP_SPECS[cli], ctx));
  }
  return results;
}

export async function setupMcpConfigs(
  options: SetupMcpConfigsOptions,
): Promise<WakeSetupResult[]> {
  const name = options.server.name.trim() || "pair";
  if (/[\r\n\0]/.test(name)) {
    throw new Error(`Invalid MCP server name "${name}".`);
  }
  const list =
    options.clis && options.clis.length > 0
      ? options.clis
      : SUPPORTED_SETUP_CLIS;
  const ctx: McpCliContext = {
    homeDir: resolveHomeDir(options),
    server: {
      name,
      command: options.server.command.trim(),
      args: options.server.args ?? [],
    },
    checkOnly: options.checkOnly === true,
    explicit:
      options.explicit ??
      (options.clis !== undefined && options.clis.length > 0),
  };
  const results: WakeSetupResult[] = [];
  for (const cli of list) {
    const res = await runMcpSetupForCli(cli, ctx);
    if (res) results.push(res);
  }
  return results;
}

export function formatWakeSetupReport(
  results: readonly WakeSetupResult[],
): string {
  const lines: string[] = [];
  for (const item of results) {
    lines.push(`${item.cli}: ${item.status} (${item.configPath})`);
    if (item.detail) lines.push(`  ${item.detail}`);
    if (item.status === "skipped" && item.snippet) {
      lines.push("  Snippet:");
      for (const snippetLine of item.snippet.split("\n")) {
        lines.push(`    ${snippetLine}`);
      }
    }
  }
  return lines.join("\n");
}

export function formatSetupHelp(programName = "pair-mcp"): string {
  return [
    `Usage: ${programName} setup [--check] [--cli CLI] [--command CMD] [--no-mcp]`,
    "",
    "Install or inspect wake registration hooks and MCP server config for installed agent CLIs.",
    "",
    `Supported CLIs: ${SUPPORTED_SETUP_CLIS.join(", ")}.`,
  ].join("\n");
}

function parseSetupArgv(
  argv: readonly string[],
  extraBooleanFlags: readonly string[] = [],
) {
  const extraOptions: Record<
    string,
    { readonly type: "boolean"; readonly default: false }
  > = {};
  for (const flag of extraBooleanFlags) {
    extraOptions[flag] = { type: "boolean", default: false };
  }
  const { values } = parseArgs({
    args: normalizeBooleanFlags(argv, ["check", ...extraBooleanFlags]),
    options: {
      help: { type: "boolean", short: "h", default: false },
      check: { type: "boolean", default: false },
      "no-mcp": { type: "boolean", default: false },
      cli: { type: "string", multiple: true, default: [] },
      command: { type: "string" },
      ...extraOptions,
    },
    strict: true,
    allowPositionals: false,
  });
  const flags: Record<string, boolean> = {};
  for (const flag of extraBooleanFlags) {
    flags[flag] = Reflect.get(values, flag) === true;
  }
  const rawClis = Array.isArray(values.cli) ? values.cli : [];
  return {
    help: values.help,
    checkOnly: values.check,
    noMcp: values["no-mcp"],
    clis: rawClis
      .filter((v): v is string => typeof v === "string")
      .flatMap((v) => v.split(","))
      .map((v) => v.trim())
      .filter(Boolean),
    command: typeof values.command === "string" ? values.command : undefined,
    flags,
  };
}

async function runExtraSteps(
  io: SetupCliIo,
  stepCtx: SetupExtraStepContext,
): Promise<SetupExtraStepReport[]> {
  const reports: SetupExtraStepReport[] = [];
  for (const step of io.extraSteps ?? []) {
    const rep = await step(stepCtx);
    if (rep) reports.push(rep);
  }
  return reports;
}

function collectExtraStepStatuses(
  reports: readonly SetupExtraStepReport[],
): WakeSetupStatus[] {
  const out: WakeSetupStatus[] = [];
  for (const report of reports) {
    if (report.statuses) out.push(...report.statuses);
    if (report.results) out.push(...report.results.map((r) => r.status));
  }
  return out;
}

function printSetupReport(
  out: (line: string) => void,
  input: {
    readonly wakeResults: readonly WakeSetupResult[];
    readonly mcpResults: readonly WakeSetupResult[];
    readonly mcpServer?: McpServerSetupSpec;
    readonly extraReports: readonly SetupExtraStepReport[];
  },
): void {
  const hasSections =
    input.mcpResults.length > 0 || input.extraReports.length > 0;
  if (hasSections) out("Wake hooks:");
  out(formatWakeSetupReport(input.wakeResults));
  if (input.mcpServer && input.mcpResults.length > 0) {
    out("");
    out(`MCP server (${input.mcpServer.name}):`);
    out(formatWakeSetupReport(input.mcpResults));
  }
  for (const report of input.extraReports) {
    out("");
    if (report.heading) out(report.heading);
    if (report.lines) {
      for (const line of report.lines) out(line);
    }
    if (report.results) out(formatWakeSetupReport(report.results));
  }
}

async function executeSetupRun(
  parsed: ReturnType<typeof parseSetupArgv>,
  io: SetupCliIo,
  out: (line: string) => void,
): Promise<number> {
  const homeDir = resolveHomeDir(io);
  const env = io.env ?? process.env;
  const { list, explicit } = normalizeSetupClis(
    parsed.clis.length > 0 ? parsed.clis : undefined,
  );
  const wakeResults = await setupWakeHooks({
    homeDir,
    env,
    command: parsed.command ?? io.defaultCommand,
    clis: explicit ? list : undefined,
    checkOnly: parsed.checkOnly,
    codexRules: io.codexRules,
  });
  const mcpResults =
    io.mcpServer && !parsed.noMcp
      ? await setupMcpConfigs({
          server: io.mcpServer,
          homeDir,
          env,
          clis: list,
          explicit,
          checkOnly: parsed.checkOnly,
        })
      : [];
  const stepCtx: SetupExtraStepContext = {
    homeDir,
    env,
    clis: list,
    explicit,
    checkOnly: parsed.checkOnly,
    flags: parsed.flags,
  };
  const extraReports = await runExtraSteps(io, stepCtx);
  printSetupReport(out, {
    wakeResults,
    mcpResults,
    mcpServer: io.mcpServer,
    extraReports,
  });
  await io.postRun?.({ ...stepCtx, wakeResults, mcpResults });
  const statuses: WakeSetupStatus[] = [
    ...wakeResults.map((r) => r.status),
    ...mcpResults.map((r) => r.status),
    ...collectExtraStepStatuses(extraReports),
  ];
  return parsed.checkOnly &&
    statuses.some((s) => s === "missing" || s === "skipped")
    ? 1
    : 0;
}

export async function runSetupCli(
  argv: readonly string[],
  io: SetupCliIo = {},
): Promise<number> {
  const out =
    io.stdout ?? ((line: string) => process.stdout.write(`${line}\n`));
  const err =
    io.stderr ?? ((line: string) => process.stderr.write(`${line}\n`));
  try {
    const parsed = parseSetupArgv(argv, io.extraBooleanFlags);
    if (parsed.help) {
      out(io.helpText ?? formatSetupHelp(io.programName ?? "pair-mcp"));
      return 0;
    }
    return await executeSetupRun(parsed, io, out);
  } catch (error) {
    err(getErrorMessage(error));
    return 1;
  }
}

// ---- `register` CLI ----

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

export function formatRegisterHelp(programName = "pair-mcp"): string {
  return [
    `Usage: ${programName} register [--name NAME] [--cli CLI] [--id ID] [--dir DIR] [--branch BRANCH] [--pid PID] [--hook]`,
    "",
    "Register this running agent process for wake delivery and multi-agent messaging.",
  ].join("\n");
}

function applyHookId(detected: AgentIdentity, hookId: string): AgentIdentity {
  return {
    ...detected,
    id: detected.cli === "codex" ? (detected.threadId ?? hookId) : hookId,
    sessionId: detected.sessionId ?? hookId,
    ...(detected.cli === "antigravity"
      ? { conversationId: detected.conversationId ?? hookId }
      : {}),
  };
}

function resolveBaseIdentity(
  detected: AgentIdentity | null,
  cliOptions: RegisterCliOptions,
  hookId?: string,
): AgentIdentity | null {
  if (!detected) return null;
  if (cliOptions.cli !== undefined && cliOptions.cli !== detected.cli) {
    return null;
  }
  if (cliOptions.id !== undefined && cliOptions.id !== detected.id) return null;
  return !cliOptions.id && hookId ? applyHookId(detected, hookId) : detected;
}

function defaultLocalId(explicitPid: number | undefined): string {
  return `local-${explicitPid ?? (process.ppid || process.pid)}`;
}

function resolveRegisterIdentity(input: {
  readonly cliOptions: RegisterCliOptions;
  readonly hookId?: string;
  readonly env: NodeJS.ProcessEnv;
  readonly directory: string;
  readonly explicitPid: number | undefined;
}): AgentIdentity {
  const { cliOptions, hookId, env, directory, explicitPid } = input;
  const base = resolveBaseIdentity(
    detectCurrentAgent(env, { cwd: directory }),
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

async function readStdinRaw(stdinText?: string): Promise<string> {
  if (stdinText !== undefined) return stdinText;
  if (process.stdin.isTTY) return "";
  const chunks: Buffer[] = [];
  for await (const chunk of process.stdin) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk)));
  }
  return Buffer.concat(chunks).toString("utf8");
}

function parseOptionalPidFlag(raw: string | undefined): number | undefined {
  if (raw === undefined) return undefined;
  const pid = parsePositivePid(raw);
  if (pid === undefined) throw new Error(`Invalid --pid value: "${raw}".`);
  return pid;
}

async function tryUnwakeableHookFallback(input: {
  readonly cliOptions: RegisterCliOptions;
  readonly hookInput: ReturnType<typeof parseHookPayload>;
  readonly env: NodeJS.ProcessEnv;
  readonly directory: string;
  readonly io: RegisterCliIo;
}): Promise<{
  readonly handled: boolean;
  readonly output: string | null;
  readonly emitOnHook?: boolean;
}> {
  const { cliOptions, hookInput, env, directory, io } = input;
  if (
    cliOptions.hook !== true ||
    cliOptions.cli !== undefined ||
    detectCurrentAgent(env, { cwd: directory }) !== null
  ) {
    return { handled: false, output: null };
  }
  const message = await resolveAntigravityHookMessage({
    name: cliOptions.name,
    programName: io.programName,
    hookInput,
    env,
    hasExplicitEnv: io.env !== undefined,
    stateDir: io.stateDir,
    isPidAlive: io.isPidAlive,
  });
  return { handled: true, output: message, emitOnHook: message !== null };
}

async function performCliRegistration(
  cliOptions: RegisterCliOptions,
  io: RegisterCliIo,
): Promise<{ readonly output: string | null; readonly emitOnHook?: boolean }> {
  const env = io.env ?? process.env;
  const cwd = io.cwd ?? process.cwd();
  const hookInput =
    cliOptions.hook === true
      ? parseHookPayload(await readStdinRaw(io.stdinText))
      : {};
  const explicitPid = parseOptionalPidFlag(cliOptions.pid);
  const dirFlag = cliOptions.dir ?? hookInput.cwd;
  const directory = dirFlag ? path.resolve(cwd, dirFlag) : cwd;
  const hookFallback = await tryUnwakeableHookFallback({
    cliOptions,
    hookInput,
    env,
    directory,
    io,
  });
  if (hookFallback.handled) return hookFallback;
  const identity = resolveRegisterIdentity({
    cliOptions,
    hookId: hookInput.id,
    env,
    directory,
    explicitPid,
  });
  const entry = await registerAgent({
    identity,
    name: cliOptions.name,
    directory,
    branch: cliOptions.branch,
    ...(explicitPid === undefined ? {} : { pid: explicitPid }),
    ...(io.stateDir ? { stateDir: io.stateDir } : {}),
    env,
    isPidAlive: io.isPidAlive,
  });
  return { output: `registered: ${entry.name} (${entry.id})` };
}

export async function registerFromCliOptions(
  cliOptions: RegisterCliOptions,
  io: RegisterCliIo = {},
): Promise<number> {
  const out =
    io.stdout ?? ((line: string) => process.stdout.write(`${line}\n`));
  const isHook = cliOptions.hook === true;
  try {
    const result = await performCliRegistration(cliOptions, io);
    if (result.output && (!isHook || result.emitOnHook)) out(result.output);
    return 0;
  } catch (error) {
    if (isHook) return 0;
    throw error;
  }
}

export async function runRegisterCli(
  argv: readonly string[],
  io: RegisterCliIo = {},
): Promise<number> {
  const out =
    io.stdout ?? ((line: string) => process.stdout.write(`${line}\n`));
  const err =
    io.stderr ?? ((line: string) => process.stderr.write(`${line}\n`));
  const isHookHint = argv.some(
    (token) => token === "--hook" || token === "--hook=true",
  );
  try {
    const { values } = parseArgs({
      args: normalizeBooleanFlags(argv, ["hook", "help"], { strict: true }),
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
    if (values.help) {
      out(formatRegisterHelp(io.programName ?? "pair-mcp"));
      return 0;
    }
    return await registerFromCliOptions(values, io);
  } catch (error) {
    if (isHookHint) return 0;
    err(getErrorMessage(error));
    return 1;
  }
}
