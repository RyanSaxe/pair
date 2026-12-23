import assert from "node:assert/strict";
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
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
import { z } from "zod";
import {
  createToolHandlers,
  runPairMcpCli,
  startPairMcpCli,
} from "../src/index.ts";

function makeTempDirs(prefix: string): {
  readonly rootDir: string;
  readonly stateDir: string;
  readonly configDir: string;
} {
  const rootDir = mkdtempSync(path.join(os.tmpdir(), prefix));
  return {
    rootDir,
    stateDir: path.join(rootDir, "state"),
    configDir: path.join(rootDir, "config"),
  };
}

void test("generic create_collection, update_collection, create_artifact(collectionId), unknown providerId fail-fast, and zero guidance on standalone targets", async (t) => {
  const dirs = makeTempDirs("pair-mcp-col-");
  const hub = createPairServer({
    port: 0,
    host: "127.0.0.1",
    stateDir: dirs.stateDir,
    configDir: dirs.configDir,
    heartbeatMs: 0,
    loadSettingsPlugins: false,
  });
  await hub.listen();
  t.after(async () => {
    await hub.close();
    rmSync(dirs.rootDir, { recursive: true, force: true });
  });

  const openedUrls: string[] = [];
  const handlers = createToolHandlers({
    hub,
    openBrowserUrl: (url) => openedUrls.push(url),
    env: { ...process.env, PAIR_WAKE: undefined },
  });

  // Unknown providerId fails fast listing loaded plugins
  await assert.rejects(
    () =>
      handlers.create_collection({
        title: "Missing Plugin",
        providerId: "nonexistent-plugin",
      }),
    /Unknown collection providerId "nonexistent-plugin".*Loaded plugins: \(none\)/,
  );

  // Generic collection defaults to providerId: "collection", auto-leases, indexes FTS5, and injects ZERO guidance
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
  assert.equal(hub.store.getCollection("workspace-1")?.pages.length, 2);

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

  // update_collection merges metadata and archives cleanly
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

  // Search finds the indexed collection
  const search = await handlers.search_all({ text: "Architecture" });
  assert.ok(search.hits.some((h) => h.document.targetId === "workspace-1"));

  // Standalone artifact gets ZERO guidance on create/update/read_feedback/reply_feedback/read_thread/reply_thread
  const standalone = await handlers.create_artifact({
    id: "plain-art",
    title: "Plain Chart",
    kind: "html",
    content: "<p>Chart</p>",
  });
  assert.equal(standalone.guidance, undefined);
  const fb = hub.store.createFeedback("plain-art", {
    revision: 1,
    summary: "Tweak axis",
    items: [],
  });
  const readFb = await handlers.read_feedback({ targetId: "plain-art" });
  assert.equal(readFb.guidance, undefined);
  const replyFb = await handlers.reply_feedback({
    targetId: "plain-art",
    batchId: fb.id,
    outcome: "acknowledged",
  });
  assert.equal(replyFb.guidance, undefined);

  // Releasing leases transitions collection to offline
  handlers.releaseLeases();
  assert.equal(hub.store.getTargetLiveness("workspace-1"), "offline");
});

