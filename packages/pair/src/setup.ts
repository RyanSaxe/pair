import { constants as fsConstants, existsSync } from "node:fs";
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  addPluginToSettings,
  loadMcpSettings,
  resolveMcpSettingsPath,
} from "@ryansaxe/pair-server";
import {
  CLI_DETECT_DIRS,
  SUPPORTED_SETUP_CLIS,
  checkReadonlySymlink,
  getErrorCode,
  getErrorMessage,
  pathExists,
  runSetupCli,
} from "@ryansaxe/pair-wake";
import type {
  InstallCodexRulesOptions,
  McpServerSetupSpec,
  SetupCli,
  SetupExtraStepContext,
  SetupExtraStepReport,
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

const SKILL_SUBDIRS: Readonly<Record<SetupCli, readonly string[]>> = {
  antigravity: [".gemini", "config", "skills", "pair"],
  "claude-code": [".claude", "skills", "pair"],
  codex: [".codex", "skills", "pair"],
  copilot: [".copilot", "skills", "pair"],
  opencode: [".config", "opencode", "skills", "pair"],
  pi: [".pi", "agent", "skills", "pair"],
};

const PAIR_SETUP_HELP = [
  "Usage: pair setup [--check] [--cli CLI] [--command CMD] [--no-mcp] [--no-skill]",
  "",
  "Configure wake hooks, hub plugin registration, MCP server config, and the bundled /pair skill.",
  "",
  `Supported CLIs: ${SUPPORTED_SETUP_CLIS.join(", ")}.`,
].join("\n");

const PACKAGE_ROOT = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "..",
);

function resolveDefaultPluginSpecifier(): string {
  const distIndex = path.join(PACKAGE_ROOT, "dist", "index.js");
  return existsSync(distIndex) ? distIndex : "@ryansaxe/pair";
}

function isCommandOnPath(cmd: string, env: NodeJS.ProcessEnv): boolean {
  const rawPath = env.PATH ?? env.Path ?? "";
  if (!rawPath) return false;
  const exts =
    process.platform === "win32" ? [".cmd", ".exe", ".bat", ""] : [""];
  return rawPath
    .split(path.delimiter)
    .filter(Boolean)
    .some((dir) =>
      exts.some((ext) => existsSync(path.join(dir, `${cmd}${ext}`))),
    );
}

function resolveDefaultMcpServer(env: NodeJS.ProcessEnv): McpServerSetupSpec {
  return isCommandOnPath("pair-mcp", env)
    ? { name: "pair", command: "pair-mcp", args: [] }
    : { name: "pair", command: "pair", args: ["mcp"] };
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
  const pathOpts = { configDir: options.configDir, env: options.env };
  const settingsPath = resolveMcpSettingsPath(pathOpts);
  let settings: ReturnType<typeof loadMcpSettings>;
  try {
    settings = loadMcpSettings(pathOpts);
  } catch (err) {
    return { status: "skipped", settingsPath, detail: getErrorMessage(err) };
  }
  if (
    settings.plugins.includes(options.specifier) ||
    settings.plugins.includes("@ryansaxe/pair")
  ) {
    return { status: "already-configured", settingsPath };
  }
  if (options.checkOnly) {
    return {
      status: "missing",
      settingsPath,
      detail: `Missing "${options.specifier}" in hub plugins settings.`,
    };
  }
  if ((await checkReadonlySymlink(settingsPath)).readonly) {
    return {
      status: "skipped",
      settingsPath,
      detail: `${settingsPath} is a read-only or dangling symlink. Add "${options.specifier}" to its "plugins" array manually.`,
    };
  }
  try {
    addPluginToSettings(options.specifier, pathOpts);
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
    return getErrorCode(err) !== "ENOENT";
  }
}

async function copySkillTree(
  sourceDir: string,
  targetDir: string,
): Promise<void> {
  if (!(await fs.stat(sourceDir)).isDirectory()) {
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

async function syncSingleCliSkill(
  cli: SetupCli,
  ctx: SetupExtraStepContext,
  sourceDir: string,
): Promise<WakeSetupResult> {
  const detectDir = path.join(ctx.homeDir, ...CLI_DETECT_DIRS[cli]);
  const targetDir = path.join(ctx.homeDir, ...SKILL_SUBDIRS[cli]);
  if (!ctx.explicit && !(await pathExists(detectDir))) {
    return { cli, status: "not-installed", configPath: targetDir };
  }
  if (await isSkillTreeSynced(sourceDir, targetDir)) {
    return { cli, status: "already-configured", configPath: targetDir };
  }
  if (ctx.checkOnly) {
    return {
      cli,
      status: "missing",
      configPath: targetDir,
      detail: "Bundled /pair skill is missing or out of date.",
    };
  }
  if (await isReadonlyOrSymlinkTarget(targetDir)) {
    return {
      cli,
      status: "skipped",
      configPath: targetDir,
      detail: `${targetDir} is a symlink or read-only directory. Run "npx skills add RyanSaxe/pair -g" or update it manually.`,
    };
  }
  const existed = await pathExists(targetDir);
  try {
    await copySkillTree(sourceDir, targetDir);
    return {
      cli,
      status: existed ? "updated" : "installed",
      configPath: targetDir,
    };
  } catch (err) {
    const code = getErrorCode(err);
    if (code && READONLY_ERR_CODES.has(code)) {
      return {
        cli,
        status: "skipped",
        configPath: targetDir,
        detail: `Cannot write ${targetDir} (${code}).`,
      };
    }
    throw err;
  }
}

export function runPairSetupCli(
  argv: readonly string[],
  io: PairSetupCliIo,
): Promise<number> {
  const sourceDir =
    io.skillSourceDir ?? path.join(PACKAGE_ROOT, "skills", "pair");
  const pluginStep = async (
    ctx: SetupExtraStepContext,
  ): Promise<SetupExtraStepReport> => {
    const res = await ensureHubPluginConfigured({
      specifier: io.pluginSpecifier ?? resolveDefaultPluginSpecifier(),
      configDir: io.configDir,
      env: ctx.env,
      checkOnly: ctx.checkOnly,
    });
    return {
      lines: [
        `Hub plugin: ${res.status} (${res.settingsPath})`,
        ...(res.detail ? [`  ${res.detail}`] : []),
      ],
      statuses: [res.status],
    };
  };
  const skillStep = async (
    ctx: SetupExtraStepContext,
  ): Promise<SetupExtraStepReport | null> => {
    if (ctx.flags["no-skill"]) return null;
    const results: WakeSetupResult[] = [];
    for (const cli of ctx.clis) {
      results.push(await syncSingleCliSkill(cli, ctx, sourceDir));
    }
    return { heading: "Bundled /pair skill:", results };
  };

  return runSetupCli(argv, {
    stdout: io.stdout,
    stderr: io.stderr,
    env: io.env,
    homeDir: io.homeDir,
    programName: "pair",
    helpText: PAIR_SETUP_HELP,
    defaultCommand: PAIR_WAKE_HOOK_COMMAND,
    codexRules: PAIR_CODEX_RULES_OPTIONS,
    mcpServer: io.mcpServer ?? resolveDefaultMcpServer(io.env),
    extraBooleanFlags: ["no-skill"],
    extraSteps: [pluginStep, skillStep],
  });
}
