import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { z } from "zod";
import { runPairCli } from "../src/index.ts";

function createMemoryCliIo(options: {
  readonly env: NodeJS.ProcessEnv;
  readonly cwd?: string;
}): {
  readonly stdout: string[];
  readonly stderr: string[];
  readonly io: {
    stdout: (line: string) => void;
    stderr: (line: string) => void;
    env: NodeJS.ProcessEnv;
    cwd?: string;
    isPidAlive: () => boolean;
  };
} {
  const stdout: string[] = [];
  const stderr: string[] = [];
  return {
    stdout,
    stderr,
    io: {
      stdout: (line) => stdout.push(line),
      stderr: (line) => stderr.push(line),
      env: options.env,
      cwd: options.cwd,
      isPidAlive: () => true,
    },
  };
}

void test("OS-only pair CLI: register PID/branch/--hook, agents, message, and unknown flags", async (t) => {
  const tempRoot = mkdtempSync(path.join(os.tmpdir(), "pair-cli-qa-"));
  t.after(() => rmSync(tempRoot, { recursive: true, force: true }));

  const repoDir = path.join(tempRoot, "repo");
  const cleanGitEnv: NodeJS.ProcessEnv = {};
  for (const [k, v] of Object.entries(process.env)) {
    if (!k.startsWith("GIT_")) cleanGitEnv[k] = v;
  }
  execFileSync("git", ["init", "-b", "feat/qa-branch", repoDir], {
    env: cleanGitEnv,
    stdio: "ignore",
  });
  const topLevel = execFileSync(
    "git",
    ["-C", repoDir, "rev-parse", "--show-toplevel"],
    { env: cleanGitEnv, encoding: "utf8" },
  ).trim();
  assert.equal(path.basename(topLevel), "repo");

  const baseEnv: NodeJS.ProcessEnv = {
    ...cleanGitEnv,
    XDG_STATE_HOME: path.join(tempRoot, "xdg-state"),
    XDG_CONFIG_HOME: path.join(tempRoot, "xdg-config"),
    PAIR_AGENT_PID: "39123",
    PAIR_WAKE: "off",
  };

  const regRun = createMemoryCliIo({ env: baseEnv, cwd: repoDir });
  assert.equal(
    await runPairCli(["register", "--name", "qa-agent"], regRun.io),
    0,
  );

  const regExplicit = createMemoryCliIo({ env: baseEnv, cwd: repoDir });
  assert.equal(
    await runPairCli(
      [
        "register",
        "--name",
        "qa-explicit",
        "--id",
        "custom-id",
        "--pid",
        "42424",
      ],
      regExplicit.io,
    ),
    0,
  );

  const agentsRun = createMemoryCliIo({ env: baseEnv, cwd: repoDir });
  assert.equal(await runPairCli(["agents", "--json"], agentsRun.io), 0);
  const agents = z
    .array(
      z.object({
        name: z.string(),
        pid: z.number(),
        branch: z.string().nullable(),
      }),
    )
    .parse(JSON.parse(agentsRun.stdout.join("\n")));
  const qaAgent = agents.find((a) => a.name === "qa-agent");
  assert.equal(qaAgent?.pid, 39123);
  assert.notEqual(qaAgent?.pid, process.pid);
  assert.equal(qaAgent?.branch, "feat/qa-branch");
  const explicitAgent = agents.find((a) => a.name === "qa-explicit");
  assert.equal(explicitAgent?.pid, 42424);

  const hookRun = createMemoryCliIo({ env: baseEnv, cwd: repoDir });
  assert.equal(
    await runPairCli(["register", "--hook", "--name", "qa-hook"], {
      ...hookRun.io,
      stdinText: JSON.stringify({ session_id: "hook-sess-1", cwd: repoDir }),
    }),
    0,
  );
  assert.equal(hookRun.stdout.length, 0);
  const hookAgents = createMemoryCliIo({ env: baseEnv, cwd: repoDir });
  assert.equal(await runPairCli(["agents", "--json"], hookAgents.io), 0);
  assert.ok(hookAgents.stdout.join("\n").includes("hook-sess-1"));

  const failingHook = createMemoryCliIo({ env: baseEnv, cwd: repoDir });
  assert.equal(
    await runPairCli(["register", "--hook", "--pid", "not-a-pid"], {
      ...failingHook.io,
      stdinText: "{bad json",
    }),
    0,
  );

  const msgRun = createMemoryCliIo({ env: baseEnv, cwd: repoDir });
  assert.equal(
    await runPairCli(
      ["message", "--to", "qa-agent", "--text", "Status check"],
      msgRun.io,
    ),
    0,
  );
  assert.match(msgRun.stdout.join("\n"), /sent \(logged\) to qa-agent/);

  const bogusRun = createMemoryCliIo({ env: baseEnv });
  assert.equal(
    await runPairCli(
      ["register", "--name", "Bad", "--bogus-flag"],
      bogusRun.io,
    ),
    1,
  );
  assert.equal(
    bogusRun.stderr.join("\n"),
    'Unknown flag "--bogus-flag" for "pair register". Run "pair register --help".',
  );
});

