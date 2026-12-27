import { constants as fsConstants } from "node:fs";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { getErrorCode } from "./process.ts";
import {
  SUPPORTED_SETUP_CLIS,
  isRecord,
  pathExists,
  readJsonConfig,
  writeJsonConfigSafe,
} from "./setup-specs.ts";
import type { JsonObject, SetupCli, WakeSetupResult } from "./setup-specs.ts";

export interface McpServerSetupSpec {
  readonly name: string;
  readonly command: string;
  readonly args?: readonly string[];
}

export interface SetupMcpConfigsOptions {
  readonly server: McpServerSetupSpec;
  readonly homeDir?: string;
  readonly env?: NodeJS.ProcessEnv;
  readonly clis?: readonly SetupCli[];
  readonly explicit?: boolean;
  readonly checkOnly?: boolean;
}

interface McpCliContext {
  readonly homeDir: string;
  readonly server: {
    readonly name: string;
    readonly command: string;
    readonly args: readonly string[];
  };
  readonly checkOnly: boolean;
  readonly explicit: boolean;
}

interface JsonMcpSpec {
  readonly cli: SetupCli;
  readonly detectDir: (ctx: McpCliContext) => string;
  readonly configPath: (ctx: McpCliContext) => string;
  readonly rootKey: "mcpServers" | "mcp";
  readonly buildEntry: (ctx: McpCliContext) => JsonObject;
  readonly matchesEntry: (entry: unknown, ctx: McpCliContext) => boolean;
}

const READONLY_ERR_CODES = new Set(["EACCES", "EROFS", "EPERM"]);

function arraysEqual(a: unknown, b: readonly string[]): boolean {
  return (
    Array.isArray(a) &&
    a.length === b.length &&
    a.every((item, idx) => item === b[idx])
  );
}

function matchesStdioEntry(entry: unknown, ctx: McpCliContext): boolean {
  if (!isRecord(entry)) return false;
  if (entry.command !== ctx.server.command) return false;
  const args = entry.args === undefined ? [] : entry.args;
  return arraysEqual(args, ctx.server.args);
}

function buildStdioEntry(ctx: McpCliContext, extra?: JsonObject): JsonObject {
  return {
    ...extra,
    command: ctx.server.command,
    args: [...ctx.server.args],
  };
}

function makeStandardJsonMcpSpec(opts: {
  readonly cli: SetupCli;
  readonly detectParts: readonly string[];
  readonly configParts: readonly string[];
  readonly extra?: JsonObject;
}): JsonMcpSpec {
  return {
    cli: opts.cli,
    detectDir: (ctx) => path.join(ctx.homeDir, ...opts.detectParts),
    configPath: (ctx) => path.join(ctx.homeDir, ...opts.configParts),
    rootKey: "mcpServers",
    buildEntry: (ctx) => buildStdioEntry(ctx, opts.extra),
    matchesEntry: matchesStdioEntry,
  };
}

const JSON_MCP_SPECS: Partial<Readonly<Record<SetupCli, JsonMcpSpec>>> = {
  antigravity: makeStandardJsonMcpSpec({
    cli: "antigravity",
    detectParts: [".gemini"],
    configParts: [".gemini", "config", "mcp_config.json"],
  }),
  "claude-code": makeStandardJsonMcpSpec({
    cli: "claude-code",
    detectParts: [".claude"],
    configParts: [".claude.json"],
  }),
  copilot: makeStandardJsonMcpSpec({
    cli: "copilot",
    detectParts: [".copilot"],
    configParts: [".copilot", "mcp-config.json"],
    extra: { type: "local", tools: ["*"] },
  }),
  opencode: {
    cli: "opencode",
    detectDir: (ctx) => path.join(ctx.homeDir, ".config", "opencode"),
    configPath: (ctx) =>
      path.join(ctx.homeDir, ".config", "opencode", "opencode.json"),
    rootKey: "mcp",
    buildEntry: (ctx) => ({
      type: "local",
      command: [ctx.server.command, ...ctx.server.args],
    }),
    matchesEntry: (entry, ctx) => {
      if (!isRecord(entry) || entry.type !== "local") return false;
      return arraysEqual(entry.command, [
        ctx.server.command,
        ...ctx.server.args,
      ]);
    },
  },
  pi: makeStandardJsonMcpSpec({
    cli: "pi",
    detectParts: [".pi"],
    configParts: [".pi", "agent", "mcp.json"],
  }),
};

