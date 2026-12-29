import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import { pathToFileURL } from "node:url";
import { z } from "zod";
import { createTempDir } from "../../../tests/helpers/hub.ts";
import {
  DEFAULT_CODEX_RULES_FILE,
  DEFAULT_CODEX_WAKE_RULE,
  DEFAULT_WAKE_HOOK_COMMAND,
  findAgent,
  opencodeAdapter,
  piAdapter,
  runRegisterCli,
  runSetupCli,
  setupMcpConfigs,
  setupWakeHooks,
} from "../src/index.ts";

async function writeJson(filePath: string, data: unknown): Promise<void> {
  await fs.mkdir(path.dirname(filePath), { recursive: true });
  await fs.writeFile(filePath, `${JSON.stringify(data, null, 2)}\n`, "utf8");
}

async function readJson(filePath: string): Promise<Record<string, unknown>> {
  const parsed: unknown = JSON.parse(await fs.readFile(filePath, "utf8"));
  return z.record(z.unknown()).parse(parsed);
}

async function seedAllSixClisWithUnrelatedHooks(
  homeDir: string,
): Promise<void> {
  await writeJson(path.join(homeDir, ".gemini", "config", "hooks.json"), {
    byor: { PreToolUse: [{ type: "command", command: "byor check" }] },
    "pushover-notify": {
      Stop: [{ type: "command", command: "pushover-notify" }],
    },
  });
  await writeJson(path.join(homeDir, ".claude", "settings.json"), {
    model: "opus",
    hooks: {
      SessionStart: [
        { hooks: [{ type: "command", command: "rex session-start" }] },
      ],
      PreToolUse: [{ hooks: [{ type: "command", command: "byor hook" }] }],
    },
  });
  await writeJson(path.join(homeDir, ".codex", "hooks.json"), {
    hooks: {
      SessionStart: [
        { hooks: [{ type: "command", command: "rex codex-start" }] },
      ],
    },
  });
  await writeJson(path.join(homeDir, ".copilot", "hooks", "byor.json"), {
    version: 1,
    hooks: { preToolUse: [{ type: "command", bash: "byor check" }] },
  });
  await writeJson(path.join(homeDir, ".config", "opencode", "opencode.json"), {
    theme: "dark",
    plugin: ["/opt/custom/other-plugin.js"],
  });
  await writeJson(path.join(homeDir, ".pi", "agent", "settings.json"), {
    defaultModel: "claude",
    packages: ["/opt/custom/other-ext.js"],
  });
}

async function assertAllSixConfigsPreservedAndInstalled(
  homeDir: string,
): Promise<void> {
  const agy = await readJson(
    path.join(homeDir, ".gemini", "config", "hooks.json"),
  );
  assert.ok(agy.byor);
  assert.ok(agy["pushover-notify"]);
  assert.deepEqual(agy["pair-register"], {
    PreInvocation: [{ type: "command", command: DEFAULT_WAKE_HOOK_COMMAND }],
  });

  const claude = await readJson(path.join(homeDir, ".claude", "settings.json"));
  assert.equal(claude.model, "opus");
  const claudeHooks = z
    .object({
      SessionStart: z.array(z.unknown()),
      PreToolUse: z.array(z.unknown()),
    })
    .parse(claude.hooks);
  assert.equal(claudeHooks.PreToolUse.length, 1);
  assert.equal(claudeHooks.SessionStart.length, 2);

  const codex = await readJson(path.join(homeDir, ".codex", "hooks.json"));
  assert.equal(
    z.object({ SessionStart: z.array(z.unknown()) }).parse(codex.hooks)
      .SessionStart.length,
    2,
  );
  const codexRules = await fs.readFile(
    path.join(homeDir, ".codex", "rules", DEFAULT_CODEX_RULES_FILE),
    "utf8",
  );
  assert.ok(codexRules.includes(DEFAULT_CODEX_WAKE_RULE));

  assert.deepEqual(
    await readJson(path.join(homeDir, ".copilot", "hooks", "pair.json")),
    {
      version: 1,
      hooks: {
        sessionStart: [
          { type: "command", bash: DEFAULT_WAKE_HOOK_COMMAND, timeoutSec: 30 },
        ],
      },
    },
  );
  assert.ok(
    await readJson(path.join(homeDir, ".copilot", "hooks", "byor.json")),
  );

  const opencode = await readJson(
    path.join(homeDir, ".config", "opencode", "opencode.json"),
  );
  assert.equal(opencode.theme, "dark");
  const opencodePlugins = z.array(z.string()).parse(opencode.plugin);
  assert.equal(opencodePlugins.length, 2);
  assert.equal(opencodePlugins[0], "/opt/custom/other-plugin.js");
  assert.equal(path.isAbsolute(opencodePlugins[1] ?? ""), true);
  assert.match(opencodePlugins[1] ?? "", /opencode-plugin\.js$/);

  const piCfg = await readJson(
    path.join(homeDir, ".pi", "agent", "settings.json"),
  );
  assert.equal(piCfg.defaultModel, "claude");
  const piPackages = z.array(z.string()).parse(piCfg.packages);
  assert.equal(piPackages.length, 2);
  assert.equal(piPackages[0], "/opt/custom/other-ext.js");
  assert.equal(path.isAbsolute(piPackages[1] ?? ""), true);
  assert.match(piPackages[1] ?? "", /pi-extension\.js$/);
}

