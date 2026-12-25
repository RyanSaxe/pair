import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import type { TestContext } from "node:test";
import type { PairServerHandle } from "@ryansaxe/pair-server";
import { findAgent } from "@ryansaxe/pair-wake";
import { makeLiveLease, startHub } from "../../../tests/helpers/hub.ts";
import { createToolHandlers } from "../src/index.ts";

async function startAncestorHub(t: TestContext) {
  const env = await startHub(t, {
    prefix: "pair-mcp-ancestor-",
    env: { PAIR_WAKE: "off" },
    overlayBundle: "window.__pairAncestorTest = true;",
  });
  const xdgStateHome = path.join(env.rootDir, "xdg-state");
  const fallbackAgentsDir = path.join(xdgStateHome, "pair", "agents");
  return { ...env, xdgStateHome, fallbackAgentsDir };
}

function resolveTestParentPid(): number {
  return process.ppid > 1 ? process.ppid : process.pid;
}

async function writeAgentRecord(
  agentsDir: string,
  filename: string,
  record: Record<string, unknown>,
): Promise<string> {
  await fs.mkdir(agentsDir, { recursive: true });
  const filePath = path.join(agentsDir, filename);
  await fs.writeFile(filePath, `${JSON.stringify(record, null, 2)}\n`, {
    encoding: "utf8",
    mode: 0o600,
  });
  return filePath;
}

function writeV1AntigravityAgent(
  agentsDir: string,
  conversationId: string,
  pid: number,
): Promise<string> {
  return writeAgentRecord(agentsDir, `antigravity-${conversationId}.json`, {
    id: `antigravity:${conversationId}`,
    name: "pair-agy-parent",
    cli: "antigravity",
    directory: "/repo/pair",
    branch: "feat/v1",
    pid,
    identity: {
      cli: "antigravity",
      id: conversationId,
      conversationId,
      address: "127.0.0.1:46123",
      token: "csrf-parent-tok",
      agentapi: "/usr/local/bin/agy",
    },
    registeredAt: new Date().toISOString(),
  });
}

function getLease(
  hub: PairServerHandle,
  kind: "artifact" | "collection",
  id: string,
) {
  const target =
    kind === "artifact"
      ? hub.store.getArtifact(id)
      : hub.store.getCollection(id);
  assert.ok(target?.lease, `Expected lease on ${kind} "${id}"`);
  return target.lease;
}

function seedPriorTargets(
  hub: PairServerHandle,
  holderId: string,
  liveSiblingPid: number,
): void {
  hub.store.createArtifact({
    id: "stale-prior-art",
    title: "Stale Prior Artifact",
    kind: "html",
    content: "<p>From earlier crashed MCP process</p>",
    lease: makeLiveLease("antigravity", {
      holderId,
      pid: 9_999_999,
      ttlMs: -60_000,
    }),
  });
  hub.store.createArtifact({
    id: "live-sibling-art",
    title: "Live Sibling Artifact",
    kind: "html",
    content: "<p>Owned by live sibling MCP process</p>",
    lease: makeLiveLease("antigravity", {
      holderId,
      pid: liveSiblingPid,
      ttlMs: 15 * 60_000,
    }),
  });
}

