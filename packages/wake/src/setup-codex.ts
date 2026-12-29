import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {
  checkReadonlySymlink,
  getErrorCode,
  getErrorMessage,
  pathExists,
  writeTextConfigSafe,
} from "./process.ts";

interface CodexHookContext {
  readonly homeDir: string;
  readonly env: NodeJS.ProcessEnv;
  readonly checkOnly: boolean;
  readonly codexRules?: InstallCodexRulesOptions;
}

interface CodexMcpContext {
  readonly homeDir: string;
  readonly server: {
    readonly name: string;
    readonly command: string;
    readonly args: readonly string[];
  };
  readonly checkOnly: boolean;
  readonly explicit: boolean;
}

type CodexSetupStatus =
  | "installed"
  | "updated"
  | "already-configured"
  | "missing"
  | "not-installed"
  | "skipped";

interface CodexSetupResult {
  readonly cli: "codex";
  readonly status: CodexSetupStatus;
  readonly configPath: string;
  readonly detail?: string;
  readonly snippet?: string;
}

const BARE_TOML_KEY_RE = /^[A-Za-z0-9_-]+$/;

export const DEFAULT_CODEX_RULES_FILE = "pair-mcp.rules";
export const DEFAULT_CODEX_WAKE_RULE =
  'prefix_rule(pattern=["pair-mcp"], decision="allow", justification="pair-mcp: registers agents and manages wake delivery")';

export interface InstallCodexRulesOptions {
  readonly codexHome?: string;
  readonly env?: NodeJS.ProcessEnv;
  readonly rulesFileName?: string;
  readonly rules?: readonly string[];
  readonly extraRules?: readonly string[];
  readonly sandboxHint?: string;
}

export interface InstallCodexRulesResult {
  readonly rulesPath: string;
  readonly status: "created" | "updated" | "unchanged";
  readonly content: string;
}

export interface CodexRulesStatus {
  readonly rulesPath: string;
  readonly exists: boolean;
  readonly upToDate: boolean;
}

export function resolveCodexHome(options?: {
  readonly codexHome?: string;
  readonly env?: NodeJS.ProcessEnv;
}): string {
  const explicit = options?.codexHome?.trim();
  if (explicit) return path.resolve(explicit);
  const fromEnv = (options?.env ?? process.env).CODEX_HOME?.trim();
  return fromEnv ? path.resolve(fromEnv) : path.join(os.homedir(), ".codex");
}

export function resolveCodexRulesPath(
  options?: Pick<
    InstallCodexRulesOptions,
    "codexHome" | "env" | "rulesFileName"
  >,
): string {
  const fileName = options?.rulesFileName?.trim() || DEFAULT_CODEX_RULES_FILE;
  return path.join(resolveCodexHome(options), "rules", fileName);
}

function buildRulesContent(options?: InstallCodexRulesOptions): string {
  const base =
    options?.rules && options.rules.length > 0
      ? options.rules
      : [DEFAULT_CODEX_WAKE_RULE];
  const lines: string[] = [];
  for (const rule of [...base, ...(options?.extraRules ?? [])]) {
    const trimmed = rule.trim();
    if (trimmed && !lines.includes(trimmed)) lines.push(trimmed);
  }
  return `${lines.join("\n")}\n`;
}

async function readExistingRules(rulesPath: string): Promise<string | null> {
  try {
    return await fs.readFile(rulesPath, "utf8");
  } catch (err) {
    if (getErrorCode(err) === "ENOENT") return null;
    throw err;
  }
}

export async function checkCodexRules(
  options?: InstallCodexRulesOptions,
): Promise<CodexRulesStatus> {
  const rulesPath = resolveCodexRulesPath(options);
  const existing = await readExistingRules(rulesPath);
  return {
    rulesPath,
    exists: existing !== null,
    upToDate: existing === buildRulesContent(options),
  };
}

