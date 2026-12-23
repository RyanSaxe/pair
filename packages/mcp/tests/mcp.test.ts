import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import type { TestContext } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { AttachmentSchema } from "@ryansaxe/pair-protocol";
import { buildFeedbackState, createPairServer } from "@ryansaxe/pair-server";
import type { PairServerHandle } from "@ryansaxe/pair-server";
import { z } from "zod";
import {
  COMPONENTS_RESOURCE_URI,
  createPairMcpServer,
  createToolHandlers,
  startPairMcpCli,
} from "../src/index.ts";

interface TestHubEnv {
  readonly rootDir: string;
  readonly stateDir: string;
  readonly configDir: string;
  readonly hub: PairServerHandle;
  readonly url: string;
}

const UploadResponseSchema = z.object({
  id: z.string(),
  url: z.string(),
});

async function startTestHub(t: TestContext): Promise<TestHubEnv> {
  const rootDir = mkdtempSync(path.join(os.tmpdir(), "pair-mcp-test-"));
  const stateDir = path.join(rootDir, "state");
  const configDir = path.join(rootDir, "config");
  const hub = createPairServer({
    port: 0,
    host: "127.0.0.1",
    stateDir,
    configDir,
    heartbeatMs: 0,
    env: { ...process.env, PAIR_WAKE: "off" },
    upstreamTimeoutMs: 500,
    overlayBundle: "window.__pairMcpTestOverlay = true;",
  });
  const bound = await hub.listen();
  t.after(async () => {
    await hub.close();
    rmSync(rootDir, { recursive: true, force: true });
  });
  return { rootDir, stateDir, configDir, hub, url: bound.url };
}

async function startUpstreamServer(t: TestContext): Promise<{ url: string }> {
  const upstream = http.createServer((_req, res) => {
    res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
    res.end("<!doctype html><html><body><h1>Live App</h1></body></html>");
  });
  await new Promise<void>((resolve) => {
    upstream.listen(0, "127.0.0.1", resolve);
  });
  const addr = upstream.address();
  assert.ok(addr && typeof addr === "object");
  t.after(
    () =>
      new Promise<void>((resolve) => {
        upstream.close(() => resolve());
      }),
  );
  return { url: `http://127.0.0.1:${addr.port}` };
}

async function uploadFixture(options: {
  hub: PairServerHandle;
  baseUrl: string;
  targetId: string;
  filename: string;
  mimeType: string;
  bytes: Buffer;
}): Promise<z.infer<typeof AttachmentSchema>> {
  const res = await fetch(
    `${options.baseUrl}/__pair/api/artifacts/${options.targetId}/assets?filename=${encodeURIComponent(options.filename)}`,
    {
      method: "POST",
      headers: {
        "Content-Type": options.mimeType,
        Origin: options.baseUrl,
      },
      body: new Uint8Array(options.bytes),
    },
  );
  assert.equal(res.status, 201);
  const parsed = UploadResponseSchema.parse(await res.json());
  const stored = options.hub.store.getAttachment(options.targetId, parsed.id);
  assert.ok(stored);
  return AttachmentSchema.parse(stored);
}

