import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import type { TestContext } from "node:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { createPairServer } from "@ryansaxe/pair-server";
import type { PairServerHandle } from "@ryansaxe/pair-server";
import { createPairMcpServer, createToolHandlers } from "../src/index.ts";

interface TestHubEnv {
  readonly rootDir: string;
  readonly hub: PairServerHandle;
  readonly url: string;
}

async function startTestHub(t: TestContext): Promise<TestHubEnv> {
  const rootDir = mkdtempSync(path.join(os.tmpdir(), "pair-mcp-takeover-"));
  const hub = createPairServer({
    port: 0,
    host: "127.0.0.1",
    stateDir: path.join(rootDir, "state"),
    configDir: path.join(rootDir, "config"),
    heartbeatMs: 0,
    env: { PAIR_WAKE: "off" },
    loadSettingsPlugins: false,
    overlayBundle: "window.__pairTakeoverTest = true;",
  });
  const bound = await hub.listen();
  t.after(async () => {
    await hub.close();
    rmSync(rootDir, { recursive: true, force: true });
  });
  return { rootDir, hub, url: bound.url };
}

function makeAgentEnv(
  kind: "claude-a" | "codex-b" | "unconfigured",
): NodeJS.ProcessEnv {
  if (kind === "claude-a") {
    return {
      CLAUDE_CODE_SESSION_ID: "sess-agent-a",
      CLAUDE_CODE_MESSAGING_SOCKET: "/tmp/claude-agent-a.sock",
      CLAUDE_CODE_MESSAGING_TOKEN: "tok-a",
      PAIR_WAKE: "off",
    };
  }
  if (kind === "codex-b") {
    return {
      CODEX_THREAD_ID: "thread-agent-b",
      CODEX_CONTROL_SOCKET: "/tmp/codex-agent-b.sock",
      PAIR_WAKE: "off",
    };
  }
  return { PAIR_WAKE: "off" };
}

function assertCollectionHolder(
  hub: PairServerHandle,
  id: string,
  expected: string,
): void {
  assert.equal(hub.store.getCollection(id)?.lease?.holderId, expected);
}

function assertArtifactHolder(
  hub: PairServerHandle,
  id: string,
  expected: string,
): void {
  assert.equal(hub.store.getArtifact(id)?.lease?.holderId, expected);
}

void test("Agent B cleanly takes over collection, backing pages, and threads from Agent A, and Agent A exit does not clear Agent B lease", async (t) => {
  const ctx = await startTestHub(t);
  const agentA = createToolHandlers({
    hub: ctx.hub,
    baseUrl: ctx.url,
    env: makeAgentEnv("claude-a"),
    allowDefaultAgentsFallback: false,
    openBrowserUrl: () => undefined,
  });
  const agentB = createToolHandlers({
    hub: ctx.hub,
    baseUrl: ctx.url,
    env: makeAgentEnv("codex-b"),
    allowDefaultAgentsFallback: false,
    openBrowserUrl: () => undefined,
  });
  t.after(() => {
    agentA.releaseLeases();
    agentB.releaseLeases();
  });

  const createdCol = await agentA.create_collection({
    id: "takeover-col",
    title: "Takeover Workspace",
    pages: [
      { id: "p1", title: "Page 1", kind: "html", content: "<p>A v1</p>" },
      { id: "p2", title: "Page 2", kind: "html", content: "<p>A p2</p>" },
    ],
  });
  assert.equal(createdCol.wakeStatus, "ready");
  assert.equal(createdCol.wakeHint, undefined);
  assertCollectionHolder(ctx.hub, "takeover-col", "claude-code:sess-agent-a");

  const createdArt = await agentA.create_artifact({
    id: "takeover-art",
    title: "Standalone Artifact",
    kind: "html",
    content: "<p>A standalone</p>",
  });
  assert.equal(createdArt.wakeStatus, "ready");
  assertArtifactHolder(ctx.hub, "takeover-art", "claude-code:sess-agent-a");

  const sseEvents: Array<{ readonly event: string; readonly data: unknown }> =
    [];
  const unsub = ctx.hub.sse.subscribe((event, data) => {
    sseEvents.push({ event, data });
  });
  t.after(unsub);

  const updatedCol = await agentB.update_collection({
    collectionId: "takeover-col",
    title: "Takeover Workspace (Agent B)",
  });
  assert.equal(updatedCol.takenOverFrom, "claude-code:sess-agent-a");
  assert.equal(updatedCol.wakeStatus, "ready");
  assertCollectionHolder(ctx.hub, "takeover-col", "codex:thread-agent-b");
  assertArtifactHolder(ctx.hub, "takeover-col--p1", "codex:thread-agent-b");
  assertArtifactHolder(ctx.hub, "takeover-col--p2", "codex:thread-agent-b");
  assert.equal(
    sseEvents.some((evt) => evt.event === "collection:updated"),
    true,
  );

  const pageUpdateByA = await agentA.update_artifact({
    id: "takeover-col--p1",
    content: "<p>A v2</p>",
  });
  assert.equal(pageUpdateByA.takenOverFrom, "codex:thread-agent-b");
  assertCollectionHolder(ctx.hub, "takeover-col", "claude-code:sess-agent-a");
  assertArtifactHolder(ctx.hub, "takeover-col--p2", "claude-code:sess-agent-a");

  const addedPageByB = await agentB.create_artifact({
    collectionId: "takeover-col",
    pageId: "p3",
    title: "Page 3",
    kind: "html",
    content: "<p>B p3</p>",
  });
  assert.equal(addedPageByB.takenOverFrom, "claude-code:sess-agent-a");
  assertCollectionHolder(ctx.hub, "takeover-col", "codex:thread-agent-b");
  assertArtifactHolder(ctx.hub, "takeover-col--p3", "codex:thread-agent-b");

  const updatedArt = await agentB.update_artifact({
    id: "takeover-art",
    content: "<p>B standalone v2</p>",
  });
  assert.equal(updatedArt.takenOverFrom, "claude-code:sess-agent-a");
  assertArtifactHolder(ctx.hub, "takeover-art", "codex:thread-agent-b");

  await agentA.create_artifact({
    id: "thread-art",
    title: "Thread Artifact",
    kind: "html",
    content: "<p>Thread target</p>",
  });
  const thread = ctx.hub.store.createThread("thread-art", {
    revision: 1,
    anchor: { type: "page" },
    author: "reviewer",
    text: "Please check this",
  });
  const replyRes = await agentB.reply_thread({
    targetId: "thread-art",
    threadId: thread.id,
    text: "Agent B taking over!",
  });
  assert.equal(replyRes.takenOverFrom, "claude-code:sess-agent-a");
  assertArtifactHolder(ctx.hub, "thread-art", "codex:thread-agent-b");

  agentA.releaseLeases();
  assertCollectionHolder(ctx.hub, "takeover-col", "codex:thread-agent-b");
  assertArtifactHolder(ctx.hub, "takeover-col--p1", "codex:thread-agent-b");
  assertArtifactHolder(ctx.hub, "takeover-art", "codex:thread-agent-b");
  assertArtifactHolder(ctx.hub, "thread-art", "codex:thread-agent-b");
});

