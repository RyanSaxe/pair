import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { AttachmentSchema } from "@ryansaxe/pair-protocol";
import { buildFeedbackState } from "@ryansaxe/pair-server";
import type { PairServerHandle } from "@ryansaxe/pair-server";
import { z } from "zod";
import {
  makeLiveLease,
  startHub,
  startUpstreamServer,
} from "../../../tests/helpers/hub.ts";
import { connectMcpClient } from "../../../tests/helpers/mcp.ts";
import {
  COMPONENTS_RESOURCE_URI,
  createToolHandlers,
  startPairMcpCli,
} from "../src/index.ts";

const MCP_HUB_OPTS = {
  prefix: "pair-mcp-test-",
  env: { ...process.env, PAIR_WAKE: "off" },
  upstreamTimeoutMs: 500,
  overlayBundle: "window.__pairMcpTestOverlay = true;",
} as const;

const UploadResponseSchema = z.object({ id: z.string(), url: z.string() });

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
      headers: { "Content-Type": options.mimeType, Origin: options.baseUrl },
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
  const env = await startHub(t, MCP_HUB_OPTS);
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
  const env = await startHub(t, MCP_HUB_OPTS);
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
  assert.deepEqual(feedback.imageBlocks, [
    { type: "image", data: pngBytes.toString("base64"), mimeType: "image/png" },
  ]);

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
  const env = await startHub(t, MCP_HUB_OPTS);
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
  const env = await startHub(t, MCP_HUB_OPTS);
  const handlers = createToolHandlers({ hub: env.hub });
  await handlers.create_artifact({
    id: "arch-doc",
    title: "Architecture",
    kind: "html",
    content: "<p>Cache layer uses Redis.</p>",
  });

  const thread = env.hub.store.createThread("arch-doc", {
    revision: 1,
    anchor: { type: "text", quote: "Cache layer uses Redis." },
    author: "reviewer",
    text: "Could we use SQLite instead?",
  });
  assert.equal(
    (await handlers.read_thread({ targetId: "arch-doc", threadId: thread.id }))
      .thread?.state,
    "waiting",
  );

  const acked = await handlers.reply_thread({
    targetId: "arch-doc",
    threadId: thread.id,
    ack: true,
  });
  assert.equal(acked.thread.state, "waiting");
  assert.equal(acked.message.ack, true);
  assert.equal(acked.message.author, "agent");

  const richHtml =
    "<div class='tradeoff'><strong>SQLite WAL</strong> avoids a daemon.</div>";
  const replied = await handlers.reply_thread({
    targetId: "arch-doc",
    threadId: thread.id,
    html: richHtml,
  });
  assert.equal(replied.thread.state, "unread");
  assert.equal(replied.message.html, richHtml);
  assert.equal(replied.thread.messages.length, 3);
});

