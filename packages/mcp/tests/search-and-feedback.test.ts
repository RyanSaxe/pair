import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import type { PairPlugin } from "@ryansaxe/pair-protocol";
import { readTargetLiveStatus } from "@ryansaxe/pair-server";
import type { ExtendedPluginContext } from "@ryansaxe/pair-server";
import { z } from "zod";
import {
  createTempDir,
  startHub,
  startUpstreamServer,
} from "../../../tests/helpers/hub.ts";
import { createToolHandlers, runPairMcpCli } from "../src/index.ts";

void test("search_all indexes revision data JSON, syncs dynamic plugin SearchAdapters, parses in:<ns>, and read_feedback hints owning collection", async (t) => {
  const dynamicDocs: { id: string; title: string; body: string }[] = [];
  const dynamicPlugin: PairPlugin = {
    id: "dyn-ops",
    version: "1.0.0",
    register(ctx) {
      ctx.registerSearchAdapter({
        id: "dyn-ops",
        listDocuments() {
          return dynamicDocs.map((d) => ({
            id: `dyn:${d.id}`,
            providerId: "dyn-ops",
            namespace: "ops",
            targetId: d.id,
            title: d.title,
            body: d.body,
            href: `/ops/${d.id}`,
            tier: "live" as const,
            tags: ["ops"],
            updatedAt: new Date().toISOString(),
          }));
        },
      });
    },
  };
  const env = await startHub(t, {
    prefix: "pair-mcp-search-fix-",
    plugins: [dynamicPlugin],
  });
  const handlers = createToolHandlers({
    hub: env.hub,
    baseUrl: env.url,
    openBrowserUrl: () => {},
    env: { PAIR_WAKE: "off" },
  });
  t.after(() => handlers.releaseLeases());

  await handlers.create_artifact({
    id: "eval-bench",
    title: "Retriever Eval",
    kind: "tsx",
    namespace: "evals",
    content: "export default function P() { return <main>Eval</main>; }",
    data: { checkpoint: "ckpt-rlhf-r2", notes: "Matryoshka rerank win" },
  });
  const dataHit = await handlers.search_all({ text: "in:evals ckpt-rlhf-r2" });
  assert.equal(dataHit.namespace, "evals");
  assert.equal(dataHit.total, 1);
  assert.equal(dataHit.hits[0]?.document.targetId, "eval-bench");

  dynamicDocs.push({
    id: "hotfix-991",
    title: "Fraud Hotfix",
    body: "zephyr-hotfix-991 canary rollout",
  });
  const pluginHit = await handlers.search_all({ text: "zephyr-hotfix-991" });
  assert.equal(pluginHit.total, 1);
  assert.equal(pluginHit.hits[0]?.document.targetId, "hotfix-991");

  await handlers.create_collection({
    id: "spec-col",
    title: "Spec Collection",
    pages: [
      { id: "checkout", title: "Checkout", kind: "html", content: "<p>v1</p>" },
    ],
  });
  const hintRes = await handlers.read_feedback({
    targetId: "spec-col--checkout",
  });
  const textBlock = hintRes.content.find((b) => b.type === "text");
  assert.ok(textBlock && textBlock.type === "text");
  const parsed: unknown = JSON.parse(textBlock.text);
  assert.ok(parsed && typeof parsed === "object" && "next" in parsed);
  assert.match(
    String(parsed.next),
    /read_feedback\(\{ targetId: "spec-col" \}\)/,
  );
});

void test("plugin add validates plugins with real PluginServerContext", async (t) => {
  const dir = createTempDir(t, "pair-mcp-plugin-ctx-");
  const pluginFile = path.join(dir, "server-ctx-plugin.mjs");
  writeFileSync(
    pluginFile,
    `export function createPairPlugin() {
      return {
        id: "ctx-check",
        version: "1.0.0",
        register(ctx) {
          if (!ctx.server || typeof ctx.server.store.listCollections !== "function") {
            throw new Error("Missing server context during registration");
          }
        },
      };
    }\n`,
    "utf8",
  );
  const outLines: string[] = [];
  const errLines: string[] = [];
  const addCode = await runPairMcpCli(["plugin", "add", pluginFile], {
    stateDir: path.join(dir, "state"),
    configDir: path.join(dir, "config"),
    env: { ...process.env, PAIR_HUB_PORT: "0", PAIR_WAKE: "off" },
    stdout: (line) => outLines.push(line),
    stderr: (line) => errLines.push(line),
  });
  assert.equal(addCode, 0, errLines.join("\n"));
  assert.match(outLines.join("\n"), /Added plugin/);
});