async function runJsonMcpSetup(
  spec: JsonMcpSpec,
  ctx: McpCliContext,
): Promise<WakeSetupResult> {
  const configPath = spec.configPath(ctx);
  if (!ctx.explicit && !(await pathExists(spec.detectDir(ctx)))) {
    return { cli: spec.cli, status: "not-installed", configPath };
  }
  const entry = spec.buildEntry(ctx);
  const snippet = JSON.stringify(
    { [spec.rootKey]: { [ctx.server.name]: entry } },
    null,
    2,
  );
  const read = await readJsonConfig(configPath);
  if (!read.ok) {
    return {
      cli: spec.cli,
      status: "skipped",
      configPath,
      detail: read.detail,
      snippet,
    };
  }
  const rawMap = read.data[spec.rootKey];
  const existingMap = isRecord(rawMap) ? { ...rawMap } : {};
  const existingEntry = existingMap[ctx.server.name];
  if (spec.matchesEntry(existingEntry, ctx)) {
    return { cli: spec.cli, status: "already-configured", configPath };
  }
  if (ctx.checkOnly) {
    return {
      cli: spec.cli,
      status: "missing",
      configPath,
      detail: `Missing MCP server "${ctx.server.name}" in ${spec.rootKey}.`,
      snippet,
    };
  }
  const status = existingEntry === undefined ? "installed" : "updated";
  const nextData: JsonObject = {
    ...read.data,
    [spec.rootKey]: { ...existingMap, [ctx.server.name]: entry },
  };
  const written = await writeJsonConfigSafe(configPath, nextData);
  return written.ok
    ? { cli: spec.cli, status, configPath }
    : {
        cli: spec.cli,
        status: "skipped",
        configPath,
        detail: written.detail,
        snippet,
      };
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function formatTomlString(value: string): string {
  return JSON.stringify(value);
}

function formatCodexTomlBlock(ctx: McpCliContext): string {
  const argsList = ctx.server.args.map(formatTomlString).join(", ");
  return [
    `[mcp_servers.${ctx.server.name}]`,
    `command = ${formatTomlString(ctx.server.command)}`,
    `args = [${argsList}]`,
  ].join("\n");
}

function findCodexSectionBounds(
  lines: readonly string[],
  name: string,
): { readonly start: number; readonly end: number } | null {
  const headerRe = new RegExp(
    `^\\s*\\[mcp_servers\\.${escapeRegExp(name)}\\]\\s*(?:#.*)?$`,
  );
  const start = lines.findIndex((line) => headerRe.test(line));
  if (start < 0) return null;
  let end = lines.length;
  for (let i = start + 1; i < lines.length; i += 1) {
    if (/^\s*\[/.test(lines[i] ?? "")) {
      end = i;
      break;
    }
  }
  return { start, end };
}

function parseTomlStringArray(raw: string): string[] | null {
  const trimmed = raw.trim();
  if (!trimmed.startsWith("[") || !trimmed.endsWith("]")) return null;
  try {
    const parsed: unknown = JSON.parse(trimmed);
    return Array.isArray(parsed) && parsed.every((v) => typeof v === "string")
      ? parsed
      : null;
  } catch {
    return null;
  }
}

function parseTomlStringValue(raw: string): string | null {
  try {
    const parsed: unknown = JSON.parse(raw);
    return typeof parsed === "string" ? parsed : null;
  } catch {
    return null;
  }
}

function codexSectionMatches(
  sectionLines: readonly string[],
  ctx: McpCliContext,
): boolean {
  let command: string | undefined;
  let args: string[] | undefined;
  for (const line of sectionLines.slice(1)) {
    const cmdMatch = /^\s*command\s*=\s*(".*")\s*(?:#.*)?$/.exec(line);
    if (cmdMatch?.[1]) {
      const parsed = parseTomlStringValue(cmdMatch[1]);
      if (parsed === null) return false;
      command = parsed;
    }
    const argsMatch = /^\s*args\s*=\s*(\[.*\])\s*(?:#.*)?$/.exec(line);
    if (argsMatch?.[1]) {
      args = parseTomlStringArray(argsMatch[1]) ?? undefined;
    }
  }
  return (
    command === ctx.server.command && arraysEqual(args ?? [], ctx.server.args)
  );
}

function upsertCodexToml(
  raw: string,
  ctx: McpCliContext,
): { readonly nextText: string; readonly status: "installed" | "updated" } {
  const block = formatCodexTomlBlock(ctx);
  if (raw.trim().length === 0) {
    return { nextText: `${block}\n`, status: "installed" };
  }
  const lines = raw.replaceAll("\r\n", "\n").split("\n");
  const bounds = findCodexSectionBounds(lines, ctx.server.name);
  if (!bounds) {
    const trimmedEnd = raw.replace(/\s*$/, "");
    return { nextText: `${trimmedEnd}\n\n${block}\n`, status: "installed" };
  }
  const before = lines.slice(0, bounds.start);
  const after = lines.slice(bounds.end);
  const combined = [...before, ...block.split("\n"), ...after].join("\n");
  return {
    nextText: combined.endsWith("\n") ? combined : `${combined}\n`,
    status: "updated",
  };
}

async function checkTomlReadonlySymlink(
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

async function writeTextConfigSafe(
  configPath: string,
  text: string,
): Promise<
  { readonly ok: true } | { readonly ok: false; readonly detail: string }
> {
  const linkInfo = await checkTomlReadonlySymlink(configPath);
  const readonlyMsg = `${configPath} is a read-only symlink (for example, managed by Nix). Configure it manually using the snippet.`;
  if (linkInfo.readonly) return { ok: false, detail: readonlyMsg };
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
          ? readonlyMsg
          : `Cannot write ${configPath} (${code}). Configure it manually using the snippet.`,
      };
    }
    throw err;
  }
}

async function runCodexMcpSetup(ctx: McpCliContext): Promise<WakeSetupResult> {
  const detectDir = path.join(ctx.homeDir, ".codex");
  const configPath = path.join(detectDir, "config.toml");
  if (!ctx.explicit && !(await pathExists(detectDir))) {
    return { cli: "codex", status: "not-installed", configPath };
  }
  const snippet = formatCodexTomlBlock(ctx);
  let raw = "";
  try {
    raw = await fs.readFile(configPath, "utf8");
  } catch (err) {
    if (getErrorCode(err) !== "ENOENT") {
      return {
        cli: "codex",
        status: "skipped",
        configPath,
        detail: `Cannot read ${configPath} (${getErrorCode(err) ?? "ERR"}).`,
        snippet,
      };
    }
  }
  const lines = raw.replaceAll("\r\n", "\n").split("\n");
  const bounds = findCodexSectionBounds(lines, ctx.server.name);
  if (
    bounds &&
    codexSectionMatches(lines.slice(bounds.start, bounds.end), ctx)
  ) {
    return { cli: "codex", status: "already-configured", configPath };
  }
  if (ctx.checkOnly) {
    return {
      cli: "codex",
      status: "missing",
      configPath,
      detail: `Missing [mcp_servers.${ctx.server.name}] in config.toml.`,
      snippet,
    };
  }
  const { nextText, status } = upsertCodexToml(raw, ctx);
  const written = await writeTextConfigSafe(configPath, nextText);
  return written.ok
    ? { cli: "codex", status, configPath }
    : {
        cli: "codex",
        status: "skipped",
        configPath,
        detail: written.detail,
        snippet,
      };
}

function resolveMcpHomeDir(options: SetupMcpConfigsOptions): string {
  const explicit = options.homeDir?.trim() || options.env?.HOME?.trim();
  return explicit ? path.resolve(explicit) : os.homedir();
}

export async function setupMcpConfigs(
  options: SetupMcpConfigsOptions,
): Promise<WakeSetupResult[]> {
  const list =
    options.clis && options.clis.length > 0
      ? options.clis
      : SUPPORTED_SETUP_CLIS;
  const ctx: McpCliContext = {
    homeDir: resolveMcpHomeDir(options),
    server: {
      name: options.server.name.trim() || "pair",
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
    if (cli === "codex") {
      results.push(await runCodexMcpSetup(ctx));
      continue;
    }
    const spec = JSON_MCP_SPECS[cli];
    if (spec) {
      results.push(await runJsonMcpSetup(spec, ctx));
    }
  }
  return results;
}