void test("setupWakeHooks installs all 6 CLIs cleanly without clobbering unrelated hooks and is 100% idempotent", async (t) => {
  const homeDir = createTempDir(t, "pair-wake-setup-");
  await seedAllSixClisWithUnrelatedHooks(homeDir);

  const claudeSettings = path.join(homeDir, ".claude", "settings.json");
  const claudeBefore = await fs.readFile(claudeSettings, "utf8");

  const beforeCheck = await setupWakeHooks({ homeDir, checkOnly: true });
  assert.equal(beforeCheck.length, 6);
  assert.ok(beforeCheck.every((item) => item.status === "missing"));
  assert.equal(await fs.readFile(claudeSettings, "utf8"), claudeBefore);

  const installed = await setupWakeHooks({ homeDir });
  assert.equal(installed.length, 6);
  assert.ok(installed.every((item) => item.status === "installed"));
  await assertAllSixConfigsPreservedAndInstalled(homeDir);

  const secondInstall = await setupWakeHooks({ homeDir });
  assert.ok(
    secondInstall.every((item) => item.status === "already-configured"),
  );
  const claudeAfter = await readJson(claudeSettings);
  assert.equal(
    z.object({ SessionStart: z.array(z.unknown()) }).parse(claudeAfter.hooks)
      .SessionStart.length,
    2,
  );

  const afterCheck = await setupWakeHooks({ homeDir, checkOnly: true });
  assert.ok(afterCheck.every((item) => item.status === "already-configured"));
});

void test("setupWakeHooks handles read-only symlinks gracefully and reports not-installed CLIs", async (t) => {
  const homeDir = createTempDir(t, "pair-wake-symlink-");
  const nixFile = path.join(homeDir, "nix-store-settings.json");
  t.after(() => fs.chmod(nixFile, 0o600).catch(() => undefined));

  await fs.writeFile(nixFile, '{"model":"opus"}\n', { mode: 0o444 });
  await fs.mkdir(path.join(homeDir, ".claude"), { recursive: true });
  const linkPath = path.join(homeDir, ".claude", "settings.json");
  await fs.symlink(nixFile, linkPath);

  const results = await setupWakeHooks({ homeDir });
  const claudeRes = results.find((r) => r.cli === "claude-code");
  assert.equal(claudeRes?.status, "skipped");
  assert.match(claudeRes?.detail ?? "", /read-only symlink/i);
  assert.match(claudeRes?.snippet ?? "", /SessionStart/);
  assert.equal((await fs.lstat(linkPath)).isSymbolicLink(), true);
  assert.ok(
    results
      .filter((item) => item.cli !== "claude-code")
      .every((r) => r.status === "not-installed"),
  );

  const cliHome = createTempDir(t, "pair-wake-cli-setup-");
  await fs.mkdir(path.join(cliHome, ".claude"), { recursive: true });
  const cliOpts = {
    homeDir: cliHome,
    stdout: () => undefined,
    stderr: () => undefined,
  };
  assert.equal(await runSetupCli(["--check", "--cli", "claude"], cliOpts), 1);
  assert.equal(await runSetupCli(["--cli", "claude"], cliOpts), 0);
  assert.equal(await runSetupCli(["--check", "--cli", "claude"], cliOpts), 0);
});