void test("B07 + B08 + B14 + B16 + U09: PAIR_STATE_DIR isolation, identity leak & token redaction, --version, flag parsing, spawn --help", async (t) => {
  const tempRoot = mkdtempSync(path.join(os.tmpdir(), "pair-cli-vr1-"));
  t.after(() => rmSync(tempRoot, { recursive: true, force: true }));

  // B14: --version
  const verRun = createMemoryCliIo({ env: {} });
  assert.equal(await runPairCli(["--version"], verRun.io), 0);
  assert.match(verRun.stdout.join("\n"), /^\d+\.\d+\.\d+/);

  // U09: pair spawn --help lists supported CLIs
  const spawnHelp = createMemoryCliIo({ env: {} });
  assert.equal(await runPairCli(["spawn", "--help"], spawnHelp.io), 0);
  assert.match(
    spawnHelp.stdout.join("\n"),
    /claude.*codex.*copilot.*pi.*opencode.*agy/i,
  );

  // B07: PAIR_STATE_DIR isolates state from XDG_STATE_HOME
  const stateA = path.join(tempRoot, "state-a");
  const stateB = path.join(tempRoot, "state-b");
  const callerEnv: NodeJS.ProcessEnv = {
    PAIR_STATE_DIR: stateA,
    XDG_STATE_HOME: path.join(tempRoot, "unused-xdg"),
    PAIR_WAKE: "off",
    CLAUDE_CODE_SESSION_ID: "caller-claude-ses",
    PAIR_CLAUDE_SOCKET: "/tmp/caller-secret.sock",
    PAIR_CLAUDE_TOKEN: "super-secret-token-123",
  };

  // Register caller itself (token stored on disk, redacted on agents --json)
  const selfReg = createMemoryCliIo({ env: callerEnv, cwd: tempRoot });
  assert.equal(
    await runPairCli(
      ["register", "--name", "caller-self", "--pid", "50001"],
      selfReg.io,
    ),
    0,
  );

  // B08: Registering another agent by --id / --cli does NOT inherit caller's socket/token/sessionId
  const otherReg = createMemoryCliIo({ env: callerEnv, cwd: tempRoot });
  assert.equal(
    await runPairCli(
      [
        "register",
        "--name",
        "other-agent",
        "--cli",
        "claude-code",
        "--id",
        "other-ses",
        "--pid",
        "50002",
      ],
      otherReg.io,
    ),
    0,
  );

  // B16: --json=true works and redacts identity.token
  const jsonRun = createMemoryCliIo({ env: callerEnv, cwd: tempRoot });
  assert.equal(await runPairCli(["agents", "--json=true"], jsonRun.io), 0);
  const rawJson = jsonRun.stdout.join("\n");
  assert.equal(rawJson.includes("super-secret-token-123"), false);
  const parsedAgents = z
    .array(
      z.object({
        name: z.string(),
        identity: z.record(z.unknown()),
      }),
    )
    .parse(JSON.parse(rawJson));
  const otherEntry = parsedAgents.find((a) => a.name === "other-agent");
  assert.ok(otherEntry);
  assert.equal(otherEntry.identity.socket, undefined);
  assert.equal(otherEntry.identity.sessionId, undefined);
  assert.equal(otherEntry.identity.token, undefined);

  // B07: separate PAIR_STATE_DIR sees zero agents
  const otherStateRun = createMemoryCliIo({
    env: { PAIR_STATE_DIR: stateB, PAIR_WAKE: "off" },
    cwd: tempRoot,
  });
  assert.equal(await runPairCli(["agents"], otherStateRun.io), 0);
  assert.match(otherStateRun.stdout.join("\n"), /No registered agents/);

  // B16: missing flag value throws error; leading dashes in --text value work
  const missingVal = createMemoryCliIo({ env: callerEnv, cwd: tempRoot });
  assert.equal(await runPairCli(["register", "--name"], missingVal.io), 1);
  assert.match(missingVal.stderr.join("\n"), /requires a value/i);

  const dashMsg = createMemoryCliIo({ env: callerEnv, cwd: tempRoot });
  assert.equal(
    await runPairCli(
      ["message", "--to", "caller-self", "--text", "--dashes first"],
      dashMsg.io,
    ),
    0,
  );
  assert.match(dashMsg.stdout.join("\n"), /sent \(logged\) to caller-self/);
});
