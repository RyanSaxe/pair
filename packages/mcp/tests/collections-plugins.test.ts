import assert from "node:assert/strict";
import { realpathSync, writeFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import type {
  PairPlugin,
  PairPluginContext,
  PluginAfterToolEvent,
} from "@ryansaxe/pair-protocol";
import {
  createPairServer,
  loadMcpSettings,
  saveMcpSettings,
} from "@ryansaxe/pair-server";
import type { ExtendedPluginContext } from "@ryansaxe/pair-server";
import { findAgent } from "@ryansaxe/pair-wake";
import { z } from "zod";
import { createTempDir, startHub } from "../../../tests/helpers/hub.ts";
import { connectMcpClient } from "../../../tests/helpers/mcp.ts";
import {
  createToolHandlers,
  runPairMcpCli,
  startPairMcpCli,
} from "../src/index.ts";

function isExtendedContext(
  ctx: PairPluginContext,
): ctx is ExtendedPluginContext {
  return "registerRoute" in ctx && typeof ctx.registerRoute === "function";
}

function makeVersionPlugin(version: string, body: string): PairPlugin {
  return {
    id: "upgrade-plug",
    version,
    register(ctx) {
      if (!isExtendedContext(ctx)) return;
      ctx.registerRoute({
        method: "GET",
        prefix: "/v-check",
        handle: ({ res }) => {
          res.writeHead(200, { "Content-Type": "text/plain" });
          res.end(body);
          return true;
        },
      });
    },
  };
}

void test("generic create_collection, update_collection, list_collections, create_artifact(collectionId), unknown providerId fail-fast, and zero guidance on standalone targets", async (t) => {
  const env = await startHub(t, { prefix: "pair-mcp-col-" });
  const openedUrls: string[] = [];
  const handlers = createToolHandlers({
    hub: env.hub,
    openBrowserUrl: (url) => openedUrls.push(url),
    env: { ...process.env, PAIR_WAKE: undefined },
  });

  await assert.rejects(
    () =>
      handlers.create_collection({
        title: "Missing Plugin",
        providerId: "nonexistent-plugin",
      }),
    /Unknown collection providerId "nonexistent-plugin".*Loaded plugins: \(none\)/,
  );

  const created = await handlers.create_collection({
    id: "workspace-1",
    title: "Architecture Workspace",
    openBrowser: true,
    pages: [
      {
        id: "overview",
        title: "Overview",
        kind: "html",
        content: "<h1>Helios Gateway</h1><p>Initial architecture.</p>",
      },
    ],
    metadata: { owner: "platform" },
  });
  assert.equal(created.providerId, "collection");
  assert.equal(created.liveness, "live");
  assert.equal(created.pageCount, 1);
  assert.equal(created.openedBrowser, true);
  assert.equal(openedUrls.length, 1);
  assert.equal(created.guidance, undefined);

  // list_collections exposes collectionId and pages
  const listed = await handlers.list_collections({});
  const entry = listed.collections.find((c) => c.id === created.id);
  assert.ok(entry);
  assert.equal(entry.collectionId, created.id);
  assert.deepEqual(
    entry.pages.map((p) => p.id),
    ["overview"],
  );

  // Generic /s/:id renders fallback index page
  const genericPageRes = await fetch(created.url);
  assert.equal(genericPageRes.status, 200);
  const genericHtml = await genericPageRes.text();
  assert.match(genericHtml, /Architecture Workspace/);
  assert.match(genericHtml, /Overview/);

  // create_artifact with collectionId + pageId adds a TSX page and compiles via hub.tsxCompiler
  const pageArt = await handlers.create_artifact({
    collectionId: "workspace-1",
    pageId: "metrics",
    title: "Metrics Dashboard",
    kind: "tsx",
    content:
      'import { Page } from "@/ui"; export default function Metrics() { return <Page title="Metrics"><p>Latency ok.</p></Page>; }',
  });
  assert.equal(pageArt.collectionId, "workspace-1");
  assert.equal(pageArt.pageId, "metrics");
  assert.equal(pageArt.guidance, undefined);
  assert.equal(env.hub.store.getCollection("workspace-1")?.pages.length, 2);

  // update_artifact syncs back to the collection
  const updatedPage = await handlers.update_artifact({
    id: pageArt.id,
    title: "Metrics Dashboard v2",
    content:
      'import { Page } from "@/ui"; export default function Metrics() { return <Page title="Metrics v2"><p>Latency improved.</p></Page>; }',
  });
  assert.equal(updatedPage.revision, 2);
  assert.equal(updatedPage.collectionId, "workspace-1");
  assert.equal(updatedPage.guidance, undefined);

  // update_collection merges metadata
  const updatedCol = await handlers.update_collection({
    collectionId: "workspace-1",
    title: "Architecture Workspace v2",
    metadata: { status: "reviewed" },
  });
  assert.equal(updatedCol.title, "Architecture Workspace v2");
  assert.deepEqual(updatedCol.metadata, {
    owner: "platform",
    status: "reviewed",
  });
  assert.equal(updatedCol.guidance, undefined);

  const search = await handlers.search_all({ text: "Architecture" });
  assert.ok(search.hits.some((h) => h.document.targetId === "workspace-1"));

  // Standalone artifact gets ZERO guidance across lifecycle tools
  const standalone = await handlers.create_artifact({
    id: "plain-art",
    title: "Plain Chart",
    kind: "html",
    content: "<p>Chart</p>",
  });
  assert.equal(standalone.guidance, undefined);
  const fb = env.hub.store.createFeedback("plain-art", {
    revision: 1,
    summary: "Tweak axis",
    items: [],
  });
  assert.equal(
    (await handlers.read_feedback({ targetId: "plain-art" })).guidance,
    undefined,
  );
  assert.equal(
    (
      await handlers.reply_feedback({
        targetId: "plain-art",
        batchId: fb.id,
        outcome: "acknowledged",
      })
    ).guidance,
    undefined,
  );

  handlers.releaseLeases();
  assert.equal(env.hub.store.getTargetLiveness("workspace-1"), "offline");
});

void test("plugin-scoped afterTool injects guidance on all 8 tools for plugin collections while isolating standalone artifacts", async (t) => {
  const seenEvents: PluginAfterToolEvent[] = [];
  const demoPlugin: PairPlugin = {
    id: "demo-app",
    version: "1.2.3",
    namespace: "demo-app",
    register() {},
    afterTool(event) {
      seenEvents.push(event);
      return `demo-guidance:${event.tool}:${event.targetId}`;
    },
  };
  const env = await startHub(t, {
    prefix: "pair-mcp-aftertool-",
    plugins: [demoPlugin],
  });
  const handlers = createToolHandlers({ hub: env.hub });

  const art = await handlers.create_artifact({
    id: "standalone-1",
    title: "Standalone",
    kind: "html",
    content: "<p>Hello</p>",
  });
  assert.equal(art.guidance, undefined);
  assert.equal(seenEvents.length, 0);

  const col = await handlers.create_collection({
    id: "demo-col",
    title: "Demo Collection",
    providerId: "demo-app",
  });
  assert.equal(col.guidance, "demo-guidance:create_collection:demo-col");

  const colUp = await handlers.update_collection({
    collectionId: "demo-col",
    metadata: { step: 2 },
  });
  assert.equal(colUp.guidance, "demo-guidance:update_collection:demo-col");

  const page = await handlers.create_artifact({
    collectionId: "demo-col",
    pageId: "p1",
    title: "Page 1",
    kind: "html",
    content: "<p>v1</p>",
  });
  assert.equal(page.guidance, "demo-guidance:create_artifact:demo-col");

  const pageUp = await handlers.update_artifact({
    id: page.id,
    content: "<p>v2</p>",
  });
  assert.equal(pageUp.guidance, "demo-guidance:update_artifact:demo-col");

  const fb = env.hub.store.createFeedback("demo-col", {
    revision: 1,
    summary: "Check page 1",
    items: [],
  });
  const readFb = await handlers.read_feedback({ targetId: "demo-col" });
  assert.equal(readFb.guidance, "demo-guidance:read_feedback:demo-col");
  const textBlock = readFb.content[0];
  assert.ok(textBlock && textBlock.type === "text");
  assert.match(textBlock.text, /demo-guidance:read_feedback:demo-col/);

  await delay(10);
  await handlers.update_collection({
    collectionId: "demo-col",
    metadata: { step: 3 },
  });
  const replyFb = await handlers.reply_feedback({
    targetId: "demo-col",
    batchId: fb.id,
    outcome: "updated",
  });
  assert.equal(replyFb.guidance, "demo-guidance:reply_feedback:demo-col");

  const th = env.hub.store.createThread("demo-col", {
    revision: 1,
    anchor: { type: "page" },
    author: "reviewer",
    text: "Question?",
  });
  assert.equal(
    (await handlers.read_thread({ targetId: "demo-col", threadId: th.id }))
      .guidance,
    "demo-guidance:read_thread:demo-col",
  );
  assert.equal(
    (
      await handlers.reply_thread({
        targetId: "demo-col",
        threadId: th.id,
        text: "Answer.",
      })
    ).guidance,
    "demo-guidance:reply_thread:demo-col",
  );
});

void test("settings.json plugins fail fast on broken/duplicate plugins and pair-mcp plugin add/list/remove edits settings cleanly", async (t) => {
  const rootDir = createTempDir(t, "pair-mcp-plugins-");
  const stateDir = path.join(rootDir, "state");
  const configDir = path.join(rootDir, "config");

  const goodPluginPath = path.join(rootDir, "good-plugin.mjs");
  writeFileSync(
    goodPluginPath,
    `export function createPairAppPlugin() {
  return {
    id: "alpha-plug",
    version: "0.1.0",
    register(ctx) {
      if (typeof ctx.registerRoute === "function") {
        ctx.registerRoute({ prefix: "/alpha", handle: () => false });
      }
    },
  };
}\n`,
    "utf8",
  );
  const dupIdPluginPath = path.join(rootDir, "dup-id-plugin.mjs");
  writeFileSync(
    dupIdPluginPath,
    `export default () => ({ id: "alpha-plug", version: "0.2.0", register() {} });\n`,
    "utf8",
  );
  const dupPrefixPluginPath = path.join(rootDir, "dup-prefix-plugin.mjs");
  writeFileSync(
    dupPrefixPluginPath,
    `export default () => ({
  id: "beta-plug",
  version: "0.1.0",
  register(ctx) {
    if (typeof ctx.registerRoute === "function") {
      ctx.registerRoute({ prefix: "/alpha", handle: () => false });
    }
  },
});\n`,
    "utf8",
  );
  const missingPluginPath = path.join(rootDir, "does-not-exist.mjs");

  const cliEnv: NodeJS.ProcessEnv = {
    ...process.env,
    PAIR_HUB_PORT: "0",
    PAIR_CONFIG_DIR: configDir,
    PAIR_STATE_DIR: stateDir,
  };
  const runCli = async (args: string[]) => {
    const out: string[] = [];
    const err: string[] = [];
    const code = await runPairMcpCli(args, {
      env: cliEnv,
      configDir,
      stateDir,
      stdout: (l) => out.push(l),
      stderr: (l) => err.push(l),
    });
    return { code, out: out.join("\n"), err: err.join("\n") };
  };

  const listed = await runCli(["plugin", "list"]);
  assert.equal(listed.code, 0);
  assert.match(listed.out, /No plugins configured/);

  const broken = await runCli(["plugin", "add", missingPluginPath]);
  assert.equal(broken.code, 1);
  assert.match(broken.err, /Failed to load plugin/);
  assert.match(broken.err, /failed validation and was not saved/);
  assert.doesNotMatch(broken.err, /pair-mcp plugin remove/);

  // Relative ./good-plugin.mjs resolves to an absolute path in settings.json
  const prevCwd = process.cwd();
  process.chdir(rootDir);
  let added: Awaited<ReturnType<typeof runCli>>;
  try {
    added = await runCli(["plugin", "add", "./good-plugin.mjs"]);
  } finally {
    process.chdir(prevCwd);
  }
  assert.equal(added.code, 0);
  assert.match(added.out, /Added plugin/);
  const savedPlugins = loadMcpSettings({ configDir }).plugins;
  assert.equal(savedPlugins.length, 1);
  assert.equal(path.isAbsolute(savedPlugins[0] ?? ""), true);
  assert.equal(
    realpathSync(savedPlugins[0] ?? ""),
    realpathSync(goodPluginPath),
  );

  for (const [spec, pattern] of [
    [dupIdPluginPath, /Duplicate plugin id "alpha-plug"/],
    [dupPrefixPluginPath, /duplicate route prefix "\/alpha"/i],
  ] as const) {
    const res = await runCli(["plugin", "add", spec]);
    assert.equal(res.code, 1);
    assert.match(res.err, pattern);
    assert.match(res.err, /failed validation and was not saved/);
    assert.doesNotMatch(res.err, /pair-mcp plugin remove/);
  }

  saveMcpSettings({ plugins: [missingPluginPath] }, { configDir });
  const failingServer = createPairServer({
    port: 0,
    host: "127.0.0.1",
    stateDir,
    configDir,
    heartbeatMs: 0,
  });
  await assert.rejects(
    () => failingServer.listen(),
    /Failed to load plugin.*pair-mcp plugin remove/,
  );
  await failingServer.close();

  const removed = await runCli(["plugin", "remove", missingPluginPath]);
  assert.equal(removed.code, 0);
  assert.match(removed.out, /Removed plugin/);
  assert.deepEqual(loadMcpSettings({ configDir }).plugins, []);
});

void test("/health fingerprint triggers graceful hub restart on stale plugin set while preserving on-disk state", async (t) => {
  const pluginV1 = makeVersionPlugin("1.0.0", "v1");
  const pluginV2 = makeVersionPlugin("2.0.0", "v2");
  const env = await startHub(t, {
    prefix: "pair-mcp-upgrade-",
    plugins: [pluginV1],
  });

  env.hub.store.createArtifact({
    id: "persisted-before-upgrade",
    title: "Persisted Artifact",
    kind: "html",
    content: "<p>Still here after restart</p>",
  });

  const healthA = z
    .object({
      ok: z.literal(true),
      fingerprint: z.string(),
      plugins: z.array(z.string()),
    })
    .parse(await (await fetch(`${env.url}/health`)).json());
  assert.match(healthA.fingerprint, /upgrade-plug@1\.0\.0/);
  assert.equal(await (await fetch(`${env.url}/v-check`)).text(), "v1");

  // Graceful shutdown frees the port while preserving on-disk state
  const targetPort = env.hub.port;
  const shutdownRes = await fetch(`${env.url}/api/system/shutdown`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Origin: env.url },
    body: "{}",
  });
  assert.equal(shutdownRes.status, 200);
  await env.hub.close();

  // Re-booting onto v2 on the same port serves v2 and preserves on-disk state
  const [, transportV2] = InMemoryTransport.createLinkedPair();
  const upgraded = await startPairMcpCli({
    port: targetPort,
    host: "127.0.0.1",
    stateDir: env.stateDir,
    configDir: env.configDir,
    plugins: [pluginV2],
    loadSettingsPlugins: false,
    transport: transportV2,
  });
  env.onBeforeClose(() => upgraded.close());

  assert.equal(upgraded.attached, false);
  assert.equal(upgraded.restarted, false);
  assert.equal(await (await fetch(`${env.url}/v-check`)).text(), "v2");

  const healthB = z
    .object({ fingerprint: z.string() })
    .parse(await (await fetch(`${env.url}/health`)).json());
  assert.match(healthB.fingerprint, /upgrade-plug@2\.0\.0/);

  const artRes = await fetch(`${env.url}/a/persisted-before-upgrade`);
  assert.equal(artRes.status, 200);
  assert.match(await artRes.text(), /Still here after restart/);
});