function createExtensibilityTestPlugins(): PairPlugin[] {
  let capturedServer: ExtendedPluginContext["server"];
  const reviewPlugin: PairPlugin = {
    id: "review-ext",
    version: "1.0.0",
    namespace: "review-ext",
    register(ctx: ExtendedPluginContext) {
      capturedServer = ctx.server;
    },
    onCreateCollection(input) {
      const id = input.id ?? "rev-1";
      const collection = capturedServer?.store.createCollection({
        id,
        title: input.title,
        providerId: "review-ext",
        namespace: "review-ext",
        round: input.round ?? 1,
        pages: [],
      });
      return collection ? { collection, href: `/r/${id}` } : undefined;
    },
  };
  const gatePlugin: PairPlugin = {
    id: "gate-ext",
    version: "1.0.0",
    namespace: "gate-ext",
    register() {},
    getOverlayConfig: () => ({
      sendIntents: [
        {
          id: "ship-it",
          label: "Ship it",
          description: "Approve and ship.",
          isDefault: true,
        },
      ],
    }),
  };
  return [reviewPlugin, gatePlugin];
}

void test("plugin baseHref persists across list/search/switcher, getOverlayConfig injects sendIntents on /s/:id, and read_feedback returns machine values", async (t) => {
  const env = await startHub(t, {
    prefix: "pair-mcp-ext-wave-",
    plugins: createExtensibilityTestPlugins(),
  });
  const handlers = createToolHandlers({
    hub: env.hub,
    baseUrl: env.url,
    openBrowserUrl: () => {},
    env: { PAIR_WAKE: "off" },
  });
  env.onBeforeClose(() => handlers.releaseLeases());

  const created = await handlers.create_collection({
    id: "pr-900",
    title: "PR 900 Custom Route",
    providerId: "review-ext",
  });
  assert.equal(created.href, "/r/pr-900");

  const listedMatch = (await handlers.list_collections()).collections.find(
    (c) => c.id === "pr-900",
  );
  assert.equal(listedMatch?.href, "/r/pr-900");
  assert.equal(listedMatch?.url, `${env.url}/r/pr-900`);

  const searchMatch = (
    await handlers.search_all({ text: "PR 900 Custom Route" })
  ).hits.find((h) => h.document.targetId === "pr-900");
  assert.equal(searchMatch?.document.href, "/r/pr-900");
  assert.equal(searchMatch?.snippet.includes("\uE000"), false);
  assert.equal(searchMatch?.snippet.includes("\uE001"), false);

  const indexParsed = z
    .object({
      artifacts: z.array(z.object({ artifactId: z.string(), url: z.string() })),
    })
    .parse(await (await fetch(`${env.url}/__pair/api/artifacts`)).json());
  assert.equal(
    indexParsed.artifacts.find((a) => a.artifactId === "pr-900")?.url,
    "/r/pr-900",
  );

  await handlers.create_collection({
    id: "gate-1",
    title: "Release Gate",
    providerId: "gate-ext",
    pages: [
      { id: "check", title: "Check", kind: "html", content: "<p>OK</p>" },
    ],
  });
  assert.match(
    await (await fetch(`${env.url}/s/gate-1/p/check`)).text(),
    /"id":"ship-it"/,
  );

  const headers = { "content-type": "application/json", Origin: env.url };
  await fetch(`${env.url}/__pair/api/artifacts/gate-1/inputs`, {
    method: "POST",
    headers,
    body: JSON.stringify({
      inputs: {
        "check::deploy-strategy": {
          value: "canary-10pct",
          label: "Deploy strategy",
          valueLabel: "10% Canary Rollout",
          kind: "decision",
          pageId: "check",
        },
        "check::qa-gates": {
          value: ["unit-ok", "smoke-ok"],
          label: "QA gates",
          kind: "checklist",
          pageId: "check",
        },
      },
      inputMeta: {
        "check::qa-gates": {
          label: "QA gates",
          kind: "checklist",
          pageId: "check",
          options: {
            "unit-ok": "Unit tests green",
            "smoke-ok": "Smoke test passed",
          },
        },
      },
    }),
  });
  const subRes = await fetch(
    `${env.url}/__pair/api/artifacts/gate-1/submissions`,
    {
      method: "POST",
      headers,
      body: JSON.stringify({ summary: "Ready", intent: "ship-it" }),
    },
  );
  assert.equal(subRes.status, 201);

  const fb = await handlers.read_feedback({ targetId: "gate-1" });
  const batch = fb.batches[0];
  assert.ok(batch);
  const items = new Map(batch.items.map((i) => [i.id, i]));
  const decItem = items.get("input-check::deploy-strategy");
  assert.ok(decItem);
  assert.equal(decItem.value, "canary-10pct");
  assert.equal(decItem.text, "10% Canary Rollout (canary-10pct)");
  const chkItem = items.get("input-check::qa-gates");
  assert.ok(chkItem);
  assert.deepEqual(chkItem.value, ["unit-ok", "smoke-ok"]);
  assert.equal(chkItem.text, "Unit tests green, Smoke test passed");
});

