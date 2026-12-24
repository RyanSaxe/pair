import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import { createTempDir } from "../../../tests/helpers/hub.ts";
import {
  findAgent,
  findAgentByAncestorPids,
  getAncestorPids,
  listAgents,
  registerAgent,
} from "../src/index.ts";

async function writeJson(filePath: string, value: unknown): Promise<void> {
  await fs.mkdir(path.dirname(filePath), { recursive: true });
  await fs.writeFile(filePath, `${JSON.stringify(value, null, 2)}\n`, "utf8");
}

function v0CodexRecord(
  id: string,
  opts: {
    readonly name: string;
    readonly directory: string;
    readonly pid: number;
    readonly registeredAt: string;
    readonly branch?: string | null;
    readonly socket?: string;
  },
) {
  return {
    id: `codex:${id}`,
    name: opts.name,
    cli: "codex",
    directory: opts.directory,
    branch: opts.branch ?? null,
    pid: opts.pid,
    target: {
      harness: "codex",
      thread: id,
      ...(opts.socket ? { socket: opts.socket } : {}),
    },
    registeredAt: opts.registeredAt,
  };
}

void test("registry reads v0 target files (antigravity, claude, codex) alongside v1 identity files and ignores corrupt files", async (t) => {
  const stateDir = createTempDir(t, "pair-wake-v0-parse-");
  const agentsDir = path.join(stateDir, "agents");

  await registerAgent({
    stateDir,
    name: "v1-pi",
    directory: stateDir,
    pid: 41001,
    isPidAlive: () => true,
    identity: { cli: "pi", id: "pi-v1-sess", socket: "/tmp/pi-v1.sock" },
  });
  await writeJson(path.join(agentsDir, "antigravity-conv-v0.json"), {
    id: "antigravity:conv-v0",
    name: "agy-v0",
    cli: "antigravity",
    directory: "/repo/pair",
    branch: "feat/v1",
    pid: 41002,
    processStart: "Mon Dec 15 20:00:00 2026",
    target: {
      harness: "antigravity",
      conversation: "conv-v0",
      address: "127.0.0.1:45555",
      token: "csrf-v0",
      agentapi: "/usr/local/bin/agy",
    },
    registeredAt: "2026-12-16T01:00:00.000Z",
  });
  await writeJson(path.join(agentsDir, "claude-sess-v0.json"), {
    id: "claude:cc-v0",
    name: "claude-v0",
    cli: "claude",
    directory: "/repo/pair",
    branch: null,
    pid: 41003,
    target: {
      harness: "claude",
      session: "cc-v0",
      socket: "/tmp/claude-inbox.sock",
      token: "claude-tok",
    },
    registeredAt: "2026-12-16T01:01:00.000Z",
  });
  await writeJson(
    path.join(agentsDir, "codex-thr-v0.json"),
    v0CodexRecord("thr-v0", {
      name: "codex-v0",
      directory: "/repo/pair",
      branch: "main",
      pid: 41004,
      socket: "/tmp/codex.sock",
      registeredAt: "2026-12-16T01:02:00.000Z",
    }),
  );

  // Corrupt / invalid files must be ignored cleanly without throwing
  await fs.writeFile(
    path.join(agentsDir, "broken-json.json"),
    "{ not valid json",
    "utf8",
  );
  await writeJson(path.join(agentsDir, "unknown-harness.json"), {
    id: "mystery:1",
    name: "bad-cli",
    directory: "/repo/pair",
    pid: 41005,
    target: { harness: "mystery", session: "1" },
    registeredAt: "2026-12-16T01:03:00.000Z",
  });
  await writeJson(path.join(agentsDir, "missing-antigravity-conv.json"), {
    id: "antigravity:empty",
    name: "bad-agy",
    cli: "antigravity",
    directory: "/repo/pair",
    pid: 41006,
    target: { harness: "antigravity", address: "127.0.0.1:1" },
    registeredAt: "2026-12-16T01:04:00.000Z",
  });

  const opts = { stateDir, isPidAlive: () => true };
  assert.equal((await listAgents(opts)).length, 4);

  const agy = await findAgent("antigravity:conv-v0", opts);
  assert.ok(agy);
  assert.equal(agy.cli, "antigravity");
  assert.equal(agy.pid, 41002);
  assert.equal(agy.identity.conversationId, "conv-v0");
  assert.equal(agy.identity.address, "127.0.0.1:45555");
  assert.equal(agy.identity.token, "csrf-v0");
  assert.equal(agy.identity.agentapi, "/usr/local/bin/agy");

  const claude = await findAgent("claude-code:cc-v0", opts);
  assert.ok(claude);
  assert.equal(claude.cli, "claude-code");
  assert.equal(claude.id, "claude-code:cc-v0");
  assert.equal(claude.identity.sessionId, "cc-v0");
  assert.equal(claude.identity.socket, "/tmp/claude-inbox.sock");
  assert.equal(claude.identity.token, "claude-tok");

  const codex = await findAgent("codex:thr-v0", opts);
  assert.ok(codex);
  assert.equal(codex.cli, "codex");
  assert.equal(codex.identity.threadId, "thr-v0");
  assert.equal(codex.identity.socket, "/tmp/codex.sock");
});