void test("default XDG settings path matches between plugin add and startPairMcpCli, --version prints version, unknown args fail", async (t) => {
  const rootDir = createTempDir(t, "pair-mcp-cli-paths-");
  const stateDir = path.join(rootDir, "state");
  const pluginPath = path.join(rootDir, "xdg-plugin.mjs");
  writeFileSync(
    pluginPath,
    `export function createPairAppPlugin() { return { id: "xdg-plug", version: "1.0.0", register() {} }; }\n`,
    "utf8",
  );
  const env: NodeJS.ProcessEnv = {
    XDG_CONFIG_HOME: path.join(rootDir, "xdg-config"),
    XDG_STATE_HOME: stateDir,
    PAIR_HUB_PORT: "0",
    PAIR_WAKE: "off",
  };

  const verOut: string[] = [];
  assert.equal(
    await runPairMcpCli(["--version"], {
      env,
      stdout: (l) => verOut.push(l),
      stderr: () => undefined,
    }),
    0,
  );
  assert.match(verOut.join("\n"), /^\d+\.\d+\.\d+/);

  const badErr: string[] = [];
  assert.equal(
    await runPairMcpCli(["bogus"], {
      env,
      stdout: () => undefined,
      stderr: (l) => badErr.push(l),
    }),
    1,
  );
  assert.match(badErr.join("\n"), /Unknown command or option "bogus"/);

  assert.equal(
    await runPairMcpCli(["plugin", "add", pluginPath], {
      env,
      stdout: () => undefined,
      stderr: () => undefined,
    }),
    0,
  );
  const [, serverTransport] = InMemoryTransport.createLinkedPair();
  const started = await startPairMcpCli({
    port: 0,
    host: "127.0.0.1",
    stateDir,
    env,
    transport: serverTransport,
  });
  t.after(() => started.close());
  assert.equal(started.hub?.plugins.hasPlugin("xdg-plug"), true);
});