void test("bundled OpenCode and Pi listeners open wake sockets, register v1 agents, and deliver wake messages", async (t) => {
  const rootDir = createTempDir(t, "pair-wake-listeners-");
  const stateDir = path.join(rootDir, "state");
  const prevStateDir = process.env.PAIR_STATE_DIR;
  process.env.PAIR_STATE_DIR = stateDir;
  t.after(() => {
    if (prevStateDir === undefined) delete process.env.PAIR_STATE_DIR;
    else process.env.PAIR_STATE_DIR = prevStateDir;
  });

  // 1. OpenCode plugin
  const opencodeMod: unknown = await import(
    pathToFileURL(
      path.resolve(
        import.meta.dirname,
        "..",
        "listeners",
        "opencode-plugin.js",
      ),
    ).href
  );
  const PairWakeFn = z
    .object({ PairWake: z.function() })
    .parse(opencodeMod).PairWake;
  const prompted: Array<{ readonly id: string; readonly text: string }> = [];
  const pluginHooks = z
    .object({ event: z.function(), dispose: z.function() })
    .parse(
      await PairWakeFn({
        client: {
          session: {
            promptAsync: ({
              path: p,
              body,
            }: {
              path: { id: string };
              body: { parts: Array<{ text: string }> };
            }) => {
              prompted.push({ id: p.id, text: body.parts[0]?.text ?? "" });
              return Promise.resolve({ error: null });
            },
          },
        },
      }),
    );
  t.after(() => pluginHooks.dispose());

  pluginHooks.event({
    event: {
      type: "session.created",
      properties: {
        info: { id: "oc-sess-42", directory: rootDir, parentID: null },
      },
    },
  });

  const ocAgent = await findAgent("opencode:oc-sess-42", {
    stateDir,
    isPidAlive: () => true,
  });
  assert.ok(ocAgent, "Expected OpenCode listener to register v1 agent");
  assert.equal(ocAgent.cli, "opencode");
  assert.ok(ocAgent.identity.socket);

  const ocWake = await opencodeAdapter.wake(
    ocAgent.identity,
    "Wake from pair v1",
  );
  assert.equal(ocWake.ok, true);
  assert.deepEqual(prompted, [{ id: "oc-sess-42", text: "Wake from pair v1" }]);
  pluginHooks.dispose();

  // 2. Pi extension
  const piMod: unknown = await import(
    pathToFileURL(
      path.resolve(import.meta.dirname, "..", "listeners", "pi-extension.js"),
    ).href
  );
  const piInit = z.object({ default: z.function() }).parse(piMod).default;
  const piHandlers = new Map<string, (...args: unknown[]) => unknown>();
  const steered: string[] = [];
  piInit({
    on: (name: string, fn: (...args: unknown[]) => unknown) => {
      piHandlers.set(name, fn);
    },
    sendUserMessage: (text: string) => steered.push(text),
  });
  t.after(() => piHandlers.get("session_shutdown")?.());

  piHandlers.get("session_start")?.(
    {},
    { cwd: rootDir, sessionManager: { getSessionId: () => "pi-sess-99" } },
  );

  const piAgent = await findAgent("pi:pi-sess-99", {
    stateDir,
    isPidAlive: () => true,
  });
  assert.ok(piAgent, "Expected Pi listener to register v1 agent");
  assert.equal(piAgent.cli, "pi");
  assert.ok(piAgent.identity.socket);

  const piWake = await piAdapter.wake(piAgent.identity, "Steer from pair v1");
  assert.equal(piWake.ok, true);
  assert.deepEqual(steered, ["Steer from pair v1"]);
  piHandlers.get("session_shutdown")?.();
});

void test("runRegisterCli --hook preserves detected CLI transport when stdin provides session_id", async (t) => {
  const rootDir = createTempDir(t, "pair-wake-reg-hook-");
  const stateDir = path.join(rootDir, "state");

  const code = await runRegisterCli(["--hook"], {
    stateDir,
    cwd: rootDir,
    env: {
      CLAUDE_CODE_MESSAGING_SOCKET: "/tmp/claude-inbox.sock",
      CLAUDE_CODE_MESSAGING_TOKEN: "secret-tok",
    },
    stdinText: JSON.stringify({
      session_id: "claude-hook-sess-7",
      cwd: rootDir,
    }),
    isPidAlive: () => true,
  });
  assert.equal(code, 0);

  const found = await findAgent("claude-code:claude-hook-sess-7", {
    stateDir,
    isPidAlive: () => true,
  });
  assert.ok(found, "Expected hook registration under claude-code:<session_id>");
  assert.equal(found.cli, "claude-code");
  assert.equal(found.identity.socket, "/tmp/claude-inbox.sock");
  assert.equal(found.identity.token, "secret-tok");
});