void test("createToolHandlers with stripped env discovers parent CLI via fallback default dir, mirrors into hub stateDir preserving parent PID, and leases first artifact as antigravity:<id>", async (t) => {
  const envCtx = await startAncestorHub(t);
  const parentPid = resolveTestParentPid();
  const fallbackFile = await writeV1AntigravityAgent(
    envCtx.fallbackAgentsDir,
    "conv-parent-first",
    parentPid,
  );
  const originalFallbackText = await fs.readFile(fallbackFile, "utf8");

  const strippedEnv: NodeJS.ProcessEnv = {
    XDG_STATE_HOME: envCtx.xdgStateHome,
  };
  const handlers = createToolHandlers({
    hub: envCtx.hub,
    baseUrl: envCtx.url,
    env: strippedEnv,
    ancestorPids: [parentPid],
    openBrowserUrl: () => undefined,
  });
  t.after(() => handlers.releaseLeases());

  await handlers.create_artifact({
    id: "first-art",
    title: "First Artifact",
    kind: "html",
    content: "<p>Created after hook registered parent</p>",
  });

  const lease = getLease(envCtx.hub, "artifact", "first-art");
  assert.equal(lease.holderId, "antigravity:conv-parent-first");
  assert.equal(lease.cli, "antigravity");
  assert.equal(lease.pid, process.pid);

  const mirrored = await findAgent("antigravity:conv-parent-first", {
    stateDir: envCtx.stateDir,
    env: strippedEnv,
  });
  assert.ok(
    mirrored,
    "Expected parent CLI agent record mirrored into hub stateDir",
  );
  assert.equal(mirrored.pid, parentPid);
  assert.equal(mirrored.identity.cli, "antigravity");
  assert.equal(mirrored.identity.conversationId, "conv-parent-first");
  assert.equal(mirrored.identity.address, "127.0.0.1:46123");
  assert.equal(mirrored.identity.token, "csrf-parent-tok");
  assert.equal(mirrored.identity.agentapi, "/usr/local/bin/agy");
  assert.equal(await fs.readFile(fallbackFile, "utf8"), originalFallbackText);
});

void test("late PreInvocation hook registration upgrades earlier mcp-* targets with SSE broadcasts, mirrors agent, and reclaims dead-PID targets without hijacking live siblings", async (t) => {
  const envCtx = await startAncestorHub(t);
  const parentPid = resolveTestParentPid();
  const strippedEnv: NodeJS.ProcessEnv = {
    XDG_STATE_HOME: envCtx.xdgStateHome,
  };
  const expectedHolderId = "antigravity:conv-late-hook";

  seedPriorTargets(envCtx.hub, expectedHolderId, parentPid);

  const sseEvents: string[] = [];
  t.after(envCtx.hub.sse.subscribe((event) => sseEvents.push(event)));

  const handlers = createToolHandlers({
    hub: envCtx.hub,
    baseUrl: envCtx.url,
    env: strippedEnv,
    ancestorPids: [parentPid],
    openBrowserUrl: () => undefined,
  });

  await handlers.create_artifact({
    id: "early-art",
    title: "Early Artifact",
    kind: "html",
    content: "<p>v1</p>",
  });
  await handlers.create_collection({
    id: "early-col",
    title: "Early Collection",
    pages: [{ id: "p1", title: "Page 1", content: "<p>col v1</p>" }],
  });
  assert.match(getLease(envCtx.hub, "artifact", "early-art").holderId, /^mcp-/);
  assert.match(
    getLease(envCtx.hub, "collection", "early-col").holderId,
    /^mcp-/,
  );

  await writeV1AntigravityAgent(
    envCtx.fallbackAgentsDir,
    "conv-late-hook",
    parentPid,
  );
  sseEvents.length = 0;

  await handlers.read_feedback({ targetId: "early-art" });

  const upgradedArtLease = getLease(envCtx.hub, "artifact", "early-art");
  assert.equal(upgradedArtLease.holderId, expectedHolderId);
  assert.equal(upgradedArtLease.cli, "antigravity");
  assert.equal(
    getLease(envCtx.hub, "collection", "early-col").holderId,
    expectedHolderId,
  );
  assert.equal(
    getLease(envCtx.hub, "artifact", "early-col--p1").holderId,
    expectedHolderId,
  );
  assert.ok(sseEvents.includes("artifact:updated"));
  assert.ok(sseEvents.includes("collection:updated"));

  assert.equal(envCtx.hub.store.getTargetLiveness("stale-prior-art"), "live");
  assert.equal(
    getLease(envCtx.hub, "artifact", "stale-prior-art").pid,
    process.pid,
  );
  assert.equal(
    getLease(envCtx.hub, "artifact", "live-sibling-art").pid,
    parentPid,
  );

  const mirrored = await findAgent(expectedHolderId, {
    stateDir: envCtx.stateDir,
    env: strippedEnv,
  });
  assert.equal(mirrored?.pid, parentPid);

  const asked = await handlers.ask_user({
    question: "Confirm rollout?",
    openBrowser: false,
  });
  assert.equal(
    envCtx.hub.store.getThread(asked.targetId, asked.threadId)?.lease?.holderId,
    expectedHolderId,
  );

  handlers.releaseLeases();
  assert.equal(envCtx.hub.store.getTargetLiveness("early-art"), "offline");
  assert.equal(envCtx.hub.store.getTargetLiveness("live-sibling-art"), "live");
  assert.equal(
    getLease(envCtx.hub, "artifact", "live-sibling-art").pid,
    parentPid,
  );
});

