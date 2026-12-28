import { constants as fsConstants, existsSync } from "node:fs";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import {
  addPluginToSettings,
  loadMcpSettings,
  resolveMcpSettingsPath,
} from "@ryansaxe/pair-server";
import {
  SUPPORTED_SETUP_CLIS,
  checkReadonlySymlink,
  formatWakeSetupReport,
  getErrorCode,
  normalizeSetupClis,
  setupMcpConfigs,
  setupWakeHooks,
} from "@ryansaxe/pair-wake";
import type {
  InstallCodexRulesOptions,
  McpServerSetupSpec,
  SetupCli,
  WakeSetupResult,
  WakeSetupStatus,
} from "@ryansaxe/pair-wake";

const PAIR_WAKE_HOOK_COMMAND = "pair register --hook";
const PAIR_CODEX_RULE =
  'prefix_rule(pattern=["pair"], decision="allow", justification="pair: registers agents, lists running agents, sends multi-agent messages, and spawns agent CLIs")';

export const PAIR_CODEX_RULES_OPTIONS: InstallCodexRulesOptions = {
  rulesFileName: "pair.rules",
  rules: [PAIR_CODEX_RULE],
  sandboxHint: "Run pair setup-codex once outside the sandbox.",
};
const READONLY_ERR_CODES = new Set(["EACCES", "EROFS", "EPERM"]);

interface PairSetupCliIo {
  readonly stdout: (line: string) => void;
  readonly stderr: (line: string) => void;
  readonly env: NodeJS.ProcessEnv;
  readonly homeDir?: string;
  readonly configDir?: string;
  readonly mcpServer?: McpServerSetupSpec;
  readonly pluginSpecifier?: string;
  readonly skillSourceDir?: string;
}

interface ParsedPairSetupArgs {
  readonly help: boolean;
  readonly checkOnly: boolean;
  readonly noMcp: boolean;
  readonly noSkill: boolean;
  readonly clis: readonly string[];
  readonly command?: string;
}

interface SkillTargetSpec {
  readonly detectParts: readonly string[];
  readonly skillParts: readonly string[];
}

const SKILL_TARGETS: Readonly<Record<SetupCli, SkillTargetSpec>> = {
  antigravity: {
    detectParts: [".gemini"],
    skillParts: [".gemini", "config", "skills", "pair"],
  },
  "claude-code": {
    detectParts: [".claude"],
    skillParts: [".claude", "skills", "pair"],
  },
  codex: {
    detectParts: [".codex"],
    skillParts: [".codex", "skills", "pair"],
  },
  copilot: {
    detectParts: [".copilot"],
    skillParts: [".copilot", "skills", "pair"],
  },
  opencode: {
    detectParts: [".config", "opencode"],
    skillParts: [".config", "opencode", "skills", "pair"],
  },
  pi: {
    detectParts: [".pi"],
    skillParts: [".pi", "agent", "skills", "pair"],
  },
};

function formatPairSetupHelp(): string {
  return [
    "Usage: pair setup [--check] [--cli CLI] [--command CMD] [--no-mcp] [--no-skill]",
    "",
    "Configure wake hooks, hub plugin registration, MCP server config, and the bundled /pair skill.",
    "",
    `Supported CLIs: ${SUPPORTED_SETUP_CLIS.join(", ")}.`,
  ].join("\n");
}

function parsePairSetupArgv(argv: readonly string[]): ParsedPairSetupArgs {
  const normalized: string[] = [];
  for (const token of argv) {
    const match = /^--check=(.+)$/i.exec(token);
    if (!match) {
      normalized.push(token);
      continue;
    }
    const val = (match[1] ?? "").trim().toLowerCase();
    if (val === "true" || val === "1") normalized.push("--check");
  }
  const { values } = parseArgs({
    args: normalized,
    options: {
      help: { type: "boolean", short: "h", default: false },
      check: { type: "boolean", default: false },
      "no-mcp": { type: "boolean", default: false },
      "no-skill": { type: "boolean", default: false },
      cli: { type: "string", multiple: true, default: [] },
      command: { type: "string" },
    },
    strict: true,
    allowPositionals: false,
  });
  const clis = values.cli
    .flatMap((entry) => entry.split(","))
    .map((entry) => entry.trim())
    .filter(Boolean);
  return {
    help: values.help,
    checkOnly: values.check,
    noMcp: values["no-mcp"],
    noSkill: values["no-skill"],
    clis,
    command: values.command,
  };
}

