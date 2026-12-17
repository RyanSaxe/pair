import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import {
  findAgent,
  findAgentByAncestorPids,
  getAncestorPids,
  listAgents,
  registerAgent,
} from "../src/index.ts";

function makeTempDir(t: test.TestContext, prefix: string): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), prefix));
  t.after(() => {
    rmSync(dir, { recursive: true, force: true });
  });
  return dir;
}

async function writeJson(filePath: string, value: unknown): Promise<void> {
  await fs.mkdir(path.dirname(filePath), { recursive: true });
  await fs.writeFile(filePath, `${JSON.stringify(value, null, 2)}\n`, "utf8");
}

void test("registry reads v0 target files (antigravity, claude, codex) alongside v1 identity files and ignores corrupt files", async (t) => {
  const stateDir = makeTempDir(t, "pair-wake-v0-parse-");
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

  await writeJson(path.join(agentsDir, "codex-thr-v0.json"), {
    id: "codex:thr-v0",
    name: "codex-v0",
    cli: "codex",
    directory: "/repo/pair",
    branch: "main",
    pid: 41004,
    target: {
      harness: "codex",
      thread: "thr-v0",
      socket: "/tmp/codex.sock",
    },
    registeredAt: "2026-12-16T01:02:00.000Z",
  });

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

  const listed = await listAgents({ stateDir, isPidAlive: () => true });
  assert.equal(listed.length, 4);

  const agy = await findAgent("antigravity:conv-v0", {
    stateDir,
    isPidAlive: () => true,
  });
  assert.ok(agy);
  assert.equal(agy.cli, "antigravity");
  assert.equal(agy.pid, 41002);
  assert.equal(agy.identity.conversationId, "conv-v0");
  assert.equal(agy.identity.address, "127.0.0.1:45555");
  assert.equal(agy.identity.token, "csrf-v0");
  assert.equal(agy.identity.agentapi, "/usr/local/bin/agy");

  const claude = await findAgent("claude-code:cc-v0", {
    stateDir,
    isPidAlive: () => true,
  });
  assert.ok(claude);
  assert.equal(claude.cli, "claude-code");
  assert.equal(claude.id, "claude-code:cc-v0");
  assert.equal(claude.identity.sessionId, "cc-v0");
  assert.equal(claude.identity.socket, "/tmp/claude-inbox.sock");
  assert.equal(claude.identity.token, "claude-tok");

  const codex = await findAgent("codex:thr-v0", {
    stateDir,
    isPidAlive: () => true,
  });
  assert.ok(codex);
  assert.equal(codex.cli, "codex");
  assert.equal(codex.identity.threadId, "thr-v0");
  assert.equal(codex.identity.socket, "/tmp/codex.sock");
});

void test("getAncestorPids walks parent PIDs cleanly and findAgentByAncestorPids matches nearest ancestor across primary and read-only fallback dirs", async (t) => {
  const root = makeTempDir(t, "pair-wake-ancestor-");
  const primaryStateDir = path.join(root, "custom-state");
  const xdgStateHome = path.join(root, "xdg-state");
  const fallbackAgentsDir = path.join(xdgStateHome, "pair", "agents");
  const env: NodeJS.ProcessEnv = {
    PAIR_STATE_DIR: primaryStateDir,
    XDG_STATE_HOME: xdgStateHome,
  };

  // Sanity check live getAncestorPids on current process
  const selfAncestors = getAncestorPids(process.pid);
  if (process.ppid > 1) {
    assert.equal(selfAncestors[0], process.ppid);
  }
  assert.ok(selfAncestors.length <= 8);
  assert.deepEqual(getAncestorPids(1), []);

  // Populate fallback default dir with:
  // - a dead-PID entry (must NEVER be deleted by read-only fallback scan!)
  // - a grandparent PID entry
  // - two parent PID entries (newer registeredAt must win)
  const deadFallbackFile = path.join(fallbackAgentsDir, "dead-entry.json");
  await writeJson(deadFallbackFile, {
    id: "codex:dead-1",
    name: "dead-codex",
    cli: "codex",
    directory: root,
    branch: null,
    pid: 50999,
    target: { harness: "codex", thread: "dead-1" },
    registeredAt: "2026-12-16T01:05:00.000Z",
  });
  await writeJson(path.join(fallbackAgentsDir, "grandparent.json"), {
    id: "codex:gp-1",
    name: "gp-codex",
    cli: "codex",
    directory: root,
    branch: null,
    pid: 50002,
    target: { harness: "codex", thread: "gp-1" },
    registeredAt: "2026-12-16T01:10:00.000Z",
  });
  await writeJson(path.join(fallbackAgentsDir, "parent-older.json"), {
    id: "antigravity:conv-older",
    name: "agy-older",
    cli: "antigravity",
    directory: root,
    branch: null,
    pid: 50001,
    target: {
      harness: "antigravity",
      conversation: "conv-older",
      address: "127.0.0.1:41001",
      token: "tok-old",
      agentapi: "/bin/agy",
    },
    registeredAt: "2026-12-16T01:00:00.000Z",
  });
  await writeJson(path.join(fallbackAgentsDir, "parent-newer.json"), {
    id: "antigravity:conv-newer",
    name: "agy-newer",
    cli: "antigravity",
    directory: root,
    branch: "feat/wake",
    pid: 50001,
    target: {
      harness: "antigravity",
      conversation: "conv-newer",
      address: "127.0.0.1:41002",
      token: "tok-new",
      agentapi: "/bin/agy",
    },
    registeredAt: "2026-12-16T01:02:00.000Z",
  });

  const livePids = new Set([50001, 50002, 50003]);
  const checkPid = (pid: number): boolean => livePids.has(pid);

  // With fallbackDefaultDir: false, empty primary dir returns null
  const noFallback = await findAgentByAncestorPids([50001, 50002], {
    stateDir: primaryStateDir,
    env,
    isPidAlive: checkPid,
    fallbackDefaultDir: false,
  });
  assert.equal(noFallback, null);

  // With default fallback enabled, picks nearest ancestor (50001 over 50002) and newest registeredAt
  const fromFallback = await findAgentByAncestorPids([50001, 50002], {
    stateDir: primaryStateDir,
    env,
    isPidAlive: checkPid,
  });
  assert.ok(fromFallback);
  assert.equal(fromFallback.id, "antigravity:conv-newer");
  assert.equal(fromFallback.pid, 50001);

  // Dead PID file in fallback default dir MUST still exist (read-only guarantee)
  const deadStat = await fs.stat(deadFallbackFile);
  assert.equal(deadStat.isFile(), true);

  // Once a matching agent exists in primary stateDir/agents, primary dir takes precedence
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
  assert.ok(fromPrimary);
  assert.equal(fromPrimary.id, "antigravity:conv-primary");
});

