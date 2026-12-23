import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import type { PairPlugin } from "@ryansaxe/pair-protocol";
import {
  createPairServer,
  type ExtendedPluginContext,
} from "@ryansaxe/pair-server";
import { z } from "zod";
import { createToolHandlers, runPairMcpCli } from "../src/index.ts";

void test("search_all indexes revision data JSON, syncs dynamic plugin SearchAdapters, parses in:<ns>, and read_feedback hints owning collection", async (t) => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "pair-mcp-search-fix-"));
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
  const hub = createPairServer({
    port: 0,
    host: "127.0.0.1",
    stateDir: path.join(dir, "state"),
    configDir: path.join(dir, "config"),
    heartbeatMs: 0,
    plugins: [dynamicPlugin],
    loadSettingsPlugins: false,
  });
  const bound = await hub.listen();
  t.after(async () => {
    await hub.close();
    rmSync(dir, { recursive: true, force: true });
  });

  const handlers = createToolHandlers({
    hub,
    baseUrl: bound.url,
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
  const dir = mkdtempSync(path.join(os.tmpdir(), "pair-mcp-plugin-ctx-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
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
    getOverlayConfig() {
      return {
        sendIntents: [
          {
            id: "ship-it",
            label: "Ship it",
            description: "Approve and ship.",
            isDefault: true,
          },
        ],
      };
    },
  };
  return [reviewPlugin, gatePlugin];
}

void test("plugin baseHref persists across list/search/switcher, getOverlayConfig injects sendIntents on /s/:id, and read_feedback returns machine values", async (t) => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "pair-mcp-ext-wave-"));

  const hub = createPairServer({
    port: 0,
    host: "127.0.0.1",
    stateDir: path.join(dir, "state"),
    configDir: path.join(dir, "config"),
    heartbeatMs: 0,
    plugins: createExtensibilityTestPlugins(),
    loadSettingsPlugins: false,
  });
  const bound = await hub.listen();
  const handlers = createToolHandlers({
    hub,
    baseUrl: bound.url,
    openBrowserUrl: () => {},
    env: { PAIR_WAKE: "off" },
  });
  t.after(async () => {
    handlers.releaseLeases();
    await hub.close();
    rmSync(dir, {
      recursive: true,
      force: true,
      maxRetries: 5,
      retryDelay: 50,
    });
  });

  const created = await handlers.create_collection({
    id: "pr-900",
    title: "PR 900 Custom Route",
    providerId: "review-ext",
  });
  assert.equal(created.href, "/r/pr-900");

  const listed = await handlers.list_collections();
  const listedMatch = listed.collections.find((c) => c.id === "pr-900");
  assert.ok(listedMatch);
  assert.equal(listedMatch.href, "/r/pr-900");
  assert.equal(listedMatch.url, `${bound.url}/r/pr-900`);

  const searchRes = await handlers.search_all({ text: "PR 900 Custom Route" });
  const searchMatch = searchRes.hits.find(
    (h) => h.document.targetId === "pr-900",
  );
  assert.ok(searchMatch);
  assert.equal(searchMatch.document.href, "/r/pr-900");

  const indexParsed = z
    .object({
      artifacts: z.array(z.object({ artifactId: z.string(), url: z.string() })),
    })
    .parse(await (await fetch(`${bound.url}/__pair/api/artifacts`)).json());
  const switcherMatch = indexParsed.artifacts.find(
    (a) => a.artifactId === "pr-900",
  );
  assert.ok(switcherMatch);
  assert.equal(switcherMatch.url, "/r/pr-900");

  await handlers.create_collection({
    id: "gate-1",
    title: "Release Gate",
    providerId: "gate-ext",
    pages: [
      { id: "check", title: "Check", kind: "html", content: "<p>OK</p>" },
    ],
  });
  const pageHtml = await (await fetch(`${bound.url}/s/gate-1/p/check`)).text();
  assert.match(pageHtml, /"id":"ship-it"/);

  const headers = { "content-type": "application/json", Origin: bound.url };
  await fetch(`${bound.url}/__pair/api/artifacts/gate-1/inputs`, {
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
    `${bound.url}/__pair/api/artifacts/gate-1/submissions`,
    {
      method: "POST",
      headers,
      body: JSON.stringify({ summary: "Ready", intent: "ship-it" }),
    },
  );
  assert.equal(subRes.status, 201);

  const fb = await handlers.read_feedback({ targetId: "gate-1" });
  const items = new Map((fb.batches[0]?.items ?? []).map((i) => [i.id, i]));
  const decItem = items.get("input-check::deploy-strategy");
  assert.equal(decItem?.value, "canary-10pct");
  assert.equal(decItem?.text, "10% Canary Rollout (canary-10pct)");

  const chkItem = items.get("input-check::qa-gates");
  assert.deepEqual(chkItem?.value, ["unit-ok", "smoke-ok"]);
  assert.equal(chkItem?.text, "Unit tests green, Smoke test passed");
});

