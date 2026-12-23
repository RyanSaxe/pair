import { constants as fsConstants } from "node:fs";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { getErrorCode } from "./process.ts";
import {
  DEFAULT_PAIR_CODEX_RULE,
  checkCodexRules,
  installCodexRules,
  resolveCodexRulesPath,
} from "./setup-codex.ts";

export const DEFAULT_WAKE_HOOK_COMMAND = "pair-mcp register --hook";

export const SUPPORTED_SETUP_CLIS = [
  "antigravity",
  "claude-code",
  "codex",
  "copilot",
  "opencode",
  "pi",
] as const;

export type SetupCli = (typeof SUPPORTED_SETUP_CLIS)[number];

export type WakeSetupStatus =
  | "installed"
  | "updated"
  | "already-configured"
  | "missing"
  | "not-installed"
  | "skipped";

export interface WakeSetupResult {
  readonly cli: SetupCli;
  readonly status: WakeSetupStatus;
  readonly configPath: string;
  readonly detail?: string;
  readonly snippet?: string;
}

export interface SetupWakeHooksOptions {
  readonly homeDir?: string;
  readonly env?: NodeJS.ProcessEnv;
  readonly command?: string;
  readonly clis?: readonly string[];
  readonly checkOnly?: boolean;
}

export interface SetupCliIo {
  readonly stdout?: (line: string) => void;
  readonly stderr?: (line: string) => void;
  readonly env?: NodeJS.ProcessEnv;
  readonly homeDir?: string;
  readonly programName?: string;
  readonly defaultCommand?: string;
}

type JsonObject = Record<string, unknown>;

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

