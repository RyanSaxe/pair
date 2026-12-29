import assert from "node:assert/strict";
import test from "node:test";
import { NotificationItemSchema, ThreadSchema } from "@ryansaxe/pair-protocol";
import { buildFeedbackState } from "@ryansaxe/pair-server";
import { listenSocket } from "@ryansaxe/pair-wake";
import { z } from "zod";
import { openSseProbe, startHub } from "../../../tests/helpers/hub.ts";
import { connectMcpClient } from "../../../tests/helpers/mcp.ts";
import { createToolHandlers } from "../src/index.ts";

const ASK_HUB_OPTS = {
  prefix: "pair-mcp-ask-test-",
  env: { PAIR_WAKE: "off" },
  overlayBundle: "window.__pairAskTestOverlay = true;",
} as const;

void test("ask_user standalone: external context, options, auto-lease, Bell, GET /api/threads, FTS5 search, and openBrowser triggers", async (t) => {
  const env = await startHub(t, ASK_HUB_OPTS);
  const openedUrls: string[] = [];
  const handlers = createToolHandlers({
    hub: env.hub,
    env: {},
    phoneBaseUrl: "http://macbook.tailnet.ts.net:4747",
    openBrowserUrl: (u) => openedUrls.push(u),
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

  const expectedHref = `/?inbox=1&thread=${encodeURIComponent(asked.threadId)}`;
  assert.match(asked.targetId, /^ask-/);
  assert.match(asked.threadId, /^thr-/);
  assert.equal(asked.url, `${env.url}${expectedHref}`);
  assert.equal(
    asked.phoneUrl,
    `http://macbook.tailnet.ts.net:4747${expectedHref}`,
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

  const notifsRes = await fetch(`${env.url}/api/notifications`);
  assert.equal(notifsRes.status, 200);
  const notifs = z
    .object({ items: z.array(NotificationItemSchema) })
    .parse(await notifsRes.json());
  const bell = notifs.items.find((n) => n.targetId === asked.targetId);
  assert.ok(bell);
  assert.equal(bell.category, "reply");
  assert.equal(bell.unread, true);
  assert.equal(bell.href, expectedHref);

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
    const item = enrichedSchema
      .parse(await res.json())
      .threads.find((th) => th.id === asked.threadId);
    assert.ok(item);
    assert.equal(item.targetTitle, "payments-api");
    assert.equal(item.namespace, "codex");
    assert.equal(item.href, expectedHref);
  }

  for (const rebuild of [false, true]) {
    if (rebuild) env.hub.indexDb.rebuild();
    const hits = await handlers.search_all({ text: "billing migration" });
    assert.ok(hits.hits.some((h) => h.document.targetId === asked.targetId));
  }

  // Connected overlay SSE tab, openBrowser: false, and PAIR_WAKE=off all suppress browser open
  const overlayTab = await openSseProbe(
    `${env.url}/__pair/api/artifacts/${asked.targetId}/events`,
    t,
  );
  assert.ok(env.hub.sse.clientCount() >= 1);
  assert.equal(
    (await handlers.ask_user({ question: "While tab is open" })).openedBrowser,
    false,
  );
  overlayTab.close();
  await new Promise((r) => setTimeout(r, 30));

  assert.equal(
    (await handlers.ask_user({ question: "Quiet", openBrowser: false }))
      .openedBrowser,
    false,
  );
  const wakeOffHandlers = createToolHandlers({
    hub: env.hub,
    env: { PAIR_WAKE: "off" },
    openBrowserUrl: (u) => openedUrls.push(u),
  });
  assert.equal(
    (await wakeOffHandlers.ask_user({ question: "Wake off" })).openedBrowser,
    false,
  );
  assert.equal(openedUrls.length, 1);
});

void test("ask_user artifact-attached creates a page-anchored thread linked to the artifact", async (t) => {
  const env = await startHub(t, ASK_HUB_OPTS);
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
  assert.equal(stored?.anchor.type, "page");
  assert.equal(stored?.state, "unread");
  assert.equal(stored?.title, "Keep annual discount at 20%?");
});

void test("ask_user -> reviewer reply with selectedOptionId wakes thread.lease over socket, clears Bell, and agent continues via read_thread + reply_thread", async (t) => {
  const receivedWakes: string[] = [];
  const listener = await listenSocket((msg) => {
    const text =
      typeof msg === "object" && msg !== null ? Reflect.get(msg, "text") : null;
    if (typeof text === "string") receivedWakes.push(text);
  });
  t.after(() => listener.close());

  const agentEnv: NodeJS.ProcessEnv = {
    PAIR_WAKE_SOCKET: listener.socketPath,
    PAIR_AGENT_ID: "ask-worker-1",
  };
  const mcp = await connectMcpClient(t, {
    hubOptions: { ...ASK_HUB_OPTS, env: agentEnv },
    env: agentEnv,
    openBrowserUrl: () => undefined,
    clientName: "ask-e2e-client",
  });
  const sseEvents: string[] = [];
  t.after(mcp.hub.sse.subscribe((event) => sseEvents.push(event)));

  const askPayload = z
    .object({
      threadId: z.string(),
      targetId: z.string(),
      url: z.string(),
      openedBrowser: z.boolean(),
    })
    .parse(
      await mcp.callToolJson("ask_user", {
        title: "Cache store",
        question: "Use SQLite or Redis for session state?",
        options: [
          { id: "sqlite", label: "SQLite WAL" },
          { id: "redis", label: "Redis" },
        ],
      }),
    );

  const { targetId, threadId } = askPayload;
  const question = mcp.hub.store.getThread(targetId, threadId)?.messages[0];
  assert.ok(question);
  const headers = { "Content-Type": "application/json", Origin: mcp.url };

  // Quiet emoji reaction does not wake agent and clears unread Bell
  const reaction = await fetch(
    `${mcp.url}/__pair/api/artifacts/${targetId}/threads/${threadId}`,
    {
      method: "PATCH",
      headers,
      body: JSON.stringify({
        toggleReaction: { messageId: question.id, emoji: "👀" },
      }),
    },
  );
  assert.equal(reaction.status, 200);
  assert.deepEqual(receivedWakes, []);
  assert.equal(
    mcp.hub.indexDb
      .listNotifications({ unreadOnly: true })
      .items.some((n) => n.targetId === targetId),
    false,
  );

  // Reviewer replies with selectedOptionId -> wakes thread.lease over socket
  const replyRes = await fetch(
    `${mcp.url}/__pair/api/threads/${encodeURIComponent(targetId)}/${encodeURIComponent(threadId)}/reply`,
    {
      method: "POST",
      headers,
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
        selectedOptionId: z.string().optional(),
      }),
    })
    .parse(await replyRes.json());
  assert.equal(replyBody.message.selectedOptionId, "sqlite");
  assert.equal(replyBody.thread.state, "waiting");

  assert.equal(receivedWakes.length, 1);
  assert.match(receivedWakes[0] ?? "", new RegExp(threadId));
  assert.match(receivedWakes[0] ?? "", /sqlite/);
  assert.ok(sseEvents.filter((e) => e === "thread:updated").length >= 2);

  const readPayload = z
    .object({ thread: ThreadSchema })
    .parse(await mcp.callToolJson("read_thread", { targetId, threadId }));
  assert.equal(readPayload.thread.messages.length, 2);
  assert.equal(readPayload.thread.messages[1]?.selectedOptionId, "sqlite");

  await mcp.callToolJson("reply_thread", { targetId, threadId, ack: true });
  assert.equal(mcp.hub.store.getThread(targetId, threadId)?.state, "waiting");

  await mcp.callToolJson("reply_thread", {
    targetId,
    threadId,
    text: "Configured SQLite WAL mode.",
  });
  const finalThread = mcp.hub.store.getThread(targetId, threadId);
  assert.equal(finalThread?.state, "unread");
  assert.equal(finalThread?.messages.length, 4);

  const followUpNotif = mcp.hub.indexDb
    .listNotifications({ unreadOnly: true })
    .items.find((n) => n.targetId === targetId);
  assert.equal(
    followUpNotif?.href,
    `/?inbox=1&thread=${encodeURIComponent(threadId)}`,
  );
});

