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
