import assert from "node:assert/strict";
import test from "node:test";
import type { PairPlugin } from "@ryansaxe/pair-protocol";
import { createToolHandlers } from "@ryansaxe/pair-mcp";
import { readTargetLiveStatus } from "@ryansaxe/pair-server";
import { startHub, startUpstreamServer } from "../../../tests/helpers/hub.ts";

void test("update_artifact archives/restores standalone artifacts and attach_url proxies, and create tools store scratch & parentTargetId", async (t) => {
  const upstream = await startUpstreamServer(t, (_req, res) => {
    res.writeHead(200, { "Content-Type": "text/html" });
    res.end("<h1>Local App</h1>");
  });
  const { server } = await startHub(t, {
    prefix: "pair-mcp-r29-archive-",
    overlayBundle: "",
  });
  const tools = createToolHandlers({
    hub: server,
    allowDefaultAgentsFallback: false,
  });
  t.after(() => tools.releaseLeases());

  const parent = await tools.create_artifact({
    id: "parent-art",
    title: "Parent",
    kind: "html",
    content: "<p>Parent</p>",
  });
  const child = await tools.create_artifact({
    id: "child-probe",
    title: "Child Probe",
    kind: "html",
    content: "<p>Probe</p>",
    scratch: true,
    parentTargetId: parent.id,
  });
  const proxy = await tools.attach_url({
    id: "local-dev",
    title: "Local Dev",
    url: upstream.url,
    scratch: true,
    parentTargetId: parent.id,
  });

  assert.equal(server.store.getArtifact(child.id)?.scratch, true);
  assert.equal(server.store.getArtifact(child.id)?.parentTargetId, parent.id);
  assert.equal(server.store.getArtifact(proxy.id)?.scratch, true);

  // Archiving an attach_url proxy via update_artifact succeeds without content/data.
  const archProxy = await tools.update_artifact({
    id: proxy.id,
    archived: true,
  });
  assert.equal(archProxy.archived, true);
  assert.equal(archProxy.liveness, "archived");
  assert.equal(server.store.getArtifact(proxy.id)?.archived, true);

  // Archiving the parent cascades to child-probe.
  const archParent = await tools.update_artifact({
    id: parent.id,
    archived: true,
  });
  assert.equal(archParent.archived, true);
  assert.equal(server.store.getArtifact(child.id)?.archived, true);
});

void test("set_status stopped runs raise review notifications and settle automatically on resume, done, or clear", async (t) => {
  const { server } = await startHub(t, {
    prefix: "pair-mcp-r29-stopped-",
    overlayBundle: "",
  });
  const tools = createToolHandlers({
    hub: server,
    allowDefaultAgentsFallback: false,
  });
  t.after(() => tools.releaseLeases());

  await tools.create_artifact({
    id: "stop-doc",
    title: "Stop Doc",
    kind: "html",
    content: "<p>Doc</p>",
  });

  await tools.set_status({
    targetId: "stop-doc",
    runId: "load-test",
    label: "Load test",
    state: "error",
    text: "Need VPN access",
  });
  const afterError = server.indexDb.listNotifications();
  assert.equal(afterError.unreadCount, 1);
  const stoppedNotif = afterError.items.find(
    (n) => n.category === "stopped-run",
  );
  assert.equal(stoppedNotif?.title, "Stopped: Load test");
  assert.equal(stoppedNotif?.attention, "review");
  assert.equal(stoppedNotif?.groupKey, "run:load-test");
  assert.equal(stoppedNotif?.statusLabel, "Stopped");

  // Clearing the run settles the stopped-run notification automatically.
  await tools.set_status({
    targetId: "stop-doc",
    runId: "load-test",
    text: null,
  });
  const afterClear = server.indexDb.listNotifications();
  assert.equal(afterClear.unreadCount, 0);
  const settled = afterClear.items.find((n) => n.id === stoppedNotif?.id);
  assert.equal(settled?.attention, "quiet");
  assert.equal(settled?.unread, false);
});