void test("create_artifact, update_artifact with revision data, and reject update_artifact on attach_url proxy", async (t) => {
  const env = await startTestHub(t);
  const upstream = await startUpstreamServer(t);
  const handlers = createToolHandlers({
    hub: env.hub,
    phoneBaseUrl: "http://macbook.tailnet.ts.net:4747",
  });

  const created = await handlers.create_artifact({
    id: "pricing-card",
    title: "Pricing Comparison",
    kind: "html",
    content: "<main><h1>Pricing v1</h1></main>",
    namespace: "billing",
    data: { tiers: ["free", "pro"] },
  });
  assert.equal(created.id, "pricing-card");
  assert.equal(created.revision, 1);
  assert.equal(created.url, `${env.url}/a/pricing-card`);
  assert.equal(
    created.phoneUrl,
    "http://macbook.tailnet.ts.net:4747/a/pricing-card",
  );

  const updated = await handlers.update_artifact({
    id: "pricing-card",
    content: "<main><h1>Pricing v2</h1></main>",
    data: { tiers: ["free", "pro", "enterprise"], currency: "USD" },
    summary: "Added enterprise tier",
  });
  assert.equal(updated.revision, 2);
  assert.equal(updated.dataUrl, `${env.url}/a/pricing-card/data.json`);

  const dataRes = await fetch(`${env.url}/a/pricing-card/data.json`);
  assert.equal(dataRes.status, 200);
  assert.deepEqual(await dataRes.json(), {
    tiers: ["free", "pro", "enterprise"],
    currency: "USD",
  });

  const latestRead = await handlers.read_artifact({
    artifactId: "pricing-card",
  });
  assert.equal(latestRead.revision, 2);
  assert.equal(latestRead.currentRevision, 2);
  assert.equal(latestRead.content, "<main><h1>Pricing v2</h1></main>");
  assert.deepEqual(latestRead.data, {
    tiers: ["free", "pro", "enterprise"],
    currency: "USD",
  });
  const rev1Read = await handlers.read_artifact({
    artifactId: "pricing-card",
    revision: 1,
  });
  assert.equal(rev1Read.revision, 1);
  assert.equal(rev1Read.content, "<main><h1>Pricing v1</h1></main>");
  assert.deepEqual(rev1Read.data, { tiers: ["free", "pro"] });
  await assert.rejects(
    () => handlers.read_artifact({ artifactId: "missing-id" }),
    /not found/i,
  );
  await assert.rejects(
    () => handlers.read_artifact({ artifactId: "pricing-card", revision: 99 }),
    /Revision 99 not found/i,
  );

  const attached = await handlers.attach_url({
    id: "local-dev",
    title: "Local Dev Server",
    url: upstream.url,
    namespace: "apps",
  });
  assert.equal(attached.reachable, true);
  assert.equal(attached.url, `${env.url}/a/local-dev`);
  const urlRead = await handlers.read_artifact({ artifactId: "local-dev" });
  assert.equal(urlRead.kind, "url");
  assert.equal(urlRead.content, null);
  assert.equal(urlRead.upstreamUrl, upstream.url);

  const proxiedHtml = await (await fetch(attached.url)).text();
  assert.match(proxiedHtml, /<h1>Live App<\/h1>/);
  assert.match(proxiedHtml, /data-pair-overlay="1"/);

  await assert.rejects(
    () =>
      handlers.update_artifact({
        id: "local-dev",
        content: "<h1>Should fail</h1>",
      }),
    /live URL proxy|attach_url/i,
  );
});

void test("read_feedback returns native MCP image block for uploaded PNG and local disk path metadata for uploaded PDF", async (t) => {
  const env = await startTestHub(t);
  const handlers = createToolHandlers({ hub: env.hub });
  await handlers.create_artifact({
    id: "design-mock",
    title: "Design Mock",
    kind: "html",
    content: "<section>Mock</section>",
  });

  const pngBytes = Buffer.from([
    0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d,
    0x49, 0x48, 0x44, 0x52,
  ]);
  const pdfBytes = Buffer.from(
    "%PDF-1.4\n1 0 obj\n<< /Type /Catalog >>\nendobj\n%%EOF\n",
    "utf8",
  );

  const pngAtt = await uploadFixture({
    hub: env.hub,
    baseUrl: env.url,
    targetId: "design-mock",
    filename: "screenshot.png",
    mimeType: "image/png",
    bytes: pngBytes,
  });
  const pdfAtt = await uploadFixture({
    hub: env.hub,
    baseUrl: env.url,
    targetId: "design-mock",
    filename: "spec.pdf",
    mimeType: "application/pdf",
    bytes: pdfBytes,
  });

  env.hub.store.createFeedback("design-mock", {
    revision: 1,
    summary: "See screenshot and PDF spec",
    items: [
      {
        id: "item-1",
        kind: "note",
        text: "Match spacing from the attached PDF",
        attachments: [pdfAtt],
      },
    ],
    attachments: [pngAtt],
  });

  const feedback = await handlers.read_feedback({ targetId: "design-mock" });
  assert.equal(feedback.pendingCount, 1);
  assert.equal(feedback.imageBlocks.length, 1);
  assert.deepEqual(feedback.imageBlocks[0], {
    type: "image",
    data: pngBytes.toString("base64"),
    mimeType: "image/png",
  });

  const pdfMeta = feedback.attachments.find((att) => att.name === "spec.pdf");
  assert.ok(pdfMeta);
  assert.equal(pdfMeta.mimeType, "application/pdf");
  assert.equal(pdfMeta.bytes, pdfBytes.length);
  assert.equal(path.isAbsolute(pdfMeta.path), true);
  assert.equal(existsSync(pdfMeta.path), true);
  assert.deepEqual(readFileSync(pdfMeta.path), pdfBytes);

  assert.equal(feedback.content.length, 2);
  assert.equal(feedback.content[0]?.type, "text");
  assert.equal(feedback.content[1]?.type, "image");
});