void test("collection partial updates preserve unchanged pages with round revisions, /s/:id redirects to first page, and replacePages replaces list", async (t) => {
  const env = await startHub(t, {
    prefix: "pair-mcp-outline-",
    overlayBundle: "window.__pairOverlayLoaded = true;",
  });
  const handlers = createToolHandlers({
    hub: env.hub,
    baseUrl: env.url,
    openBrowserUrl: () => {},
  });

  await handlers.create_collection({
    id: "rate-rfc",
    title: "Rate limits RFC",
    round: 1,
    pages: [
      { id: "proposal", title: "Proposal", content: "<h1>Proposal v1</h1>" },
      {
        id: "benchmarks",
        title: "Benchmarks",
        content: "<h1>Benchmarks v1</h1>",
      },
    ],
  });

  await handlers.update_collection({
    collectionId: "rate-rfc",
    round: 2,
    pages: [
      {
        id: "proposal",
        title: "Proposal",
        summary: "Switched to GCRA",
        content: "<h1>Proposal v2</h1>",
      },
    ],
  });

  const stored = env.hub.store.getCollection("rate-rfc");
  assert.deepEqual(
    stored?.pages.map((p) => p.id),
    ["proposal", "benchmarks"],
  );
  const proposalArt = env.hub.store.getArtifact("rate-rfc--proposal");
  assert.equal(proposalArt?.currentRevision, 2);
  assert.equal(proposalArt?.revisions[1]?.round, 2);
  assert.equal(proposalArt?.revisions[1]?.summary, "Switched to GCRA");

  const redirectRes = await fetch(`${env.url}/s/rate-rfc`, {
    redirect: "manual",
  });
  assert.equal(redirectRes.status, 302);
  assert.equal(redirectRes.headers.get("location"), "/s/rate-rfc/p/proposal");

  await handlers.update_collection({
    collectionId: "rate-rfc",
    round: 3,
    replacePages: true,
    pages: [
      { id: "proposal", title: "Proposal", content: "<h1>Proposal v3</h1>" },
    ],
  });
  assert.deepEqual(
    env.hub.store.getCollection("rate-rfc")?.pages.map((p) => p.id),
    ["proposal"],
  );

  // Removed page slug redirects browser navigation to the collection's first page
  const missingPageRes = await fetch(
    `${env.url}/s/rate-rfc/p/benchmarks?rev=1&foo=bar`,
    { redirect: "manual" },
  );
  assert.equal(missingPageRes.status, 302);
  assert.equal(
    missingPageRes.headers.get("location"),
    "/s/rate-rfc/p/proposal?foo=bar",
  );
  const missingJsonRes = await fetch(`${env.url}/s/rate-rfc/p/benchmarks`, {
    redirect: "manual",
    headers: { Accept: "application/json" },
  });
  assert.equal(missingJsonRes.status, 404);
  const missingSubRes = await fetch(
    `${env.url}/s/rate-rfc/p/benchmarks/data.json`,
    { redirect: "manual" },
  );
  assert.equal(missingSubRes.status, 404);
});

