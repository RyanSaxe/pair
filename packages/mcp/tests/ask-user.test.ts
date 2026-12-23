import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import type { TestContext } from "node:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { NotificationItemSchema, ThreadSchema } from "@ryansaxe/pair-protocol";
import { buildFeedbackState, createPairServer } from "@ryansaxe/pair-server";
import type { PairServerHandle } from "@ryansaxe/pair-server";
import { listenSocket } from "@ryansaxe/pair-wake";
import { z } from "zod";
import { createPairMcpServer, createToolHandlers } from "../src/index.ts";

interface TestHubEnv {
  readonly rootDir: string;
  readonly stateDir: string;
  readonly configDir: string;
  readonly hub: PairServerHandle;
  readonly url: string;
}

async function startTestHub(
  t: TestContext,
  env: NodeJS.ProcessEnv = { PAIR_WAKE: "off" },
): Promise<TestHubEnv> {
  const rootDir = mkdtempSync(path.join(os.tmpdir(), "pair-mcp-ask-test-"));
  const stateDir = path.join(rootDir, "state");
  const configDir = path.join(rootDir, "config");
  const hub = createPairServer({
    port: 0,
    host: "127.0.0.1",
    stateDir,
    configDir,
    env,
    heartbeatMs: 0,
    overlayBundle: "window.__pairAskTestOverlay = true;",
  });
  const bound = await hub.listen();
  t.after(async () => {
    await hub.close();
    rmSync(rootDir, { recursive: true, force: true });
  });
  return { rootDir, stateDir, configDir, hub, url: bound.url };
}

function openSseConnection(url: string): Promise<{ close: () => void }> {
  return new Promise((resolve, reject) => {
    const req = http.get(url, (res) => {
      res.once("data", () => {
        resolve({
          close: () => {
            res.destroy();
            req.destroy();
          },
        });
      });
    });
    req.on("error", reject);
  });
}

void test("ask_user standalone: external context, options, auto-lease, Bell, GET /api/threads, FTS5 search, and openBrowser triggers", async (t) => {
  const env = await startTestHub(t, { PAIR_WAKE: "off" });
  const openedUrls: string[] = [];
  const handlers = createToolHandlers({
    hub: env.hub,
    env: {},
    phoneBaseUrl: "http://macbook.tailnet.ts.net:4747",
    openBrowserUrl: (u) => {
      openedUrls.push(u);
    },
  });

  const asked = await handlers.ask_user({
    title: "Deploy target",
    question: "Should we deploy the billing migration to staging first?",
    context: {
      source: "codex",
      label: "payments-api",
      branch: "feat/billing-v2",
      cwd: "/repo/payments-api",
      href: "https://github.com/org/payments-api/pull/42",
    },
    options: [
      { id: "staging", label: "Staging first", description: "Run smoke suite" },
      { id: "prod", label: "Direct to prod" },
    ],
  });

  assert.match(asked.targetId, /^ask-/);
  assert.match(asked.threadId, /^thr-/);
  assert.equal(
    asked.url,
    `${env.url}/?inbox=1&thread=${encodeURIComponent(asked.threadId)}`,
  );
  assert.equal(
    asked.phoneUrl,
    `http://macbook.tailnet.ts.net:4747/?inbox=1&thread=${encodeURIComponent(asked.threadId)}`,
  );
  assert.equal(asked.openedBrowser, true);
  assert.deepEqual(openedUrls, [asked.url]);

  const stored = env.hub.store.getThread(asked.targetId, asked.threadId);
  assert.ok(stored);
  assert.equal(stored.state, "unread");
  assert.equal(stored.title, "Deploy target");
  assert.equal(stored.anchor.type, "external");
  assert.equal(stored.anchor.source, "codex");
  assert.equal(stored.anchor.label, "payments-api");
  assert.equal(stored.anchor.branch, "feat/billing-v2");
  assert.equal(stored.options?.length, 2);
  assert.ok(stored.lease?.holderId);

  // Bell notification created with /?inbox=1&thread=<id>
  const notifsRes = await fetch(`${env.url}/api/notifications`);
  assert.equal(notifsRes.status, 200);
  const notifs = z
    .object({ items: z.array(NotificationItemSchema) })
    .parse(await notifsRes.json());
  const bell = notifs.items.find((n) => n.targetId === asked.targetId);
  assert.ok(bell);
  assert.equal(bell.category, "reply");
  assert.equal(bell.unread, true);
  assert.equal(
    bell.href,
    `/?inbox=1&thread=${encodeURIComponent(asked.threadId)}`,
  );

  // GET /api/threads and GET /__pair/api/threads both return the enriched thread
  const enrichedSchema = z.object({
    threads: z.array(
      ThreadSchema.extend({
        targetTitle: z.string(),
        namespace: z.string(),
        href: z.string(),
      }),
    ),
  });
  for (const endpoint of ["/api/threads", "/__pair/api/threads"]) {
    const res = await fetch(`${env.url}${endpoint}`);
    assert.equal(res.status, 200);
    const parsed = enrichedSchema.parse(await res.json());
    const item = parsed.threads.find((th) => th.id === asked.threadId);
    assert.ok(item);
    assert.equal(item.targetTitle, "payments-api");
    assert.equal(item.namespace, "codex");
    assert.equal(
      item.href,
      `/?inbox=1&thread=${encodeURIComponent(asked.threadId)}`,
    );
  }

  // FTS5 search finds the Ask thread immediately and after rebuild
  const hits = await handlers.search_all({ text: "billing migration" });
  assert.equal(
    hits.hits.some((h) => h.document.targetId === asked.targetId),
    true,
  );
  env.hub.indexDb.rebuild();
  const hitsAfterRebuild = await handlers.search_all({
    text: "billing migration",
  });
  assert.equal(
    hitsAfterRebuild.hits.some((h) => h.document.targetId === asked.targetId),
    true,
  );

  // Connected overlay SSE tab suppresses browser open (sse.clientCount() > 0)
  const overlayTab = await openSseConnection(
    `${env.url}/__pair/api/artifacts/${asked.targetId}/events`,
  );
  t.after(() => overlayTab.close());
  assert.ok(env.hub.sse.clientCount() >= 1);

  const second = await handlers.ask_user({
    question: "Another question while tab is open",
  });
  assert.equal(second.openedBrowser, false);
  assert.equal(openedUrls.length, 1);

  overlayTab.close();
  await new Promise((r) => setTimeout(r, 30));

  // openBrowser: false suppresses browser open even with 0 clients
  const suppressed = await handlers.ask_user({
    question: "Quiet question",
    openBrowser: false,
  });
  assert.equal(suppressed.openedBrowser, false);
  assert.equal(openedUrls.length, 1);

  // PAIR_WAKE=off suppresses browser open
  const wakeOffHandlers = createToolHandlers({
    hub: env.hub,
    env: { PAIR_WAKE: "off" },
    openBrowserUrl: (u) => {
      openedUrls.push(u);
    },
  });
  const wakeOffAsk = await wakeOffHandlers.ask_user({
    question: "Wake off question",
  });
  assert.equal(wakeOffAsk.openedBrowser, false);
  assert.equal(openedUrls.length, 1);
});

