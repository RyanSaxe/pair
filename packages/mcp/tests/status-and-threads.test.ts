import assert from "node:assert/strict";
import test from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { buildFeedbackState } from "@ryansaxe/pair-server";
import { startHub } from "../../../tests/helpers/hub.ts";
import { connectMcpClient } from "../../../tests/helpers/mcp.ts";
import { createToolHandlers } from "../src/index.ts";

const MCP_HUB_OPTS = {
  prefix: "pair-mcp-status-",
  env: { ...process.env, PAIR_WAKE: "off" },
  upstreamTimeoutMs: 500,
  overlayBundle: "window.__pairMcpTestOverlay = true;",
} as const;

void test("set_status MCP tool updates concurrent runs, clears cleanly, and validates schema over MCP transport", async (t) => {
  const mcp = await connectMcpClient(t, {
    hubOptions: MCP_HUB_OPTS,
    clientName: "mcp-status-client",
  });
  const getStatus = () =>
    buildFeedbackState(mcp.hub.store, "status-art").status;

  await mcp.callToolJson("create_artifact", {
    id: "status-art",
    title: "Status Artifact",
    kind: "html",
    content: "<p>Initial</p>",
  });

  await mcp.callToolJson("set_status", {
    targetId: "status-art",
    runId: "builder",
    label: "Builder",
    text: "Compiling charts",
  });
  assert.equal(getStatus()?.state, "running");
  assert.equal(getStatus()?.text, "Compiling charts");

  await mcp.callToolJson("set_status", {
    targetId: "status-art",
    runId: "builder",
    text: "Charts ready",
    state: "done",
  });
  assert.equal(getStatus()?.state, "done");

  await mcp.callToolJson("set_status", { targetId: "status-art", text: null });
  assert.equal(getStatus(), undefined);

  for (const badArgs of [
    {
      targetId: "status-art",
      runId: "builder",
      state: "running",
      detail: "Wrong parameter name",
    },
    { targetId: "status-art", runId: "builder", state: "running" },
  ]) {
    const res = await mcp.client.callTool({
      name: "set_status",
      arguments: badArgs,
    });
    assert.equal(res.isError, true);
  }
});

void test("Automatic status milestones track read_feedback, update_artifact, reply_feedback, reply_thread, and never reopen spinner when pendingCount is 0", async (t) => {
  const env = await startHub(t, MCP_HUB_OPTS);
  const handlers = createToolHandlers({ hub: env.hub });
  await handlers.create_artifact({
    id: "milestone-art",
    title: "Milestone Artifact",
    kind: "html",
    content: "<p>v1</p>",
  });
  const assertStatus = (state: string | undefined, text?: string): void => {
    const st = buildFeedbackState(env.hub.store, "milestone-art").status;
    if (state === undefined) {
      assert.equal(st, undefined);
      return;
    }
    assert.ok(st);
    assert.equal(st.state, state);
    if (text !== undefined) assert.equal(st.text, text);
  };

  assert.equal(
    (await handlers.read_feedback({ targetId: "milestone-art" })).pendingCount,
    0,
  );
  assertStatus(undefined);

  const batch = env.hub.store.createFeedback("milestone-art", {
    revision: 1,
    summary: "Polish heading",
    items: [],
  });
  const pendingRead = await handlers.read_feedback({
    targetId: "milestone-art",
  });
  assert.equal(pendingRead.pendingCount, 1);
  const firstBlock = pendingRead.content[0];
  assert.ok(firstBlock && firstBlock.type === "text");
  assert.match(firstBlock.text, /Next:.*set_status/);
  assertStatus("running", "Read feedback");

  await delay(10);
  await handlers.update_artifact({ id: "milestone-art", content: "<p>v2</p>" });
  assertStatus("done", "Updated artifact");

  await handlers.reply_feedback({
    targetId: "milestone-art",
    batchId: batch.id,
    outcome: "updated",
    summary: "Updated heading",
  });
  assertStatus("done", "Replied to feedback");

  assert.equal(
    (await handlers.read_feedback({ targetId: "milestone-art" })).pendingCount,
    0,
  );
  assertStatus("done", "Replied to feedback");

  const thread = env.hub.store.createThread("milestone-art", {
    revision: 2,
    anchor: { type: "page" },
    author: "reviewer",
    text: "Why this spacing?",
  });
  await handlers.reply_thread({
    targetId: "milestone-art",
    threadId: thread.id,
    ack: true,
  });
  assertStatus("done", "Acknowledged");

  const repliedWithWaiting = await handlers.reply_thread({
    targetId: "milestone-art",
    threadId: thread.id,
    text: "Matches 8px grid",
    state: "waiting",
  });
  assert.equal(repliedWithWaiting.thread.state, "unread");
  assertStatus("done", "Replied to thread");

  const closedReply = await handlers.reply_thread({
    targetId: "milestone-art",
    threadId: thread.id,
    text: "Closing out.",
    state: "resolved",
  });
  assert.equal(closedReply.thread.state, "resolved");
});