void test("getAncestorPids walks parent PIDs cleanly and findAgentByAncestorPids matches nearest ancestor across primary and read-only fallback dirs", async (t) => {
  const root = createTempDir(t, "pair-wake-ancestor-");
  const primaryStateDir = path.join(root, "custom-state");
  const xdgStateHome = path.join(root, "xdg-state");
  const fallbackAgentsDir = path.join(xdgStateHome, "pair", "agents");
  const env: NodeJS.ProcessEnv = {
    PAIR_STATE_DIR: primaryStateDir,
    XDG_STATE_HOME: xdgStateHome,
  };

  const selfAncestors = getAncestorPids(process.pid);
  if (process.ppid > 1) assert.equal(selfAncestors[0], process.ppid);
  assert.ok(selfAncestors.length <= 8);
  assert.deepEqual(getAncestorPids(1), []);

  const deadFallbackFile = path.join(fallbackAgentsDir, "dead-entry.json");
  await writeJson(
    deadFallbackFile,
    v0CodexRecord("dead-1", {
      name: "dead-codex",
      directory: root,
      pid: 50999,
      registeredAt: "2026-12-16T01:05:00.000Z",
    }),
  );
  await writeJson(
    path.join(fallbackAgentsDir, "grandparent.json"),
    v0CodexRecord("gp-1", {
      name: "gp-codex",
      directory: root,
      pid: 50002,
      registeredAt: "2026-12-16T01:10:00.000Z",
    }),
  );
  for (const [file, conv, port, tok, at] of [
    [
      "parent-older.json",
      "conv-older",
      41001,
      "tok-old",
      "2026-12-16T01:00:00.000Z",
    ],
    [
      "parent-newer.json",
      "conv-newer",
      41002,
      "tok-new",
      "2026-12-16T01:02:00.000Z",
    ],
  ] as const) {
    await writeJson(path.join(fallbackAgentsDir, file), {
      id: `antigravity:${conv}`,
      name: `agy-${conv}`,
      cli: "antigravity",
      directory: root,
      branch: null,
      pid: 50001,
      target: {
        harness: "antigravity",
        conversation: conv,
        address: `127.0.0.1:${port}`,
        token: tok,
        agentapi: "/bin/agy",
      },
      registeredAt: at,
    });
  }

  const livePids = new Set([50001, 50002, 50003]);
  const checkPid = (pid: number): boolean => livePids.has(pid);

  assert.equal(
    await findAgentByAncestorPids([50001, 50002], {
      stateDir: primaryStateDir,
      env,
      isPidAlive: checkPid,
      fallbackDefaultDir: false,
    }),
    null,
  );

  const fromFallback = await findAgentByAncestorPids([50001, 50002], {
    stateDir: primaryStateDir,
    env,
    isPidAlive: checkPid,
  });
  assert.equal(fromFallback?.id, "antigravity:conv-newer");
  assert.equal(fromFallback?.pid, 50001);
  // Dead PID file in fallback default dir MUST still exist (read-only guarantee)
  assert.equal((await fs.stat(deadFallbackFile)).isFile(), true);

  await registerAgent({
    stateDir: primaryStateDir,
    name: "primary-agy",
    directory: root,
    pid: 50001,
    isPidAlive: checkPid,
    identity: {
      cli: "antigravity",
      id: "conv-primary",
      conversationId: "conv-primary",
      address: "127.0.0.1:49999",
      token: "tok-primary",
      agentapi: "/bin/agy",
    },
  });
  const fromPrimary = await findAgentByAncestorPids([50001, 50002], {
    stateDir: primaryStateDir,
    env,
    isPidAlive: checkPid,
  });
  assert.equal(fromPrimary?.id, "antigravity:conv-primary");
});

void test("findAgentByAncestorPids breaks shared-daemon PID ties by cwd match before registeredAt", async (t) => {
  const root = createTempDir(t, "pair-wake-cwd-tie-");
  const stateDir = path.join(root, "state");
  const agentsDir = path.join(stateDir, "agents");
  const workDir = path.join(root, "project", "work");
  const nestedDir = path.join(workDir, "packages", "app");
  const memoriesDir = path.join(root, "codex-memories");
  const symlinkWorkDir = path.join(root, "work-link");

  await fs.mkdir(nestedDir, { recursive: true });
  await fs.mkdir(memoriesDir, { recursive: true });
  await fs.symlink(workDir, symlinkWorkDir);

  await writeJson(
    path.join(agentsDir, "codex-work.json"),
    v0CodexRecord("thr-work", {
      name: "work-5d",
      directory: workDir,
      branch: "main",
      pid: 60001,
      registeredAt: "2026-12-16T02:00:00.000Z",
    }),
  );
  await writeJson(
    path.join(agentsDir, "codex-memories.json"),
    v0CodexRecord("thr-memories", {
      name: "memories-5d",
      directory: memoriesDir,
      pid: 60001,
      registeredAt: "2026-12-16T02:05:00.000Z",
    }),
  );
  await writeJson(
    path.join(agentsDir, "codex-root.json"),
    v0CodexRecord("thr-root", {
      name: "root-5d",
      directory: root,
      pid: 60001,
      registeredAt: "2026-12-16T02:04:00.000Z",
    }),
  );

  const livePids = new Set([60001, 60002]);
  const baseOpts = {
    stateDir,
    isPidAlive: (pid: number) => livePids.has(pid),
    fallbackDefaultDir: false,
  };

  assert.equal(
    (
      await findAgentByAncestorPids([60001], {
        ...baseOpts,
        cwd: symlinkWorkDir,
      })
    )?.id,
    "codex:thr-work",
  );
  assert.equal(
    (await findAgentByAncestorPids([60001], { ...baseOpts, cwd: nestedDir }))
      ?.id,
    "codex:thr-work",
  );

  await writeJson(
    path.join(agentsDir, "codex-closer-pid.json"),
    v0CodexRecord("thr-closer", {
      name: "closer-pid",
      directory: memoriesDir,
      pid: 60002,
      registeredAt: "2026-12-16T01:00:00.000Z",
    }),
  );
  assert.equal(
    (
      await findAgentByAncestorPids([60002, 60001], {
        ...baseOpts,
        cwd: workDir,
      })
    )?.id,
    "codex:thr-closer",
  );
});
