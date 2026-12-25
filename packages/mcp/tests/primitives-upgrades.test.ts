import assert from "node:assert/strict";
import test from "node:test";
import type {
  PairPlugin,
  PluginThreadCreatedInput,
  PluginThreadRepliedInput,
  PluginThreadResolvedInput,
} from "@ryansaxe/pair-protocol";
import { z } from "zod";
import {
  extractOverlayConfig,
  openSseProbe,
  startHub,
  startUpstreamServer,
} from "../../../tests/helpers/hub.ts";
import { createToolHandlers } from "../src/index.ts";

const OutlinePagesSchema = z.object({
  pages: z.array(z.object({ id: z.string() })),
});

void test("MCP update_artifact supports data-only updates in place, broadcasts SSE for standalone and collection pages, and rejects invalid inputs", async (t) => {
  const env = await startHub(t, {
    prefix: "pair-mcp-data-only-",
    env: { PAIR_WAKE: "off" },
    overlayBundle: "window.__pairOverlayLoaded = true;",
  });
  const handlers = createToolHandlers({
    hub: env.hub,
    env: { ...process.env, PAIR_WAKE: "off" },
  });

  // Standalone TSX artifact with initial data.
  const created = await handlers.create_artifact({
    id: "live-dash",
    title: "Live Dashboard",
    kind: "tsx",
    content:
      'import { Page } from "@/ui"; export default function Dash() { return <Page title="Live"><p>Metrics</p></Page>; }',
    data: { requests: 10 },
  });
  assert.equal(created.revision, 1);

  // Rejects when content, data, and archived are all omitted.
  await assert.rejects(
    () => handlers.update_artifact({ id: "live-dash" }),
    /at least one of .*content.*data.*archived/,
  );

  // Rejects data-only update on kind: "url" proxy artifact.
  const upstream = await startUpstreamServer(t);
  const attached = await handlers.attach_url({
    id: "live-proxy",
    title: "Proxy App",
    url: upstream.url,
  });
  await assert.rejects(
    () => handlers.update_artifact({ id: attached.id, data: { x: 1 } }),
    /live URL proxy/,
  );

  // Subscribe to overlay SSE and run data-only update_artifact.
  const artProbe = await openSseProbe(
    `${env.url}/__pair/api/artifacts/live-dash/events`,
    t,
  );
  await artProbe.waitForEvent("snapshot");

  const dataOnlyRes = await handlers.update_artifact({
    id: "live-dash",
    data: { requests: 42, healthy: true },
  });
  assert.equal(dataOnlyRes.revision, 1);
  assert.equal(dataOnlyRes.dataOnly, true);
  assert.ok(dataOnlyRes.updatedAt);
  assert.equal(dataOnlyRes.dataUrl, `${env.url}/a/live-dash/data.json`);

  const artEvent = await artProbe.waitForEvent("artifact_data_updated");
  assert.deepEqual(artEvent.json, {
    type: "artifact_data_updated",
    targetId: "live-dash",
    artifactId: "live-dash",
    revision: 1,
    updatedAt: dataOnlyRes.updatedAt,
  });

  const dataRes = await fetch(`${env.url}/a/live-dash/data.json`);
  assert.equal(dataRes.status, 200);
  assert.equal(dataRes.headers.get("cache-control"), "no-store");
  assert.deepEqual(await dataRes.json(), { requests: 42, healthy: true });

  // Collection page data-only update broadcasts to both the artifact and the owning collection with pageId.
  await handlers.create_collection({
    id: "metrics-col",
    title: "Metrics Workspace",
    pages: [
      {
        id: "overview",
        title: "Overview",
        kind: "html",
        content: "<main><h1>Overview</h1></main>",
      },
    ],
  });
  const colProbe = await openSseProbe(
    `${env.url}/__pair/api/artifacts/metrics-col/events`,
    t,
  );
  await colProbe.waitForEvent("snapshot");

  const pageDataRes = await handlers.update_artifact({
    id: "metrics-col--overview",
    data: { latencyMs: 12 },
  });
  assert.equal(pageDataRes.revision, 1);
  assert.equal(pageDataRes.dataOnly, true);
  assert.equal(pageDataRes.collectionId, "metrics-col");
  assert.equal(pageDataRes.pageId, "overview");
  assert.equal(
    pageDataRes.dataUrl,
    `${env.url}/s/metrics-col/p/overview/data.json`,
  );

  const colEvent = await colProbe.waitForEvent("artifact_data_updated");
  assert.deepEqual(colEvent.json, {
    type: "artifact_data_updated",
    targetId: "metrics-col",
    artifactId: "metrics-col--overview",
    pageId: "overview",
    revision: 1,
    updatedAt: pageDataRes.updatedAt,
  });
});