void test("create_artifact auto-registers Antigravity wake identity, reclaims dead PID, and preserves live sibling PID", async (t) => {
  const rootDir = createTempDir(t, "pair-mcp-wake-reg-");
  const stateDir = path.join(rootDir, "state");
  const procEnv: NodeJS.ProcessEnv = {
    PATH: process.env.PATH,
    HOME: process.env.HOME,
    PAIR_STATE_DIR: stateDir,
    ANTIGRAVITY_CONVERSATION_ID: "conv-wake-reg-123",
    ANTIGRAVITY_LS_ADDRESS: "127.0.0.1:45123",
    ANTIGRAVITY_CSRF_TOKEN: "csrf-secret-xyz",
    ANTIGRAVITY_AGENTAPI_EXE: "/usr/local/bin/agy-fake",
  };
  const env = await startHub(t, {
    host: "0.0.0.0",
    stateDir,
    configDir: path.join(rootDir, "config"),
    overlayBundle: "window.__pairOverlayLoaded = true;",
    env: procEnv,
  });
  assert.match(env.url, /^http:\/\/127\.0\.0\.1:\d+$/);
  const makeTools = () =>
    createToolHandlers({
      hub: env.hub,
      baseUrl: env.url,
      openBrowserUrl: () => {},
      env: procEnv,
    });

  await makeTools().create_artifact({
    id: "wake-art",
    title: "Wake Test Artifact",
    kind: "html",
    content: "<p>Hello</p>",
  });

  const artifact = env.hub.store.getArtifact("wake-art");
  assert.ok(artifact?.lease?.holderId);
  const registered = await findAgent(artifact.lease.holderId, {
    stateDir,
    env: procEnv,
  });
  assert.ok(registered, "Expected create_artifact to register wake identity");
  assert.equal(registered.identity.cli, "antigravity");
  assert.equal(registered.identity.conversationId, "conv-wake-reg-123");
  assert.equal(registered.identity.address, "127.0.0.1:45123");
  assert.equal(registered.identity.token, "csrf-secret-xyz");
  assert.equal(registered.identity.agentapi, "/usr/local/bin/agy-fake");

  // Expired dead-PID lease is reclaimed on startup
  env.hub.store.updateArtifact("wake-art", {
    lease: {
      ...artifact.lease,
      pid: 9_999_999,
      expiresAt: new Date(Date.now() - 60_000).toISOString(),
    },
  });
  assert.equal(env.hub.store.getTargetLiveness("wake-art"), "offline");
  makeTools();
  assert.equal(env.hub.store.getTargetLiveness("wake-art"), "live");
  assert.equal(env.hub.store.getArtifact("wake-art")?.lease?.pid, process.pid);

  // Live sibling PID is neither hijacked on startup nor cleared on release
  const otherLivePid = process.ppid;
  env.hub.store.updateArtifact("wake-art", {
    lease: {
      ...artifact.lease,
      pid: otherLivePid,
      expiresAt: new Date(Date.now() + 15 * 60_000).toISOString(),
    },
  });
  const sibling = makeTools();
  assert.equal(env.hub.store.getArtifact("wake-art")?.lease?.pid, otherLivePid);
  sibling.releaseLeases();
  assert.equal(env.hub.store.getTargetLiveness("wake-art"), "live");
  assert.equal(env.hub.store.getArtifact("wake-art")?.lease?.pid, otherLivePid);
});