void test("reply_feedback(outcome: updated) enforces chronological revision timestamp after batch.createdAt", async (t) => {
  const env = await startTestHub(t);
  const handlers = createToolHandlers({ hub: env.hub });
  await handlers.create_artifact({
    id: "roadmap",
    title: "Roadmap",
    kind: "html",
    content: "<p>v1</p>",
  });

  const batch1 = env.hub.store.createFeedback("roadmap", {
    revision: 1,
    summary: "Needs milestone dates",
    items: [],
  });

  await assert.rejects(
    () =>
      handlers.reply_feedback({
        targetId: "roadmap",
        batchId: batch1.id,
        outcome: "updated",
      }),
    /chronologically after/i,
  );

  const ackBatch = env.hub.store.createFeedback("roadmap", {
    revision: 1,
    summary: "Quick question",
    items: [],
  });
  const answered = await handlers.reply_feedback({
    targetId: "roadmap",
    batchId: ackBatch.id,
    outcome: "answered",
  });
  assert.equal(answered.feedback.outcome, "answered");

  await delay(10);
  await handlers.update_artifact({
    id: "roadmap",
    content: "<p>v2 with milestone dates</p>",
  });

  const updatedReply = await handlers.reply_feedback({
    targetId: "roadmap",
    batchId: batch1.id,
    outcome: "updated",
  });
  assert.equal(updatedReply.feedback.outcome, "updated");
  assert.ok(updatedReply.feedback.repliedAt);

  await delay(10);
  const staleBatch = env.hub.store.createFeedback("roadmap", {
    revision: 1,
    summary: "Submitted after rev 2 already existed",
    items: [],
  });
  await assert.rejects(
    () =>
      handlers.reply_feedback({
        targetId: "roadmap",
        batchId: staleBatch.id,
        outcome: "updated",
      }),
    /chronologically after/i,
  );
});

void test("read_thread and reply_thread support ack: true and arbitrary HTML replies", async (t) => {
  const env = await startTestHub(t);
  const handlers = createToolHandlers({ hub: env.hub });
  await handlers.create_artifact({
    id: "arch-doc",
    title: "Architecture",
    kind: "html",
    content: "<p>Cache layer uses Redis.</p>",
  });

  const createdThread = env.hub.store.createThread("arch-doc", {
    revision: 1,
    anchor: { type: "text", quote: "Cache layer uses Redis." },
    author: "reviewer",
    text: "Could we use SQLite instead?",
  });

  const initial = await handlers.read_thread({
    targetId: "arch-doc",
    threadId: createdThread.id,
  });
  assert.equal(initial.thread?.state, "waiting");

  const acked = await handlers.reply_thread({
    targetId: "arch-doc",
    threadId: createdThread.id,
    ack: true,
  });
  assert.equal(acked.thread.state, "waiting");
  assert.equal(acked.message.ack, true);
  assert.equal(acked.message.author, "agent");

  const richHtml =
    "<div class='tradeoff'><strong>SQLite WAL</strong> avoids a daemon.</div>";
  const replied = await handlers.reply_thread({
    targetId: "arch-doc",
    threadId: createdThread.id,
    html: richHtml,
  });
  assert.equal(replied.thread.state, "unread");
  assert.equal(replied.message.html, richHtml);
  assert.equal(replied.thread.messages.length, 3);
});