void test("reply_thread broadcasts thread:updated before progress:updated with run already persisted as done", async (t) => {
  const { server } = await startHub(t, {
    prefix: "pair-mcp-r29-atomic-",
    overlayBundle: "",
  });
  const tools = createToolHandlers({
    hub: server,
    allowDefaultAgentsFallback: false,
  });
  t.after(() => tools.releaseLeases());

  await tools.create_artifact({
    id: "atomic-doc",
    title: "Atomic Doc",
    kind: "html",
    content: "<p>Doc</p>",
  });
  const thread = server.store.createThread("atomic-doc", {
    anchor: { type: "page" },
    author: "reviewer",
    text: "Does this morph?",
  });

  for (const mode of ["text", "ack"] as const) {
    await tools.set_status({
      targetId: "atomic-doc",
      threadId: thread.id,
      state: "running",
      text: "Checking...",
    });
    const events: { readonly name: string; readonly runState?: string }[] = [];
    const unsubscribe = server.sse.subscribe((name) => {
      if (name === "thread:updated" || name === "progress:updated") {
        const run = readTargetLiveStatus(server.store, "atomic-doc").runs[
          `thread:${thread.id}`
        ];
        events.push({ name, runState: run?.state });
      }
    });
    if (mode === "text") {
      await tools.reply_thread({
        targetId: "atomic-doc",
        threadId: thread.id,
        text: "Yes, in one frame.",
      });
    } else {
      await tools.reply_thread({
        targetId: "atomic-doc",
        threadId: thread.id,
        ack: true,
      });
    }
    unsubscribe();
    assert.deepEqual(
      events.map((e) => e.name),
      ["thread:updated", "progress:updated"],
    );
    assert.equal(events[0]?.runState, "done");
  }
});

void test("reply_feedback uses leading sentence by default and delegates notification decisions to plugin hook", async (t) => {
  const silencingPlugin: PairPlugin = {
    id: "custom-quiet",
    register: () => undefined,
    shouldNotifyFeedbackReply: (ctx) =>
      ctx.outcome === "acknowledged"
        ? { notify: false }
        : {
            notify: true,
            title: "Custom lead",
            statusLabel: "Answered",
            groupKey: ctx.batch.groupKey,
          },
  };
  const { server } = await startHub(t, {
    prefix: "pair-mcp-r29-reply-",
    overlayBundle: "",
    plugins: [silencingPlugin],
  });
  const tools = createToolHandlers({
    hub: server,
    allowDefaultAgentsFallback: false,
  });
  t.after(() => tools.releaseLeases());

  // Default artifact without plugin override uses leading sentence as title.
  await tools.create_artifact({
    id: "plain-doc",
    title: "Plain Doc",
    kind: "html",
    content: "<p>Doc</p>",
  });
  const batch1 = server.store.createFeedback("plain-doc", {
    revision: 1,
    summary: "Quick question",
    items: [],
  });
  await tools.reply_feedback({
    targetId: "plain-doc",
    batchId: batch1.id,
    outcome: "answered",
    text: "Keep the existing retry cap. Details below.",
  });
  const plainNotif = server.indexDb
    .listNotifications()
    .items.find((n) => n.targetId === "plain-doc");
  assert.equal(plainNotif?.title, "Keep the existing retry cap.");

  // Plugin-owned collection delegates silencing and custom metadata.
  await tools.create_collection({
    id: "plug-col",
    title: "Plug Col",
    providerId: "custom-quiet",
  });
  const ackBatch = server.store.createFeedback("plug-col", {
    revision: 1,
    summary: "Ack me",
    items: [],
  });
  await tools.reply_feedback({
    targetId: "plug-col",
    batchId: ackBatch.id,
    outcome: "acknowledged",
    text: "Got it.",
  });
  assert.equal(
    server.indexDb
      .listNotifications()
      .items.some((n) => n.targetId === "plug-col"),
    false,
  );

  const ansBatch = server.store.createFeedback("plug-col", {
    revision: 1,
    groupKey: "work:item-1",
    summary: "Question",
    items: [],
  });
  await tools.reply_feedback({
    targetId: "plug-col",
    batchId: ansBatch.id,
    outcome: "answered",
    text: "Here is the answer.",
  });
  const plugNotif = server.indexDb
    .listNotifications()
    .items.find((n) => n.targetId === "plug-col");
  assert.equal(plugNotif?.title, "Custom lead");
  assert.equal(plugNotif?.groupKey, "work:item-1");
  assert.equal(plugNotif?.statusLabel, "Answered");
});
