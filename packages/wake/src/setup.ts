import os from "node:os";
import path from "node:path";
import { parseArgs } from "node:util";
import { getErrorMessage } from "./process.ts";
import { setupMcpConfigs } from "./setup-mcp.ts";
import type { McpServerSetupSpec } from "./setup-mcp.ts";
import {
  CLI_SETUP_SPECS,
  SUPPORTED_SETUP_CLIS,
  pathExists,
  readJsonConfig,
  writeJsonConfigSafe,
} from "./setup-specs.ts";
import type {
  CliSetupContext,
  JsonSetupSpec,
  SetupCli,
  WakeSetupResult,
} from "./setup-specs.ts";

export { SUPPORTED_SETUP_CLIS } from "./setup-specs.ts";
export { setupMcpConfigs } from "./setup-mcp.ts";
export type {
  McpServerSetupSpec,
  SetupMcpConfigsOptions,
} from "./setup-mcp.ts";
export type {
  SetupCli,
  WakeSetupResult,
  WakeSetupStatus,
} from "./setup-specs.ts";

export const DEFAULT_WAKE_HOOK_COMMAND = "pair-mcp register --hook";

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
  readonly mcpServer?: McpServerSetupSpec;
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

function resolveHomeDir(options?: SetupWakeHooksOptions): string {
  const explicit = options?.homeDir?.trim() || options?.env?.HOME?.trim();
  return explicit ? path.resolve(explicit) : os.homedir();
}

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
  const { list, explicit } = normalizeSetupClis(options?.clis);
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
    `Usage: ${programName} setup [--check] [--cli CLI] [--command CMD] [--no-mcp]`,
    "",
    "Install or inspect wake registration hooks and MCP server config for installed agent CLIs.",
    "",
    `Supported CLIs: ${SUPPORTED_SETUP_CLIS.join(", ")}.`,
  ].join("\n");
}

function parseSetupArgv(argv: readonly string[]): {
  readonly help: boolean;
  readonly checkOnly: boolean;
  readonly noMcp: boolean;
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
      "no-mcp": { type: "boolean", default: false },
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
    noMcp: values["no-mcp"],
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

async function executeSetupRun(
  parsed: ReturnType<typeof parseSetupArgv>,
  io: SetupCliIo,
  out: (line: string) => void,
): Promise<number> {
  const { list, explicit } = normalizeSetupClis(
    parsed.clis.length > 0 ? parsed.clis : undefined,
  );
  const wakeResults = await setupWakeHooks({
    homeDir: io.homeDir,
    env: io.env,
    command: parsed.command ?? io.defaultCommand,
    clis: explicit ? list : undefined,
    checkOnly: parsed.checkOnly,
  });
  const allResults = [...wakeResults];
  if (io.mcpServer && !parsed.noMcp) {
    const mcpResults = await setupMcpConfigs({
      server: io.mcpServer,
      homeDir: io.homeDir,
      env: io.env,
      clis: list,
      explicit,
      checkOnly: parsed.checkOnly,
    });
    allResults.push(...mcpResults);
    out("Wake hooks:");
    out(formatWakeSetupReport(wakeResults));
    out("");
    out(`MCP server (${io.mcpServer.name}):`);
    out(formatWakeSetupReport(mcpResults));
  } else {
    out(formatWakeSetupReport(wakeResults));
  }
  return setupExitCode(allResults, parsed.checkOnly);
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
    return await executeSetupRun(parsed, io, out);
  } catch (error) {
    err(getErrorMessage(error));
    return 1;
  }
}