function resolvePackageRoot(): string {
  const here = path.dirname(fileURLToPath(import.meta.url));
  return path.resolve(here, "..");
}

function resolveDefaultPluginSpecifier(): string {
  const pkgRoot = resolvePackageRoot();
  const distIndex = path.join(pkgRoot, "dist", "index.js");
  if (existsSync(distIndex)) return distIndex;
  return "@ryansaxe/pair";
}

function resolveDefaultSkillSourceDir(): string {
  return path.join(resolvePackageRoot(), "skills", "pair");
}

function isCommandOnPath(cmd: string, env: NodeJS.ProcessEnv): boolean {
  const rawPath = env.PATH ?? env.Path ?? "";
  if (!rawPath) return false;
  const exts =
    process.platform === "win32" ? [".cmd", ".exe", ".bat", ""] : [""];
  for (const dir of rawPath.split(path.delimiter)) {
    if (!dir) continue;
    for (const ext of exts) {
      if (existsSync(path.join(dir, `${cmd}${ext}`))) return true;
    }
  }
  return false;
}

function resolveDefaultMcpServer(env: NodeJS.ProcessEnv): McpServerSetupSpec {
  return isCommandOnPath("pair-mcp", env)
    ? { name: "pair", command: "pair-mcp", args: [] }
    : { name: "pair", command: "pair", args: ["mcp"] };
}

function resolveHomeDir(io: PairSetupCliIo): string {
  const explicit = io.homeDir?.trim() || io.env.HOME?.trim();
  return explicit ? path.resolve(explicit) : os.homedir();
}