void test("list_artifacts groups by derived liveness and search_all scopes by namespace", async (t) => {
  const env = await startTestHub(t);
  const handlers = createToolHandlers({ hub: env.hub });
  const futureExpiry = new Date(Date.now() + 60_000).toISOString();

  await handlers.create_artifact({
    id: "alpha-live",
    title: "Alpha Sync Engine",
    kind: "html",
    content: "<p>Delta compression strategy for alpha.</p>",
    namespace: "alpha",
    lease: {
      holderId: "agent-1",
      cli: "codex",
      startedAt: new Date().toISOString(),
      expiresAt: futureExpiry,
    },
  });
  await handlers.create_artifact({
    id: "beta-offline",
    title: "Beta Sync Engine",
    kind: "html",
    content: "<p>Delta compression strategy for beta.</p>",
    namespace: "beta",
    lease: null,
  });
  await handlers.create_artifact({
    id: "alpha-archived",
    title: "Old Alpha Sync Notes",
    kind: "html",
    content: "<p>Archived delta notes.</p>",
    namespace: "alpha",
  });
  env.hub.store.updateArtifact("alpha-archived", { archived: true });
  env.hub.indexDb.setCuration("artifact:alpha-archived", "excluded");

  const listed = await handlers.list_artifacts();
  assert.equal(listed.total, 3);
  assert.deepEqual(
    listed.live.map((item) => item.id),
    ["alpha-live"],
  );
  assert.deepEqual(
    listed.offline.map((item) => item.id),
    ["beta-offline"],
  );
  assert.deepEqual(
    listed.archived.map((item) => item.id),
    ["alpha-archived"],
  );

  const alphaHits = await handlers.search_all({
    text: "delta",
    namespace: "alpha",
  });
  assert.deepEqual(
    alphaHits.hits.map((hit) => hit.document.targetId),
    ["alpha-live"],
  );

  const alphaWithExcluded = await handlers.search_all({
    text: "delta",
    namespace: "alpha",
    includeExcluded: true,
  });
  assert.deepEqual(
    alphaWithExcluded.hits.map((hit) => hit.document.targetId),
    ["alpha-live", "alpha-archived"],
  );
});