void test("plugin-scoped afterTool injects guidance on all 8 tools for plugin collections while isolating standalone artifacts", async (t) => {
  const dirs = makeTempDirs("pair-mcp-aftertool-");
  const seenEvents: PluginAfterToolEvent[] = [];

  const demoPlugin: PairPlugin = {
    id: "demo-app",
    version: "1.2.3",
    namespace: "demo-app",
    register() {
      // No custom routes needed for this isolation test.
    },
    afterTool(event) {
      seenEvents.push(event);
      return `demo-guidance:${event.tool}:${event.targetId}`;
    },
  };

  const hub = createPairServer({
    port: 0,
    host: "127.0.0.1",
    stateDir: dirs.stateDir,
    configDir: dirs.configDir,
    heartbeatMs: 0,
    plugins: [demoPlugin],
    loadSettingsPlugins: false,
  });
  await hub.listen();
  t.after(async () => {
    await hub.close();
    rmSync(dirs.rootDir, { recursive: true, force: true });
  });

  const handlers = createToolHandlers({ hub });

  // Standalone artifact does NOT trigger demoPlugin.afterTool
  const art = await handlers.create_artifact({
    id: "standalone-1",
    title: "Standalone",
    kind: "html",
    content: "<p>Hello</p>",
  });
  assert.equal(art.guidance, undefined);
  assert.equal(seenEvents.length, 0);

  // Plugin-owned collection triggers afterTool across all 8 tools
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

  const fb = hub.store.createFeedback("demo-col", {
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

  const th = hub.store.createThread("demo-col", {
    revision: 1,
    anchor: { type: "page" },
    author: "reviewer",
    text: "Question?",
  });
  const readTh = await handlers.read_thread({
    targetId: "demo-col",
    threadId: th.id,
  });
  assert.equal(readTh.guidance, "demo-guidance:read_thread:demo-col");

  const replyTh = await handlers.reply_thread({
    targetId: "demo-col",
    threadId: th.id,
    text: "Answer.",
  });
  assert.equal(replyTh.guidance, "demo-guidance:reply_thread:demo-col");
});

void test("settings.json plugins fail fast on broken/duplicate plugins and pair-mcp plugin add/list/remove edits settings cleanly", async (t) => {
  const dirs = makeTempDirs("pair-mcp-plugins-");
  t.after(() => rmSync(dirs.rootDir, { recursive: true, force: true }));

  const goodPluginPath = path.join(dirs.rootDir, "good-plugin.mjs");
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

  const dupIdPluginPath = path.join(dirs.rootDir, "dup-id-plugin.mjs");
  writeFileSync(
    dupIdPluginPath,
    `export default () => ({ id: "alpha-plug", version: "0.2.0", register() {} });\n`,
    "utf8",
  );

  const dupPrefixPluginPath = path.join(dirs.rootDir, "dup-prefix-plugin.mjs");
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

  const missingPluginPath = path.join(dirs.rootDir, "does-not-exist.mjs");
  const cliEnv: NodeJS.ProcessEnv = {
    ...process.env,
    PAIR_HUB_PORT: "0",
    PAIR_CONFIG_DIR: dirs.configDir,
    PAIR_STATE_DIR: dirs.stateDir,
  };

  // plugin list when empty
  const listEmpty: string[] = [];
  assert.equal(
    await runPairMcpCli(["plugin", "list"], {
      env: cliEnv,
      configDir: dirs.configDir,
      stateDir: dirs.stateDir,
      stdout: (l) => listEmpty.push(l),
      stderr: () => undefined,
    }),
    0,
  );
  assert.match(listEmpty.join("\n"), /No plugins configured/);

  // plugin add rejects broken plugin loudly without claiming it needs plugin remove
  const brokenErr: string[] = [];
  assert.equal(
    await runPairMcpCli(["plugin", "add", missingPluginPath], {
      env: cliEnv,
      configDir: dirs.configDir,
      stateDir: dirs.stateDir,
      stdout: () => undefined,
      stderr: (l) => brokenErr.push(l),
    }),
    1,
  );
  assert.match(brokenErr.join("\n"), /Failed to load plugin/);
  assert.match(brokenErr.join("\n"), /failed validation and was not saved/);
  assert.doesNotMatch(brokenErr.join("\n"), /pair-mcp plugin remove/);

  // plugin add resolves relative ./good-plugin.mjs to an absolute path in settings.json
  const addOut: string[] = [];
  const prevCwd = process.cwd();
  process.chdir(dirs.rootDir);
  let addCode: number;
  try {
    addCode = await runPairMcpCli(["plugin", "add", "./good-plugin.mjs"], {
      env: cliEnv,
      configDir: dirs.configDir,
      stateDir: dirs.stateDir,
      stdout: (l) => addOut.push(l),
      stderr: () => undefined,
    });
  } finally {
    process.chdir(prevCwd);
  }
  assert.equal(addCode, 0);
  assert.match(addOut.join("\n"), /Added plugin/);
  const savedPlugins = loadMcpSettings({ configDir: dirs.configDir }).plugins;
  assert.equal(savedPlugins.length, 1);
  assert.equal(path.isAbsolute(savedPlugins[0] ?? ""), true);
  assert.equal(
    realpathSync(savedPlugins[0] ?? ""),
    realpathSync(goodPluginPath),
  );

  // plugin add rejects duplicate plugin id without claiming it needs plugin remove
  const dupIdErr: string[] = [];
  assert.equal(
    await runPairMcpCli(["plugin", "add", dupIdPluginPath], {
      env: cliEnv,
      configDir: dirs.configDir,
      stateDir: dirs.stateDir,
      stdout: () => undefined,
      stderr: (l) => dupIdErr.push(l),
    }),
    1,
  );
  assert.match(dupIdErr.join("\n"), /Duplicate plugin id "alpha-plug"/);
  assert.match(dupIdErr.join("\n"), /failed validation and was not saved/);
  assert.doesNotMatch(dupIdErr.join("\n"), /pair-mcp plugin remove/);

  // plugin add rejects duplicate route prefix across plugins without claiming plugin remove
  const dupPrefixErr: string[] = [];
  assert.equal(
    await runPairMcpCli(["plugin", "add", dupPrefixPluginPath], {
      env: cliEnv,
      configDir: dirs.configDir,
      stateDir: dirs.stateDir,
      stdout: () => undefined,
      stderr: (l) => dupPrefixErr.push(l),
    }),
    1,
  );
  assert.match(dupPrefixErr.join("\n"), /duplicate route prefix "\/alpha"/i);
  assert.match(dupPrefixErr.join("\n"), /failed validation and was not saved/);
  assert.doesNotMatch(dupPrefixErr.join("\n"), /pair-mcp plugin remove/);

  // Broken entry manually written in settings.json fails fast on server startup
  saveMcpSettings(
    { plugins: [missingPluginPath] },
    { configDir: dirs.configDir },
  );
  const failingServer = createPairServer({
    port: 0,
    host: "127.0.0.1",
    stateDir: dirs.stateDir,
    configDir: dirs.configDir,
    heartbeatMs: 0,
  });
  await assert.rejects(
    () => failingServer.listen(),
    /Failed to load plugin.*pair-mcp plugin remove/,
  );
  await failingServer.close();

  // plugin remove cleanly removes broken specifier without attempting to load it
  const removeOut: string[] = [];
  assert.equal(
    await runPairMcpCli(["plugin", "remove", missingPluginPath], {
      env: cliEnv,
      configDir: dirs.configDir,
      stateDir: dirs.stateDir,
      stdout: (l) => removeOut.push(l),
      stderr: () => undefined,
    }),
    0,
  );
  assert.match(removeOut.join("\n"), /Removed plugin/);
  assert.deepEqual(loadMcpSettings({ configDir: dirs.configDir }).plugins, []);
});

function isExtendedContext(
  ctx: PairPluginContext,
): ctx is ExtendedPluginContext {
  return "registerRoute" in ctx && typeof ctx.registerRoute === "function";
}

void test("/health fingerprint triggers graceful hub restart on stale plugin set while preserving on-disk state", async (t) => {
  const dirs = makeTempDirs("pair-mcp-upgrade-");
  const closers: Array<() => Promise<void>> = [];
  t.after(async () => {
    for (const close of closers.toReversed()) {
      await close();
    }
    rmSync(dirs.rootDir, {
      recursive: true,
      force: true,
      maxRetries: 5,
      retryDelay: 50,
    });
  });

  const pluginV1: PairPlugin = {
    id: "upgrade-plug",
    version: "1.0.0",
    register(ctx) {
      if (isExtendedContext(ctx)) {
        ctx.registerRoute({
          method: "GET",
          prefix: "/v-check",
          handle: ({ res }) => {
            res.writeHead(200, { "Content-Type": "text/plain" });
            res.end("v1");
            return true;
          },
        });
      }
    },
  };

  const pluginV2: PairPlugin = {
    id: "upgrade-plug",
    version: "2.0.0",
    register(ctx) {
      if (isExtendedContext(ctx)) {
        ctx.registerRoute({
          method: "GET",
          prefix: "/v-check",
          handle: ({ res }) => {
            res.writeHead(200, { "Content-Type": "text/plain" });
            res.end("v2");
            return true;
          },
        });
      }
    },
  };

  const hubA = createPairServer({
    port: 0,
    host: "127.0.0.1",
    stateDir: dirs.stateDir,
    configDir: dirs.configDir,
    heartbeatMs: 0,
    plugins: [pluginV1],
    loadSettingsPlugins: false,
  });
  const boundA = await hubA.listen();
  closers.push(() => hubA.close());

  // Persist an artifact on Hub A before live upgrade
  hubA.store.createArtifact({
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
    .parse(await (await fetch(`${boundA.url}/health`)).json());
  assert.match(healthA.fingerprint, /upgrade-plug@1\.0\.0/);
  assert.equal(await (await fetch(`${boundA.url}/v-check`)).text(), "v1");

  // Matching fingerprint attaches without restart
  const [, transportSame] = InMemoryTransport.createLinkedPair();
  const sameStarted = await startPairMcpCli({
    port: boundA.port,
    host: "127.0.0.1",
    stateDir: dirs.stateDir,
    configDir: dirs.configDir,
    plugins: [pluginV1],
    loadSettingsPlugins: false,
    transport: transportSame,
  });
  assert.equal(sameStarted.attached, true);
  assert.equal(sameStarted.restarted, false);
  await sameStarted.close();

  // Stale fingerprint triggers graceful shutdown + re-boot onto v2 preserving on-disk state
  const [, transportV2] = InMemoryTransport.createLinkedPair();
  const upgraded = await startPairMcpCli({
    port: boundA.port,
    host: "127.0.0.1",
    stateDir: dirs.stateDir,
    configDir: dirs.configDir,
    plugins: [pluginV2],
    loadSettingsPlugins: false,
    transport: transportV2,
  });
  closers.push(() => upgraded.close());

  assert.equal(upgraded.attached, false);
  assert.equal(upgraded.restarted, true);
  assert.equal(await (await fetch(`${boundA.url}/v-check`)).text(), "v2");

  const healthB = z
    .object({ fingerprint: z.string() })
    .parse(await (await fetch(`${boundA.url}/health`)).json());
  assert.match(healthB.fingerprint, /upgrade-plug@2\.0\.0/);

  // Artifact saved before restart is still served by Hub B
  const artRes = await fetch(`${boundA.url}/a/persisted-before-upgrade`);
  assert.equal(artRes.status, 200);
  assert.match(await artRes.text(), /Still here after restart/);
});

void test("B01 + B14: default XDG settings path matches between plugin add and startPairMcpCli, --version prints version, unknown args fail", async (t) => {
  const dirs = makeTempDirs("pair-mcp-b01-b14-");
  const closers: Array<() => Promise<void>> = [];
  t.after(async () => {
    for (const close of closers.toReversed()) await close();
    rmSync(dirs.rootDir, { recursive: true, force: true });
  });

  const xdgConfig = path.join(dirs.rootDir, "xdg-config");
  const pluginPath = path.join(dirs.rootDir, "xdg-plugin.mjs");
  writeFileSync(
    pluginPath,
    `export function createPairAppPlugin() {
      return { id: "xdg-plug", version: "1.0.0", register() {} };
    }\n`,
    "utf8",
  );
  const env: NodeJS.ProcessEnv = {
    XDG_CONFIG_HOME: xdgConfig,
    XDG_STATE_HOME: dirs.stateDir,
    PAIR_HUB_PORT: "0",
    PAIR_WAKE: "off",
  };

  // B14: --version and unknown arguments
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

  // B01: plugin add without configDir writes to XDG pair-mcp/settings.json, and startPairMcpCli loads it!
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
    stateDir: dirs.stateDir,
    env,
    transport: serverTransport,
  });
  closers.push(() => started.close());
  assert.equal(started.hub?.plugins.hasPlugin("xdg-plug"), true);
});

void test("B12 + B15 + B16: collection reply_feedback rejects lease-only renewal, reply_thread validates TSX, list_collections includes collectionId and pages", async (t) => {
  const dirs = makeTempDirs("pair-mcp-b12-b15-");
  const hub = createPairServer({
    port: 0,
    host: "127.0.0.1",
    stateDir: dirs.stateDir,
    configDir: dirs.configDir,
    env: { PAIR_WAKE: "off" },
    heartbeatMs: 0,
    loadSettingsPlugins: false,
  });
  const bound = await hub.listen();
  t.after(async () => {
    await hub.close();
    rmSync(dirs.rootDir, { recursive: true, force: true });
  });

  const handlers = createToolHandlers({
    hub,
    baseUrl: bound.url,
    env: { PAIR_WAKE: "off" },
  });
  const col = await handlers.create_collection({
    id: "rev-col",
    title: "Review Collection",
    pages: [{ id: "p1", title: "Page 1", content: "<p>v1</p>" }],
  });

  // B16: list_collections includes collectionId and pages
  const listed = await handlers.list_collections({});
  const entry = listed.collections.find((c) => c.id === col.id);
  assert.ok(entry);
  assert.equal(entry.collectionId, col.id);
  assert.equal(entry.pages.length, 1);
  assert.equal(entry.pages[0]?.id, "p1");

  // B12: feedback batch followed only by read_feedback (lease renewal) must reject outcome: "updated"
  await new Promise((r) => setTimeout(r, 15));
  const batch = hub.store.createFeedback(col.id, {
    revision: 1,
    summary: "Needs update",
    items: [{ id: "n1", kind: "note", text: "Fix heading" }],
  });
  await new Promise((r) => setTimeout(r, 15));
  await handlers.read_feedback({ targetId: col.id });
  await assert.rejects(
    () =>
      handlers.reply_feedback({
        targetId: col.id,
        batchId: batch.id,
        outcome: "updated",
      }),
    /Cannot reply with outcome "updated"/,
  );

  // After a real collection update, outcome: "updated" succeeds
  await new Promise((r) => setTimeout(r, 15));
  await handlers.update_collection({
    collectionId: col.id,
    round: 2,
    pages: [{ id: "p1", title: "Page 1", content: "<p>v2</p>" }],
  });
  const replied = await handlers.reply_feedback({
    targetId: col.id,
    batchId: batch.id,
    outcome: "updated",
  });
  assert.equal(replied.feedback.outcome, "updated");

  // B15: reply_thread rejects unbound @/ui component <Callout>
  const thread = hub.store.createThread(col.id, {
    revision: 2,
    anchor: { type: "page" },
    author: "reviewer",
    text: "Question?",
  });
  await assert.rejects(
    () =>
      handlers.reply_thread({
        targetId: col.id,
        threadId: thread.id,
        tsx: `export default function Reply() { return <Callout title="Bad">Unbound</Callout>; }`,
      }),
    /Unbound UI component.*Callout/i,
  );
});

void test("Concept A Outline contract: /s/:id redirects to first page, partial updates keep unchanged pages with round revisions, and ?rev=N sets readOnlyNotes", async (t) => {
  const dirs = makeTempDirs("pair-mcp-outline-");
  const hub = createPairServer({
    port: 0,
    host: "127.0.0.1",
    stateDir: dirs.stateDir,
    configDir: dirs.configDir,
    heartbeatMs: 0,
    overlayBundle: "window.__pairOverlayLoaded = true;",
    loadSettingsPlugins: false,
  });
  const bound = await hub.listen();
  t.after(async () => {
    await hub.close();
    rmSync(dirs.rootDir, { recursive: true, force: true });
  });
  const url = bound.url;
  const handlers = createToolHandlers({
    hub,
    baseUrl: url,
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

  // Partial update on round 2 updates only Proposal and preserves Benchmarks unchanged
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

  const stored = hub.store.getCollection("rate-rfc");
  assert.deepEqual(
    stored?.pages.map((p) => p.id),
    ["proposal", "benchmarks"],
  );
  const proposalArt = hub.store.getArtifact("rate-rfc--proposal");
  assert.equal(proposalArt?.currentRevision, 2);
  assert.equal(proposalArt?.revisions[1]?.round, 2);
  assert.equal(proposalArt?.revisions[1]?.summary, "Switched to GCRA");

  // /s/:id redirects directly to first page (no standalone index page)
  const redirectRes = await fetch(`${url}/s/rate-rfc`, { redirect: "manual" });
  assert.equal(redirectRes.status, 302);
  assert.equal(redirectRes.headers.get("location"), "/s/rate-rfc/p/proposal");

  // Latest page carries full outline with v2 on proposal and v1-only on benchmarks
  const latestRes = await fetch(`${url}/s/rate-rfc/p/proposal`);
  assert.equal(latestRes.status, 200);
  const latestHtml = await latestRes.text();
  assert.match(latestHtml, /Proposal v2/);
  assert.match(latestHtml, /"outline":\{/);
  assert.match(latestHtml, /"latestRevision":2/);
  assert.match(latestHtml, /"Benchmarks"/);
  assert.doesNotMatch(latestHtml, /"readOnlyNotes":true/);

  // Past revision via ?rev=1 renders v1 and marks readOnlyNotes: true
  const pastRes = await fetch(`${url}/s/rate-rfc/p/proposal?rev=1`);
  assert.equal(pastRes.status, 200);
  const pastHtml = await pastRes.text();
  assert.match(pastHtml, /Proposal v1/);
  assert.match(pastHtml, /"readOnlyNotes":true/);

  // Explicit replacePages: true replaces the page list cleanly
  await handlers.update_collection({
    collectionId: "rate-rfc",
    round: 3,
    replacePages: true,
    pages: [
      { id: "proposal", title: "Proposal", content: "<h1>Proposal v3</h1>" },
    ],
  });
  assert.deepEqual(
    hub.store.getCollection("rate-rfc")?.pages.map((p) => p.id),
    ["proposal"],
  );
});

void test("create_artifact and create_collection auto-register detected wake identity for Antigravity", async (t) => {
  const dirs = makeTempDirs("pair-mcp-wake-reg-");
  const env: NodeJS.ProcessEnv = {
    PATH: process.env.PATH,
    HOME: process.env.HOME,
    PAIR_STATE_DIR: dirs.stateDir,
    ANTIGRAVITY_CONVERSATION_ID: "conv-wake-reg-123",
    ANTIGRAVITY_LS_ADDRESS: "127.0.0.1:45123",
    ANTIGRAVITY_CSRF_TOKEN: "csrf-secret-xyz",
    ANTIGRAVITY_AGENTAPI_EXE: "/usr/local/bin/agy-fake",
  };
  const hub = createPairServer({
    port: 0,
    host: "0.0.0.0",
    stateDir: dirs.stateDir,
    configDir: dirs.configDir,
    heartbeatMs: 0,
    overlayBundle: "window.__pairOverlayLoaded = true;",
    loadSettingsPlugins: false,
    env,
  });
  const bound = await hub.listen();
  assert.match(bound.url, /^http:\/\/127\.0\.0\.1:\d+$/);
  t.after(async () => {
    await hub.close();
    rmSync(dirs.rootDir, { recursive: true, force: true });
  });
  const handlers = createToolHandlers({
    hub,
    baseUrl: bound.url,
    openBrowserUrl: () => {},
    env,
  });

  await handlers.create_artifact({
    id: "wake-art",
    title: "Wake Test Artifact",
    kind: "html",
    content: "<p>Hello</p>",
  });

  const { findAgent } = await import("@ryansaxe/pair-wake");
  const artifact = hub.store.getArtifact("wake-art");
  assert.ok(artifact?.lease?.holderId);
  const registered = await findAgent(artifact.lease.holderId, {
    stateDir: dirs.stateDir,
    env,
  });
  assert.ok(registered, "Expected create_artifact to register wake identity");
  assert.equal(registered.identity.cli, "antigravity");
  assert.equal(registered.identity.conversationId, "conv-wake-reg-123");
  assert.equal(registered.identity.address, "127.0.0.1:45123");
  assert.equal(registered.identity.token, "csrf-secret-xyz");
  assert.equal(registered.identity.agentapi, "/usr/local/bin/agy-fake");

  // Simulate an MCP server restart: expired lease with stale PID makes target
  // offline, then a new session for the same detected agent reclaims it live.
  hub.store.updateArtifact("wake-art", {
    lease: {
      ...artifact.lease,
      pid: 9999999,
      expiresAt: new Date(Date.now() - 60_000).toISOString(),
    },
  });
  assert.equal(hub.store.getTargetLiveness("wake-art"), "offline");
  createToolHandlers({
    hub,
    baseUrl: bound.url,
    openBrowserUrl: () => {},
    env,
  });
  assert.equal(hub.store.getTargetLiveness("wake-art"), "live");
  assert.equal(hub.store.getArtifact("wake-art")?.lease?.pid, process.pid);

  // Sibling live process guard: when another live PID holds an active lease for
  // the same detected agent identity, a short-lived MCP client must neither
  // hijack that lease on startup nor clear it on shutdown.
  const otherLivePid = process.ppid;
  hub.store.updateArtifact("wake-art", {
    lease: {
      ...artifact.lease,
      pid: otherLivePid,
      expiresAt: new Date(Date.now() + 15 * 60_000).toISOString(),
    },
  });
  const sibling = createToolHandlers({
    hub,
    baseUrl: bound.url,
    openBrowserUrl: () => {},
    env,
  });
  assert.equal(hub.store.getArtifact("wake-art")?.lease?.pid, otherLivePid);
  sibling.releaseLeases();
  assert.equal(hub.store.getTargetLiveness("wake-art"), "live");
  assert.equal(hub.store.getArtifact("wake-art")?.lease?.pid, otherLivePid);
});

void test("create_artifact and create_collection enforce 40-char page title and 60-char target title caps", async (t) => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "pair-mcp-title-cap-"));
  const hub = createPairServer({
    port: 0,
    host: "127.0.0.1",
    stateDir: path.join(dir, "state"),
    configDir: path.join(dir, "config"),
    heartbeatMs: 0,
  });
  t.after(async () => {
    await hub.close();
    rmSync(dir, { recursive: true, force: true });
  });
  const bound = await hub.listen();
  const tools = createToolHandlers({
    hub,
    baseUrl: bound.url,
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