void test("set_status does not steal a live Agent A lease, but claims unowned and dead-PID leases", async (t) => {
  const ctx = await startTestHub(t);
  const agentA = createToolHandlers({
    hub: ctx.hub,
    baseUrl: ctx.url,
    env: makeAgentEnv("claude-a"),
    allowDefaultAgentsFallback: false,
    openBrowserUrl: () => undefined,
  });
  const agentB = createToolHandlers({
    hub: ctx.hub,
    baseUrl: ctx.url,
    env: makeAgentEnv("codex-b"),
    allowDefaultAgentsFallback: false,
    openBrowserUrl: () => undefined,
  });
  t.after(() => {
    agentA.releaseLeases();
    agentB.releaseLeases();
  });

  // Live artifact owned by Agent A
  await agentA.create_artifact({
    id: "live-parent-art",
    title: "Live Parent",
    kind: "html",
    content: "<p>Owned by A</p>",
  });

  // Unowned artifact (lease: null)
  ctx.hub.store.createArtifact({
    id: "unowned-art",
    title: "Unowned",
    kind: "html",
    content: "<p>No lease</p>",
    lease: null,
  });

  // Dead-PID artifact
  ctx.hub.store.createArtifact({
    id: "dead-pid-art",
    title: "Dead PID",
    kind: "html",
    content: "<p>Dead process</p>",
    lease: {
      holderId: "claude-code:dead-sess",
      cli: "claude-code",
      pid: 9_999_999,
      startedAt: new Date(Date.now() - 60_000).toISOString(),
      expiresAt: new Date(Date.now() + 15 * 60_000).toISOString(),
    },
  });

  await agentB.set_status({
    targetId: "live-parent-art",
    text: "Subagent progress",
    state: "running",
    runId: "sub-1",
  });
  assert.equal(
    ctx.hub.store.getArtifact("live-parent-art")?.lease?.holderId,
    "claude-code:sess-agent-a",
  );

  await agentB.set_status({
    targetId: "unowned-art",
    text: "Claiming unowned",
    state: "running",
  });
  assert.equal(
    ctx.hub.store.getArtifact("unowned-art")?.lease?.holderId,
    "codex:thread-agent-b",
  );

  await agentB.set_status({
    targetId: "dead-pid-art",
    text: "Claiming dead",
    state: "running",
  });
  assert.equal(
    ctx.hub.store.getArtifact("dead-pid-art")?.lease?.holderId,
    "codex:thread-agent-b",
  );
});