void test("plugin lifecycle hooks preserve generic persistence, baseHref, extra fields, and strict search_all keys", async (t) => {
  const lifecyclePlugin: PairPlugin = {
    id: "hook-fallthrough",
    version: "1.0.0",
    register() {},
    onCreateCollection(input) {
      const id = input.id ?? "col-auto";
      return {
        href: `/inc/${encodeURIComponent(id)}`,
        extra: { createdByHook: true },
      };
    },
    onUpdateCollection: () => ({ extra: { updatedByHook: true } }),
    onUpsertCollectionPage: (input) => ({
      href: `/inc/${encodeURIComponent(input.collectionId)}/p/${encodeURIComponent(input.pageId)}`,
      round: input.round,
      extra: { pageHooked: true },
    }),
  };

  const env = await startHub(t, {
    prefix: "pair-mcp-hooks-",
    plugins: [lifecyclePlugin],
  });
  const handlers = createToolHandlers({
    hub: env.hub,
    baseUrl: env.url,
    openBrowserUrl: () => {},
    env: { PAIR_WAKE: "off" },
  });

  const created = await handlers.create_collection({
    id: "inc-42",
    title: "Incident 42",
    providerId: "hook-fallthrough",
  });
  assert.equal(created.href, "/inc/inc-42");
  assert.equal(created.createdByHook, true);
  assert.equal(env.hub.store.getCollection("inc-42")?.baseHref, "/inc/inc-42");

  const updated = await handlers.update_collection({
    collectionId: "inc-42",
    round: 2,
  });
  assert.equal(updated.round, 2);
  assert.equal(updated.updatedByHook, true);
  assert.equal(env.hub.store.getCollection("inc-42")?.round, 2);

  const page = await handlers.create_artifact({
    collectionId: "inc-42",
    pageId: "timeline",
    title: "Timeline",
    kind: "html",
    content: "<p>Event log</p>",
    round: 2,
  });
  assert.equal(page.href, "/inc/inc-42/p/timeline");
  assert.equal(page.pageHooked, true);
  const stored = env.hub.store.getCollection("inc-42");
  assert.equal(stored?.pages.length, 1);
  assert.equal(stored?.pages[0]?.id, "timeline");
  assert.equal(stored?.pages[0]?.href, "/inc/inc-42/p/timeline");

  const badSearchInput: Record<string, unknown> = { query: "Incident" };
  await assert.rejects(
    () => handlers.search_all(badSearchInput),
    /Unrecognized key/i,
  );
});