void test("createPairMcpServer registers core tools and reference resources cleanly with @modelcontextprotocol/sdk", async (t) => {
  const env = await startTestHub(t);
  const mcpServer = createPairMcpServer({ hub: env.hub });
  const client = new Client({ name: "mcp-test-client", version: "1.0.0" });
  const [clientTransport, serverTransport] =
    InMemoryTransport.createLinkedPair();

  await mcpServer.connect(serverTransport);
  await client.connect(clientTransport);
  t.after(async () => {
    await client.close();
    await mcpServer.close();
  });

  const toolsList = await client.listTools();
  const toolNames = toolsList.tools.map((tool) => tool.name).toSorted();
  assert.deepEqual(toolNames, [
    "ask_user",
    "attach_url",
    "create_artifact",
    "create_collection",
    "get_component_reference",
    "list_artifacts",
    "list_collections",
    "read_artifact",
    "read_feedback",
    "read_thread",
    "reply_feedback",
    "reply_thread",
    "search_all",
    "set_status",
    "update_artifact",
    "update_collection",
  ]);
  const instructions = client.getInstructions() ?? "";
  assert.match(instructions, /set_status/);
  assert.match(instructions, /read_artifact/);
  assert.match(instructions, /create_collection/);
  assert.match(instructions, /update_collection/);
  assert.match(instructions, /visual|diagram|chart|report|diff|mockup/i);
  assert.doesNotMatch(
    instructions,
    /em dashes|prose semicolons|filler openings/i,
  );
  assert.match(instructions, /@\/ui/);
  assert.match(instructions, /components\.md/);
  const createToolDesc =
    toolsList.tools.find((tool) => tool.name === "create_artifact")
      ?.description ?? "";
  assert.match(createToolDesc, /@\/ui/);
  assert.match(createToolDesc, /components\.md/);
  assert.doesNotMatch(createToolDesc, /em dashes|prose semicolons/i);

  const resourcesList = await client.listResources();
  const resourceUris = resourcesList.resources.map((res) => res.uri).toSorted();
  assert.deepEqual(resourceUris, [COMPONENTS_RESOURCE_URI]);

  const componentsRead = await client.readResource({
    uri: COMPONENTS_RESOURCE_URI,
  });
  const firstCompBlock = componentsRead.contents[0];
  assert.ok(firstCompBlock && "text" in firstCompBlock);
  const proseWithoutFences = firstCompBlock.text.replace(/```[\s\S]*?```/g, "");
  assert.doesNotMatch(proseWithoutFences, /—/);
  assert.doesNotMatch(proseWithoutFences, /;/);
  assert.match(firstCompBlock.text, /--accent/);
  assert.doesNotMatch(
    firstCompBlock.text,
    /AgreedCard|DecisionCard|ComparisonCard|ScopeChecklistCard|QuestionCard|ProposalCard|WorkCard|LiveProgressCard|renderUiHtml|get_plan/,
  );

  // Broken TSX is rejected eagerly with isError: true and not saved
  const brokenTsxCall = await client.callTool({
    name: "create_artifact",
    arguments: {
      id: "mcp-broken-tsx",
      title: "Broken TSX",
      kind: "tsx",
      content: "export default function Bad() { return <div>; }",
    },
  });
  assert.equal(brokenTsxCall.isError, true);
  assert.equal(env.hub.store.getArtifact("mcp-broken-tsx"), null);

  const validTsxCall = await client.callTool({
    name: "create_artifact",
    arguments: {
      id: "mcp-valid-tsx",
      title: "Valid TSX",
      kind: "tsx",
      content: `import { Page } from "@/ui"; export default function Ok() { return <Page title="Ok"><p>Hi</p></Page>; }`,
    },
  });
  assert.equal(validTsxCall.isError, undefined);

  const readTsxCall = await client.callTool({
    name: "read_artifact",
    arguments: { artifactId: "mcp-valid-tsx" },
  });
  assert.equal(readTsxCall.isError, undefined);
  assert.ok(Array.isArray(readTsxCall.content));
  const readTsxFirst = readTsxCall.content[0];
  assert.ok(readTsxFirst && readTsxFirst.type === "text");
  assert.match(readTsxFirst.text, /from \\"@\/ui\\"/);

  const brokenUpdateCall = await client.callTool({
    name: "update_artifact",
    arguments: {
      id: "mcp-valid-tsx",
      content: "export default function StillBad() { return <Page>; }",
    },
  });
  assert.equal(brokenUpdateCall.isError, true);
  assert.equal(env.hub.store.getArtifact("mcp-valid-tsx")?.currentRevision, 1);

  const createCall = await client.callTool({
    name: "create_artifact",
    arguments: {
      id: "mcp-e2e",
      title: "MCP E2E Page",
      kind: "html",
      content: "<h1>Hello over MCP</h1>",
    },
  });
  assert.equal(createCall.isError, undefined);
  assert.ok(Array.isArray(createCall.content));
  const firstContent = createCall.content[0];
  assert.ok(firstContent && firstContent.type === "text");
  assert.match(firstContent.text, /"id": "mcp-e2e"/);

  const pngBytes = Buffer.from([
    0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
  ]);
  const pngAtt = await uploadFixture({
    hub: env.hub,
    baseUrl: env.url,
    targetId: "mcp-e2e",
    filename: "shot.png",
    mimeType: "image/png",
    bytes: pngBytes,
  });
  env.hub.store.createFeedback("mcp-e2e", {
    revision: 1,
    summary: "Check screenshot over MCP",
    items: [],
    attachments: [pngAtt],
  });

  const feedbackCall = await client.callTool({
    name: "read_feedback",
    arguments: { targetId: "mcp-e2e" },
  });
  assert.equal(feedbackCall.isError, undefined);
  assert.ok(Array.isArray(feedbackCall.content));
  const imageContent = feedbackCall.content.find(
    (block) => block.type === "image",
  );
  assert.deepEqual(imageContent, {
    type: "image",
    data: pngBytes.toString("base64"),
    mimeType: "image/png",
  });
});