export async function installCodexRules(
  options?: InstallCodexRulesOptions,
): Promise<InstallCodexRulesResult> {
  const rulesPath = resolveCodexRulesPath(options);
  const content = buildRulesContent(options);
  const existing = await readExistingRules(rulesPath);
  if (existing === content) return { rulesPath, status: "unchanged", content };
  const env = options?.env ?? process.env;
  try {
    await fs.mkdir(path.dirname(rulesPath), { recursive: true });
    await fs.writeFile(rulesPath, content, { encoding: "utf8", mode: 0o600 });
  } catch (err) {
    if (getErrorCode(err) === "EPERM" && env.CODEX_SANDBOX) {
      const hint =
        options?.sandboxHint ?? "Run setup once outside the Codex sandbox.";
      throw new Error(
        `Writing ${rulesPath} requires access outside the Codex sandbox. ${hint}`,
        { cause: err },
      );
    }
    throw err;
  }
  return {
    rulesPath,
    status: existing === null ? "created" : "updated",
    content,
  };
}

function combineCodexStatus(
  hooksStatus: CodexSetupStatus,
  rulesStatus: CodexSetupStatus,
): CodexSetupStatus {
  const statuses = new Set<CodexSetupStatus>([hooksStatus, rulesStatus]);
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
  ctx: CodexHookContext,
): Promise<{ readonly status: CodexSetupStatus; readonly detail?: string }> {
  const ruleOpts: InstallCodexRulesOptions = {
    ...ctx.codexRules,
    codexHome: path.join(ctx.homeDir, ".codex"),
    env: ctx.env,
  };
  const rulesPath = resolveCodexRulesPath(ruleOpts);
  if ((await checkCodexRules(ruleOpts)).upToDate) {
    return { status: "already-configured" };
  }
  if (ctx.checkOnly) {
    return { status: "missing", detail: `Missing Codex rules (${rulesPath}).` };
  }
  if ((await checkReadonlySymlink(rulesPath)).readonly) {
    return {
      status: "skipped",
      detail: `${rulesPath} is a read-only symlink. Add: ${buildRulesContent(ruleOpts).trim()}`,
    };
  }
  try {
    const installed = await installCodexRules(ruleOpts);
    if (installed.status === "created") return { status: "installed" };
    if (installed.status === "updated") return { status: "updated" };
    return { status: "already-configured" };
  } catch (err) {
    return { status: "skipped", detail: getErrorMessage(err) };
  }
}

export async function ensureCodexRules<
  T extends { readonly status: CodexSetupStatus; readonly detail?: string },
>(hooksRes: T, ctx: CodexHookContext): Promise<T> {
  const rulesRes = await resolveCodexRulesStatus(ctx);
  const status = combineCodexStatus(hooksRes.status, rulesRes.status);
  const details = [hooksRes.detail, rulesRes.detail].filter((d): d is string =>
    Boolean(d),
  );
  return details.length > 0
    ? { ...hooksRes, status, detail: details.join(" ") }
    : { ...hooksRes, status };
}

// ---- Codex config.toml MCP configuration ----

const formatTomlKey = (key: string): string =>
  BARE_TOML_KEY_RE.test(key) ? key : JSON.stringify(key);

function formatCodexMcpLines(ctx: CodexMcpContext): {
  readonly cmdLine: string;
  readonly argsLine: string;
  readonly block: string;
} {
  const cmdLine = `command = ${JSON.stringify(ctx.server.command)}`;
  const argsLine = `args = [${ctx.server.args.map((a) => JSON.stringify(a)).join(", ")}]`;
  const block = `[mcp_servers.${formatTomlKey(ctx.server.name)}]\n${cmdLine}\n${argsLine}`;
  return { cmdLine, argsLine, block };
}

function advanceTomlQuote(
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
    if (advanceTomlQuote(state, rawValue[i] ?? "")) {
      return rawValue.slice(0, i).trim();
    }
  }
  return rawValue.trim();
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