const READONLY_ERR_CODES = new Set(["EACCES", "EROFS", "EPERM"]);
const PAIR_REGISTER_CMD_PATTERN =
  /(?:^|[\s/\\])(?:pair|pair-mcp|cli\.mjs)(?:["'\s]|$).*register.*--hook/;
const OLD_OPENCODE_PLUGIN_PATTERN =
  /(?:opencode-plugin\.js|adapters[/\\]opencode(?:[/\\](?:plugin|server)\.js)?)$/;
const OLD_PI_EXTENSION_PATTERN =
  /(?:pi-extension\.js|adapters[/\\]pi[/\\]extension\.js)$/;

function isRecord(value: unknown): value is JsonObject {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function cloneJsonObject(value: unknown): JsonObject {
  return isRecord(value) ? { ...value } : {};
}

function resolveListenerPath(filename: string): string {
  const here = path.dirname(fileURLToPath(import.meta.url));
  return path.resolve(here, "..", "listeners", filename);
}

function resolveHomeDir(options?: SetupWakeHooksOptions): string {
  if (options?.homeDir?.trim()) return path.resolve(options.homeDir.trim());
  const envHome = options?.env?.HOME?.trim();
  if (envHome) return path.resolve(envHome);
  return os.homedir();
}

function normalizeRequestedClis(clis: readonly string[] | undefined): {
  readonly list: readonly SetupCli[];
  readonly explicit: boolean;
} {
  if (!clis || clis.length === 0) {
    return { list: SUPPORTED_SETUP_CLIS, explicit: false };
  }
  const seen = new Set<SetupCli>();
  const resolved: SetupCli[] = [];
  for (const raw of clis) {
    const normalized = raw.trim().toLowerCase();
    const matched = CLI_ALIASES[normalized];
    if (!matched) {
      throw new Error(
        `Unknown CLI "${raw}". Supported CLIs: ${SUPPORTED_SETUP_CLIS.join(", ")}.`,
      );
    }
    if (!seen.has(matched)) {
      seen.add(matched);
      resolved.push(matched);
    }
  }
  return { list: resolved, explicit: true };
}

async function pathExists(targetPath: string): Promise<boolean> {
  try {
    await fs.lstat(targetPath);
    return true;
  } catch (err) {
    if (getErrorCode(err) === "ENOENT") return false;
    throw err;
  }
}

type ReadJsonResult =
  | { readonly ok: true; readonly exists: boolean; readonly data: JsonObject }
  | { readonly ok: false; readonly detail: string };

async function readJsonConfig(configPath: string): Promise<ReadJsonResult> {
  let raw: string;
  try {
    raw = await fs.readFile(configPath, "utf8");
  } catch (err) {
    if (getErrorCode(err) === "ENOENT") {
      return { ok: true, exists: false, data: {} };
    }
    const code = getErrorCode(err) ?? "ERR";
    return { ok: false, detail: `Cannot read ${configPath} (${code}).` };
  }
  if (raw.trim().length === 0) {
    return { ok: true, exists: true, data: {} };
  }
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!isRecord(parsed)) {
      return {
        ok: false,
        detail: `${configPath} must contain a JSON object.`,
      };
    }
    return { ok: true, exists: true, data: parsed };
  } catch {
    return {
      ok: false,
      detail: `${configPath} is not valid JSON. Update it manually.`,
    };
  }
}

type WriteJsonResult =
  | { readonly ok: true }
  | { readonly ok: false; readonly detail: string };

async function checkReadonlySymlink(
  targetPath: string,
): Promise<{ readonly isSymlink: boolean; readonly readonly: boolean }> {
  try {
    const stat = await fs.lstat(targetPath);
    if (!stat.isSymbolicLink()) return { isSymlink: false, readonly: false };
    try {
      const targetStat = await fs.stat(targetPath);
      if ((targetStat.mode & 0o222) === 0) {
        return { isSymlink: true, readonly: true };
      }
      await fs.access(targetPath, fsConstants.W_OK);
      return { isSymlink: true, readonly: false };
    } catch {
      return { isSymlink: true, readonly: true };
    }
  } catch {
    return { isSymlink: false, readonly: false };
  }
}

async function writeJsonConfigSafe(
  configPath: string,
  data: JsonObject,
): Promise<WriteJsonResult> {
  const linkInfo = await checkReadonlySymlink(configPath);
  if (linkInfo.readonly) {
    return {
      ok: false,
      detail: `${configPath} is a read-only symlink (for example, managed by Nix). Configure it manually using the snippet.`,
    };
  }
  const text = `${JSON.stringify(data, null, 2)}\n`;
  try {
    const writeTarget = linkInfo.isSymlink
      ? await fs.realpath(configPath)
      : configPath;
    await fs.mkdir(path.dirname(writeTarget), { recursive: true });
    await fs.writeFile(writeTarget, text, "utf8");
    return { ok: true };
  } catch (err) {
    const code = getErrorCode(err);
    if (code && READONLY_ERR_CODES.has(code)) {
      return {
        ok: false,
        detail: linkInfo.isSymlink
          ? `${configPath} is a read-only symlink (for example, managed by Nix). Configure it manually using the snippet.`
          : `Cannot write ${configPath} (${code}). Configure it manually using the snippet.`,
      };
    }
    throw err;
  }
}

function isPairRegisterCommand(value: unknown, expected: string): boolean {
  if (typeof value !== "string") return false;
  return value === expected || PAIR_REGISTER_CMD_PATTERN.test(value);
}

function extractEntryCommand(entry: unknown): string | undefined {
  if (!isRecord(entry)) return undefined;
  const direct = entry.command;
  if (entry.type === "command" && typeof direct === "string") return direct;
  const nested = entry.hooks;
  if (!Array.isArray(nested)) return undefined;
  for (const item of nested) {
    if (
      isRecord(item) &&
      item.type === "command" &&
      typeof item.command === "string"
    ) {
      return item.command;
    }
  }
  return undefined;
}

function hasExactSessionStartHook(
  entries: readonly unknown[],
  command: string,
): boolean {
  return entries.some((entry) => {
    if (!isRecord(entry) || !Array.isArray(entry.hooks)) return false;
    return entry.hooks.some(
      (item) =>
        isRecord(item) && item.type === "command" && item.command === command,
    );
  });
}

function updateSessionStartHooksList(
  existingList: readonly unknown[],
  command: string,
): { readonly list: unknown[]; readonly status: "installed" | "updated" } {
  let replaced = false;
  const nextList = existingList.map((entry) => {
    const cmd = extractEntryCommand(entry);
    if (!replaced && cmd !== undefined && isPairRegisterCommand(cmd, command)) {
      replaced = true;
      return { hooks: [{ type: "command", command }] };
    }
    return entry;
  });
  if (replaced) return { list: nextList, status: "updated" };
  return {
    list: [...nextList, { hooks: [{ type: "command", command }] }],
    status: "installed",
  };
}

interface CliSetupContext {
  readonly homeDir: string;
  readonly env: NodeJS.ProcessEnv;
  readonly command: string;
  readonly checkOnly: boolean;
  readonly explicit: boolean;
}

function buildAntigravitySnippet(command: string): string {
  return JSON.stringify(
    {
      "pair-register": {
        PreInvocation: [{ type: "command", command }],
      },
    },
    null,
    2,
  );
}

function isAntigravityConfigured(data: JsonObject, command: string): boolean {
  const section = data["pair-register"];
  if (!isRecord(section) || !Array.isArray(section.PreInvocation)) return false;
  return section.PreInvocation.some(
    (item) =>
      isRecord(item) && item.type === "command" && item.command === command,
  );
}

async function setupAntigravity(
  ctx: CliSetupContext,
): Promise<WakeSetupResult> {
  const detectDir = path.join(ctx.homeDir, ".gemini");
  const configPath = path.join(detectDir, "config", "hooks.json");
  if (!ctx.explicit && !(await pathExists(detectDir))) {
    return { cli: "antigravity", status: "not-installed", configPath };
  }
  const snippet = buildAntigravitySnippet(ctx.command);
  const read = await readJsonConfig(configPath);
  if (!read.ok) {
    return {
      cli: "antigravity",
      status: "skipped",
      configPath,
      detail: read.detail,
      snippet,
    };
  }
  if (isAntigravityConfigured(read.data, ctx.command)) {
    return { cli: "antigravity", status: "already-configured", configPath };
  }
  if (ctx.checkOnly) {
    return {
      cli: "antigravity",
      status: "missing",
      configPath,
      detail: 'Missing "pair-register" PreInvocation hook.',
      snippet,
    };
  }
  const hadSection = "pair-register" in read.data;
  const nextData: JsonObject = {
    ...read.data,
    "pair-register": {
      PreInvocation: [{ type: "command", command: ctx.command }],
    },
  };
  const written = await writeJsonConfigSafe(configPath, nextData);
  if (!written.ok) {
    return {
      cli: "antigravity",
      status: "skipped",
      configPath,
      detail: written.detail,
      snippet,
    };
  }
  return {
    cli: "antigravity",
    status: hadSection ? "updated" : "installed",
    configPath,
  };
}

function buildSessionStartSnippet(command: string): string {
  return JSON.stringify(
    {
      hooks: {
        SessionStart: [{ hooks: [{ type: "command", command }] }],
      },
    },
    null,
    2,
  );
}

async function setupSessionStartJson(options: {
  readonly cli: SetupCli;
  readonly configPath: string;
  readonly command: string;
  readonly checkOnly: boolean;
}): Promise<WakeSetupResult> {
  const { cli, configPath, command, checkOnly } = options;
  const snippet = buildSessionStartSnippet(command);
  const read = await readJsonConfig(configPath);
  if (!read.ok) {
    return { cli, status: "skipped", configPath, detail: read.detail, snippet };
  }
  const hooksObj = cloneJsonObject(read.data.hooks);
  const existingList = Array.isArray(hooksObj.SessionStart)
    ? hooksObj.SessionStart
    : [];
  if (hasExactSessionStartHook(existingList, command)) {
    return { cli, status: "already-configured", configPath };
  }
  if (checkOnly) {
    return {
      cli,
      status: "missing",
      configPath,
      detail: "Missing SessionStart wake registration hook.",
      snippet,
    };
  }
  const { list, status } = updateSessionStartHooksList(existingList, command);
  const nextData: JsonObject = {
    ...read.data,
    hooks: { ...hooksObj, SessionStart: list },
  };
  const written = await writeJsonConfigSafe(configPath, nextData);
  if (!written.ok) {
    return {
      cli,
      status: "skipped",
      configPath,
      detail: written.detail,
      snippet,
    };
  }
  return { cli, status, configPath };
}

async function setupClaudeCode(ctx: CliSetupContext): Promise<WakeSetupResult> {
  const detectDir = path.join(ctx.homeDir, ".claude");
  const configPath = path.join(detectDir, "settings.json");
  if (!ctx.explicit && !(await pathExists(detectDir))) {
    return { cli: "claude-code", status: "not-installed", configPath };
  }
  return setupSessionStartJson({
    cli: "claude-code",
    configPath,
    command: ctx.command,
    checkOnly: ctx.checkOnly,
  });
}

async function ensureCodexRulesSafe(options: {
  readonly codexHome: string;
  readonly env: NodeJS.ProcessEnv;
  readonly checkOnly: boolean;
}): Promise<{
  readonly status:
    | "installed"
    | "updated"
    | "already-configured"
    | "missing"
    | "skipped";
  readonly detail?: string;
}> {
  const { codexHome, env, checkOnly } = options;
  const rulesPath = resolveCodexRulesPath({ codexHome, env });
  const checked = await checkCodexRules({ codexHome, env });
  if (checked.upToDate) {
    return { status: "already-configured" };
  }
  if (checkOnly) {
    return { status: "missing", detail: `Missing Codex rules (${rulesPath}).` };
  }
  const linkInfo = await checkReadonlySymlink(rulesPath);
  if (linkInfo.readonly) {
    return {
      status: "skipped",
      detail: `${rulesPath} is a read-only symlink. Add: ${DEFAULT_PAIR_CODEX_RULE}`,
    };
  }
  try {
    const installed = await installCodexRules({ codexHome, env });
    if (installed.status === "created") return { status: "installed" };
    if (installed.status === "updated") return { status: "updated" };
    return { status: "already-configured" };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return { status: "skipped", detail: message };
  }
}

function resolveCombinedCodexStatus(
  hooksStatus: WakeSetupStatus,
  rulesStatus: WakeSetupStatus,
): WakeSetupStatus {
  const pair = new Set<WakeSetupStatus>([hooksStatus, rulesStatus]);
  if (pair.has("skipped")) return "skipped";
  if (pair.has("missing")) return "missing";
  if (
    hooksStatus === "already-configured" &&
    rulesStatus === "already-configured"
  ) {
    return "already-configured";
  }
  return pair.has("installed") ? "installed" : "updated";
}

function combineCodexResults(
  hooksRes: WakeSetupResult,
  rulesRes: Awaited<ReturnType<typeof ensureCodexRulesSafe>>,
): WakeSetupResult {
  const details = [hooksRes.detail, rulesRes.detail].filter((d): d is string =>
    Boolean(d),
  );
  const status = resolveCombinedCodexStatus(hooksRes.status, rulesRes.status);
  if (details.length === 0) return { ...hooksRes, status };
  return { ...hooksRes, status, detail: details.join(" ") };
}

async function setupCodex(ctx: CliSetupContext): Promise<WakeSetupResult> {
  const codexHome = path.join(ctx.homeDir, ".codex");
  const configPath = path.join(codexHome, "hooks.json");
  if (!ctx.explicit && !(await pathExists(codexHome))) {
    return { cli: "codex", status: "not-installed", configPath };
  }
  const hooksRes = await setupSessionStartJson({
    cli: "codex",
    configPath,
    command: ctx.command,
    checkOnly: ctx.checkOnly,
  });
  const rulesRes = await ensureCodexRulesSafe({
    codexHome,
    env: ctx.env,
    checkOnly: ctx.checkOnly,
  });
  return combineCodexResults(hooksRes, rulesRes);
}

function buildCopilotSnippet(command: string): string {
  return JSON.stringify(
    {
      version: 1,
      hooks: {
        sessionStart: [{ type: "command", bash: command, timeoutSec: 30 }],
      },
    },
    null,
    2,
  );
}

function updateCopilotSessionStart(
  existingList: readonly unknown[],
  command: string,
): { readonly list: unknown[]; readonly status: "installed" | "updated" } {
  const nextEntry = { type: "command", bash: command, timeoutSec: 30 };
  let replaced = false;
  const list = existingList.map((item) => {
    if (
      !replaced &&
      isRecord(item) &&
      item.type === "command" &&
      isPairRegisterCommand(item.bash, command)
    ) {
      replaced = true;
      return nextEntry;
    }
    return item;
  });
  if (replaced) return { list, status: "updated" };
  return { list: [...list, nextEntry], status: "installed" };
}

async function setupCopilot(ctx: CliSetupContext): Promise<WakeSetupResult> {
  const detectDir = path.join(ctx.homeDir, ".copilot");
  const configPath = path.join(detectDir, "hooks", "pair.json");
  if (!ctx.explicit && !(await pathExists(detectDir))) {
    return { cli: "copilot", status: "not-installed", configPath };
  }
  const snippet = buildCopilotSnippet(ctx.command);
  const read = await readJsonConfig(configPath);
  if (!read.ok) {
    return {
      cli: "copilot",
      status: "skipped",
      configPath,
      detail: read.detail,
      snippet,
    };
  }
  const hooksObj = cloneJsonObject(read.data.hooks);
  const existingList = Array.isArray(hooksObj.sessionStart)
    ? hooksObj.sessionStart
    : [];
  const configured = existingList.some(
    (item) =>
      isRecord(item) && item.type === "command" && item.bash === ctx.command,
  );
  if (configured) {
    return { cli: "copilot", status: "already-configured", configPath };
  }
  if (ctx.checkOnly) {
    return {
      cli: "copilot",
      status: "missing",
      configPath,
      detail: "Missing Copilot sessionStart wake hook.",
      snippet,
    };
  }
  const { list, status } = updateCopilotSessionStart(existingList, ctx.command);
  const nextData: JsonObject = {
    version: typeof read.data.version === "number" ? read.data.version : 1,
    ...read.data,
    hooks: { ...hooksObj, sessionStart: list },
  };
  const written = await writeJsonConfigSafe(configPath, nextData);
  if (!written.ok) {
    return {
      cli: "copilot",
      status: "skipped",
      configPath,
      detail: written.detail,
      snippet,
    };
  }
  return { cli: "copilot", status, configPath };
}

function updatePluginArray(options: {
  readonly existing: readonly unknown[];
  readonly targetPath: string;
  readonly oldPattern: RegExp;
}): { readonly list: unknown[]; readonly status: "installed" | "updated" } {
  const { existing, targetPath, oldPattern } = options;
  let replaced = false;
  const list: unknown[] = [];
  for (const item of existing) {
    if (typeof item === "string" && oldPattern.test(item)) {
      if (!replaced) {
        list.push(targetPath);
        replaced = true;
      }
      continue;
    }
    list.push(item);
  }
  if (replaced) return { list, status: "updated" };
  return { list: [...list, targetPath], status: "installed" };
}

async function setupListenerArrayConfig(options: {
  readonly cli: SetupCli;
  readonly detectDir: string;
  readonly configPath: string;
  readonly arrayKey: string;
  readonly listenerPath: string;
  readonly oldPattern: RegExp;
  readonly ctx: CliSetupContext;
}): Promise<WakeSetupResult> {
  const {
    cli,
    detectDir,
    configPath,
    arrayKey,
    listenerPath,
    oldPattern,
    ctx,
  } = options;
  if (!ctx.explicit && !(await pathExists(detectDir))) {
    return { cli, status: "not-installed", configPath };
  }
  const snippet = JSON.stringify({ [arrayKey]: [listenerPath] }, null, 2);
  const read = await readJsonConfig(configPath);
  if (!read.ok) {
    return { cli, status: "skipped", configPath, detail: read.detail, snippet };
  }
  const existing = Array.isArray(read.data[arrayKey])
    ? read.data[arrayKey]
    : [];
  if (existing.includes(listenerPath)) {
    return { cli, status: "already-configured", configPath };
  }
  if (ctx.checkOnly) {
    return {
      cli,
      status: "missing",
      configPath,
      detail: `Missing "${listenerPath}" in "${arrayKey}".`,
      snippet,
    };
  }
  const { list, status } = updatePluginArray({
    existing,
    targetPath: listenerPath,
    oldPattern,
  });
  const nextData: JsonObject = { ...read.data, [arrayKey]: list };
  const written = await writeJsonConfigSafe(configPath, nextData);
  if (!written.ok) {
    return {
      cli,
      status: "skipped",
      configPath,
      detail: written.detail,
      snippet,
    };
  }
  return { cli, status, configPath };
}

function setupOpenCode(ctx: CliSetupContext): Promise<WakeSetupResult> {
  const detectDir = path.join(ctx.homeDir, ".config", "opencode");
  return setupListenerArrayConfig({
    cli: "opencode",
    detectDir,
    configPath: path.join(detectDir, "opencode.json"),
    arrayKey: "plugin",
    listenerPath: resolveListenerPath("opencode-plugin.js"),
    oldPattern: OLD_OPENCODE_PLUGIN_PATTERN,
    ctx,
  });
}

function setupPi(ctx: CliSetupContext): Promise<WakeSetupResult> {
  const detectDir = path.join(ctx.homeDir, ".pi");
  return setupListenerArrayConfig({
    cli: "pi",
    detectDir,
    configPath: path.join(detectDir, "agent", "settings.json"),
    arrayKey: "packages",
    listenerPath: resolveListenerPath("pi-extension.js"),
    oldPattern: OLD_PI_EXTENSION_PATTERN,
    ctx,
  });
}

const CLI_SETUP_HANDLERS: Readonly<
  Record<SetupCli, (ctx: CliSetupContext) => Promise<WakeSetupResult>>
> = {
  antigravity: setupAntigravity,
  "claude-code": setupClaudeCode,
  codex: setupCodex,
  copilot: setupCopilot,
  opencode: setupOpenCode,
  pi: setupPi,
};

export async function setupWakeHooks(
  options?: SetupWakeHooksOptions,
): Promise<WakeSetupResult[]> {
  const homeDir = resolveHomeDir(options);
  const env = options?.env ?? process.env;
  const command = options?.command?.trim() || DEFAULT_WAKE_HOOK_COMMAND;
  const checkOnly = options?.checkOnly === true;
  const { list, explicit } = normalizeRequestedClis(options?.clis);
  const ctx: CliSetupContext = { homeDir, env, command, checkOnly, explicit };
  const results: WakeSetupResult[] = [];
  for (const cli of list) {
    results.push(await CLI_SETUP_HANDLERS[cli](ctx));
  }
  return results;
}

export function formatWakeSetupReport(
  results: readonly WakeSetupResult[],
): string {
  const lines: string[] = [];
  for (const item of results) {
    lines.push(`${item.cli}: ${item.status} (${item.configPath})`);
    if (item.detail) {
      lines.push(`  ${item.detail}`);
    }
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
    `Usage: ${programName} setup [--check] [--cli CLI] [--command CMD]`,
    "",
    "Install or inspect wake registration hooks and plugins for installed agent CLIs.",
    "",
    `Supported CLIs: ${SUPPORTED_SETUP_CLIS.join(", ")}.`,
  ].join("\n");
}

interface ParsedSetupArgv {
  readonly help: boolean;
  readonly checkOnly: boolean;
  readonly clis: string[];
  readonly command?: string;
}

function splitFlagToken(token: string): {
  readonly key: string;
  readonly inlineVal?: string;
} {
  const eq = token.indexOf("=");
  if (eq > 2) {
    return { key: token.slice(2, eq), inlineVal: token.slice(eq + 1) };
  }
  return { key: token.slice(2) };
}

function isTruthyFlag(inlineVal: string | undefined): boolean {
  if (inlineVal === undefined) return true;
  const normalized = inlineVal.toLowerCase();
  return normalized === "true" || normalized === "1";
}

function appendCliNames(clis: string[], rawValue: string): void {
  for (const part of rawValue.split(",")) {
    const trimmed = part.trim();
    if (trimmed) clis.push(trimmed);
  }
}

function parseSetupFlagToken(state: {
  readonly token: string;
  readonly nextToken?: string;
  readonly clis: string[];
  readonly programName: string;
  setCheck: (val: boolean) => void;
  setCommand: (val: string) => void;
}): boolean {
  const { token, nextToken, clis, programName } = state;
  const { key, inlineVal } = splitFlagToken(token);
  if (key === "check") {
    state.setCheck(isTruthyFlag(inlineVal));
    return false;
  }
  if (key !== "cli" && key !== "command") {
    throw new Error(
      `Unknown flag "--${key}" for "${programName} setup". Run "${programName} setup --help".`,
    );
  }
  const value = inlineVal ?? nextToken;
  if (value === undefined || (inlineVal === undefined && value === "--")) {
    throw new Error(`Flag "--${key}" requires a value.`);
  }
  if (key === "cli") appendCliNames(clis, value);
  else state.setCommand(value);
  return inlineVal === undefined;
}

function parseSetupArgv(
  argv: readonly string[],
  programName: string,
): ParsedSetupArgv {
  let help = false;
  let checkOnly = false;
  let command: string | undefined;
  const clis: string[] = [];
  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i];
    if (token === undefined) continue;
    if (token === "-h" || token === "--help") {
      help = true;
      continue;
    }
    if (!token.startsWith("--")) {
      throw new Error(
        `Unexpected argument "${token}" for "${programName} setup". Run "${programName} setup --help".`,
      );
    }
    const consumedNext = parseSetupFlagToken({
      token,
      nextToken: argv[i + 1],
      clis,
      programName,
      setCheck: (v) => {
        checkOnly = v;
      },
      setCommand: (v) => {
        command = v;
      },
    });
    if (consumedNext) i += 1;
  }
  return { help, checkOnly, clis, command };
}

function setupExitCode(
  results: readonly WakeSetupResult[],
  checkOnly: boolean,
): number {
  if (!checkOnly) return 0;
  const incomplete = results.some(
    (item) => item.status === "missing" || item.status === "skipped",
  );
  return incomplete ? 1 : 0;
}

export async function runSetupCli(
  argv: readonly string[],
  io: SetupCliIo = {},
): Promise<number> {
  const out =
    io.stdout ?? ((line: string) => process.stdout.write(`${line}\n`));
  const err =
    io.stderr ?? ((line: string) => process.stderr.write(`${line}\n`));
  const programName = io.programName ?? "pair-mcp";
  try {
    const parsed = parseSetupArgv(argv, programName);
    if (parsed.help) {
      out(formatSetupHelp(programName));
      return 0;
    }
    const results = await setupWakeHooks({
      homeDir: io.homeDir,
      env: io.env,
      command: parsed.command ?? io.defaultCommand,
      clis: parsed.clis.length > 0 ? parsed.clis : undefined,
      checkOnly: parsed.checkOnly,
    });
    out(formatWakeSetupReport(results));
    return setupExitCode(results, parsed.checkOnly);
  } catch (error) {
    err(error instanceof Error ? error.message : String(error));
    return 1;
  }
}