void test("runRegisterCli --hook never writes unwakeable generic entries and prompts Antigravity until registered", async (t) => {
  const rootDir = createTempDir(t, "pair-wake-agy-hook-");
  const stateDir = path.join(rootDir, "state");

  // Unwakeable generic hook (no CLI wake env vars) writes nothing and exits cleanly
  const genericOut: string[] = [];
  const genericCode = await runRegisterCli(["--hook"], {
    stateDir,
    cwd: rootDir,
    env: {},
    stdinText: JSON.stringify({ session_id: "unknown-sess", cwd: rootDir }),
    stdout: (line) => genericOut.push(line),
    isPidAlive: () => true,
  });
  assert.equal(genericCode, 0);
  assert.deepEqual(genericOut, []);
  assert.equal(
    await findAgent("generic:unknown-sess", {
      stateDir,
      isPidAlive: () => true,
    }),
    null,
  );

  // Antigravity PreInvocation hook (conversation_id on stdin, no LS/CSRF/agentapi env)
  // emits an injectSteps ephemeralMessage and does NOT write a generic entry
  const agyOut: string[] = [];
  const agyCode = await runRegisterCli(["--hook"], {
    stateDir,
    cwd: rootDir,
    env: {},
    programName: "pair",
    stdinText: JSON.stringify({
      conversation_id: "agy-conv-42",
      cwd: rootDir,
    }),
    stdout: (line) => agyOut.push(line),
    isPidAlive: () => true,
  });
  assert.equal(agyCode, 0);
  assert.equal(agyOut.length, 1);
  assert.match(agyOut[0] ?? "", /"injectSteps"/);
  assert.match(agyOut[0] ?? "", /pair register/);
  assert.equal(
    await findAgent("generic:agy-conv-42", {
      stateDir,
      isPidAlive: () => true,
    }),
    null,
  );

  // Once the Antigravity session registers with its shell wake env vars,
  // subsequent PreInvocation hooks stay completely silent
  const shellRegCode = await runRegisterCli([], {
    stateDir,
    cwd: rootDir,
    env: {
      ANTIGRAVITY_CONVERSATION_ID: "agy-conv-42",
      ANTIGRAVITY_LS_ADDRESS: "localhost:53389",
      ANTIGRAVITY_CSRF_TOKEN: "csrf-tok",
      ANTIGRAVITY_AGENTAPI_EXE: "/usr/local/bin/agy",
      PAIR_AGENT_PID: "42424",
    },
    isPidAlive: () => true,
  });
  assert.equal(shellRegCode, 0);

  const quietOut: string[] = [];
  const quietCode = await runRegisterCli(["--hook"], {
    stateDir,
    cwd: rootDir,
    env: {},
    programName: "pair",
    stdinText: JSON.stringify({
      conversation_id: "agy-conv-42",
      cwd: rootDir,
    }),
    stdout: (line) => quietOut.push(line),
    isPidAlive: () => true,
  });
  assert.equal(quietCode, 0);
  assert.deepEqual(quietOut, []);
});