void test("MCP create_collection and update_collection support kind: url pages alongside tsx pages with full proxying", async (t) => {
  const upstream1 = await startUpstreamServer(t, (_req, res) => {
    res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
    res.end(
      '<!doctype html><html><body><h1>Upstream V1</h1><a href="/next">Next</a></body></html>',
    );
  });
  const upstream2 = await startUpstreamServer(t, (_req, res) => {
    res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
    res.end(
      '<!doctype html><html><body><h1>Upstream V2</h1><a href="/v2">V2</a></body></html>',
    );
  });

  const env = await startHub(t, {
    prefix: "pair-mcp-url-col-",
    env: { PAIR_WAKE: "off" },
    overlayBundle: "window.__pairOverlayLoaded = true;",
  });
  const handlers = createToolHandlers({
    hub: env.hub,
    env: { ...process.env, PAIR_WAKE: "off" },
  });

  // Rejects invalid/non-http URL for kind: "url" collection page.
  await assert.rejects(
    () =>
      handlers.create_collection({
        id: "bad-url-col",
        title: "Bad URL Col",
        pages: [
          {
            id: "broken",
            title: "Broken",
            kind: "url",
            content: "ftp://127.0.0.1:9000",
          },
        ],
      }),
    /protocol "ftp:" is not supported|Invalid URL/,
  );

  // Create collection with both a tsx page and a kind: "url" page.
  const created = await handlers.create_collection({
    id: "combo-col",
    title: "Combo Workspace",
    pages: [
      {
        id: "spec",
        title: "Spec",
        kind: "tsx",
        content:
          'import { Page } from "@/ui"; export default function Spec() { return <Page title="Spec"><p>Details</p></Page>; }',
      },
      {
        id: "preview",
        title: "Live Preview",
        kind: "url",
        url: upstream1.url,
      },
    ],
  });
  assert.equal(created.pageCount, 2);

  // Verify proxied page renders upstream V1, rewrites root-relative href, and includes Outline with both pages.
  const v1Res = await fetch(`${env.url}/s/combo-col/p/preview`);
  assert.equal(v1Res.status, 200);
  const v1Html = await v1Res.text();
  assert.match(v1Html, /<h1>Upstream V1<\/h1>/);
  assert.match(v1Html, /href="\/s\/combo-col\/p\/preview\/next"/);
  const cfg = extractOverlayConfig(v1Html);
  assert.equal(cfg.proxyOrigin, upstream1.url);
  assert.deepEqual(
    OutlinePagesSchema.parse(cfg.outline).pages.map((p) => p.id),
    ["spec", "preview"],
  );

  // Update the existing kind: "url" page to upstream2 without hitting the attach_url guard.
  const updated = await handlers.update_collection({
    collectionId: "combo-col",
    pages: [
      {
        id: "preview",
        title: "Live Preview V2",
        kind: "url",
        url: upstream2.url,
      },
    ],
  });
  assert.equal(updated.pageCount, 2);

  const v2Res = await fetch(`${env.url}/s/combo-col/p/preview`);
  assert.equal(v2Res.status, 200);
  const v2Html = await v2Res.text();
  assert.match(v2Html, /<h1>Upstream V2<\/h1>/);
  assert.match(v2Html, /href="\/s\/combo-col\/p\/preview\/v2"/);
  assert.equal(extractOverlayConfig(v2Html).proxyOrigin, upstream2.url);
});

void test("MCP ask_user and reply_thread fire PairPlugin thread lifecycle hooks and tolerate hook errors", async (t) => {
  const createdEvents: PluginThreadCreatedInput[] = [];
  const repliedEvents: PluginThreadRepliedInput[] = [];
  const resolvedEvents: PluginThreadResolvedInput[] = [];
  let shouldThrow = false;

  const hookPlugin: PairPlugin = {
    id: "mcp-thread-hooks",
    register() {},
    onThreadCreated(input) {
      createdEvents.push(input);
      if (shouldThrow) throw new Error("ask hook failed");
    },
    onThreadReplied(input) {
      repliedEvents.push(input);
      if (shouldThrow) throw new Error("reply hook failed");
    },
    onThreadResolved(input) {
      resolvedEvents.push(input);
      if (shouldThrow) throw new Error("resolve hook failed");
    },
  };

  const env = await startHub(t, {
    prefix: "pair-mcp-thread-hooks-",
    env: { PAIR_WAKE: "off" },
    plugins: [hookPlugin],
  });
  const handlers = createToolHandlers({
    hub: env.hub,
    env: { ...process.env, PAIR_WAKE: "off" },
  });

  env.hub.store.createCollection({
    id: "mcp-hook-col",
    title: "MCP Hooked",
    providerId: "mcp-thread-hooks",
    pages: [],
  });

  // ask_user fires onThreadCreated.
  const asked = await handlers.ask_user({
    targetId: "mcp-hook-col",
    question: "Should we ship this?",
    openBrowser: false,
  });
  assert.equal(createdEvents.length, 1);
  assert.equal(createdEvents[0]?.targetId, "mcp-hook-col");
  assert.equal(createdEvents[0]?.collection?.id, "mcp-hook-col");
  assert.equal(createdEvents[0]?.thread.id, asked.threadId);
  assert.equal(createdEvents[0]?.message.text, "Should we ship this?");

  // reply_thread fires onThreadReplied (and not onThreadResolved when staying open).
  await handlers.reply_thread({
    targetId: "mcp-hook-col",
    threadId: asked.threadId,
    text: "Adding details",
  });
  assert.equal(repliedEvents.length, 1);
  assert.equal(repliedEvents[0]?.message.text, "Adding details");
  assert.equal(resolvedEvents.length, 0);

  // reply_thread with state: "resolved" fires both onThreadReplied and onThreadResolved({ resolved: true }).
  await handlers.reply_thread({
    targetId: "mcp-hook-col",
    threadId: asked.threadId,
    text: "All settled",
    state: "resolved",
  });
  assert.equal(repliedEvents.length, 2);
  assert.equal(resolvedEvents.length, 1);
  assert.equal(resolvedEvents[0]?.resolved, true);

  // Throwing hooks do not break ask_user or reply_thread persistence.
  shouldThrow = true;
  const asked2 = await handlers.ask_user({
    targetId: "mcp-hook-col",
    question: "Second question",
    openBrowser: false,
  });
  assert.ok(env.hub.store.getThread("mcp-hook-col", asked2.threadId));
  const replied2 = await handlers.reply_thread({
    targetId: "mcp-hook-col",
    threadId: asked2.threadId,
    text: "Answer persists",
  });
  assert.equal(replied2.thread.messages.length, 2);
});
