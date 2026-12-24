import assert from "node:assert/strict";
import path from "node:path";
import test from "node:test";
import type { TestContext } from "node:test";
import { createPairServer } from "@ryansaxe/pair-server";
import type { PairServerHandle } from "@ryansaxe/pair-server";
import {
  createTempDir,
  makeLiveLease,
  startHub,
  startUpstreamServer,
} from "../../../tests/helpers/hub.ts";
import type { TestHub } from "../../../tests/helpers/hub.ts";
import { connectMcpClient } from "../../../tests/helpers/mcp.ts";
import { createToolHandlers } from "../src/index.ts";

const TAKEOVER_HUB_OPTS = {
  prefix: "pair-mcp-takeover-",
  env: { PAIR_WAKE: "off" },
  overlayBundle: "window.__pairTakeoverTest = true;",
} as const;

const AGENT_ENVS = {
  "claude-a": {
    CLAUDE_CODE_SESSION_ID: "sess-agent-a",
    CLAUDE_CODE_MESSAGING_SOCKET: "/tmp/claude-agent-a.sock",
    CLAUDE_CODE_MESSAGING_TOKEN: "tok-a",
    PAIR_WAKE: "off",
  },
  "codex-b": {
    CODEX_THREAD_ID: "thread-agent-b",
    CODEX_CONTROL_SOCKET: "/tmp/codex-agent-b.sock",
    PAIR_WAKE: "off",
  },
  unconfigured: { PAIR_WAKE: "off" },
} as const;

function makeHandlers(
  t: TestContext,
  ctx: TestHub,
  opts: {
    readonly kind: keyof typeof AGENT_ENVS;
    readonly ancestorPids?: readonly number[];
  },
) {
  const handlers = createToolHandlers({
    hub: ctx.hub,
    baseUrl: ctx.url,
    env: AGENT_ENVS[opts.kind],
    allowDefaultAgentsFallback: false,
    openBrowserUrl: () => undefined,
    ...(opts.ancestorPids ? { ancestorPids: opts.ancestorPids } : {}),
  });
  t.after(() => handlers.releaseLeases());
  return handlers;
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
  const ctx = await startHub(t, TAKEOVER_HUB_OPTS);
  const agentA = makeHandlers(t, ctx, { kind: "claude-a" });
  const agentB = makeHandlers(t, ctx, { kind: "codex-b" });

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

  const sseEvents: string[] = [];
  t.after(ctx.hub.sse.subscribe((event) => sseEvents.push(event)));

  const updatedCol = await agentB.update_collection({
    collectionId: "takeover-col",
    title: "Takeover Workspace (Agent B)",
  });
  assert.equal(updatedCol.takenOverFrom, "claude-code:sess-agent-a");
  assert.equal(updatedCol.wakeStatus, "ready");
  assertCollectionHolder(ctx.hub, "takeover-col", "codex:thread-agent-b");
  assertArtifactHolder(ctx.hub, "takeover-col--p1", "codex:thread-agent-b");
  assertArtifactHolder(ctx.hub, "takeover-col--p2", "codex:thread-agent-b");
  assert.ok(sseEvents.includes("collection:updated"));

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
  for (const id of ["takeover-col--p1", "takeover-art", "thread-art"]) {
    assertArtifactHolder(ctx.hub, id, "codex:thread-agent-b");
  }
});

void test("set_status does not steal a live Agent A lease, but claims unowned and dead-PID leases", async (t) => {
  const ctx = await startHub(t, TAKEOVER_HUB_OPTS);
  const agentA = makeHandlers(t, ctx, { kind: "claude-a" });
  const agentB = makeHandlers(t, ctx, { kind: "codex-b" });

  await agentA.create_artifact({
    id: "live-parent-art",
    title: "Live Parent",
    kind: "html",
    content: "<p>Owned by A</p>",
  });
  ctx.hub.store.createArtifact({
    id: "unowned-art",
    title: "Unowned",
    kind: "html",
    content: "<p>No lease</p>",
    lease: null,
  });
  ctx.hub.store.createArtifact({
    id: "dead-pid-art",
    title: "Dead PID",
    kind: "html",
    content: "<p>Dead process</p>",
    lease: makeLiveLease("claude-code", {
      holderId: "claude-code:dead-sess",
      pid: 9_999_999,
      ttlMs: 15 * 60_000,
    }),
  });

  await agentB.set_status({
    targetId: "live-parent-art",
    text: "Subagent progress",
    state: "running",
    runId: "sub-1",
  });
  assertArtifactHolder(ctx.hub, "live-parent-art", "claude-code:sess-agent-a");

  for (const id of ["unowned-art", "dead-pid-art"]) {
    await agentB.set_status({
      targetId: id,
      text: `Claiming ${id}`,
      state: "running",
    });
    assertArtifactHolder(ctx.hub, id, "codex:thread-agent-b");
  }
});

