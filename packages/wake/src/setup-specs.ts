import path from "node:path";
import { fileURLToPath } from "node:url";
import { getErrorMessage } from "./process.ts";
import {
  DEFAULT_PAIR_CODEX_RULE,
  checkCodexRules,
  installCodexRules,
  resolveCodexRulesPath,
} from "./setup-codex.ts";
import { checkReadonlySymlink, cloneJsonObject, isRecord } from "./setup-fs.ts";
import type { JsonObject } from "./setup-fs.ts";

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

export interface CliSetupContext {
  readonly homeDir: string;
  readonly env: NodeJS.ProcessEnv;
  readonly command: string;
  readonly checkOnly: boolean;
  readonly explicit: boolean;
}

export interface JsonSetupSpec {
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

const PAIR_REGISTER_CMD_PATTERN =
  /(?:^|[\s/\\])(?:pair|pair-mcp|cli\.mjs)(?:["'\s]|$).*register.*--hook/;
const OLD_OPENCODE_PLUGIN_PATTERN =
  /(?:opencode-plugin\.js|adapters[/\\]opencode(?:[/\\](?:plugin|server)\.js)?)$/;
const OLD_PI_EXTENSION_PATTERN =
  /(?:pi-extension\.js|adapters[/\\]pi[/\\]extension\.js)$/;

function resolveListenerPath(filename: string): string {
  const here = path.dirname(fileURLToPath(import.meta.url));
  return path.resolve(here, "..", "listeners", filename);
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

export const CLI_SETUP_SPECS: Readonly<Record<SetupCli, JsonSetupSpec>> = {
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
