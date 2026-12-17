import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { pathToFileURL } from "node:url";
import { z } from "zod";
import {
  DEFAULT_PAIR_CODEX_RULE,
  DEFAULT_WAKE_HOOK_COMMAND,
  findAgent,
  opencodeAdapter,
  piAdapter,
  runRegisterCli,
  runSetupCli,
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
  // 1. Antigravity (.gemini/config/hooks.json) with unrelated byor + rex hooks
  await writeJson(path.join(homeDir, ".gemini", "config", "hooks.json"), {
    byor: { PreToolUse: [{ type: "command", command: "byor check" }] },
    "pushover-notify": {
      Stop: [{ type: "command", command: "pushover-notify" }],
    },
  });

  // 2. Claude Code (.claude/settings.json) with unrelated settings & SessionStart hook
  await writeJson(path.join(homeDir, ".claude", "settings.json"), {
    model: "opus",
    hooks: {
      SessionStart: [
        { hooks: [{ type: "command", command: "rex session-start" }] },
      ],
      PreToolUse: [{ hooks: [{ type: "command", command: "byor hook" }] }],
    },
  });

  // 3. Codex (.codex/hooks.json) with unrelated SessionStart hook
  await writeJson(path.join(homeDir, ".codex", "hooks.json"), {
    hooks: {
      SessionStart: [
        { hooks: [{ type: "command", command: "rex codex-start" }] },
      ],
    },
  });

  // 4. Copilot (.copilot/hooks/byor.json untouched)
  await writeJson(path.join(homeDir, ".copilot", "hooks", "byor.json"), {
    version: 1,
    hooks: { preToolUse: [{ type: "command", bash: "byor check" }] },
  });

  // 5. OpenCode (.config/opencode/opencode.json) with unrelated plugin & setting
  await writeJson(path.join(homeDir, ".config", "opencode", "opencode.json"), {
    theme: "dark",
    plugin: ["/opt/custom/other-plugin.js"],
  });

  // 6. Pi (.pi/agent/settings.json) with unrelated package & setting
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
  const codexHooks = z
    .object({ SessionStart: z.array(z.unknown()) })
    .parse(codex.hooks);
  assert.equal(codexHooks.SessionStart.length, 2);
  const codexRules = await fs.readFile(
    path.join(homeDir, ".codex", "rules", "pair.rules"),
    "utf8",
  );
  assert.ok(codexRules.includes(DEFAULT_PAIR_CODEX_RULE));

  const copilotPair = await readJson(
    path.join(homeDir, ".copilot", "hooks", "pair.json"),
  );
  assert.deepEqual(copilotPair, {
    version: 1,
    hooks: {
      sessionStart: [
        { type: "command", bash: DEFAULT_WAKE_HOOK_COMMAND, timeoutSec: 30 },
      ],
    },
  });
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
  const homeDir = mkdtempSync(path.join(os.tmpdir(), "pair-wake-setup-"));
  t.after(() => rmSync(homeDir, { recursive: true, force: true }));

  await seedAllSixClisWithUnrelatedHooks(homeDir);

  const claudeBefore = await fs.readFile(
    path.join(homeDir, ".claude", "settings.json"),
    "utf8",
  );

  const beforeCheck = await setupWakeHooks({ homeDir, checkOnly: true });
  assert.equal(beforeCheck.length, 6);
  for (const item of beforeCheck) {
    assert.equal(item.status, "missing");
  }
  assert.equal(
    await fs.readFile(path.join(homeDir, ".claude", "settings.json"), "utf8"),
    claudeBefore,
  );

  const installed = await setupWakeHooks({ homeDir });
  assert.equal(installed.length, 6);
  for (const item of installed) {
    assert.equal(item.status, "installed");
  }

  await assertAllSixConfigsPreservedAndInstalled(homeDir);

  const secondInstall = await setupWakeHooks({ homeDir });
  for (const item of secondInstall) {
    assert.equal(item.status, "already-configured");
  }
  const claudeAfter = await readJson(
    path.join(homeDir, ".claude", "settings.json"),
  );
  const claudeAfterHooks = z
    .object({ SessionStart: z.array(z.unknown()) })
    .parse(claudeAfter.hooks);
  assert.equal(claudeAfterHooks.SessionStart.length, 2);

  const afterCheck = await setupWakeHooks({ homeDir, checkOnly: true });
  for (const item of afterCheck) {
    assert.equal(item.status, "already-configured");
  }
});

