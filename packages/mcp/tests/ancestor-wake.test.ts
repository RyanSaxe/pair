import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import type { TestContext } from "node:test";
import { createPairServer } from "@ryansaxe/pair-server";
import type { PairServerHandle } from "@ryansaxe/pair-server";
import { findAgent } from "@ryansaxe/pair-wake";
import { createToolHandlers } from "../src/index.ts";

interface TestEnv {
  readonly rootDir: string;
  readonly stateDir: string;
  readonly configDir: string;
  readonly xdgStateHome: string;
  readonly hub: PairServerHandle;
  readonly url: string;
}

async function startTestHub(t: TestContext): Promise<TestEnv> {
  const rootDir = mkdtempSync(path.join(os.tmpdir(), "pair-mcp-ancestor-"));
  const stateDir = path.join(rootDir, "custom-state");
  const configDir = path.join(rootDir, "config");
  const xdgStateHome = path.join(rootDir, "xdg-state");
  const hub = createPairServer({
    port: 0,
    host: "127.0.0.1",
    stateDir,
    configDir,
    heartbeatMs: 0,
    env: { PAIR_WAKE: "off" },
    loadSettingsPlugins: false,
    overlayBundle: "window.__pairAncestorTest = true;",
  });
  const bound = await hub.listen();
  t.after(async () => {
    await hub.close();
    rmSync(rootDir, { recursive: true, force: true });
  });
  return { rootDir, stateDir, configDir, xdgStateHome, hub, url: bound.url };
}

function resolveTestParentPid(): number {
  return process.ppid > 1 ? process.ppid : process.pid;
}

async function writeV0AntigravityAgent(options: {
  readonly agentsDir: string;
  readonly conversationId: string;
  readonly pid: number;
  readonly name?: string;
}): Promise<string> {
  await fs.mkdir(options.agentsDir, { recursive: true });
  const filePath = path.join(
    options.agentsDir,
    `antigravity-${options.conversationId}.json`,
  );
  await fs.writeFile(
    filePath,
    `${JSON.stringify(
      {
        id: `antigravity:${options.conversationId}`,
        name: options.name ?? "pair-agy-parent",
        cli: "antigravity",
        directory: "/repo/pair",
        branch: "feat/v1",
        pid: options.pid,
        processStart: "Mon Dec 15 20:00:00 2026",
        target: {
          harness: "antigravity",
          conversation: options.conversationId,
          address: "127.0.0.1:46123",
          token: "csrf-parent-tok",
          agentapi: "/usr/local/bin/agy",
        },
        registeredAt: new Date().toISOString(),
      },
      null,
      2,
    )}\n`,
    "utf8",
  );
  return filePath;
}

function getArtifactLease(hub: PairServerHandle, id: string) {
  const artifact = hub.store.getArtifact(id);
  assert.ok(artifact?.lease, `Expected lease on artifact "${id}"`);
  return artifact.lease;
}

function getCollectionLease(hub: PairServerHandle, id: string) {
  const collection = hub.store.getCollection(id);
  assert.ok(collection?.lease, `Expected lease on collection "${id}"`);
  return collection.lease;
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
    lease: {
      holderId,
      cli: "antigravity",
      pid: 9999999,
      startedAt: new Date(Date.now() - 120_000).toISOString(),
      expiresAt: new Date(Date.now() - 60_000).toISOString(),
    },
  });
  hub.store.createArtifact({
    id: "live-sibling-art",
    title: "Live Sibling Artifact",
    kind: "html",
    content: "<p>Owned by live sibling MCP process</p>",
    lease: {
      holderId,
      cli: "antigravity",
      pid: liveSiblingPid,
      startedAt: new Date().toISOString(),
      expiresAt: new Date(Date.now() + 15 * 60_000).toISOString(),
    },
  });
}

void test("createToolHandlers with stripped env discovers parent CLI via fallback default dir, mirrors into hub stateDir preserving parent PID, and leases first artifact as antigravity:<id>", async (t) => {
  const envCtx = await startTestHub(t);
  const parentPid = resolveTestParentPid();
  const fallbackAgentsDir = path.join(envCtx.xdgStateHome, "pair", "agents");
  const fallbackFile = await writeV0AntigravityAgent({
    agentsDir: fallbackAgentsDir,
    conversationId: "conv-parent-first",
    pid: parentPid,
  });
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

  const lease = getArtifactLease(envCtx.hub, "first-art");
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
  const envCtx = await startTestHub(t);
  const parentPid = resolveTestParentPid();
  const fallbackAgentsDir = path.join(envCtx.xdgStateHome, "pair", "agents");
  const strippedEnv: NodeJS.ProcessEnv = {
    XDG_STATE_HOME: envCtx.xdgStateHome,
  };
  const expectedHolderId = "antigravity:conv-late-hook";

  seedPriorTargets(envCtx.hub, expectedHolderId, parentPid);

  const sseEvents: Array<{ readonly event: string; readonly data: unknown }> =
    [];
  const unsub = envCtx.hub.sse.subscribe((event, data) => {
    sseEvents.push({ event, data });
  });
  t.after(unsub);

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
  assert.match(getArtifactLease(envCtx.hub, "early-art").holderId, /^mcp-/);
  assert.match(getCollectionLease(envCtx.hub, "early-col").holderId, /^mcp-/);

  await writeV0AntigravityAgent({
    agentsDir: fallbackAgentsDir,
    conversationId: "conv-late-hook",
    pid: parentPid,
  });
  sseEvents.length = 0;

  await handlers.read_feedback({ targetId: "early-art" });

  const upgradedArtLease = getArtifactLease(envCtx.hub, "early-art");
  assert.equal(upgradedArtLease.holderId, expectedHolderId);
  assert.equal(upgradedArtLease.cli, "antigravity");
  assert.equal(
    getCollectionLease(envCtx.hub, "early-col").holderId,
    expectedHolderId,
  );
  assert.equal(
    getArtifactLease(envCtx.hub, "early-col--p1").holderId,
    expectedHolderId,
  );

  assert.equal(
    sseEvents.some((evt) => evt.event === "artifact:updated"),
    true,
  );
  assert.equal(
    sseEvents.some((evt) => evt.event === "collection:updated"),
    true,
  );

  assert.equal(envCtx.hub.store.getTargetLiveness("stale-prior-art"), "live");
  assert.equal(
    getArtifactLease(envCtx.hub, "stale-prior-art").pid,
    process.pid,
  );
  assert.equal(getArtifactLease(envCtx.hub, "live-sibling-art").pid, parentPid);

  const mirrored = await findAgent(expectedHolderId, {
    stateDir: envCtx.stateDir,
    env: strippedEnv,
  });
  assert.ok(mirrored);
  assert.equal(mirrored.pid, parentPid);

  const asked = await handlers.ask_user({
    question: "Confirm rollout?",
    openBrowser: false,
  });
  const thread = envCtx.hub.store.getThread(asked.targetId, asked.threadId);
  assert.equal(thread?.lease?.holderId, expectedHolderId);

  handlers.releaseLeases();
  assert.equal(envCtx.hub.store.getTargetLiveness("early-art"), "offline");
  assert.equal(envCtx.hub.store.getTargetLiveness("live-sibling-art"), "live");
  assert.equal(getArtifactLease(envCtx.hub, "live-sibling-art").pid, parentPid);
});
