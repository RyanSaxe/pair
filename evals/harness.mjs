/**
 * Isolated eval sandbox: ephemeral v1 hub, temp workspace with shipped skills,
 * isolated `pair` CLI shim on PATH, and Claude Code / Codex / Antigravity runners.
 */
import { spawn, spawnSync } from "node:child_process";
import {
  chmodSync,
  cpSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import {
  countCompilerWarnings,
  countV2Churn,
  parseHarnessEvents,
} from "./parsers.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
export const REPO_ROOT = path.resolve(HERE, "..");
const PAIR_CLI_DIST = path.join(REPO_ROOT, "packages/pair/dist/cli.js");
const MCP_CLI_DIST = path.join(REPO_ROOT, "packages/pair/dist/mcp-cli.js");

let distModulesPromise = null;

function loadDistModules() {
  if (!distModulesPromise) {
    distModulesPromise = Promise.all([
      import(
        pathToFileURL(path.join(REPO_ROOT, "packages/server/dist/index.js"))
          .href
      ),
      import(
        pathToFileURL(path.join(REPO_ROOT, "packages/pair/dist/index.js")).href
      ),
    ]).then(([serverMod, pairMod]) => ({
      createPairServer: serverMod.createPairServer,
      createPairPlugin: pairMod.createPairPlugin,
      PairSessionStore: pairMod.PairSessionStore,
    }));
  }
  return distModulesPromise;
}

function cleanGitEnv() {
  const out = {};
  for (const [key, val] of Object.entries(process.env)) {
    if (key.startsWith("GIT_") || val === undefined) continue;
    out[key] = val;
  }
  return out;
}

function escapeTomlString(value) {
  return JSON.stringify(value);
}

function formatCodexEnvToml(envRecord) {
  const pairs = Object.entries(envRecord).map(
    ([key, val]) => `${key}=${escapeTomlString(val)}`,
  );
  return `{${pairs.join(",")}}`;
}

function writePairCliShim(binDir, isolatedEnv) {
  mkdirSync(binDir, { recursive: true });
  const shimPath = path.join(binDir, "pair");
  const lines = [
    "#!/bin/sh",
    `export PAIR_HUB_PORT=${JSON.stringify(isolatedEnv.PAIR_HUB_PORT)}`,
    `export PAIR_HUB_HOST=${JSON.stringify(isolatedEnv.PAIR_HUB_HOST)}`,
    `export PAIR_HUB_URL=${JSON.stringify(isolatedEnv.PAIR_HUB_URL)}`,
    `export PAIR_HOST=""`,
    `export XDG_STATE_HOME=${JSON.stringify(isolatedEnv.XDG_STATE_HOME)}`,
    `export XDG_CONFIG_HOME=${JSON.stringify(isolatedEnv.XDG_CONFIG_HOME)}`,
    `export PAIR_STATE_DIR=${JSON.stringify(isolatedEnv.PAIR_STATE_DIR)}`,
    `export PAIR_CONFIG_DIR=${JSON.stringify(isolatedEnv.PAIR_CONFIG_DIR)}`,
    `export PAIR_WAKE="off"`,
    `exec ${JSON.stringify(process.execPath)} ${JSON.stringify(PAIR_CLI_DIST)} "$@"`,
    "",
  ];
  writeFileSync(shimPath, lines.join("\n"), "utf8");
  chmodSync(shimPath, 0o755);
}

function installWorkspaceSkills(workDir) {
  const targets = [
    path.join(workDir, ".agents/skills"),
    path.join(workDir, ".claude/skills"),
  ];
  for (const base of targets) {
    mkdirSync(base, { recursive: true });
    cpSync(path.join(REPO_ROOT, "skills/pair"), path.join(base, "pair"), {
      recursive: true,
    });
  }
}

function configureAgyWorkspace(workDir, mcpEnv, taskId) {
  spawnSync("git", ["init", "-q"], {
    cwd: workDir,
    env: cleanGitEnv(),
  });
  const pluginName = `pair-eval-${taskId.slice(0, 7)}`;
  const pluginDir = path.join(workDir, ".agents/plugins", pluginName);
  mkdirSync(pluginDir, { recursive: true });
  writeFileSync(
    path.join(pluginDir, "plugin.json"),
    JSON.stringify({ name: pluginName }, null, 2),
  );
  writeFileSync(
    path.join(pluginDir, "mcp_config.json"),
    JSON.stringify(
      {
        mcpServers: {
          pair: {
            command: process.execPath,
            args: [MCP_CLI_DIST],
            env: mcpEnv,
          },
        },
      },
      null,
      2,
    ),
  );
}

function buildCliCommand(options) {
  const { cli, prompt, workDir, mcpEnv, claudeMcpConfigPath, timeoutMs } =
    options;
  if (cli === "claude") {
    return {
      command: "claude",
      args: [
        "-p",
        prompt,
        "--setting-sources",
        "project",
        "--mcp-config",
        claudeMcpConfigPath,
        "--strict-mcp-config",
        "--output-format",
        "stream-json",
        "--verbose",
        "--dangerously-skip-permissions",
        "--no-session-persistence",
        "--effort",
        "low",
      ],
    };
  }
  if (cli === "codex") {
    return {
      command: "codex",
      args: [
        "exec",
        "--json",
        "--ignore-user-config",
        "--skip-git-repo-check",
        "--ephemeral",
        "--dangerously-bypass-approvals-and-sandbox",
        "-C",
        workDir,
        "-c",
        'model_reasoning_effort="low"',
        "-c",
        `mcp_servers.pair.command=${escapeTomlString(process.execPath)}`,
        "-c",
        `mcp_servers.pair.args=[${escapeTomlString(MCP_CLI_DIST)}]`,
        "-c",
        `mcp_servers.pair.env=${formatCodexEnvToml(mcpEnv)}`,
        prompt,
      ],
    };
  }
  const timeoutSec = Math.max(30, Math.floor(timeoutMs / 1000) - 5);
  return {
    command: "agy",
    args: [
      "--dangerously-skip-permissions",
      "--output-format",
      "stream-json",
      "--print-timeout",
      `${timeoutSec}s`,
      "--effort",
      "low",
      "-p",
      prompt,
    ],
  };
}

function spawnTurnProcess(options) {
  const { command, args, cwd, env, timeoutMs } = options;
  return new Promise((resolve) => {
    const startedAt = Date.now();
    const child = spawn(command, args, {
      cwd,
      env,
      stdio: ["ignore", "pipe", "pipe"],
    });
    const stdoutChunks = [];
    const stderrChunks = [];
    let timedOut = false;

    const timer = setTimeout(() => {
      timedOut = true;
      child.kill("SIGTERM");
      setTimeout(() => child.kill("SIGKILL"), 3000).unref();
    }, timeoutMs);

    child.stdout.on("data", (chunk) => stdoutChunks.push(chunk));
    child.stderr.on("data", (chunk) => stderrChunks.push(chunk));
    child.on("error", (err) => {
      clearTimeout(timer);
      resolve({
        exitCode: 1,
        timedOut,
        elapsedMs: Date.now() - startedAt,
        stdout: Buffer.concat(stdoutChunks).toString("utf8"),
        stderr: `${Buffer.concat(stderrChunks).toString("utf8")}\n${err.message}`,
      });
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      resolve({
        exitCode: code,
        timedOut,
        elapsedMs: Date.now() - startedAt,
        stdout: Buffer.concat(stdoutChunks).toString("utf8"),
        stderr: Buffer.concat(stderrChunks).toString("utf8"),
      });
    });
  });
}

export async function createEvalSandbox(options) {
  const { cli, taskId, timeoutMs = 120_000, keepTmp = false } = options;
  const { createPairServer, createPairPlugin, PairSessionStore } =
    await loadDistModules();
  const rootDir = mkdtempSync(
    path.join(os.tmpdir(), `pair-eval-${taskId}-${cli}-`),
  );
  const stateHome = path.join(rootDir, "xdg-state");
  const configHome = path.join(rootDir, "xdg-config");
  const stateDir = path.join(stateHome, "pair");
  const configDir = path.join(configHome, "pair");
  const workDir = path.join(rootDir, "workspace");
  const binDir = path.join(rootDir, "bin");
  mkdirSync(stateDir, { recursive: true });
  mkdirSync(configDir, { recursive: true });
  mkdirSync(workDir, { recursive: true });

  const baseEnv = cleanGitEnv();
  const hubEnv = {
    ...baseEnv,
    XDG_STATE_HOME: stateHome,
    XDG_CONFIG_HOME: configHome,
    PAIR_STATE_DIR: stateDir,
    PAIR_CONFIG_DIR: configDir,
    PAIR_WAKE: "off",
  };

  const sessionStore = new PairSessionStore({ stateDir });
  const pairPlugin = createPairPlugin({
    sessions: sessionStore,
    configDir,
    env: hubEnv,
  });
  const hub = createPairServer({
    port: 0,
    host: "127.0.0.1",
    stateDir,
    configDir,
    env: hubEnv,
    heartbeatMs: 0,
    plugins: [pairPlugin],
    loadSettingsPlugins: false,
  });
  const bound = await hub.listen();
  if (bound.port === 4747) {
    await hub.close();
    throw new Error("Eval hub unexpectedly bound reserved port 4747.");
  }

  const isolatedEnv = {
    PAIR_HUB_PORT: String(bound.port),
    PAIR_HUB_HOST: "127.0.0.1",
    PAIR_HOST: "",
    PAIR_HUB_URL: bound.url,
    XDG_STATE_HOME: stateHome,
    XDG_CONFIG_HOME: configHome,
    PAIR_STATE_DIR: stateDir,
    PAIR_CONFIG_DIR: configDir,
    PAIR_WAKE: "off",
  };

  writePairCliShim(binDir, isolatedEnv);
  installWorkspaceSkills(workDir);

  const claudeMcpConfigPath = path.join(rootDir, "claude-mcp.json");
  writeFileSync(
    claudeMcpConfigPath,
    JSON.stringify(
      {
        mcpServers: {
          pair: {
            command: process.execPath,
            args: [MCP_CLI_DIST],
            env: isolatedEnv,
          },
        },
      },
      null,
      2,
    ),
  );

  if (cli === "agy") {
    configureAgyWorkspace(workDir, isolatedEnv, taskId);
  }

  const childEnv = {
    ...baseEnv,
    ...isolatedEnv,
    PATH: `${binDir}${path.delimiter}${baseEnv.PATH ?? ""}`,
  };

  async function runTurn(turnNum, prompt) {
    const spec = buildCliCommand({
      cli,
      prompt,
      workDir,
      mcpEnv: isolatedEnv,
      claudeMcpConfigPath,
      timeoutMs,
    });
    const raw = await spawnTurnProcess({
      command: spec.command,
      args: spec.args,
      cwd: workDir,
      env: childEnv,
      timeoutMs,
    });
    const parsed = parseHarnessEvents(cli, raw.stdout);
    const compilerWarnings = countCompilerWarnings([
      { toolTrace: parsed.toolTrace },
    ]);
    return {
      turn: turnNum,
      cli,
      exitCode: raw.exitCode,
      timedOut: raw.timedOut,
      elapsedMs: raw.elapsedMs,
      mcpConnected: parsed.mcpConnected,
      model: parsed.model,
      costUsd: parsed.costUsd,
      compilerWarnings,
      toolCallOrder: parsed.toolTrace.map((t) => t.tool),
      toolTrace: parsed.toolTrace,
      errors: parsed.errors,
      finalResponsePreview: parsed.finalResponsePreview,
      rawEventCount: parsed.rawEventCount,
      stderrTail: raw.stderr.slice(-500),
    };
  }

  function measureV2Churn(excludeIds = new Set(), expectedRevision = 1) {
    const artifacts = hub.store
      .listArtifacts()
      .filter((a) => !excludeIds.has(a.id) && a.kind !== "url");
    return countV2Churn(artifacts, expectedRevision);
  }

  async function cleanup() {
    await hub.close();
    if (!keepTmp) {
      rmSync(rootDir, { recursive: true, force: true });
    }
  }

  return {
    cli,
    taskId,
    rootDir,
    workDir,
    stateDir,
    configDir,
    hub,
    sessionStore,
    url: bound.url,
    port: bound.port,
    runTurn,
    measureV2Churn,
    cleanup,
  };
}