void test("Copilot sessionId-only env enriches {port, sdk} from ancestor registry", async (t) => {
  const envCtx = await startAncestorHub(t);
  const parentPid = resolveTestParentPid();
  const copilotSessionId = "copilot-enrich-sess-1";
  await writeAgentRecord(
    envCtx.fallbackAgentsDir,
    `copilot-${copilotSessionId}.json`,
    {
      id: `copilot:${copilotSessionId}`,
      name: "stress-copilot",
      cli: "copilot",
      directory: process.cwd(),
      branch: null,
      pid: parentPid,
      identity: {
        cli: "copilot",
        id: copilotSessionId,
        sessionId: copilotSessionId,
        port: 54321,
        sdk: "/fake/copilot-sdk/index.js",
      },
      registeredAt: new Date().toISOString(),
    },
  );

  const copilotEnv: NodeJS.ProcessEnv = {
    XDG_STATE_HOME: envCtx.xdgStateHome,
    COPILOT_AGENT_SESSION_ID: copilotSessionId,
  };
  const handlers = createToolHandlers({
    hub: envCtx.hub,
    baseUrl: envCtx.url,
    openBrowserUrl: () => {},
    env: copilotEnv,
    ancestorPids: [parentPid],
  });
  t.after(() => handlers.releaseLeases());

  await handlers.create_artifact({
    id: "copilot-enriched-art",
    title: "Copilot Enriched",
    kind: "html",
    content: "<p>Hello Copilot</p>",
  });
  const mirrored = await findAgent(`copilot:${copilotSessionId}`, {
    stateDir: envCtx.stateDir,
    env: copilotEnv,
  });
  assert.equal(mirrored?.identity.port, 54321);
  assert.equal(mirrored?.identity.sdk, "/fake/copilot-sdk/index.js");
});

void test("shared Codex daemon re-resolves from stale mirrored non-cwd thread to exact cwd thread after late registration", async (t) => {
  const envCtx = await startAncestorHub(t);
  const parentPid = resolveTestParentPid();
  await writeAgentRecord(envCtx.fallbackAgentsDir, "codex-old-other-dir.json", {
    id: "codex:old-other-dir",
    name: "old-other",
    cli: "codex",
    directory: "/tmp/some-other-repo",
    branch: null,
    pid: parentPid,
    identity: {
      cli: "codex",
      id: "old-other-dir",
      threadId: "old-other-dir",
      socket: "/tmp/codex.sock",
    },
    registeredAt: new Date(Date.now() - 5_000).toISOString(),
  });

  const handlers = createToolHandlers({
    hub: envCtx.hub,
    baseUrl: envCtx.url,
    openBrowserUrl: () => {},
    env: { XDG_STATE_HOME: envCtx.xdgStateHome },
    ancestorPids: [parentPid],
  });
  t.after(() => handlers.releaseLeases());
  await new Promise((r) => setTimeout(r, 40));

  await writeAgentRecord(envCtx.fallbackAgentsDir, "codex-cwd-thread.json", {
    id: "codex:cwd-thread",
    name: "cwd-codex",
    cli: "codex",
    directory: process.cwd(),
    branch: null,
    pid: parentPid,
    identity: {
      cli: "codex",
      id: "cwd-thread",
      threadId: "cwd-thread",
      socket: "/tmp/codex.sock",
    },
    registeredAt: new Date().toISOString(),
  });

  await handlers.create_artifact({
    id: "codex-cwd-art",
    title: "Codex CWD",
    kind: "html",
    content: "<p>Hello Codex</p>",
  });
  assert.equal(
    getLease(envCtx.hub, "artifact", "codex-cwd-art").holderId,
    "codex:cwd-thread",
  );
});