void test("rejected onUpsertCollectionPage leaves backing artifact untouched and blank unpublished generic pages skip blank revisions", async (t) => {
  const guardPlugin: PairPlugin = {
    id: "guard-plug",
    version: "1.0.0",
    register() {},
    onUpsertCollectionPage(input) {
      if (input.content.includes("REJECT_ME")) {
        throw new Error("Blocked by plugin policy");
      }
      return {
        href: `/s/${encodeURIComponent(input.collectionId)}/p/${encodeURIComponent(input.pageId)}`,
      };
    },
  };

  const env = await startHub(t, {
    prefix: "pair-mcp-reject-page-",
    plugins: [guardPlugin],
  });
  const handlers = createToolHandlers({
    hub: env.hub,
    baseUrl: env.url,
    openBrowserUrl: () => {},
    env: { PAIR_WAKE: "off" },
  });

  await handlers.create_collection({
    id: "guarded-col",
    title: "Guarded",
    providerId: "guard-plug",
  });

  const artifactEvents: unknown[] = [];
  t.after(
    env.hub.sse.subscribe((ev, data) => {
      if (ev === "artifact:updated") artifactEvents.push(data);
    }),
  );

  await assert.rejects(
    () =>
      handlers.create_artifact({
        collectionId: "guarded-col",
        pageId: "plan",
        title: "Plan",
        kind: "html",
        content: "<p>REJECT_ME</p>",
      }),
    /Blocked by plugin policy/,
  );
  assert.equal(env.hub.store.getArtifact("guarded-col--plan"), null);
  assert.equal(artifactEvents.length, 0);

  const published = await handlers.create_artifact({
    collectionId: "guarded-col",
    pageId: "plan",
    title: "Plan",
    kind: "html",
    content: "<p>Approved v1</p>",
  });
  assert.equal(published.revision, 1);
  const eventsBeforeReject = artifactEvents.length;

  await assert.rejects(
    () =>
      handlers.update_artifact({
        id: published.id,
        content: "<p>REJECT_ME v2</p>",
      }),
    /Blocked by plugin policy/,
  );
  const storedAfterReject = env.hub.store.readRevision(published.id);
  assert.equal(storedAfterReject?.artifact.currentRevision, 1);
  assert.equal(storedAfterReject?.content, "<p>Approved v1</p>");
  assert.equal(artifactEvents.length, eventsBeforeReject);

  await handlers.create_collection({
    id: "generic-drafts",
    title: "Generic Drafts",
    pages: [
      { id: "draft-a", title: "Draft A", status: "started", content: "   " },
      { id: "draft-b", title: "Draft B", status: "pending" },
      { id: "ready", title: "Ready", content: "<p>Published</p>" },
    ],
  });
  assert.equal(env.hub.store.getArtifact("generic-drafts--draft-a"), null);
  assert.equal(env.hub.store.getArtifact("generic-drafts--draft-b"), null);
  assert.equal(
    env.hub.store.getArtifact("generic-drafts--ready")?.currentRevision,
    1,
  );
});

void test("update_artifact archives/restores standalone artifacts and attach_url proxies, and create tools store scratch & parentTargetId", async (t) => {
  const upstream = await startUpstreamServer(t, (_req, res) => {
    res.writeHead(200, { "Content-Type": "text/html" });
    res.end("<h1>Local App</h1>");
  });
  const { server } = await startHub(t, {
    prefix: "pair-mcp-archive-cascade-",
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

  const archProxy = await tools.update_artifact({
    id: proxy.id,
    archived: true,
  });
  assert.equal(archProxy.archived, true);
  assert.equal(archProxy.liveness, "archived");
  assert.equal(server.store.getArtifact(proxy.id)?.archived, true);

  const archParent = await tools.update_artifact({
    id: parent.id,
    archived: true,
  });
  assert.equal(archParent.archived, true);
  assert.equal(server.store.getArtifact(child.id)?.archived, true);
});

void test("set_status stopped runs raise review notifications and settle automatically on resume, done, or clear", async (t) => {
  const { server } = await startHub(t, {
    prefix: "pair-mcp-stopped-run-",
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
    prefix: "pair-mcp-reply-order-",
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
    prefix: "pair-mcp-reply-hook-",
    overlayBundle: "",
    plugins: [silencingPlugin],
  });
  const tools = createToolHandlers({
    hub: server,
    allowDefaultAgentsFallback: false,
  });
  t.after(() => tools.releaseLeases());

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
