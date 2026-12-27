import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import fs from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import { promisify } from "node:util";
import { loadMcpSettings } from "@ryansaxe/pair-server";
import { z } from "zod";
import { createTempDir } from "../../../tests/helpers/hub.ts";
import { runPairCli } from "../src/cli.ts";

const execFileAsync = promisify(execFile);

void test("pair setup configures wake hooks, settings.json plugin, MCP server, and bundled /pair skill idempotently", async (t) => {
  const rootDir = createTempDir(t, "pair-setup-e2e-");
  const homeDir = path.join(rootDir, "home");
  const configDir = path.join(rootDir, "config");
  await fs.mkdir(path.join(homeDir, ".claude"), { recursive: true });
  await fs.mkdir(path.join(homeDir, ".codex"), { recursive: true });

  const out: string[] = [];
  const err: string[] = [];
  const io = {
    homeDir,
    configDir,
    env: { HOME: homeDir, PATH: "" },
    pluginSpecifier: "@ryansaxe/pair",
    stdout: (line: string) => out.push(line),
    stderr: (line: string) => err.push(line),
  };

  assert.equal(await runPairCli(["setup", "--check"], io), 1);
  assert.equal(await runPairCli(["setup"], io), 0);
  assert.equal(err.length, 0);

  const settings = loadMcpSettings({ configDir, env: io.env });
  assert.equal(settings.plugins.includes("@ryansaxe/pair"), true);

  // Without pair-mcp on PATH, pair setup points MCP clients at `pair mcp`
  const claudeCfg = z
    .object({
      mcpServers: z.object({
        pair: z.object({
          command: z.string(),
          args: z.array(z.string()),
        }),
      }),
    })
    .parse(
      JSON.parse(await fs.readFile(path.join(homeDir, ".claude.json"), "utf8")),
    );
  assert.deepEqual(claudeCfg.mcpServers.pair, {
    command: "pair",
    args: ["mcp"],
  });

  const codexToml = await fs.readFile(
    path.join(homeDir, ".codex", "config.toml"),
    "utf8",
  );
  assert.match(
    codexToml,
    /\[mcp_servers\.pair\]\ncommand = "pair"\nargs = \["mcp"\]/,
  );

  const claudeSkill = await fs.readFile(
    path.join(homeDir, ".claude", "skills", "pair", "SKILL.md"),
    "utf8",
  );
  assert.match(claudeSkill, /disable-model-invocation:\s*true/);
  const codexSkill = await fs.readFile(
    path.join(homeDir, ".codex", "skills", "pair", "SKILL.md"),
    "utf8",
  );
  assert.equal(codexSkill, claudeSkill);

  // Re-running --check now succeeds with exit 0
  assert.equal(await runPairCli(["setup", "--check"], io), 0);
});

void test("pair mcp delegates MCP CLI subcommands including --help and hub --check with daemonArgs", async (t) => {
  const rootDir = createTempDir(t, "pair-mcp-subcmd-");
  const out: string[] = [];
  const err: string[] = [];

  const helpCode = await runPairCli(["mcp", "--help"], {
    stdout: (line) => out.push(line),
    stderr: (line) => err.push(line),
  });
  assert.equal(helpCode, 0);
  assert.match(out.join("\n"), /Usage: pair-mcp/);

  const checkCode = await runPairCli(["mcp", "hub", "--check"], {
    stateDir: path.join(rootDir, "state"),
    configDir: path.join(rootDir, "config"),
    env: {
      ...process.env,
      PAIR_STATE_DIR: path.join(rootDir, "state"),
      PAIR_CONFIG_DIR: path.join(rootDir, "config"),
      PAIR_HUB_PORT: "0",
      PAIR_HUB_HOST: "127.0.0.1",
      PAIR_WAKE: "off",
    },
    stdout: (line) => out.push(line),
    stderr: (line) => err.push(line),
  });
  assert.equal(checkCode, 0, err.join("\n"));
});

void test("pair mcp hub --check exits cleanly as a child process when settings.json loads @ryansaxe/pair and setup skips readonly symlinked settings.json", async (t) => {
  const rootDir = createTempDir(t, "pair-mcp-child-");
  const stateDir = path.join(rootDir, "state");
  const configDir = path.join(rootDir, "config");
  const pluginEntry = path.resolve(
    import.meta.dirname,
    "..",
    "src",
    "index.ts",
  );
  const cliEntry = path.resolve(import.meta.dirname, "..", "src", "cli.ts");
  await fs.mkdir(configDir, { recursive: true });
  await fs.writeFile(
    path.join(configDir, "settings.json"),
    `${JSON.stringify({ plugins: [pluginEntry] }, null, 2)}\n`,
    "utf8",
  );

  // Regression: top-level await in cli.ts caused Node exit 13 when hub loaded @ryansaxe/pair
  const { stderr } = await execFileAsync(
    process.execPath,
    ["--no-warnings", cliEntry, "mcp", "hub", "--check"],
    {
      env: {
        ...process.env,
        PAIR_STATE_DIR: stateDir,
        PAIR_CONFIG_DIR: configDir,
        PAIR_HUB_PORT: "0",
        PAIR_HUB_HOST: "127.0.0.1",
        PAIR_WAKE: "off",
      },
      timeout: 20_000,
    },
  );
  assert.equal(stderr, "");

  // Regression: pair setup skips a read-only symlinked settings.json instead of crashing or clobbering
  const symRoot = createTempDir(t, "pair-setup-ro-settings-");
  const symHome = path.join(symRoot, "home");
  const symCfg = path.join(symRoot, "xdg", "pair-mcp");
  const targetFile = path.join(symRoot, "nix-settings.json");
  await fs.mkdir(symCfg, { recursive: true });
  await fs.writeFile(targetFile, '{"plugins":[]}\n', { mode: 0o444 });
  await fs.symlink(targetFile, path.join(symCfg, "settings.json"));
  const lines: string[] = [];
  const errs: string[] = [];
  const code = await runPairCli(["setup"], {
    homeDir: symHome,
    env: {
      HOME: symHome,
      XDG_CONFIG_HOME: path.join(symRoot, "xdg"),
      PATH: "",
    },
    pluginSpecifier: "@ryansaxe/pair",
    stdout: (line) => lines.push(line),
    stderr: (line) => errs.push(line),
  });
  assert.equal(code, 0, errs.join("\n"));
  assert.ok(
    lines.some(
      (line) =>
        line.includes(path.join(symCfg, "settings.json")) &&
        line.includes("skipped"),
    ),
    lines.join("\n"),
  );
  assert.equal(await fs.readFile(targetFile, "utf8"), '{"plugins":[]}\n');
});