void test("ask_user preserves explicit namespace in GET /api/threads when context.source differs", async (t) => {
  const env = await startHub(t, ASK_HUB_OPTS);
  const handlers = createToolHandlers({
    hub: env.hub,
    env: {},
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
  assert.equal(
    body.threads.find((item) => item.id === asked.threadId)?.namespace,
    "payments",
  );
});

void test("read_thread advances a running Sent to agent run to Reading thread and set_status(threadId) updates it in place", async (t) => {
  const env = await startHub(t, ASK_HUB_OPTS);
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

  // Reading an open reviewer-last thread starts "Reading thread" even without a prior wake milestone
  await handlers.read_thread({
    targetId: "thread-ms-art",
    threadId: thread.id,
  });
  assert.equal(lastStep(), "Reading thread");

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

  await handlers.set_status({
    targetId: "thread-ms-art",
    threadId: thread.id,
    text: "Editing styles",
    state: "running",
  });
  assert.equal(lastStep(), "Editing styles");

  const guarded = await handlers.set_status({
    targetId: "thread-ms-art",
    threadId: thread.id,
    text: "Ready to reply",
    state: "done",
  });
  assert.equal(guarded.runs[`thread:${thread.id}`]?.state, "running");
  assert.equal(lastStep(), "Ready to reply");
  assert.match(guarded.warning ?? "", /reply_thread/);

  await handlers.reply_thread({
    targetId: "thread-ms-art",
    threadId: thread.id,
    text: "All set.",
  });
  assert.equal(
    buildFeedbackState(env.hub.store, "thread-ms-art").runs?.[
      `thread:${thread.id}`
    ]?.state,
    "done",
  );
});