void test("findAgentByAncestorPids breaks shared-daemon PID ties by cwd match before registeredAt", async (t) => {
  const root = makeTempDir(t, "pair-wake-cwd-tie-");
  const stateDir = path.join(root, "state");
  const agentsDir = path.join(stateDir, "agents");
  const workDir = path.join(root, "project", "work");
  const nestedDir = path.join(workDir, "packages", "app");
  const memoriesDir = path.join(root, "codex-memories");
  const symlinkWorkDir = path.join(root, "work-link");

  await fs.mkdir(nestedDir, { recursive: true });
  await fs.mkdir(memoriesDir, { recursive: true });
  await fs.symlink(workDir, symlinkWorkDir);

  // Shared daemon PID 60001 hosts both an older session in workDir and a newer
  // background memories session in codex-memories.
  await writeJson(path.join(agentsDir, "codex-work.json"), {
    id: "codex:thr-work",
    name: "work-5d",
    cli: "codex",
    directory: workDir,
    branch: "main",
    pid: 60001,
    target: { harness: "codex", thread: "thr-work" },
    registeredAt: "2026-12-16T02:00:00.000Z",
  });
  await writeJson(path.join(agentsDir, "codex-memories.json"), {
    id: "codex:thr-memories",
    name: "memories-5d",
    cli: "codex",
    directory: memoriesDir,
    branch: null,
    pid: 60001,
    target: { harness: "codex", thread: "thr-memories" },
    registeredAt: "2026-12-16T02:05:00.000Z",
  });
  await writeJson(path.join(agentsDir, "codex-root.json"), {
    id: "codex:thr-root",
    name: "root-5d",
    cli: "codex",
    directory: root,
    branch: null,
    pid: 60001,
    target: { harness: "codex", thread: "thr-root" },
    registeredAt: "2026-12-16T02:04:00.000Z",
  });

  const livePids = new Set([60001, 60002]);
  const checkPid = (pid: number): boolean => livePids.has(pid);

  // Exact match via symlink (mirrors /tmp vs /private/tmp on macOS) beats newer unrelated session
  const exactViaSymlink = await findAgentByAncestorPids([60001], {
    stateDir,
    cwd: symlinkWorkDir,
    isPidAlive: checkPid,
    fallbackDefaultDir: false,
  });
  assert.ok(exactViaSymlink);
  assert.equal(exactViaSymlink.id, "codex:thr-work");

  // Nested cwd picks nearest containing directory (workDir distance 2 beats root distance 4 and unrelated memoriesDir)
  const fromNested = await findAgentByAncestorPids([60001], {
    stateDir,
    cwd: nestedDir,
    isPidAlive: checkPid,
    fallbackDefaultDir: false,
  });
  assert.ok(fromNested);
  assert.equal(fromNested.id, "codex:thr-work");

  // Closer ancestor PID still outranks a more distant ancestor even if the distant ancestor matches cwd
  await writeJson(path.join(agentsDir, "codex-closer-pid.json"), {
    id: "codex:thr-closer",
    name: "closer-pid",
    cli: "codex",
    directory: memoriesDir,
    branch: null,
    pid: 60002,
    target: { harness: "codex", thread: "thr-closer" },
    registeredAt: "2026-12-16T01:00:00.000Z",
  });
  const closerPidWins = await findAgentByAncestorPids([60002, 60001], {
    stateDir,
    cwd: workDir,
    isPidAlive: checkPid,
    fallbackDefaultDir: false,
  });
  assert.ok(closerPidWins);
  assert.equal(closerPidWins.id, "codex:thr-closer");
});