void test("ask_user artifact-attached creates a page-anchored thread linked to the artifact", async (t) => {
  const env = await startTestHub(t, { PAIR_WAKE: "off" });
  const handlers = createToolHandlers({
    hub: env.hub,
    env: { PAIR_WAKE: "off" },
  });

  await handlers.create_artifact({
    id: "pricing-doc",
    title: "Pricing Tiers",
    kind: "html",
    namespace: "billing",
    content: "<main><h1>Pricing</h1></main>",
  });

  const asked = await handlers.ask_user({
    targetId: "pricing-doc",
    question: "Keep annual discount at 20%?",
    options: [
      { id: "yes", label: "Keep 20%" },
      { id: "no", label: "Lower to 15%" },
    ],
  });

  assert.equal(asked.targetId, "pricing-doc");
  assert.equal(
    asked.url,
    `${env.url}/a/pricing-doc#thread=${encodeURIComponent(asked.threadId)}`,
  );
  const stored = env.hub.store.getThread("pricing-doc", asked.threadId);
  assert.ok(stored);
  assert.equal(stored.anchor.type, "page");
  assert.equal(stored.state, "unread");
  assert.equal(stored.title, "Keep annual discount at 20%?");
});

void test("ask_user -> reviewer reply with selectedOptionId wakes thread.lease over socket, clears Bell, and agent continues via read_thread + reply_thread", async (t) => {
  const receivedWakes: string[] = [];
  const listener = await listenSocket((msg) => {
    const text =
      typeof msg === "object" && msg !== null ? Reflect.get(msg, "text") : null;
    if (typeof text === "string") receivedWakes.push(text);
  });
  t.after(async () => {
    await listener.close();
  });

  const agentEnv: NodeJS.ProcessEnv = {
    PAIR_WAKE_SOCKET: listener.socketPath,
    PAIR_AGENT_ID: "ask-worker-1",
  };
  const env = await startTestHub(t, agentEnv);
  const sseEvents: Array<{ event: string; data: unknown }> = [];
  const unsub = env.hub.sse.subscribe((event, data) => {
    sseEvents.push({ event, data });
  });
  t.after(unsub);

  const mcpServer = createPairMcpServer({
    hub: env.hub,
    env: agentEnv,
    openBrowserUrl: () => undefined,
  });
  const client = new Client({ name: "ask-e2e-client", version: "1.0.0" });
  const [clientTransport, serverTransport] =
    InMemoryTransport.createLinkedPair();
  await mcpServer.connect(serverTransport);
  await client.connect(clientTransport);
  t.after(async () => {
    await client.close();
    await mcpServer.close();
  });

  const askRes = await client.callTool({
    name: "ask_user",
    arguments: {
      title: "Cache store",
      question: "Use SQLite or Redis for session state?",
      options: [
        { id: "sqlite", label: "SQLite WAL" },
        { id: "redis", label: "Redis" },
      ],
    },
  });
  assert.equal(askRes.isError, undefined);
  assert.ok(Array.isArray(askRes.content));
  const askBlock = askRes.content[0];
  assert.ok(askBlock && askBlock.type === "text");
  const askPayload = z
    .object({
      threadId: z.string(),
      targetId: z.string(),
      url: z.string(),
      openedBrowser: z.boolean(),
    })
    .parse(JSON.parse(askBlock.text));

  const { targetId, threadId } = askPayload;
  const question = env.hub.store.getThread(targetId, threadId)?.messages[0];
  assert.ok(question);
  const reaction = await fetch(
    env.url + "/__pair/api/artifacts/" + targetId + "/threads/" + threadId,
    {
      method: "PATCH",
      headers: { "Content-Type": "application/json", Origin: env.url },
      body: JSON.stringify({
        toggleReaction: { messageId: question.id, emoji: "👀" },
      }),
    },
  );
  assert.equal(reaction.status, 200);
  assert.deepEqual(receivedWakes, []);
  assert.equal(
    env.hub.indexDb
      .listNotifications({ unreadOnly: true })
      .items.some((n) => n.targetId === targetId),
    false,
  );

  // Reviewer replies via POST /__pair/api/threads/:targetId/:threadId/reply with selectedOptionId
  const replyRes = await fetch(
    `${env.url}/__pair/api/threads/${encodeURIComponent(askPayload.targetId)}/${encodeURIComponent(askPayload.threadId)}/reply`,
    {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Origin: env.url,
      },
      body: JSON.stringify({
        selectedOptionId: "sqlite",
        markdown: "Go with SQLite WAL to keep zero runtime daemons.",
      }),
    },
  );
  assert.equal(replyRes.status, 200);
  const replyBody = z
    .object({
      thread: ThreadSchema,
      message: z.object({
        author: z.literal("reviewer"),
        text: z.string().optional(),
        selectedOptionId: z.string().optional(),
      }),
    })
    .parse(await replyRes.json());
  assert.equal(replyBody.message.selectedOptionId, "sqlite");
  assert.equal(replyBody.thread.state, "waiting");

  // Asking agent's thread.lease was woken over the socket
  assert.equal(receivedWakes.length, 1);
  assert.match(receivedWakes[0] ?? "", new RegExp(askPayload.threadId));
  assert.match(receivedWakes[0] ?? "", /sqlite/);

  // Matching Bell notification was marked read
  const afterReplyNotifs = env.hub.indexDb.listNotifications({
    unreadOnly: true,
  });
  assert.equal(
    afterReplyNotifs.items.some((n) => n.targetId === askPayload.targetId),
    false,
  );

  // thread:updated SSE event was broadcast
  assert.ok(sseEvents.filter((e) => e.event === "thread:updated").length >= 2);

  // Agent reads the standalone ask-* thread via read_thread
  const readRes = await client.callTool({
    name: "read_thread",
    arguments: {
      targetId: askPayload.targetId,
      threadId: askPayload.threadId,
    },
  });
  assert.equal(readRes.isError, undefined);
  assert.ok(Array.isArray(readRes.content));
  const readBlock = readRes.content[0];
  assert.ok(readBlock && readBlock.type === "text");
  const readPayload = z
    .object({ thread: ThreadSchema })
    .parse(JSON.parse(readBlock.text));
  assert.equal(readPayload.thread.messages.length, 2);
  assert.equal(readPayload.thread.messages[1]?.selectedOptionId, "sqlite");

  // Agent acknowledges with ack: true then sends follow-up reply via reply_thread
  const ackRes = await client.callTool({
    name: "reply_thread",
    arguments: {
      targetId: askPayload.targetId,
      threadId: askPayload.threadId,
      ack: true,
    },
  });
  assert.equal(ackRes.isError, undefined);
  assert.equal(
    env.hub.store.getThread(askPayload.targetId, askPayload.threadId)?.state,
    "waiting",
  );

  const followUpRes = await client.callTool({
    name: "reply_thread",
    arguments: {
      targetId: askPayload.targetId,
      threadId: askPayload.threadId,
      text: "Configured SQLite WAL mode.",
    },
  });
  assert.equal(followUpRes.isError, undefined);
  const finalThread = env.hub.store.getThread(
    askPayload.targetId,
    askPayload.threadId,
  );
  assert.equal(finalThread?.state, "unread");
  assert.equal(finalThread?.messages.length, 4);

  // Follow-up Bell notification for standalone ask-* points to /?inbox=1&thread=<id>
  const followUpNotif = env.hub.indexDb
    .listNotifications({ unreadOnly: true })
    .items.find((n) => n.targetId === askPayload.targetId);
  assert.ok(followUpNotif);
  assert.equal(
    followUpNotif.href,
    `/?inbox=1&thread=${encodeURIComponent(askPayload.threadId)}`,
  );
});