void test("unconfigured wake environment returns wakeStatus unconfigured + wakeHint across creation/update/attach tools", async (t) => {
  const ctx = await startTestHub(t);
  const upstream = http.createServer((_req, res) => {
    res.writeHead(200, { "Content-Type": "text/html" });
    res.end("<h1>Up</h1>");
  });
  await new Promise<void>((resolve) =>
    upstream.listen(0, "127.0.0.1", resolve),
  );
  const addr = upstream.address();
  assert.ok(addr && typeof addr === "object");
  t.after(
    () =>
      new Promise<void>((resolve) => {
        upstream.close(() => resolve());
      }),
  );

  const handlers = createToolHandlers({
    hub: ctx.hub,
    baseUrl: ctx.url,
    env: makeAgentEnv("unconfigured"),
    ancestorPids: [],
    allowDefaultAgentsFallback: false,
    openBrowserUrl: () => undefined,
  });
  t.after(() => handlers.releaseLeases());

  const art = await handlers.create_artifact({
    id: "unconf-art",
    title: "Unconfigured Art",
    kind: "html",
    content: "<p>v1</p>",
  });
  assert.equal(art.wakeStatus, "unconfigured");
  assert.match(art.wakeHint ?? "", /pair-mcp setup/);

  const artUp = await handlers.update_artifact({
    id: "unconf-art",
    content: "<p>v2</p>",
  });
  assert.equal(artUp.wakeStatus, "unconfigured");
  assert.match(artUp.wakeHint ?? "", /pair-mcp setup/);

  const col = await handlers.create_collection({
    id: "unconf-col",
    title: "Unconfigured Col",
  });
  assert.equal(col.wakeStatus, "unconfigured");
  assert.match(col.wakeHint ?? "", /pair-mcp setup/);

  const colUp = await handlers.update_collection({
    collectionId: "unconf-col",
    title: "Unconfigured Col v2",
  });
  assert.equal(colUp.wakeStatus, "unconfigured");
  assert.match(colUp.wakeHint ?? "", /pair-mcp setup/);

  const attached = await handlers.attach_url({
    id: "unconf-url",
    title: "Local App",
    url: `http://127.0.0.1:${addr.port}`,
  });
  assert.equal(attached.wakeStatus, "unconfigured");
  assert.match(attached.wakeHint ?? "", /pair-mcp setup/);
});

void test("createPairMcpServer invokes onBeforeToolCall before executing MCP tool handlers", async (t) => {
  const ctx = await startTestHub(t);
  let beforeCalls = 0;
  const server = createPairMcpServer({
    hub: ctx.hub,
    baseUrl: ctx.url,
    env: makeAgentEnv("claude-a"),
    allowDefaultAgentsFallback: false,
    onBeforeToolCall: () => {
      beforeCalls += 1;
    },
  });
  const client = new Client({ name: "test-client", version: "1.0.0" });
  const [clientTransport, serverTransport] =
    InMemoryTransport.createLinkedPair();
  await Promise.all([
    server.connect(serverTransport),
    client.connect(clientTransport),
  ]);
  t.after(async () => {
    await client.close();
    await server.close();
  });

  const res = await client.callTool({
    name: "create_artifact",
    arguments: {
      id: "hook-check-art",
      title: "Hook Check",
      kind: "html",
      content: "<p>ok</p>",
    },
  });
  assert.equal(res.isError, undefined);
  assert.equal(beforeCalls, 1);

  await client.callTool({
    name: "list_artifacts",
    arguments: {},
  });
  assert.equal(beforeCalls, 2);
});

void test("attached daemon mode uses baseUrl port for phoneUrl when hub.port is 0", async (t) => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "pair-phone-port-"));
  const unstartedHub = createPairServer({
    host: "127.0.0.1",
    port: 0,
    stateDir: path.join(dir, "state"),
    configDir: path.join(dir, "config"),
    heartbeatMs: 0,
  });
  t.after(async () => {
    await unstartedHub.close();
    rmSync(dir, { recursive: true, force: true });
  });
  assert.equal(unstartedHub.port, 0);

  const tools = createToolHandlers({
    hub: unstartedHub,
    baseUrl: "http://127.0.0.1:4888",
    env: {
      ...makeAgentEnv("claude-a"),
      PAIR_HOST: "100.66.207.90",
    },
    allowDefaultAgentsFallback: false,
  });

  const created = await tools.create_artifact({
    id: "attached-phone-art",
    title: "Attached Phone URL",
    kind: "html",
    content: "<p>hello</p>",
  });
  assert.equal(
    created.phoneUrl,
    "http://100.66.207.90:4888/a/attached-phone-art",
  );
  tools.releaseLeases();
});