void test("create_artifact and create_collection enforce 40-char page title and 60-char target title caps", async (t) => {
  const env = await startHub(t, { prefix: "pair-mcp-title-cap-" });
  const tools = createToolHandlers({
    hub: env.hub,
    baseUrl: env.url,
    openBrowserUrl: () => {},
  });

  await assert.rejects(
    () =>
      tools.create_artifact({
        title: "A".repeat(61),
        content: "<p>too long</p>",
      }),
    /at most 60 characters/i,
  );
  await assert.rejects(
    () =>
      tools.create_collection({
        title: "Valid collection",
        pages: [
          { id: "p1", title: "B".repeat(41), content: "<p>too long</p>" },
        ],
      }),
    /at most 40 characters/i,
  );
  await assert.rejects(
    () =>
      tools.create_artifact({
        collectionId: "col-1",
        pageId: "p1",
        title: "C".repeat(41),
        content: "<p>too long</p>",
      }),
    /at most 40 characters/i,
  );
});

void test("McpServer rejects unknown top-level keys with metadata hints and preserves strict JSON schemas", async (t) => {
  const mcp = await connectMcpClient(t, {
    hubOptions: { prefix: "pair-mcp-strict-keys-" },
    clientName: "strict-keys-client",
  });

  const listed = await mcp.client.listTools();
  const byName = new Map(listed.tools.map((tool) => [tool.name, tool]));
  for (const name of [
    "create_artifact",
    "update_artifact",
    "create_collection",
    "update_collection",
    "set_status",
    "get_component_reference",
  ]) {
    const tool = byName.get(name);
    assert.ok(tool, `Expected tool ${name} in tools/list`);
    assert.equal(tool.inputSchema.additionalProperties, false);
    assert.ok(
      Object.keys(tool.inputSchema.properties ?? {}).length > 0,
      `Expected non-empty properties schema for ${name}`,
    );
  }

  const readErrorText = (
    res: Awaited<ReturnType<typeof mcp.client.callTool>>,
  ): string => {
    assert.equal(res.isError, true, "Expected MCP tool error result");
    const blocks = z
      .array(z.object({ type: z.string(), text: z.string().optional() }))
      .parse(res.content);
    return blocks.map((b) => b.text ?? "").join("\n");
  };

  const createBad = await mcp.client.callTool({
    name: "create_collection",
    arguments: {
      id: "strict-col",
      title: "Strict Collection",
      proposals: [{ id: "p1" }],
      agreed: { items: [] },
      phase: "iterate",
    },
  });
  const createErr = readErrorText(createBad);
  assert.match(createErr, /proposals/);
  assert.match(createErr, /agreed/);
  assert.match(createErr, /phase/);
  assert.match(createErr, /metadata/i);
  assert.equal(mcp.hub.store.getCollection("strict-col"), null);

  await mcp.callToolJson("create_collection", {
    id: "strict-col",
    title: "Strict Collection",
    metadata: { phase: "iterate" },
  });

  const updateBad = await mcp.client.callTool({
    name: "update_collection",
    arguments: {
      collectionId: "strict-col",
      proposals: [{ id: "p2" }],
      phase: "review",
    },
  });
  const updateErr = readErrorText(updateBad);
  assert.match(updateErr, /proposals/);
  assert.match(updateErr, /phase/);
  assert.match(updateErr, /metadata/i);

  const artifactBad = await mcp.client.callTool({
    name: "create_artifact",
    arguments: {
      title: "Strict Artifact",
      content: "<p>ok</p>",
      unknownExtraKey: true,
    },
  });
  assert.match(readErrorText(artifactBad), /unknownExtraKey/);
});