void test("MCP DX fixes: auto-lease + release, non-loopback phoneUrl, list_collections, pendingCount, reply text, and cli --help", async (t) => {
  const { spawnSync } = await import("node:child_process");
  const env = await startTestHub(t);

  // Loopback PAIR_HOST must NOT be returned as phoneUrl
  const handlers = createToolHandlers({
    hub: env.hub,
    env: { PAIR_HOST: "127.0.0.1" },
  });
  const liveCreated = await handlers.create_artifact({
    id: "auto-leased",
    title: "Auto Leased",
    kind: "html",
    content: "<p>Live by default</p>",
  });
  assert.equal(liveCreated.liveness, "live");
  assert.equal(liveCreated.phoneUrl, undefined);

  handlers.releaseLeases();
  assert.equal(env.hub.store.getTargetLiveness("auto-leased"), "offline");

  // read_feedback(includeReplied: true) computes pendingCount ONLY over unreplied batches
  const b1 = env.hub.store.createFeedback("auto-leased", {
    revision: 1,
    summary: "Batch 1",
    items: [],
  });
  env.hub.store.createFeedback("auto-leased", {
    revision: 1,
    summary: "Batch 2",
    items: [],
  });
  const replied = await handlers.reply_feedback({
    targetId: "auto-leased",
    batchId: b1.id,
    outcome: "answered",
    summary: "Explained trade-off",
  });
  assert.equal(replied.summary, "Explained trade-off");

  const withReplied = await handlers.read_feedback({
    targetId: "auto-leased",
    includeReplied: true,
  });
  assert.equal(withReplied.batches.length, 2);
  assert.equal(withReplied.pendingCount, 1);

  // list_collections discovers generic collections with metadata and filters by namespace
  const alphaArt = env.hub.store.createArtifact({
    id: "col-page-1",
    title: "Page 1",
    kind: "html",
    content: "<p>Collection page</p>",
  });
  env.hub.store.createCollection({
    id: "col-alpha",
    title: "Alpha Collection",
    namespace: "alpha",
    round: 1,
    metadata: { customKey: "v1" },
    pages: [
      {
        id: "p1",
        title: "Page 1",
        artifactId: alphaArt.id,
        href: `/a/${alphaArt.id}`,
        status: "published",
      },
    ],
  });
  env.hub.store.createCollection({
    id: "col-beta",
    title: "Beta Collection",
    namespace: "beta",
    round: 2,
    pages: [],
  });

  const listedAll = await handlers.list_collections();
  assert.equal(listedAll.total, 2);
  const listedAlpha = await handlers.list_collections({ namespace: "alpha" });
  assert.deepEqual(
    listedAlpha.collections.map((c) => c.id),
    ["col-alpha"],
  );
  assert.deepEqual(listedAlpha.collections[0]?.metadata, { customKey: "v1" });

  // CLI --help prints usage and exits 0 without starting stdio server
  const cliPath = path.resolve(
    path.dirname(fileURLToPath(import.meta.url)),
    "../src/cli.ts",
  );
  const helpRun = spawnSync(process.execPath, [cliPath, "--help"], {
    encoding: "utf8",
    timeout: 15_000,
  });
  assert.equal(helpRun.status, 0);
  assert.match(helpRun.stdout, /Usage: pair-mcp/);
  assert.match(helpRun.stdout, /PAIR_HUB_URL/);

  // startPairMcpCli respects PAIR_HUB_URL fallback and lets PAIR_HUB_PORT override it
  const baseCliEnv = {
    PAIR_STATE_DIR: env.stateDir,
    PAIR_CONFIG_DIR: env.configDir,
  };
  for (const overrides of [
    { PAIR_HUB_URL: env.url },
    { PAIR_HUB_URL: "http://127.0.0.1:1", PAIR_HUB_PORT: String(env.hub.port) },
  ]) {
    const [, cliTransport] = InMemoryTransport.createLinkedPair();
    const started = await startPairMcpCli({
      env: { ...baseCliEnv, ...overrides },
      transport: cliTransport,
    });
    try {
      assert.equal(started.attached, true);
      assert.equal(started.baseUrl, env.url);
    } finally {
      await started.close();
    }
  }
});