void test("ask_user preserves explicit namespace in GET /api/threads when context.source differs", async (t) => {
  const env = await startTestHub(t, { PAIR_WAKE: "off" });
  const handlers = createToolHandlers({
    hub: env.hub,
    env: {},
    phoneBaseUrl: "http://macbook.tailnet.ts.net:4747",
    openBrowserUrl: () => undefined,
  });

  const asked = await handlers.ask_user({
    question: "Use idempotency keys for webhook retries?",
    namespace: "payments",
    context: { source: "claude-code", label: "checkout-api" },
    options: [{ id: "yes", label: "Yes, 7d TTL" }],
  });

  const listRes = await fetch(`${env.url}/api/threads?namespace=payments`);
  assert.equal(listRes.status, 200);
  const body = z
    .object({
      threads: z.array(z.object({ id: z.string(), namespace: z.string() })),
    })
    .parse(await listRes.json());
  const match = body.threads.find((item) => item.id === asked.threadId);
  assert.ok(match);
  assert.equal(match.namespace, "payments");
});

void test("read_thread advances a running Sent to agent run to Reading thread and set_status(threadId) updates it in place", async (t) => {
  const env = await startTestHub(t, { PAIR_WAKE: "off" });
  const handlers = createToolHandlers({ hub: env.hub });
  await handlers.create_artifact({
    id: "thread-ms-art",
    title: "Thread Milestone Artifact",
    kind: "html",
    content: "<p>v1</p>",
  });
  const thread = env.hub.store.createThread("thread-ms-art", {
    revision: 1,
    anchor: { type: "page" },
    author: "reviewer",
    text: "Check spacing",
  });
  const lastStep = (): string | undefined =>
    buildFeedbackState(env.hub.store, "thread-ms-art").runs?.[
      `thread:${thread.id}`
    ]?.steps.at(-1)?.text;

  // Reading an idle thread does not create a spurious running spinner
  await handlers.read_thread({
    targetId: "thread-ms-art",
    threadId: thread.id,
  });
  assert.equal(lastStep(), undefined);

  // Reading a thread whose run is sitting at "Sent to agent" advances it to "Reading thread"
  await handlers.set_status({
    targetId: "thread-ms-art",
    threadId: thread.id,
    text: "Sent to agent",
    state: "running",
  });
  await handlers.read_thread({
    targetId: "thread-ms-art",
    threadId: thread.id,
  });
  assert.equal(lastStep(), "Reading thread");

  // Calling set_status with threadId updates that same thread:<id> run in place
  await handlers.set_status({
    targetId: "thread-ms-art",
    threadId: thread.id,
    text: "Editing styles",
    state: "running",
  });
  assert.equal(lastStep(), "Editing styles");

  // Calling set_status(state: "done") on an unanswered thread keeps it running until reply_thread
  const guarded = await handlers.set_status({
    targetId: "thread-ms-art",
    threadId: thread.id,
    text: "Ready to reply",
    state: "done",
  });
  assert.equal(guarded.runs[`thread:${thread.id}`]?.state, "running");
  assert.equal(lastStep(), "Ready to reply");
  assert.match(guarded.warning ?? "", /reply_thread/);

  // reply_thread appends the agent answer and atomically marks the thread run done
  await handlers.reply_thread({
    targetId: "thread-ms-art",
    threadId: thread.id,
    text: "All set.",
  });
  const afterReply = buildFeedbackState(env.hub.store, "thread-ms-art");
  assert.equal(afterReply.runs?.[`thread:${thread.id}`]?.state, "done");
});
