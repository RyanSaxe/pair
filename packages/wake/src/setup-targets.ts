import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { getErrorCode, pathExists, writeTextConfigSafe } from "./process.ts";
import { ensureCodexRules, runCodexMcpSetup } from "./setup-codex.ts";
import type { InstallCodexRulesOptions } from "./setup-codex.ts";

type JsonObject = Record<string, unknown>;

const PAIR_REGISTER_CMD_PATTERN =
  /(?:^|[\s/\\])(?:pair|pair-mcp|cli\.mjs)(?:["'\s]|$).*register.*--hook/;
const OLD_OPENCODE_PLUGIN_PATTERN =
  /(?:opencode-plugin\.js|adapters[/\\]opencode(?:[/\\](?:plugin|server)\.js)?)$/;
const OLD_PI_EXTENSION_PATTERN =
  /(?:pi-extension\.js|adapters[/\\]pi[/\\]extension\.js)$/;

export const SUPPORTED_SETUP_CLIS = [
  "antigravity",
  "claude-code",
  "codex",
  "copilot",
  "opencode",
  "pi",
] as const;

export type SetupCli = (typeof SUPPORTED_SETUP_CLIS)[number];

export const CLI_DETECT_DIRS: Readonly<Record<SetupCli, readonly string[]>> = {
  antigravity: [".gemini"],
  "claude-code": [".claude"],
  codex: [".codex"],
  copilot: [".copilot"],
  opencode: [".config", "opencode"],
  pi: [".pi"],
};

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

export interface CliSetupContext {
  readonly homeDir: string;
  readonly env: NodeJS.ProcessEnv;
  readonly command: string;
  readonly checkOnly: boolean;
  readonly explicit: boolean;
  readonly codexRules?: InstallCodexRulesOptions;
}

export interface JsonSetupSpec {
  readonly cli: SetupCli;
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

export interface McpServerSetupSpec {
  readonly name: string;
  readonly command: string;
  readonly args?: readonly string[];
}

export interface McpCliContext {
  readonly homeDir: string;
  readonly server: {
    readonly name: string;
    readonly command: string;
    readonly args: readonly string[];
  };
  readonly checkOnly: boolean;
  readonly explicit: boolean;
}

function isRecord(value: unknown): value is JsonObject {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

const cloneJsonObject = (value: unknown): JsonObject =>
  isRecord(value) ? { ...value } : {};

export function resolveCliDetectDir(homeDir: string, cli: SetupCli): string {
  return path.join(homeDir, ...CLI_DETECT_DIRS[cli]);
}

export async function readJsonConfig(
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

export function writeJsonConfigSafe(
  configPath: string,
  data: JsonObject,
): Promise<
  { readonly ok: true } | { readonly ok: false; readonly detail: string }
> {
  return writeTextConfigSafe(configPath, `${JSON.stringify(data, null, 2)}\n`);
}

function resolveListenerPath(filename: string): string {
  return path.resolve(
    path.dirname(fileURLToPath(import.meta.url)),
    "..",
    "listeners",
    filename,
  );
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
  readonly relFile: string;
  readonly postRun?: JsonSetupSpec["postRun"];
}): JsonSetupSpec {
  const { cli, relFile, postRun } = opts;
  return {
    cli,
    configPath: (ctx) =>
      path.join(resolveCliDetectDir(ctx.homeDir, cli), relFile),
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
  readonly configParts: readonly string[];
  readonly arrayKey: string;
  readonly listenerFile: string;
  readonly oldPattern: RegExp;
}): JsonSetupSpec {
  const listenerPath = resolveListenerPath(opts.listenerFile);
  return {
    cli: opts.cli,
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

export const CLI_SETUP_SPECS: Readonly<Record<SetupCli, JsonSetupSpec>> = {
  antigravity: {
    cli: "antigravity",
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
    relFile: "settings.json",
  }),
  codex: makeSessionStartSpec({
    cli: "codex",
    relFile: "hooks.json",
    postRun: ensureCodexRules,
  }),
  copilot: {
    cli: "copilot",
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
      return (
        Array.isArray(hooks.sessionStart) &&
        hooks.sessionStart.some(
          (item) =>
            isRecord(item) &&
            item.type === "command" &&
            item.bash === ctx.command,
        )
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
    configParts: [".config", "opencode", "opencode.json"],
    arrayKey: "plugin",
    listenerFile: "opencode-plugin.js",
    oldPattern: OLD_OPENCODE_PLUGIN_PATTERN,
  }),
  pi: makeListenerArraySpec({
    cli: "pi",
    configParts: [".pi", "agent", "settings.json"],
    arrayKey: "packages",
    listenerFile: "pi-extension.js",
    oldPattern: OLD_PI_EXTENSION_PATTERN,
  }),
};

// ---- JSON MCP server configuration ----

interface JsonMcpSpec {
  readonly cli: SetupCli;
  readonly configPath: (ctx: McpCliContext) => string;
  readonly rootKey: "mcpServers" | "mcp";
  readonly buildEntry: (ctx: McpCliContext) => JsonObject;
  readonly matchesEntry: (entry: unknown, ctx: McpCliContext) => boolean;
}

function arraysEqual(a: unknown, b: readonly string[]): boolean {
  return (
    Array.isArray(a) &&
    a.length === b.length &&
    a.every((item, idx) => item === b[idx])
  );
}

function matchesStdioEntry(entry: unknown, ctx: McpCliContext): boolean {
  if (!isRecord(entry) || entry.command !== ctx.server.command) return false;
  return arraysEqual(
    entry.args === undefined ? [] : entry.args,
    ctx.server.args,
  );
}

function makeJsonMcpSpec(
  cli: SetupCli,
  configParts: readonly string[],
  extra?: JsonObject,
): JsonMcpSpec {
  return {
    cli,
    configPath: (ctx) => path.join(ctx.homeDir, ...configParts),
    rootKey: "mcpServers",
    buildEntry: (ctx) => ({
      ...extra,
      command: ctx.server.command,
      args: [...ctx.server.args],
    }),
    matchesEntry: matchesStdioEntry,
  };
}

const JSON_MCP_SPECS: Partial<Readonly<Record<SetupCli, JsonMcpSpec>>> = {
  antigravity: makeJsonMcpSpec("antigravity", [
    ".gemini",
    "config",
    "mcp_config.json",
  ]),
  "claude-code": makeJsonMcpSpec("claude-code", [".claude.json"]),
  copilot: makeJsonMcpSpec("copilot", [".copilot", "mcp-config.json"], {
    type: "local",
    tools: ["*"],
  }),
  opencode: {
    cli: "opencode",
    configPath: (ctx) =>
      path.join(ctx.homeDir, ".config", "opencode", "opencode.json"),
    rootKey: "mcp",
    buildEntry: (ctx) => ({
      type: "local",
      command: [ctx.server.command, ...ctx.server.args],
    }),
    matchesEntry: (entry, ctx) =>
      isRecord(entry) &&
      entry.type === "local" &&
      arraysEqual(entry.command, [ctx.server.command, ...ctx.server.args]),
  },
  pi: makeJsonMcpSpec("pi", [".pi", "agent", "mcp.json"]),
};

export async function runMcpSetupForCli(
  cli: SetupCli,
  ctx: McpCliContext,
): Promise<WakeSetupResult | null> {
  if (cli === "codex") return runCodexMcpSetup(ctx);
  const spec = JSON_MCP_SPECS[cli];
  if (!spec) return null;
  const configPath = spec.configPath(ctx);
  if (
    !ctx.explicit &&
    !(await pathExists(resolveCliDetectDir(ctx.homeDir, cli)))
  ) {
    return { cli, status: "not-installed", configPath };
  }
  const entry = spec.buildEntry(ctx);
  const snippet = JSON.stringify(
    { [spec.rootKey]: { [ctx.server.name]: entry } },
    null,
    2,
  );
  const read = await readJsonConfig(configPath);
  if (!read.ok) {
    return { cli, status: "skipped", configPath, detail: read.detail, snippet };
  }
  const existingMap = cloneJsonObject(read.data[spec.rootKey]);
  const existingEntry = existingMap[ctx.server.name];
  if (spec.matchesEntry(existingEntry, ctx)) {
    return { cli, status: "already-configured", configPath };
  }
  if (ctx.checkOnly) {
    return {
      cli,
      status: "missing",
      configPath,
      detail: `Missing MCP server "${ctx.server.name}" in ${spec.rootKey}.`,
      snippet,
    };
  }
  const status = existingEntry === undefined ? "installed" : "updated";
  const written = await writeJsonConfigSafe(configPath, {
    ...read.data,
    [spec.rootKey]: { ...existingMap, [ctx.server.name]: entry },
  });
  return written.ok
    ? { cli, status, configPath }
    : { cli, status: "skipped", configPath, detail: written.detail, snippet };
}
