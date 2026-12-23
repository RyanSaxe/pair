import { constants as fsConstants } from "node:fs";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { getErrorCode, getErrorMessage } from "./process.ts";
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

interface CliSetupContext {
  readonly homeDir: string;
  readonly env: NodeJS.ProcessEnv;
  readonly command: string;
  readonly checkOnly: boolean;
  readonly explicit: boolean;
}

interface JsonSetupSpec {
  readonly cli: SetupCli;
  readonly detectDir: (ctx: CliSetupContext) => string;
  readonly configPath: (ctx: CliSetupContext) => string;
  readonly snippet: (ctx: CliSetupContext) => string;
  readonly missingDetail: (ctx: CliSetupContext) => string;
  readonly isConfigured: (data: JsonObject, ctx: CliSetupContext) => boolean;
  readonly apply: (
    data: JsonObject,
    ctx: CliSetupContext,
  ) => {
    readonly nextData: JsonObject;
    readonly status: "installed" | "updated";
  };
  readonly postRun?: (
    res: WakeSetupResult,
    ctx: CliSetupContext,
  ) => Promise<WakeSetupResult>;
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
  const explicit = options?.homeDir?.trim() || options?.env?.HOME?.trim();
  return explicit ? path.resolve(explicit) : os.homedir();
}