void test("Send snapshots quiet reactions on included messages for read_feedback", async (t) => {
  const { hub, url } = await startHub(t, MCP_HUB_OPTS);
  const handlers = createToolHandlers({ hub });
  const targetId = "reactions";
  await handlers.create_artifact({
    id: targetId,
    title: "Review",
    kind: "html",
    content: "<p>Review</p>",
  });
  const thread = hub.store.createThread(targetId, {
    anchor: { type: "page" },
    author: "reviewer",
    text: "Ready?",
  });
  const first = thread.messages[0];
  assert.ok(first);
  hub.store.addThreadMessage(targetId, thread.id, {
    id: "reply",
    author: "agent",
    text: "Yes",
  });
  const base = `${url}/__pair/api/artifacts/${targetId}`;
  const headers = { Origin: url, "Content-Type": "application/json" };
  const react = (messageId: string, emoji: string) =>
    fetch(`${base}/threads/${thread.id}`, {
      method: "PATCH",
      headers,
      body: JSON.stringify({ toggleReaction: { messageId, emoji } }),
    });

  assert.equal((await react("missing", "👍")).status, 404);
  assert.equal((await react("reply", "invalid")).status, 400);
  assert.equal((await react(first.id, "🎉")).status, 200);
  assert.equal(hub.store.getThread(targetId, thread.id)?.state, "unread");
  for (const emoji of ["👍", "👀"]) {
    assert.equal((await react("reply", emoji)).status, 200);
  }
  const stored = buildFeedbackState(hub.store, targetId).threads[0];
  assert.ok(stored);
  assert.equal(stored.resolved, false);
  assert.equal(stored.unread, false);
  assert.deepEqual(stored.messages[1]?.reactions, ["👍", "👀"]);
  assert.equal(hub.store.listFeedback(targetId).length, 0);

  assert.equal(
    (
      await fetch(`${base}/submissions`, {
        method: "POST",
        headers,
        body: "{}",
      })
    ).status,
    201,
  );
  assert.equal((await react("reply", "👍")).status, 200);
  assert.deepEqual(
    hub.store.getThread(targetId, thread.id)?.messages[1]?.reactions,
    ["👀"],
  );
  const snapshot = (await handlers.read_feedback({ targetId })).batches[0]
    ?.threads?.[0];
  assert.equal(snapshot?.id, thread.id);
  assert.deepEqual(
    snapshot.messages.map((m) => [m.id, m.reactions]),
    [
      [first.id, ["🎉"]],
      ["reply", ["👍", "👀"]],
    ],
  );
});

void test("Send delivers open includeInReview threads with zero emoji reactions to read_feedback", async (t) => {
  const { hub, url } = await startHub(t, MCP_HUB_OPTS);
  const handlers = createToolHandlers({ hub });
  const targetId = "include-no-reactions";
  await handlers.create_artifact({
    id: targetId,
    title: "Review",
    kind: "html",
    content: "<p>Review</p>",
  });
  const base = `${url}/__pair/api/artifacts/${targetId}`;
  const headers = { Origin: url, "Content-Type": "application/json" };

  const includedThread = hub.store.createThread(targetId, {
    anchor: { type: "page" },
    author: "reviewer",
    text: "Keep this open thread in the review batch",
  });
  const excludedThread = hub.store.createThread(targetId, {
    anchor: { type: "page" },
    author: "reviewer",
    text: "Unchecked thread stays out",
  });
  assert.equal(
    (
      await fetch(`${base}/threads/${excludedThread.id}`, {
        method: "PATCH",
        headers,
        body: JSON.stringify({ includeInReview: false }),
      })
    ).status,
    200,
  );

  assert.equal(
    (
      await fetch(`${base}/submissions`, {
        method: "POST",
        headers,
        body: JSON.stringify({ summary: "Round 1" }),
      })
    ).status,
    201,
  );

  const firstRead = await handlers.read_feedback({ targetId });
  assert.equal(firstRead.batches.length, 1);
  assert.deepEqual(firstRead.batches[0]?.threads, [
    { id: includedThread.id, messages: [] },
  ]);

  // Submitting again with no new thread activity does not re-deliver the already-sent thread.
  assert.equal(
    (
      await fetch(`${base}/submissions`, {
        method: "POST",
        headers,
        body: JSON.stringify({ summary: "Round 2" }),
      })
    ).status,
    201,
  );
  const secondRead = await handlers.read_feedback({ targetId });
  assert.equal(secondRead.batches[1]?.threads, undefined);
});

void test("read_thread with threadId omits duplicate threads array and externalizes large inline reply media", async (t) => {
  const { hub } = await startHub(t, MCP_HUB_OPTS);
  const handlers = createToolHandlers({ hub });
  const targetId = "mcp-media-compact";
  await handlers.create_artifact({
    id: targetId,
    title: "Media Compact",
    kind: "html",
    content: "<p>Media</p>",
  });
  const thread = hub.store.createThread(targetId, {
    anchor: { type: "page" },
    author: "reviewer",
    text: "Show capture",
  });
  const mp4Bytes = Buffer.alloc(4096, 0x2a);
  const inlineHtml = `<video src="data:video/mp4;base64,${mp4Bytes.toString("base64")}"></video>`;

  const replied = await handlers.reply_thread({
    targetId,
    threadId: thread.id,
    text: "Attached capture",
    html: inlineHtml,
  });
  const writtenHtml = replied.thread.messages.at(-1)?.html ?? "";
  assert.equal(writtenHtml.includes("data:video/mp4;base64,"), false);
  assert.match(writtenHtml, /\/api\/uploads\/mcp-media-compact\/att-m-/);

  hub.store.addThreadMessage(targetId, thread.id, {
    author: "agent",
    text: "Legacy inline message",
    html: inlineHtml,
  });

  const single = await handlers.read_thread({
    targetId,
    threadId: thread.id,
  });
  assert.equal(single.threads, undefined);
  assert.ok(single.thread);
  assert.equal(single.thread.id, thread.id);
  const allHtml = single.thread.messages
    .map((m) => m.html)
    .filter((h): h is string => typeof h === "string");
  assert.equal(allHtml.length, 2);
  assert.equal(
    allHtml.some((h) => h.includes("data:video/mp4;base64,")),
    false,
  );
  assert.match(allHtml[1] ?? "", /\/api\/uploads\/mcp-media-compact\/att-m-/);
});