void test("set_status MCP tool updates concurrent runs and clears cleanly over MCP transport", async (t) => {
  const env = await startTestHub(t);
  const mcpServer = createPairMcpServer({ hub: env.hub });
  const client = new Client({ name: "mcp-status-client", version: "1.0.0" });
  const [clientTransport, serverTransport] =
    InMemoryTransport.createLinkedPair();

  await mcpServer.connect(serverTransport);
  await client.connect(clientTransport);
  t.after(async () => {
    await client.close();
    await mcpServer.close();
  });

  await client.callTool({
    name: "create_artifact",
    arguments: {
      id: "status-art",
      title: "Status Artifact",
      kind: "html",
      content: "<p>Initial</p>",
    },
  });

  const step1 = await client.callTool({
    name: "set_status",
    arguments: {
      targetId: "status-art",
      runId: "builder",
      label: "Builder",
      text: "Compiling charts",
    },
  });
  assert.equal(step1.isError, undefined);
  const after1 = buildFeedbackState(env.hub.store, "status-art");
  assert.ok(after1.status);
  assert.equal(after1.status.state, "running");
  assert.equal(after1.status.text, "Compiling charts");

  const done = await client.callTool({
    name: "set_status",
    arguments: {
      targetId: "status-art",
      runId: "builder",
      text: "Charts ready",
      state: "done",
    },
  });
  assert.equal(done.isError, undefined);
  const afterDone = buildFeedbackState(env.hub.store, "status-art");
  assert.ok(afterDone.status);
  assert.equal(afterDone.status.state, "done");

  const cleared = await client.callTool({
    name: "set_status",
    arguments: { targetId: "status-art", text: null },
  });
  assert.equal(cleared.isError, undefined);
  assert.equal(
    buildFeedbackState(env.hub.store, "status-art").status,
    undefined,
  );

  const unknownField = await client.callTool({
    name: "set_status",
    arguments: {
      targetId: "status-art",
      runId: "builder",
      state: "running",
      detail: "Wrong parameter name",
    },
  });
  assert.equal(unknownField.isError, true);

  const runningWithoutText = await client.callTool({
    name: "set_status",
    arguments: {
      targetId: "status-art",
      runId: "builder",
      state: "running",
    },
  });
  assert.equal(runningWithoutText.isError, true);
});