void test("setupMcpConfigs configures all 6 CLIs idempotently without clobbering existing entries and handles read-only symlinks", async (t) => {
  const homeDir = createTempDir(t, "pair-wake-mcp-setup-");
  await seedAllSixClisWithUnrelatedHooks(homeDir);
  await writeJson(path.join(homeDir, ".claude.json"), {
    mcpServers: { other: { command: "other-mcp", args: [] } },
  });
  await writeJson(path.join(homeDir, ".gemini", "config", "mcp_config.json"), {
    mcpServers: { other: { command: "other-mcp", args: [] } },
  });
  await fs.writeFile(
    path.join(homeDir, ".codex", "config.toml"),
    '[mcp_servers.other]\ncommand = "other-mcp"\nargs = []\n',
    "utf8",
  );
  await writeJson(path.join(homeDir, ".copilot", "mcp-config.json"), {
    mcpServers: { other: { type: "http", url: "https://example.test" } },
  });
  await writeJson(path.join(homeDir, ".pi", "agent", "mcp.json"), {
    mcpServers: { other: { url: "https://example.test" } },
  });

  const server = { name: "pair", command: "pair-mcp", args: [] };
  const checkBefore = await setupMcpConfigs({
    homeDir,
    server,
    checkOnly: true,
  });
  assert.equal(checkBefore.length, 6);
  assert.ok(checkBefore.every((item) => item.status === "missing"));

  const installed = await setupMcpConfigs({ homeDir, server });
  assert.ok(installed.every((item) => item.status === "installed"));

  const claude = await readJson(path.join(homeDir, ".claude.json"));
  const claudeServers = z.record(z.unknown()).parse(claude.mcpServers);
  assert.ok(claudeServers.other);
  assert.deepEqual(claudeServers.pair, { command: "pair-mcp", args: [] });

  const agy = await readJson(
    path.join(homeDir, ".gemini", "config", "mcp_config.json"),
  );
  assert.deepEqual(z.record(z.unknown()).parse(agy.mcpServers).pair, {
    command: "pair-mcp",
    args: [],
  });

  const codexToml = await fs.readFile(
    path.join(homeDir, ".codex", "config.toml"),
    "utf8",
  );
  assert.match(codexToml, /\[mcp_servers\.other\]/);
  assert.match(
    codexToml,
    /\[mcp_servers\.pair\]\ncommand = "pair-mcp"\nargs = \[\]/,
  );

  const opencode = await readJson(
    path.join(homeDir, ".config", "opencode", "opencode.json"),
  );
  assert.equal(opencode.theme, "dark");
  assert.deepEqual(z.record(z.unknown()).parse(opencode.mcp).pair, {
    type: "local",
    command: ["pair-mcp"],
  });

  const second = await setupMcpConfigs({ homeDir, server });
  assert.ok(second.every((item) => item.status === "already-configured"));

  // runSetupCli with mcpServer runs both wake hooks and MCP config and checks both
  const cliHome = createTempDir(t, "pair-wake-cli-mcp-");
  await fs.mkdir(path.join(cliHome, ".claude"), { recursive: true });
  const lines: string[] = [];
  const io = {
    homeDir: cliHome,
    mcpServer: server,
    stdout: (line: string) => lines.push(line),
    stderr: () => undefined,
  };
  assert.equal(await runSetupCli(["--check", "--cli", "claude"], io), 1);
  assert.equal(await runSetupCli(["--cli", "claude"], io), 0);
  assert.equal(await runSetupCli(["--check", "--cli", "claude"], io), 0);
  assert.ok(lines.some((line) => line.includes("MCP server (pair):")));
});

void test("setupMcpConfigs patches quoted Codex TOML sections in place, preserves siblings, rejects newline server names, and skips dangling symlinks", async (t) => {
  const homeDir = createTempDir(t, "pair-wake-codex-toml-");
  await fs.mkdir(path.join(homeDir, ".codex"), { recursive: true });
  const codexPath = path.join(homeDir, ".codex", "config.toml");
  await fs.writeFile(
    codexPath,
    [
      '[mcp_servers."pair"] # "keep header"',
      'command = "old-pair" # inline comment with "quotes"',
      'args = ["old"]',
      "startup_timeout_sec = 30",
      "# custom sibling comment",
      "",
      "[mcp_servers.other]",
      'command = "other"',
      "args = []",
      "",
    ].join("\n"),
    "utf8",
  );

  const server = { name: "pair", command: "pair", args: ["mcp"] };
  const updated = await setupMcpConfigs({
    homeDir,
    clis: ["codex"],
    server,
  });
  assert.equal(updated[0]?.status, "updated");

  const nextToml = await fs.readFile(codexPath, "utf8");
  assert.equal(nextToml.match(/mcp_servers\./g)?.length, 2);
  assert.match(nextToml, /startup_timeout_sec = 30/);
  assert.match(nextToml, /# custom sibling comment/);
  assert.match(nextToml, /command = "pair"/);
  assert.match(nextToml, /args = \["mcp"\]/);

  const recheck = await setupMcpConfigs({
    homeDir,
    clis: ["codex"],
    server,
    checkOnly: true,
  });
  assert.equal(recheck[0]?.status, "already-configured");

  await assert.rejects(
    () =>
      setupMcpConfigs({
        homeDir,
        clis: ["codex"],
        server: { name: "bad\n[injected]", command: "pair", args: [] },
      }),
    /Invalid MCP server name/i,
  );

  const symHome = createTempDir(t, "pair-wake-dangling-sym-");
  await fs.mkdir(path.join(symHome, ".codex"), { recursive: true });
  const danglingPath = path.join(symHome, ".codex", "config.toml");
  await fs.symlink(path.join(symHome, "does-not-exist.toml"), danglingPath);
  const symResult = await setupMcpConfigs({
    homeDir: symHome,
    clis: ["codex"],
    server,
  });
  assert.equal(symResult[0]?.status, "skipped");
  assert.match(symResult[0]?.detail ?? "", /symlink/i);
});