void test("setupWakeHooks handles read-only symlinks gracefully and reports not-installed CLIs", async (t) => {
  const homeDir = mkdtempSync(path.join(os.tmpdir(), "pair-wake-symlink-"));
  t.after(async () => {
    // Restore write permission before cleanup
    await fs
      .chmod(path.join(homeDir, "nix-store-settings.json"), 0o600)
      .catch(() => undefined);
    rmSync(homeDir, { recursive: true, force: true });
  });

  // Simulate a Nix read-only symlink for Claude settings.json
  const nixFile = path.join(homeDir, "nix-store-settings.json");
  await fs.writeFile(nixFile, '{"model":"opus"}\n', { mode: 0o444 });
  await fs.mkdir(path.join(homeDir, ".claude"), { recursive: true });
  const linkPath = path.join(homeDir, ".claude", "settings.json");
  await fs.symlink(nixFile, linkPath);

  const results = await setupWakeHooks({ homeDir });
  const claudeRes = results.find((r) => r.cli === "claude-code");
  assert.equal(claudeRes?.status, "skipped");
  assert.match(claudeRes?.detail ?? "", /read-only symlink/i);
  assert.match(claudeRes?.snippet ?? "", /SessionStart/);

  // Symlink must still be intact
  const stat = await fs.lstat(linkPath);
  assert.equal(stat.isSymbolicLink(), true);

  // All other 5 CLIs have no config dirs so they report not-installed
  for (const r of results.filter((item) => item.cli !== "claude-code")) {
    assert.equal(r.status, "not-installed");
  }

  // runSetupCli --check exits 1 when missing, 0 after install
  const cliHome = mkdtempSync(path.join(os.tmpdir(), "pair-wake-cli-setup-"));
  t.after(() => rmSync(cliHome, { recursive: true, force: true }));
  await fs.mkdir(path.join(cliHome, ".claude"), { recursive: true });
  const out: string[] = [];
  const checkBeforeCode = await runSetupCli(["--check", "--cli", "claude"], {
    homeDir: cliHome,
    stdout: (line) => out.push(line),
    stderr: () => undefined,
  });
  assert.equal(checkBeforeCode, 1);

  const installCode = await runSetupCli(["--cli", "claude"], {
    homeDir: cliHome,
    stdout: () => undefined,
    stderr: () => undefined,
  });
  assert.equal(installCode, 0);

  const checkAfterCode = await runSetupCli(["--check", "--cli", "claude"], {
    homeDir: cliHome,
    stdout: () => undefined,
    stderr: () => undefined,
  });
  assert.equal(checkAfterCode, 0);
});

void test("bundled OpenCode and Pi listeners open wake sockets, register v1 agents, and deliver wake messages", async (t) => {
  const rootDir = mkdtempSync(path.join(os.tmpdir(), "pair-wake-listeners-"));
  const stateDir = path.join(rootDir, "state");
  const prevStateDir = process.env.PAIR_STATE_DIR;
  process.env.PAIR_STATE_DIR = stateDir;
  t.after(() => {
    if (prevStateDir === undefined) delete process.env.PAIR_STATE_DIR;
    else process.env.PAIR_STATE_DIR = prevStateDir;
    rmSync(rootDir, { recursive: true, force: true });
  });

  // 1. OpenCode plugin
  const opencodePluginUrl = pathToFileURL(
    path.resolve(import.meta.dirname, "..", "listeners", "opencode-plugin.js"),
  ).href;
  const opencodeMod: unknown = await import(opencodePluginUrl);
  const PairWakeFn = z
    .object({ PairWake: z.function() })
    .parse(opencodeMod).PairWake;

  const prompted: Array<{ readonly id: string; readonly text: string }> = [];
  const pluginHooks = z
    .object({
      event: z.function(),
      dispose: z.function(),
    })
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
  const piExtUrl = pathToFileURL(
    path.resolve(import.meta.dirname, "..", "listeners", "pi-extension.js"),
  ).href;
  const piMod: unknown = await import(piExtUrl);
  const piInit = z.object({ default: z.function() }).parse(piMod).default;

  const piHandlers = new Map<string, (...args: unknown[]) => unknown>();
  const steered: string[] = [];
  piInit({
    on: (name: string, fn: (...args: unknown[]) => unknown) => {
      piHandlers.set(name, fn);
    },
    sendUserMessage: (text: string) => {
      steered.push(text);
    },
  });
  t.after(() => {
    piHandlers.get("session_shutdown")?.();
  });

  piHandlers.get("session_start")?.(
    {},
    {
      cwd: rootDir,
      sessionManager: { getSessionId: () => "pi-sess-99" },
    },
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
  const rootDir = mkdtempSync(path.join(os.tmpdir(), "pair-wake-reg-hook-"));
  const stateDir = path.join(rootDir, "state");
  t.after(() => rmSync(rootDir, { recursive: true, force: true }));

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