void test("Layer 1 milestones track read_feedback, update_artifact, reply_feedback, reply_thread, and never reopen spinner when pendingCount is 0", async (t) => {
  const env = await startTestHub(t);
  const handlers = createToolHandlers({ hub: env.hub });
  await handlers.create_artifact({
    id: "milestone-art",
    title: "Milestone Artifact",
    kind: "html",
    content: "<p>v1</p>",
  });

  // Reading feedback when pendingCount === 0 must not start a spinner
  const emptyRead = await handlers.read_feedback({ targetId: "milestone-art" });
  assert.equal(emptyRead.pendingCount, 0);
  assert.equal(
    buildFeedbackState(env.hub.store, "milestone-art").status,
    undefined,
  );

  // Pending feedback triggers "Read feedback" running status and Next: hint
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
  const afterRead = buildFeedbackState(env.hub.store, "milestone-art");
  assert.ok(afterRead.status);
  assert.equal(afterRead.status.state, "running");
  assert.equal(afterRead.status.text, "Read feedback");

  await delay(10);
  await handlers.update_artifact({
    id: "milestone-art",
    content: "<p>v2</p>",
  });
  const afterUpdate = buildFeedbackState(env.hub.store, "milestone-art");
  assert.ok(afterUpdate.status);
  assert.equal(afterUpdate.status.state, "done");
  assert.equal(afterUpdate.status.text, "Updated artifact");

  await handlers.reply_feedback({
    targetId: "milestone-art",
    batchId: batch.id,
    outcome: "updated",
    summary: "Updated heading",
  });
  const afterReply = buildFeedbackState(env.hub.store, "milestone-art");
  assert.ok(afterReply.status);
  assert.equal(afterReply.status.state, "done");
  assert.equal(afterReply.status.text, "Replied to feedback");

  // CRITICAL: post-reply verification read with pendingCount === 0 must NOT re-open spinner!
  const verifyRead = await handlers.read_feedback({
    targetId: "milestone-art",
  });
  assert.equal(verifyRead.pendingCount, 0);
  const afterVerify = buildFeedbackState(env.hub.store, "milestone-art");
  assert.ok(afterVerify.status);
  assert.equal(afterVerify.status.state, "done");
  assert.equal(afterVerify.status.text, "Replied to feedback");

  // Pure ack: true completes thread run quietly; substantive text reply marks done and forces unread over waiting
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
  const afterAck = buildFeedbackState(env.hub.store, "milestone-art");
  assert.equal(afterAck.status?.state, "done");
  assert.equal(afterAck.status?.text, "Acknowledged");
  const repliedWithWaiting = await handlers.reply_thread({
    targetId: "milestone-art",
    threadId: thread.id,
    text: "Matches 8px grid",
    state: "waiting",
  });
  assert.equal(repliedWithWaiting.thread.state, "unread");
  const afterThreadReply = buildFeedbackState(env.hub.store, "milestone-art");
  assert.ok(afterThreadReply.status);
  assert.equal(afterThreadReply.status.state, "done");
  assert.equal(afterThreadReply.status.text, "Replied to thread");
  const closedReply = await handlers.reply_thread({
    targetId: "milestone-art",
    threadId: thread.id,
    text: "Closing out.",
    state: "resolved",
  });
  assert.equal(closedReply.thread.state, "resolved");
});

void test("Send snapshots quiet reactions on included messages for read_feedback", async (t) => {
  const { hub, url } = await startTestHub(t);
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
  const base = url + "/__pair/api/artifacts/" + targetId;
  const headers = { Origin: url, "Content-Type": "application/json" };
  const react = async (messageId: string, emoji: string) =>
    fetch(base + "/threads/" + thread.id, {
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
  const sent = await fetch(base + "/submissions", {
    method: "POST",
    headers,
    body: "{}",
  });
  assert.equal(sent.status, 201);
  assert.equal((await react("reply", "👍")).status, 200);
  assert.deepEqual(
    hub.store.getThread(targetId, thread.id)?.messages[1]?.reactions,
    ["👀"],
  );
  const feedback = await handlers.read_feedback({ targetId });
  const snapshot = feedback.batches[0]?.threads?.[0];
  assert.equal(snapshot?.id, thread.id);
  assert.deepEqual(
    snapshot.messages.map((m) => [m.id, m.reactions]),
    [
      [first.id, ["🎉"]],
      ["reply", ["👍", "👀"]],
    ],
  );
});