void test("list_artifacts groups by derived liveness and search_all scopes by namespace", async (t) => {
  const env = await startHub(t, MCP_HUB_OPTS);
  const handlers = createToolHandlers({ hub: env.hub });

  await handlers.create_artifact({
    id: "alpha-live",
    title: "Alpha Sync Engine",
    kind: "html",
    content: "<p>Delta compression strategy for alpha.</p>",
    namespace: "alpha",
    lease: makeLiveLease("codex", { holderId: "agent-1", ttlMs: 60_000 }),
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
    listed.live.map((i) => i.id),
    ["alpha-live"],
  );
  assert.deepEqual(
    listed.offline.map((i) => i.id),
    ["beta-offline"],
  );
  assert.deepEqual(
    listed.archived.map((i) => i.id),
    ["alpha-archived"],
  );

  assert.deepEqual(
    (await handlers.search_all({ text: "delta", namespace: "alpha" })).hits.map(
      (h) => h.document.targetId,
    ),
    ["alpha-live"],
  );
  assert.deepEqual(
    (
      await handlers.search_all({
        text: "delta",
        namespace: "alpha",
        includeExcluded: true,
      })
    ).hits.map((h) => h.document.targetId),
    ["alpha-live", "alpha-archived"],
  );
});

void test("createPairMcpServer registers core tools, reference resources, eager TSX validation, and native image blocks over MCP transport", async (t) => {
  const mcp = await connectMcpClient(t, {
    hubOptions: MCP_HUB_OPTS,
    clientName: "mcp-test-client",
  });

  const { tools } = await mcp.client.listTools();
  assert.deepEqual(tools.map((tool) => tool.name).toSorted(), [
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
  const instructions = mcp.client.getInstructions() ?? "";
  for (const pat of [
    /set_status/,
    /read_artifact/,
    /create_collection/,
    /update_collection/,
    /visual|diagram|chart|report|diff|mockup/i,
    /@\/ui/,
    /components\.md/,
  ]) {
    assert.match(instructions, pat);
  }
  assert.doesNotMatch(
    instructions,
    /em dashes|prose semicolons|filler openings/i,
  );
  const createDesc =
    tools.find((tool) => tool.name === "create_artifact")?.description ?? "";
  assert.match(createDesc, /@\/ui/);
  assert.match(createDesc, /components\.md/);
  assert.doesNotMatch(createDesc, /em dashes|prose semicolons/i);

  const { resources } = await mcp.client.listResources();
  assert.deepEqual(
    resources.map((res) => res.uri),
    [COMPONENTS_RESOURCE_URI],
  );
  const firstComp = (
    await mcp.client.readResource({ uri: COMPONENTS_RESOURCE_URI })
  ).contents[0];
  assert.ok(firstComp && "text" in firstComp);
  const prose = firstComp.text.replace(/```[\s\S]*?```/g, "");
  assert.doesNotMatch(prose, /[—;]/);
  assert.match(firstComp.text, /--accent/);
  assert.doesNotMatch(
    firstComp.text,
    /AgreedCard|DecisionCard|ComparisonCard|ScopeChecklistCard|QuestionCard|ProposalCard|WorkCard|LiveProgressCard|renderUiHtml|get_plan/,
  );

  // Broken TSX is rejected eagerly with isError: true and not saved
  const brokenTsx = await mcp.client.callTool({
    name: "create_artifact",
    arguments: {
      id: "mcp-broken-tsx",
      title: "Broken TSX",
      kind: "tsx",
      content: "export default function Bad() { return <div>; }",
    },
  });
  assert.equal(brokenTsx.isError, true);
  assert.equal(mcp.hub.store.getArtifact("mcp-broken-tsx"), null);

  await mcp.callToolJson("create_artifact", {
    id: "mcp-valid-tsx",
    title: "Valid TSX",
    kind: "tsx",
    content: `import { Page } from "@/ui"; export default function Ok() { return <Page title="Ok"><p>Hi</p></Page>; }`,
  });
  const readTsx = await mcp.callToolJson("read_artifact", {
    artifactId: "mcp-valid-tsx",
  });
  assert.match(String(readTsx.content), /from "@\/ui"/);

  const brokenUpdate = await mcp.client.callTool({
    name: "update_artifact",
    arguments: {
      id: "mcp-valid-tsx",
      content: "export default function StillBad() { return <Page>; }",
    },
  });
  assert.equal(brokenUpdate.isError, true);
  assert.equal(mcp.hub.store.getArtifact("mcp-valid-tsx")?.currentRevision, 1);

  const createdE2e = await mcp.callToolJson("create_artifact", {
    id: "mcp-e2e",
    title: "MCP E2E Page",
    kind: "html",
    content: "<h1>Hello over MCP</h1>",
  });
  assert.equal(createdE2e.id, "mcp-e2e");

  const pngBytes = Buffer.from([
    0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
  ]);
  const pngAtt = await uploadFixture({
    hub: mcp.hub,
    baseUrl: mcp.url,
    targetId: "mcp-e2e",
    filename: "shot.png",
    mimeType: "image/png",
    bytes: pngBytes,
  });
  mcp.hub.store.createFeedback("mcp-e2e", {
    revision: 1,
    summary: "Check screenshot over MCP",
    items: [],
    attachments: [pngAtt],
  });

  const feedbackCall = await mcp.client.callTool({
    name: "read_feedback",
    arguments: { targetId: "mcp-e2e" },
  });
  assert.equal(feedbackCall.isError, undefined);
  assert.ok(Array.isArray(feedbackCall.content));
  assert.deepEqual(
    feedbackCall.content.find((block) => block.type === "image"),
    { type: "image", data: pngBytes.toString("base64"), mimeType: "image/png" },
  );
});

void test("MCP DX fixes: auto-lease + release, non-loopback phoneUrl, list_collections, pendingCount, reply text, and cli --help", async (t) => {
  const env = await startHub(t, MCP_HUB_OPTS);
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

  assert.equal((await handlers.list_collections()).total, 2);
  const listedAlpha = await handlers.list_collections({ namespace: "alpha" });
  assert.deepEqual(
    listedAlpha.collections.map((c) => c.id),
    ["col-alpha"],
  );
  assert.deepEqual(listedAlpha.collections[0]?.metadata, { customKey: "v1" });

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

  const targetPort = env.hub.port;
  const targetUrl = env.url;
  await env.hub.close();

  const baseCliEnv = {
    PAIR_STATE_DIR: env.stateDir,
    PAIR_CONFIG_DIR: env.configDir,
  };
  for (const overrides of [
    { PAIR_HUB_URL: targetUrl },
    { PAIR_HUB_URL: "http://127.0.0.1:1", PAIR_HUB_PORT: String(targetPort) },
  ]) {
    const [, cliTransport] = InMemoryTransport.createLinkedPair();
    const started = await startPairMcpCli({
      env: { ...baseCliEnv, ...overrides },
      transport: cliTransport,
    });
    try {
      assert.equal(started.attached, false);
      assert.equal(started.baseUrl, targetUrl);
    } finally {
      await started.close();
    }
  }
});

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

void test("Layer 1 milestones track read_feedback, update_artifact, reply_feedback, reply_thread, and never reopen spinner when pendingCount is 0", async (t) => {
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

  // Post-reply read with pendingCount === 0 must NOT re-open spinner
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