async function ensureHubPluginConfigured(options: {
  readonly specifier: string;
  readonly configDir?: string;
  readonly env: NodeJS.ProcessEnv;
  readonly checkOnly: boolean;
}): Promise<{
  readonly status: WakeSetupStatus;
  readonly settingsPath: string;
  readonly detail?: string;
}> {
  const settingsPath = resolveMcpSettingsPath({
    configDir: options.configDir,
    env: options.env,
  });
  let settings: ReturnType<typeof loadMcpSettings>;
  try {
    settings = loadMcpSettings({
      configDir: options.configDir,
      env: options.env,
    });
  } catch (err) {
    return {
      status: "skipped",
      settingsPath,
      detail: err instanceof Error ? err.message : String(err),
    };
  }
  const alreadyPresent =
    settings.plugins.includes(options.specifier) ||
    settings.plugins.includes("@ryansaxe/pair");
  if (alreadyPresent) {
    return { status: "already-configured", settingsPath };
  }
  if (options.checkOnly) {
    return {
      status: "missing",
      settingsPath,
      detail: `Missing "${options.specifier}" in hub plugins settings.`,
    };
  }
  const linkInfo = await checkReadonlySymlink(settingsPath);
  if (linkInfo.readonly) {
    return {
      status: "skipped",
      settingsPath,
      detail: `${settingsPath} is a read-only or dangling symlink. Add "${options.specifier}" to its "plugins" array manually.`,
    };
  }
  try {
    addPluginToSettings(options.specifier, {
      configDir: options.configDir,
      env: options.env,
    });
    return { status: "installed", settingsPath };
  } catch (err) {
    const code = getErrorCode(err);
    if (code && READONLY_ERR_CODES.has(code)) {
      return {
        status: "skipped",
        settingsPath,
        detail: `Cannot write ${settingsPath} (${code}). Add "${options.specifier}" to its "plugins" array manually.`,
      };
    }
    throw err;
  }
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

async function listRelativeFiles(dir: string): Promise<string[]> {
  const entries = await fs.readdir(dir, {
    recursive: true,
    withFileTypes: true,
  });
  return entries
    .filter((entry) => entry.isFile())
    .map((entry) => path.relative(dir, path.join(entry.parentPath, entry.name)))
    .toSorted();
}

async function isSkillTreeSynced(
  sourceDir: string,
  targetDir: string,
): Promise<boolean> {
  if (!(await pathExists(targetDir))) return false;
  let sourceFiles: string[];
  let targetFiles: string[];
  try {
    [sourceFiles, targetFiles] = await Promise.all([
      listRelativeFiles(sourceDir),
      listRelativeFiles(targetDir),
    ]);
  } catch {
    return false;
  }
  if (sourceFiles.length !== targetFiles.length) return false;
  for (let i = 0; i < sourceFiles.length; i += 1) {
    const rel = sourceFiles[i];
    if (rel !== targetFiles[i] || !rel) return false;
    const [srcBuf, dstBuf] = await Promise.all([
      fs.readFile(path.join(sourceDir, rel)),
      fs.readFile(path.join(targetDir, rel)),
    ]);
    if (!srcBuf.equals(dstBuf)) return false;
  }
  return true;
}

async function isReadonlyOrSymlinkTarget(targetDir: string): Promise<boolean> {
  try {
    const stat = await fs.lstat(targetDir);
    if (stat.isSymbolicLink()) return true;
    await fs.access(targetDir, fsConstants.W_OK);
    return false;
  } catch (err) {
    const code = getErrorCode(err);
    return code !== "ENOENT";
  }
}

async function copySkillTree(
  sourceDir: string,
  targetDir: string,
): Promise<void> {
  const srcStat = await fs.stat(sourceDir);
  if (!srcStat.isDirectory()) {
    throw new Error(
      `Bundled /pair skill source is not a directory: ${sourceDir}`,
    );
  }
  const realSrc = await fs.realpath(sourceDir);
  if (await pathExists(targetDir)) {
    const realDst = await fs
      .realpath(targetDir)
      .catch(() => path.resolve(targetDir));
    if (realSrc === realDst) return;
  }
  await fs.mkdir(path.dirname(targetDir), { recursive: true });
  await fs.rm(targetDir, { recursive: true, force: true });
  await fs.cp(sourceDir, targetDir, { recursive: true });
}

async function syncSingleCliSkill(options: {
  readonly cli: SetupCli;
  readonly homeDir: string;
  readonly sourceDir: string;
  readonly explicit: boolean;
  readonly checkOnly: boolean;
}): Promise<WakeSetupResult> {
  const spec = SKILL_TARGETS[options.cli];
  const detectDir = path.join(options.homeDir, ...spec.detectParts);
  const targetDir = path.join(options.homeDir, ...spec.skillParts);
  if (!options.explicit && !(await pathExists(detectDir))) {
    return { cli: options.cli, status: "not-installed", configPath: targetDir };
  }
  if (await isSkillTreeSynced(options.sourceDir, targetDir)) {
    return {
      cli: options.cli,
      status: "already-configured",
      configPath: targetDir,
    };
  }
  if (options.checkOnly) {
    return {
      cli: options.cli,
      status: "missing",
      configPath: targetDir,
      detail: "Bundled /pair skill is missing or out of date.",
    };
  }
  if (await isReadonlyOrSymlinkTarget(targetDir)) {
    return {
      cli: options.cli,
      status: "skipped",
      configPath: targetDir,
      detail: `${targetDir} is a symlink or read-only directory. Run "npx skills add RyanSaxe/pair -g" or update it manually.`,
    };
  }
  const existed = await pathExists(targetDir);
  try {
    await copySkillTree(options.sourceDir, targetDir);
    return {
      cli: options.cli,
      status: existed ? "updated" : "installed",
      configPath: targetDir,
    };
  } catch (err) {
    const code = getErrorCode(err);
    if (code && READONLY_ERR_CODES.has(code)) {
      return {
        cli: options.cli,
        status: "skipped",
        configPath: targetDir,
        detail: `Cannot write ${targetDir} (${code}).`,
      };
    }
    throw err;
  }
}

async function setupBundledSkill(options: {
  readonly homeDir: string;
  readonly sourceDir: string;
  readonly clis: readonly SetupCli[];
  readonly explicit: boolean;
  readonly checkOnly: boolean;
}): Promise<WakeSetupResult[]> {
  const results: WakeSetupResult[] = [];
  for (const cli of options.clis) {
    results.push(
      await syncSingleCliSkill({
        cli,
        homeDir: options.homeDir,
        sourceDir: options.sourceDir,
        explicit: options.explicit,
        checkOnly: options.checkOnly,
      }),
    );
  }
  return results;
}

function hasIncompleteStatus(statuses: readonly WakeSetupStatus[]): boolean {
  return statuses.some(
    (status) => status === "missing" || status === "skipped",
  );
}

function printPairSetupReport(
  io: PairSetupCliIo,
  report: {
    readonly wakeResults: readonly WakeSetupResult[];
    readonly pluginResult: {
      readonly status: WakeSetupStatus;
      readonly settingsPath: string;
      readonly detail?: string;
    };
    readonly mcpServer: McpServerSetupSpec;
    readonly mcpResults: readonly WakeSetupResult[];
    readonly skillResults: readonly WakeSetupResult[];
    readonly showMcp: boolean;
    readonly showSkill: boolean;
  },
): void {
  io.stdout("Wake hooks:");
  io.stdout(formatWakeSetupReport(report.wakeResults));
  io.stdout("");
  io.stdout(
    `Hub plugin: ${report.pluginResult.status} (${report.pluginResult.settingsPath})`,
  );
  if (report.pluginResult.detail) io.stdout(`  ${report.pluginResult.detail}`);
  if (report.showMcp) {
    io.stdout("");
    io.stdout(`MCP server (${report.mcpServer.name}):`);
    io.stdout(formatWakeSetupReport(report.mcpResults));
  }
  if (report.showSkill) {
    io.stdout("");
    io.stdout("Bundled /pair skill:");
    io.stdout(formatWakeSetupReport(report.skillResults));
  }
}

function collectOptionalSetupSteps(options: {
  readonly parsed: ParsedPairSetupArgs;
  readonly io: PairSetupCliIo;
  readonly homeDir: string;
  readonly list: readonly SetupCli[];
  readonly explicit: boolean;
  readonly mcpServer: McpServerSetupSpec;
}): Promise<{
  readonly mcpResults: readonly WakeSetupResult[];
  readonly skillResults: readonly WakeSetupResult[];
}> {
  const { parsed, io, homeDir, list, explicit, mcpServer } = options;
  const mcpPromise = parsed.noMcp
    ? Promise.resolve<WakeSetupResult[]>([])
    : setupMcpConfigs({
        server: mcpServer,
        homeDir,
        env: io.env,
        clis: list,
        explicit,
        checkOnly: parsed.checkOnly,
      });
  const skillPromise = parsed.noSkill
    ? Promise.resolve<WakeSetupResult[]>([])
    : setupBundledSkill({
        homeDir,
        sourceDir: io.skillSourceDir ?? resolveDefaultSkillSourceDir(),
        clis: list,
        explicit,
        checkOnly: parsed.checkOnly,
      });
  return Promise.all([mcpPromise, skillPromise]).then(
    ([mcpResults, skillResults]) => ({ mcpResults, skillResults }),
  );
}

async function executePairSetup(
  parsed: ParsedPairSetupArgs,
  io: PairSetupCliIo,
): Promise<number> {
  const homeDir = resolveHomeDir(io);
  const { list, explicit } = normalizeSetupClis(
    parsed.clis.length > 0 ? parsed.clis : undefined,
  );
  const wakeResults = await setupWakeHooks({
    homeDir,
    env: io.env,
    command: parsed.command ?? PAIR_WAKE_HOOK_COMMAND,
    clis: explicit ? list : undefined,
    checkOnly: parsed.checkOnly,
    codexRules: PAIR_CODEX_RULES_OPTIONS,
  });
  const pluginResult = await ensureHubPluginConfigured({
    specifier: io.pluginSpecifier ?? resolveDefaultPluginSpecifier(),
    configDir: io.configDir,
    env: io.env,
    checkOnly: parsed.checkOnly,
  });
  const mcpServer = io.mcpServer ?? resolveDefaultMcpServer(io.env);
  const { mcpResults, skillResults } = await collectOptionalSetupSteps({
    parsed,
    io,
    homeDir,
    list,
    explicit,
    mcpServer,
  });
  printPairSetupReport(io, {
    wakeResults,
    pluginResult,
    mcpServer,
    mcpResults,
    skillResults,
    showMcp: !parsed.noMcp,
    showSkill: !parsed.noSkill,
  });
  const statuses: WakeSetupStatus[] = [
    ...wakeResults.map((r) => r.status),
    pluginResult.status,
    ...mcpResults.map((r) => r.status),
    ...skillResults.map((r) => r.status),
  ];
  return parsed.checkOnly && hasIncompleteStatus(statuses) ? 1 : 0;
}

export async function runPairSetupCli(
  argv: readonly string[],
  io: PairSetupCliIo,
): Promise<number> {
  try {
    const parsed = parsePairSetupArgv(argv);
    if (parsed.help) {
      io.stdout(formatPairSetupHelp());
      return 0;
    }
    return await executePairSetup(parsed, io);
  } catch (error) {
    io.stderr(error instanceof Error ? error.message : String(error));
    return 1;
  }
}