function parseCodexSectionName(line: string): string | null {
  const cleaned = stripTomlComment(line);
  if (!cleaned.startsWith("[") || !cleaned.endsWith("]")) return null;
  const inner = cleaned.slice(1, -1).trim();
  if (!inner.startsWith("mcp_servers.")) return null;
  const keyPart = inner.slice("mcp_servers.".length).trim();
  return BARE_TOML_KEY_RE.test(keyPart)
    ? keyPart
    : parseTomlStringValue(keyPart);
}

function findCodexSectionBounds(
  lines: readonly string[],
  name: string,
): { readonly start: number; readonly end: number } | null {
  const start = lines.findIndex((line) => parseCodexSectionName(line) === name);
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

function parseCodexSectionFields(sectionLines: readonly string[]): {
  readonly command?: string | null;
  readonly args?: string[];
} {
  let command: string | null | undefined;
  let args: string[] | undefined;
  for (const line of sectionLines.slice(1)) {
    const cmdMatch = /^\s*command\s*=\s*(.+)$/.exec(line);
    if (cmdMatch?.[1]) command = parseTomlStringValue(cmdMatch[1]);
    const argsMatch = /^\s*args\s*=\s*(.+)$/.exec(line);
    if (argsMatch?.[1]) args = parseTomlStringArray(argsMatch[1]) ?? undefined;
  }
  return { command, args };
}

function codexSectionMatches(
  sectionLines: readonly string[],
  ctx: CodexMcpContext,
): boolean {
  const { command, args } = parseCodexSectionFields(sectionLines);
  if (command !== ctx.server.command) return false;
  const actualArgs = args ?? [];
  return (
    actualArgs.length === ctx.server.args.length &&
    actualArgs.every((item, idx) => item === ctx.server.args[idx])
  );
}

function patchCodexSection(
  sectionLines: readonly string[],
  cmdLine: string,
  argsLine: string,
): string[] {
  let seenCmd = false;
  let seenArgs = false;
  const patched = sectionLines.map((line, i) => {
    if (i === 0) return line;
    const indent = /^(\s*)/.exec(line)?.[1] ?? "";
    if (/^\s*command\s*=/.test(line)) {
      seenCmd = true;
      return `${indent}${cmdLine}`;
    }
    if (/^\s*args\s*=/.test(line)) {
      seenArgs = true;
      return `${indent}${argsLine}`;
    }
    return line;
  });
  const missing = [
    ...(seenCmd ? [] : [cmdLine]),
    ...(seenArgs ? [] : [argsLine]),
  ];
  if (missing.length > 0) {
    patched.splice(Math.min(1, patched.length), 0, ...missing);
  }
  return patched;
}

function upsertCodexToml(
  raw: string,
  ctx: CodexMcpContext,
): { readonly nextText: string; readonly status: "installed" | "updated" } {
  const { cmdLine, argsLine, block } = formatCodexMcpLines(ctx);
  if (raw.trim().length === 0) {
    return { nextText: `${block}\n`, status: "installed" };
  }
  const lines = raw.replaceAll("\r\n", "\n").split("\n");
  const bounds = findCodexSectionBounds(lines, ctx.server.name);
  if (!bounds) {
    return {
      nextText: `${raw.replace(/\s*$/, "")}\n\n${block}\n`,
      status: "installed",
    };
  }
  const combined = [
    ...lines.slice(0, bounds.start),
    ...patchCodexSection(
      lines.slice(bounds.start, bounds.end),
      cmdLine,
      argsLine,
    ),
    ...lines.slice(bounds.end),
  ].join("\n");
  return {
    nextText: combined.endsWith("\n") ? combined : `${combined}\n`,
    status: "updated",
  };
}

export async function runCodexMcpSetup(
  ctx: CodexMcpContext,
): Promise<CodexSetupResult> {
  const detectDir = path.join(ctx.homeDir, ".codex");
  const configPath = path.join(detectDir, "config.toml");
  if (!ctx.explicit && !(await pathExists(detectDir))) {
    return { cli: "codex", status: "not-installed", configPath };
  }
  const { block: snippet } = formatCodexMcpLines(ctx);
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