void test("unconfigured wake environment returns wakeStatus unconfigured + wakeHint across creation/update/attach tools", async (t) => {
  const ctx = await startHub(t, TAKEOVER_HUB_OPTS);
  const upstream = await startUpstreamServer(t);
  const handlers = makeHandlers(t, ctx, {
    kind: "unconfigured",
    ancestorPids: [],
  });

  const results = [
    await handlers.create_artifact({
      id: "unconf-art",
      title: "Unconfigured Art",
      kind: "html",
      content: "<p>v1</p>",
    }),
    await handlers.update_artifact({ id: "unconf-art", content: "<p>v2</p>" }),
    await handlers.create_collection({
      id: "unconf-col",
      title: "Unconfigured Col",
    }),
    await handlers.update_collection({
      collectionId: "unconf-col",
      title: "Unconfigured Col v2",
    }),
    await handlers.attach_url({
      id: "unconf-url",
      title: "Local App",
      url: upstream.url,
    }),
  ];
  for (const res of results) {
    assert.equal(res.wakeStatus, "unconfigured");
    assert.match(res.wakeHint ?? "", /pair-mcp setup/);
    assert.doesNotMatch(res.wakeHint ?? "", /\bpair setup\b/);
  }

  const customHandlers = createToolHandlers({
    hub: ctx.hub,
    env: {},
    ancestorPids: [],
    allowDefaultAgentsFallback: false,
    unconfiguredWakeHint: "Custom wake configuration hint.",
  });
  t.after(() => customHandlers.releaseLeases());
  const customRes = await customHandlers.create_artifact({
    id: "custom-hint-art",
    title: "Custom Hint",
    kind: "html",
    content: "<p>v1</p>",
  });
  assert.equal(customRes.wakeStatus, "unconfigured");
  assert.equal(customRes.wakeHint, "Custom wake configuration hint.");
});

void test("createPairMcpServer invokes onBeforeToolCall before executing MCP tool handlers", async (t) => {
  let beforeCalls = 0;
  const mcp = await connectMcpClient(t, {
    hubOptions: TAKEOVER_HUB_OPTS,
    env: AGENT_ENVS["claude-a"],
    allowDefaultAgentsFallback: false,
    onBeforeToolCall: () => {
      beforeCalls += 1;
    },
  });

  await mcp.callToolJson("create_artifact", {
    id: "hook-check-art",
    title: "Hook Check",
    kind: "html",
    content: "<p>ok</p>",
  });
  assert.equal(beforeCalls, 1);

  await mcp.callToolJson("list_artifacts");
  assert.equal(beforeCalls, 2);
});

void test("attached daemon mode uses baseUrl port for phoneUrl when hub.port is 0", async (t) => {
  const dir = createTempDir(t, "pair-phone-port-");
  const unstartedHub = createPairServer({
    host: "127.0.0.1",
    port: 0,
    stateDir: path.join(dir, "state"),
    configDir: path.join(dir, "config"),
    heartbeatMs: 0,
  });
  t.after(() => unstartedHub.close());
  assert.equal(unstartedHub.port, 0);

  const tools = createToolHandlers({
    hub: unstartedHub,
    baseUrl: "http://127.0.0.1:4888",
    env: { ...AGENT_ENVS["claude-a"], PAIR_HOST: "100.66.207.90" },
    allowDefaultAgentsFallback: false,
  });
  t.after(() => tools.releaseLeases());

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
});
