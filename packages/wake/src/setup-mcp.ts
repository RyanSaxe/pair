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
  writeTextConfigSafe,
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

const BARE_TOML_KEY_RE = /^[A-Za-z0-9_-]+$/;

function validateServerName(raw: string): string {
  const name = raw.trim() || "pair";
  if (/[\r\n\0]/.test(name)) {
    throw new Error(`Invalid MCP server name "${name}".`);
  }
  return name;
}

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

function formatTomlString(value: string): string {
  return JSON.stringify(value);
}

function formatTomlKey(key: string): string {
  return BARE_TOML_KEY_RE.test(key) ? key : formatTomlString(key);
}

function formatCodexTomlBlock(ctx: McpCliContext): string {
  const argsList = ctx.server.args.map(formatTomlString).join(", ");
  return [
    `[mcp_servers.${formatTomlKey(ctx.server.name)}]`,
    `command = ${formatTomlString(ctx.server.command)}`,
    `args = [${argsList}]`,
  ].join("\n");
}

function advanceTomlQuoteState(
  state: { quote: "" | '"' | "'"; escaped: boolean },
  ch: string,
): boolean {
  if (state.escaped) {
    state.escaped = false;
    return false;
  }
  if (state.quote === '"') {
    if (ch === "\\") state.escaped = true;
    else if (ch === '"') state.quote = "";
    return false;
  }
  if (state.quote === "'") {
    if (ch === "'") state.quote = "";
    return false;
  }
  if (ch === '"' || ch === "'") state.quote = ch;
  return ch === "#";
}

function stripTomlComment(rawValue: string): string {
  const state: { quote: "" | '"' | "'"; escaped: boolean } = {
    quote: "",
    escaped: false,
  };
  for (let i = 0; i < rawValue.length; i += 1) {
    if (advanceTomlQuoteState(state, rawValue[i] ?? "")) {
      return rawValue.slice(0, i).trim();
    }
  }
  return rawValue.trim();
}

function parseCodexSectionHeaderName(line: string): string | null {
  const cleaned = stripTomlComment(line);
  if (!cleaned.startsWith("[") || !cleaned.endsWith("]")) return null;
  const inner = cleaned.slice(1, -1).trim();
  const prefix = "mcp_servers.";
  if (!inner.startsWith(prefix)) return null;
  const keyPart = inner.slice(prefix.length).trim();
  if (BARE_TOML_KEY_RE.test(keyPart)) return keyPart;
  if (keyPart.startsWith('"') && keyPart.endsWith('"')) {
    return parseTomlStringValue(keyPart);
  }
  if (keyPart.startsWith("'") && keyPart.endsWith("'")) {
    return keyPart.slice(1, -1);
  }
  return null;
}

function findCodexSectionBounds(
  lines: readonly string[],
  name: string,
): { readonly start: number; readonly end: number } | null {
  const start = lines.findIndex(
    (line) => parseCodexSectionHeaderName(line) === name,
  );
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

function parseTomlStringValue(raw: string): string | null {
  const trimmed = stripTomlComment(raw);
  if (trimmed.startsWith("'") && trimmed.endsWith("'") && trimmed.length >= 2) {
    return trimmed.slice(1, -1);
  }
  try {
    const parsed: unknown = JSON.parse(trimmed);
    return typeof parsed === "string" ? parsed : null;
  } catch {
    return null;
  }
}

function parseTomlStringArray(raw: string): string[] | null {
  const trimmed = stripTomlComment(raw);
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

function codexSectionMatches(
  sectionLines: readonly string[],
  ctx: McpCliContext,
): boolean {
  let command: string | undefined;
  let args: string[] | undefined;
  for (const line of sectionLines.slice(1)) {
    const cmdMatch = /^\s*command\s*=\s*(.+)$/.exec(line);
    if (cmdMatch?.[1]) {
      const parsed = parseTomlStringValue(cmdMatch[1]);
      if (parsed === null) return false;
      command = parsed;
    }
    const argsMatch = /^\s*args\s*=\s*(.+)$/.exec(line);
    if (argsMatch?.[1]) {
      args = parseTomlStringArray(argsMatch[1]) ?? undefined;
    }
  }
  return (
    command === ctx.server.command && arraysEqual(args ?? [], ctx.server.args)
  );
}

function patchCodexSectionLine(
  line: string,
  replacements: { readonly cmdLine: string; readonly argsLine: string },
  seen: { cmd: boolean; args: boolean },
): string {
  const indent = /^(\s*)/.exec(line)?.[1] ?? "";
  if (/^\s*command\s*=/.test(line)) {
    seen.cmd = true;
    return `${indent}${replacements.cmdLine}`;
  }
  if (/^\s*args\s*=/.test(line)) {
    seen.args = true;
    return `${indent}${replacements.argsLine}`;
  }
  return line;
}

function patchExistingCodexSection(
  sectionLines: readonly string[],
  ctx: McpCliContext,
): string[] {
  const argsList = ctx.server.args.map(formatTomlString).join(", ");
  const replacements = {
    cmdLine: `command = ${formatTomlString(ctx.server.command)}`,
    argsLine: `args = [${argsList}]`,
  };
  const seen = { cmd: false, args: false };
  const out = sectionLines.map((line, i) =>
    i === 0 ? line : patchCodexSectionLine(line, replacements, seen),
  );
  const missing: string[] = [];
  if (!seen.cmd) missing.push(replacements.cmdLine);
  if (!seen.args) missing.push(replacements.argsLine);
  if (missing.length > 0) out.splice(Math.min(1, out.length), 0, ...missing);
  return out;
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
  const patched = patchExistingCodexSection(
    lines.slice(bounds.start, bounds.end),
    ctx,
  );
  const after = lines.slice(bounds.end);
  const combined = [...before, ...patched, ...after].join("\n");
  return {
    nextText: combined.endsWith("\n") ? combined : `${combined}\n`,
    status: "updated",
  };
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
      detail: `Missing [mcp_servers.${formatTomlKey(ctx.server.name)}] in config.toml.`,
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
      name: validateServerName(options.server.name),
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