void test("plugin lifecycle hooks preserve generic persistence, baseHref, extra fields, and strict search_all keys", async (t) => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "pair-mcp-hooks-"));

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
    onUpdateCollection() {
      return { extra: { updatedByHook: true } };
    },
    onUpsertCollectionPage(input) {
      return {
        href: `/inc/${encodeURIComponent(input.collectionId)}/p/${encodeURIComponent(input.pageId)}`,
        round: input.round,
        extra: { pageHooked: true },
      };
    },
  };

  const hub = createPairServer({
    port: 0,
    host: "127.0.0.1",
    stateDir: path.join(dir, "state"),
    configDir: path.join(dir, "config"),
    plugins: [lifecyclePlugin],
    loadSettingsPlugins: false,
    heartbeatMs: 0,
  });
  const bound = await hub.listen();
  t.after(async () => {
    await hub.close();
    rmSync(dir, {
      recursive: true,
      force: true,
      maxRetries: 5,
      retryDelay: 50,
    });
  });

  const handlers = createToolHandlers({
    hub,
    baseUrl: bound.url,
    openBrowserUrl: () => {},
    env: { PAIR_WAKE: "off" },
  });

  // onCreateCollection fallthrough still persists baseHref and returns extra
  const created = await handlers.create_collection({
    id: "inc-42",
    title: "Incident 42",
    providerId: "hook-fallthrough",
  });
  assert.equal(created.href, "/inc/inc-42");
  assert.equal(created.createdByHook, true);
  assert.equal(hub.store.getCollection("inc-42")?.baseHref, "/inc/inc-42");

  // onUpdateCollection without returned collection still applies generic store update + extra
  const updated = await handlers.update_collection({
    collectionId: "inc-42",
    round: 2,
  });
  assert.equal(updated.round, 2);
  assert.equal(updated.updatedByHook, true);
  assert.equal(hub.store.getCollection("inc-42")?.round, 2);

  // onUpsertCollectionPage without manual store write still links collection.pages + returns extra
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
  const stored = hub.store.getCollection("inc-42");
  assert.equal(stored?.pages.length, 1);
  assert.equal(stored?.pages[0]?.id, "timeline");
  assert.equal(stored?.pages[0]?.href, "/inc/inc-42/p/timeline");

  // search_all rejects unknown keys like `query` instead of silently returning all docs
  const badSearchInput: Record<string, unknown> = { query: "Incident" };
  await assert.rejects(
    () => handlers.search_all(badSearchInput),
    /Unrecognized key/i,
  );
});

void test("rejected onUpsertCollectionPage leaves backing artifact untouched and blank unpublished generic pages skip blank revisions", async (t) => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "pair-mcp-reject-page-"));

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

  const hub = createPairServer({
    port: 0,
    host: "127.0.0.1",
    stateDir: path.join(dir, "state"),
    configDir: path.join(dir, "config"),
    plugins: [guardPlugin],
    loadSettingsPlugins: false,
    heartbeatMs: 0,
  });
  const bound = await hub.listen();
  t.after(async () => {
    await hub.close();
    rmSync(dir, {
      recursive: true,
      force: true,
      maxRetries: 5,
      retryDelay: 50,
    });
  });

  const handlers = createToolHandlers({
    hub,
    baseUrl: bound.url,
    openBrowserUrl: () => {},
    env: { PAIR_WAKE: "off" },
  });

  await handlers.create_collection({
    id: "guarded-col",
    title: "Guarded",
    providerId: "guard-plug",
  });

  const artifactEvents: unknown[] = [];
  const unsub = hub.sse.subscribe((ev, data) => {
    if (ev === "artifact:updated") artifactEvents.push(data);
  });
  t.after(unsub);

  // Rejected create_artifact(collectionId) must not create backing artifact or broadcast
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
  assert.equal(hub.store.getArtifact("guarded-col--plan"), null);
  assert.equal(artifactEvents.length, 0);

  // Valid publish creates revision 1; rejected update_artifact must keep revision 1 untouched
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
  const storedAfterReject = hub.store.readRevision(published.id);
  assert.equal(storedAfterReject?.artifact.currentRevision, 1);
  assert.equal(storedAfterReject?.content, "<p>Approved v1</p>");
  assert.equal(artifactEvents.length, eventsBeforeReject);

  // Generic collection with blank started/pending page skips creating a blank backing artifact
  await handlers.create_collection({
    id: "generic-drafts",
    title: "Generic Drafts",
    pages: [
      { id: "draft-a", title: "Draft A", status: "started", content: "   " },
      { id: "draft-b", title: "Draft B", status: "pending" },
      { id: "ready", title: "Ready", content: "<p>Published</p>" },
    ],
  });
  assert.equal(hub.store.getArtifact("generic-drafts--draft-a"), null);
  assert.equal(hub.store.getArtifact("generic-drafts--draft-b"), null);
  assert.equal(
    hub.store.getArtifact("generic-drafts--ready")?.currentRevision,
    1,
  );
});