function normalizeRequestedClis(clis: readonly string[] | undefined): {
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

async function pathExists(targetPath: string): Promise<boolean> {
  try {
    await fs.lstat(targetPath);
    return true;
  } catch (err) {
    if (getErrorCode(err) === "ENOENT") return false;
    throw err;
  }
}

async function readJsonConfig(
  configPath: string,
): Promise<
  | { readonly ok: true; readonly data: JsonObject }
  | { readonly ok: false; readonly detail: string }
> {
  let raw: string;
  try {
    raw = await fs.readFile(configPath, "utf8");
  } catch (err) {
    if (getErrorCode(err) === "ENOENT") return { ok: true, data: {} };
    return {
      ok: false,
      detail: `Cannot read ${configPath} (${getErrorCode(err) ?? "ERR"}).`,
    };
  }
  if (raw.trim().length === 0) return { ok: true, data: {} };
  try {
    const parsed: unknown = JSON.parse(raw);
    return isRecord(parsed)
      ? { ok: true, data: parsed }
      : { ok: false, detail: `${configPath} must contain a JSON object.` };
  } catch {
    return {
      ok: false,
      detail: `${configPath} is not valid JSON. Update it manually.`,
    };
  }
}

async function checkReadonlySymlink(
  targetPath: string,
): Promise<{ readonly isSymlink: boolean; readonly readonly: boolean }> {
  try {
    const stat = await fs.lstat(targetPath);
    if (!stat.isSymbolicLink()) return { isSymlink: false, readonly: false };
    const targetStat = await fs.stat(targetPath);
    if ((targetStat.mode & 0o222) === 0) {
      return { isSymlink: true, readonly: true };
    }
    await fs.access(targetPath, fsConstants.W_OK);
    return { isSymlink: true, readonly: false };
  } catch (err) {
    return getErrorCode(err) === "ENOENT"
      ? { isSymlink: false, readonly: false }
      : { isSymlink: true, readonly: true };
  }
}

async function writeJsonConfigSafe(
  configPath: string,
  data: JsonObject,
): Promise<
  { readonly ok: true } | { readonly ok: false; readonly detail: string }
> {
  const linkInfo = await checkReadonlySymlink(configPath);
  const readonlyMsg = `${configPath} is a read-only symlink (for example, managed by Nix). Configure it manually using the snippet.`;
  if (linkInfo.readonly) return { ok: false, detail: readonlyMsg };
  try {
    const writeTarget = linkInfo.isSymlink
      ? await fs.realpath(configPath)
      : configPath;
    await fs.mkdir(path.dirname(writeTarget), { recursive: true });
    await fs.writeFile(
      writeTarget,
      `${JSON.stringify(data, null, 2)}\n`,
      "utf8",
    );
    return { ok: true };
  } catch (err) {
    const code = getErrorCode(err);
    if (code && READONLY_ERR_CODES.has(code)) {
      return {
        ok: false,
        detail: linkInfo.isSymlink
          ? readonlyMsg
          : `Cannot write ${configPath} (${code}). Configure it manually using the snippet.`,
      };
    }
    throw err;
  }
}

function isPairRegisterCommand(value: unknown, expected: string): boolean {
  return (
    typeof value === "string" &&
    (value === expected || PAIR_REGISTER_CMD_PATTERN.test(value))
  );
}

function extractEntryCommand(entry: unknown): string | undefined {
  if (!isRecord(entry)) return undefined;
  if (entry.type === "command" && typeof entry.command === "string") {
    return entry.command;
  }
  if (!Array.isArray(entry.hooks)) return undefined;
  const cmdItem = entry.hooks.find(
    (item): item is JsonObject =>
      isRecord(item) &&
      item.type === "command" &&
      typeof item.command === "string",
  );
  return typeof cmdItem?.command === "string" ? cmdItem.command : undefined;
}

function upsertListEntry(
  existing: readonly unknown[],
  matches: (item: unknown) => boolean,
  nextEntry: unknown,
): { readonly list: unknown[]; readonly status: "installed" | "updated" } {
  let replaced = false;
  const list: unknown[] = [];
  for (const item of existing) {
    if (matches(item)) {
      if (!replaced) {
        list.push(nextEntry);
        replaced = true;
      }
      continue;
    }
    list.push(item);
  }
  return replaced
    ? { list, status: "updated" }
    : { list: [...list, nextEntry], status: "installed" };
}

function makeSessionStartSpec(opts: {
  readonly cli: SetupCli;
  readonly relDir: string;
  readonly relFile: string;
  readonly postRun?: JsonSetupSpec["postRun"];
}): JsonSetupSpec {
  const { cli, relDir, relFile, postRun } = opts;
  return {
    cli,
    detectDir: (ctx) => path.join(ctx.homeDir, relDir),
    configPath: (ctx) => path.join(ctx.homeDir, relDir, relFile),
    snippet: (ctx) =>
      JSON.stringify(
        {
          hooks: {
            SessionStart: [
              { hooks: [{ type: "command", command: ctx.command }] },
            ],
          },
        },
        null,
        2,
      ),
    missingDetail: () => "Missing SessionStart wake registration hook.",
    isConfigured: (data, ctx) => {
      const list = cloneJsonObject(data.hooks).SessionStart;
      return (
        Array.isArray(list) &&
        list.some(
          (entry) =>
            isRecord(entry) &&
            Array.isArray(entry.hooks) &&
            entry.hooks.some(
              (item) =>
                isRecord(item) &&
                item.type === "command" &&
                item.command === ctx.command,
            ),
        )
      );
    },
    apply: (data, ctx) => {
      const hooksObj = cloneJsonObject(data.hooks);
      const existing = Array.isArray(hooksObj.SessionStart)
        ? hooksObj.SessionStart
        : [];
      const { list, status } = upsertListEntry(
        existing,
        (entry) => {
          const cmd = extractEntryCommand(entry);
          return cmd !== undefined && isPairRegisterCommand(cmd, ctx.command);
        },
        { hooks: [{ type: "command", command: ctx.command }] },
      );
      return {
        nextData: { ...data, hooks: { ...hooksObj, SessionStart: list } },
        status,
      };
    },
    ...(postRun ? { postRun } : {}),
  };
}

function makeListenerArraySpec(opts: {
  readonly cli: SetupCli;
  readonly detectParts: readonly string[];
  readonly configParts: readonly string[];
  readonly arrayKey: string;
  readonly listenerFile: string;
  readonly oldPattern: RegExp;
}): JsonSetupSpec {
  const listenerPath = resolveListenerPath(opts.listenerFile);
  return {
    cli: opts.cli,
    detectDir: (ctx) => path.join(ctx.homeDir, ...opts.detectParts),
    configPath: (ctx) => path.join(ctx.homeDir, ...opts.configParts),
    snippet: () => JSON.stringify({ [opts.arrayKey]: [listenerPath] }, null, 2),
    missingDetail: () => `Missing "${listenerPath}" in "${opts.arrayKey}".`,
    isConfigured: (data) => {
      const value = data[opts.arrayKey];
      return Array.isArray(value) && value.includes(listenerPath);
    },
    apply: (data) => {
      const value = data[opts.arrayKey];
      const existing: readonly unknown[] = Array.isArray(value) ? value : [];
      const { list, status } = upsertListEntry(
        existing,
        (item) => typeof item === "string" && opts.oldPattern.test(item),
        listenerPath,
      );
      return { nextData: { ...data, [opts.arrayKey]: list }, status };
    },
  };
}

function combineCodexStatus(
  hooksStatus: WakeSetupStatus,
  rulesStatus: WakeSetupStatus,
): WakeSetupStatus {
  const statuses = new Set<WakeSetupStatus>([hooksStatus, rulesStatus]);
  if (statuses.has("skipped")) return "skipped";
  if (statuses.has("missing")) return "missing";
  if (
    hooksStatus === "already-configured" &&
    rulesStatus === "already-configured"
  ) {
    return "already-configured";
  }
  return statuses.has("installed") ? "installed" : "updated";
}

async function resolveCodexRulesStatus(
  ctx: CliSetupContext,
): Promise<{ readonly status: WakeSetupStatus; readonly detail?: string }> {
  const codexHome = path.join(ctx.homeDir, ".codex");
  const rulesPath = resolveCodexRulesPath({ codexHome, env: ctx.env });
  if ((await checkCodexRules({ codexHome, env: ctx.env })).upToDate) {
    return { status: "already-configured" };
  }
  if (ctx.checkOnly) {
    return { status: "missing", detail: `Missing Codex rules (${rulesPath}).` };
  }
  if ((await checkReadonlySymlink(rulesPath)).readonly) {
    return {
      status: "skipped",
      detail: `${rulesPath} is a read-only symlink. Add: ${DEFAULT_PAIR_CODEX_RULE}`,
    };
  }
  try {
    const installed = await installCodexRules({ codexHome, env: ctx.env });
    if (installed.status === "created") return { status: "installed" };
    if (installed.status === "updated") return { status: "updated" };
    return { status: "already-configured" };
  } catch (err) {
    return { status: "skipped", detail: getErrorMessage(err) };
  }
}

async function ensureCodexRules(
  hooksRes: WakeSetupResult,
  ctx: CliSetupContext,
): Promise<WakeSetupResult> {
  const rulesRes = await resolveCodexRulesStatus(ctx);
  const status = combineCodexStatus(hooksRes.status, rulesRes.status);
  const details = [hooksRes.detail, rulesRes.detail].filter((d): d is string =>
    Boolean(d),
  );
  return details.length > 0
    ? { ...hooksRes, status, detail: details.join(" ") }
    : { ...hooksRes, status };
}

const CLI_SETUP_SPECS: Readonly<Record<SetupCli, JsonSetupSpec>> = {
  antigravity: {
    cli: "antigravity",
    detectDir: (ctx) => path.join(ctx.homeDir, ".gemini"),
    configPath: (ctx) =>
      path.join(ctx.homeDir, ".gemini", "config", "hooks.json"),
    snippet: (ctx) =>
      JSON.stringify(
        {
          "pair-register": {
            PreInvocation: [{ type: "command", command: ctx.command }],
          },
        },
        null,
        2,
      ),
    missingDetail: () => 'Missing "pair-register" PreInvocation hook.',
    isConfigured: (data, ctx) => {
      const section = data["pair-register"];
      return (
        isRecord(section) &&
        Array.isArray(section.PreInvocation) &&
        section.PreInvocation.some(
          (item) =>
            isRecord(item) &&
            item.type === "command" &&
            item.command === ctx.command,
        )
      );
    },
    apply: (data, ctx) => ({
      nextData: {
        ...data,
        "pair-register": {
          PreInvocation: [{ type: "command", command: ctx.command }],
        },
      },
      status: "pair-register" in data ? "updated" : "installed",
    }),
  },
  "claude-code": makeSessionStartSpec({
    cli: "claude-code",
    relDir: ".claude",
    relFile: "settings.json",
  }),
  codex: makeSessionStartSpec({
    cli: "codex",
    relDir: ".codex",
    relFile: "hooks.json",
    postRun: ensureCodexRules,
  }),
  copilot: {
    cli: "copilot",
    detectDir: (ctx) => path.join(ctx.homeDir, ".copilot"),
    configPath: (ctx) =>
      path.join(ctx.homeDir, ".copilot", "hooks", "pair.json"),
    snippet: (ctx) =>
      JSON.stringify(
        {
          version: 1,
          hooks: {
            sessionStart: [
              { type: "command", bash: ctx.command, timeoutSec: 30 },
            ],
          },
        },
        null,
        2,
      ),
    missingDetail: () => "Missing Copilot sessionStart wake hook.",
    isConfigured: (data, ctx) => {
      const hooks = cloneJsonObject(data.hooks);
      const list = Array.isArray(hooks.sessionStart) ? hooks.sessionStart : [];
      return list.some(
        (item) =>
          isRecord(item) &&
          item.type === "command" &&
          item.bash === ctx.command,
      );
    },
    apply: (data, ctx) => {
      const hooksObj = cloneJsonObject(data.hooks);
      const existing = Array.isArray(hooksObj.sessionStart)
        ? hooksObj.sessionStart
        : [];
      const { list, status } = upsertListEntry(
        existing,
        (item) =>
          isRecord(item) &&
          item.type === "command" &&
          isPairRegisterCommand(item.bash, ctx.command),
        { type: "command", bash: ctx.command, timeoutSec: 30 },
      );
      return {
        nextData: {
          version: typeof data.version === "number" ? data.version : 1,
          ...data,
          hooks: { ...hooksObj, sessionStart: list },
        },
        status,
      };
    },
  },
  opencode: makeListenerArraySpec({
    cli: "opencode",
    detectParts: [".config", "opencode"],
    configParts: [".config", "opencode", "opencode.json"],
    arrayKey: "plugin",
    listenerFile: "opencode-plugin.js",
    oldPattern: OLD_OPENCODE_PLUGIN_PATTERN,
  }),
  pi: makeListenerArraySpec({
    cli: "pi",
    detectParts: [".pi"],
    configParts: [".pi", "agent", "settings.json"],
    arrayKey: "packages",
    listenerFile: "pi-extension.js",
    oldPattern: OLD_PI_EXTENSION_PATTERN,
  }),
};

async function runJsonFileSetup(
  spec: JsonSetupSpec,
  ctx: CliSetupContext,
): Promise<WakeSetupResult> {
  const configPath = spec.configPath(ctx);
  if (!ctx.explicit && !(await pathExists(spec.detectDir(ctx)))) {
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
  const { list, explicit } = normalizeRequestedClis(options?.clis);
  const ctx: CliSetupContext = {
    homeDir: resolveHomeDir(options),
    env: options?.env ?? process.env,
    command: options?.command?.trim() || DEFAULT_WAKE_HOOK_COMMAND,
    checkOnly: options?.checkOnly === true,
    explicit,
  };
  const results: WakeSetupResult[] = [];
  for (const cli of list) {
    results.push(await runJsonFileSetup(CLI_SETUP_SPECS[cli], ctx));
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
    `Usage: ${programName} setup [--check] [--cli CLI] [--command CMD]`,
    "",
    "Install or inspect wake registration hooks and plugins for installed agent CLIs.",
    "",
    `Supported CLIs: ${SUPPORTED_SETUP_CLIS.join(", ")}.`,
  ].join("\n");
}

function parseSetupArgv(argv: readonly string[]): {
  readonly help: boolean;
  readonly checkOnly: boolean;
  readonly clis: string[];
  readonly command?: string;
} {
  const normalized: string[] = [];
  for (const token of argv) {
    const m = /^--check=(.+)$/i.exec(token);
    if (!m) {
      normalized.push(token);
      continue;
    }
    const val = (m[1] ?? "").trim().toLowerCase();
    if (val === "true" || val === "1") normalized.push("--check");
  }
  const { values } = parseArgs({
    args: normalized,
    options: {
      help: { type: "boolean", short: "h", default: false },
      check: { type: "boolean", default: false },
      cli: { type: "string", multiple: true, default: [] },
      command: { type: "string" },
    },
    strict: true,
    allowPositionals: false,
  });
  const clis = values.cli
    .flatMap((v) => v.split(","))
    .map((v) => v.trim())
    .filter(Boolean);
  return {
    help: values.help,
    checkOnly: values.check,
    clis,
    command: values.command,
  };
}

function setupExitCode(
  results: readonly WakeSetupResult[],
  checkOnly: boolean,
): number {
  const incomplete =
    checkOnly &&
    results.some(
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
    const parsed = parseSetupArgv(argv);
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
    err(getErrorMessage(error));
    return 1;
  }
}
