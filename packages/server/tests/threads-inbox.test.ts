import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import type { TestContext } from "node:test";
import { ThreadSchema } from "@ryansaxe/pair-protocol";
import type { PairPlugin } from "@ryansaxe/pair-protocol";
import { z } from "zod";
import { createPairServer, resolveThreadMeta } from "../src/index.ts";
import type { PairServerHandle, PluginServerContext } from "../src/index.ts";

interface TestEnv {
  readonly rootDir: string;
  readonly stateDir: string;
  readonly configDir: string;
  readonly server: PairServerHandle;
  readonly url: string;
}

async function startServer(
  t: TestContext,
  env: NodeJS.ProcessEnv = { PAIR_WAKE: "off" },
): Promise<TestEnv> {
  const rootDir = mkdtempSync(path.join(os.tmpdir(), "pair-threads-inbox-"));
  const stateDir = path.join(rootDir, "state");
  const configDir = path.join(rootDir, "config");
  const server = createPairServer({
    port: 0,
    host: "127.0.0.1",
    stateDir,
    configDir,
    env,
    heartbeatMs: 0,
    overlayBundle: "window.__pairOverlayLoaded = true;",
  });
  const bound = await server.listen();
  t.after(async () => {
    await server.close();
    rmSync(rootDir, { recursive: true, force: true });
  });
  return { rootDir, stateDir, configDir, server, url: bound.url };
}

function connectSse(url: string): Promise<{ close: () => void }> {
  return new Promise((resolve, reject) => {
    const req = http.get(url, (res) => {
      res.once("data", () => {
        resolve({
          close: () => {
            res.destroy();
            req.destroy();
          },
        });
      });
    });
    req.on("error", reject);
  });
}

void test("GET /?inbox=1&thread=... mounts overlay when hub is empty and preserves query params across 302 redirect", async (t) => {
  const env = await startServer(t);
  const extThread = env.server.store.createThread("ask-root1", {
    revision: 1,
    anchor: { type: "external", source: "claude-code", label: "repo" },
    title: "Approve migration?",
    author: "agent",
    text: "Run migration now?",
  });

  // Empty hub with ?inbox=1&thread=... serves Catppuccin HTML with overlay script mounted
  const inboxRes = await fetch(
    `${env.url}/?inbox=1&thread=${encodeURIComponent(extThread.id)}`,
    { redirect: "manual" },
  );
  assert.equal(inboxRes.status, 200);
  const inboxHtml = await inboxRes.text();
  assert.match(inboxHtml, /data-pair-overlay="1"/);
  assert.match(inboxHtml, /window\.__PAIR_OVERLAY_CONFIG__/);
  assert.match(inboxHtml, /"artifactId":"ask-root1"/);

  // Once a target exists, GET /?inbox=1&thread=... preserves query params on 302 redirect
  env.server.store.createArtifact({
    id: "active-doc",
    title: "Active Doc",
    kind: "html",
    content: "<p>Hello</p>",
    lease: {
      holderId: "agent-1",
      cli: "claude-code",
      startedAt: new Date().toISOString(),
      expiresAt: new Date(Date.now() + 120_000).toISOString(),
    },
  });

  const redirectRes = await fetch(
    `${env.url}/?inbox=1&thread=${encodeURIComponent(extThread.id)}`,
    { redirect: "manual" },
  );
  assert.equal(redirectRes.status, 302);
  assert.equal(
    redirectRes.headers.get("location"),
    `/a/active-doc?inbox=1&thread=${encodeURIComponent(extThread.id)}`,
  );
});

void test("SseBroker.clientCount counts both /api/events and overlay /__pair/api/artifacts/:id/events tabs", async (t) => {
  const env = await startServer(t);
  assert.equal(env.server.sse.clientCount(), 0);

  const rawClient = await connectSse(
    `${env.url}/__pair/api/artifacts/demo/events`,
  );
  t.after(() => rawClient.close());
  assert.equal(env.server.sse.clientCount(), 1);

  const apiClient = await connectSse(`${env.url}/api/events`);
  t.after(() => apiClient.close());
  assert.equal(env.server.sse.clientCount(), 2);

  rawClient.close();
  apiClient.close();
});

void test("reviewer replies across all reply endpoints wake thread.lease first, fall back to target lease, record selectedOptionId, and mark notifications read", async (t) => {
  const env = await startServer(t, { PAIR_WAKE: "off" });
  const now = new Date().toISOString();
  const expiresAt = new Date(Date.now() + 120_000).toISOString();

  env.server.store.createArtifact({
    id: "spec-1",
    title: "Spec One",
    kind: "html",
    namespace: "core",
    content: "<p>Spec</p>",
    lease: {
      holderId: "codex:target-owner",
      cli: "codex",
      startedAt: now,
      expiresAt,
    },
  });

  // Thread 1 has its own thread.lease that takes precedence over target lease
  const createRes1 = await fetch(`${env.url}/api/targets/spec-1/threads`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      revision: 1,
      anchor: { type: "page" },
      title: "Pick strategy",
      options: [{ id: "opt-a", label: "Option A" }],
      lease: {
        holderId: "claude-code:thread-asker",
        cli: "claude-code",
        startedAt: now,
        expiresAt,
      },
      author: "agent",
      text: "Which strategy?",
    }),
  });
  assert.equal(createRes1.status, 201);
  const t1 = z
    .object({ thread: ThreadSchema })
    .parse(await createRes1.json()).thread;
  assert.equal(t1.state, "unread");

  // Thread 2 has NO thread.lease -> should fall back to spec-1's target lease
  const createRes2 = await fetch(`${env.url}/api/targets/spec-1/threads`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      revision: 1,
      anchor: { type: "page" },
      title: "Check copy",
      author: "agent",
      text: "Does the heading read clearly?",
    }),
  });
  assert.equal(createRes2.status, 201);
  const t2 = z
    .object({ thread: ThreadSchema })
    .parse(await createRes2.json()).thread;

  // Reply to thread 1 via overlay artifact /messages endpoint with selectedOptionId only
  const reply1 = await fetch(
    `${env.url}/__pair/api/artifacts/spec-1/threads/${t1.id}/messages`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json", Origin: env.url },
      body: JSON.stringify({ selectedOptionId: "opt-a" }),
    },
  );
  assert.equal(reply1.status, 200);
  const updated1 = env.server.store.getThread("spec-1", t1.id);
  assert.equal(updated1?.messages.at(-1)?.selectedOptionId, "opt-a");
  assert.equal(updated1?.messages.at(-1)?.text, "Option A");

  // Reply to thread 2 via /api/targets/:id/threads/:tid/messages
  const reply2 = await fetch(
    `${env.url}/api/targets/spec-1/threads/${t2.id}/messages`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        author: "reviewer",
        text: "Looks crisp.",
      }),
    },
  );
  assert.equal(reply2.status, 200);

  // Verify hub.log recorded thread-asker for thread 1 and target-owner fallback for thread 2
  const hubLog = readFileSync(
    path.join(env.stateDir, "hub", "hub.log"),
    "utf8",
  );
  const logLines = hubLog.trim().split("\n");
  assert.equal(logLines.length, 2);
  assert.match(logLines[0] ?? "", /claude-code:thread-asker/);
  assert.match(logLines[0] ?? "", /\[selected: opt-a\]/);
  assert.match(logLines[1] ?? "", /codex:target-owner/);
  assert.match(logLines[1] ?? "", /Looks crisp\./);

  // Both agent-started notifications were marked read after reviewer replies
  const unread = env.server.indexDb.listNotifications({ unreadOnly: true });
  assert.equal(unread.items.length, 0);
});

void test("search curation persists pinned thread IDs and returns them in GET /api/search pinnedIds", async (t) => {
  const env = await startServer(t);
  const thread = env.server.store.createThread("ask-pin1", {
    revision: 1,
    anchor: { type: "external", source: "claude-code", label: "payments" },
    title: "Webhook retention",
    author: "agent",
    text: "Keep claimed event IDs for 7 days?",
  });
  const docId = `thread:${thread.targetId}:${thread.id}`;

  const pinRes = await fetch(
    `${env.url}/api/search/${encodeURIComponent(docId)}/curation`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ tier: "pinned" }),
    },
  );
  assert.equal(pinRes.status, 200);

  const searchRes = await fetch(`${env.url}/api/search`);
  assert.equal(searchRes.status, 200);
  const searchJson = z
    .object({ pinnedIds: z.array(z.string()) })
    .parse(await searchRes.json());
  assert.ok(searchJson.pinnedIds.includes(docId));

  const unpinRes = await fetch(
    `${env.url}/api/search/${encodeURIComponent(docId)}/curation`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ tier: null }),
    },
  );
  assert.equal(unpinRes.status, 200);

  const afterRes = await fetch(`${env.url}/api/search`);
  const afterJson = z
    .object({ pinnedIds: z.array(z.string()) })
    .parse(await afterRes.json());
  assert.equal(afterJson.pinnedIds.includes(docId), false);
});

void test("resolveThreadMeta preserves anchor.route on collections and artifacts and preserves route on overlay thread creation", async (t) => {
  const env = await startServer(t);
  env.server.store.createCollection({
    id: "pair-1-preview",
    providerId: "pair",
    namespace: "pair",
    title: "Pair Preview",
    round: 1,
  });
  env.server.store.createArtifact({
    id: "art-proxy",
    title: "Proxy App",
    kind: "html",
    namespace: "docs",
    content: "<p>App</p>",
  });

  // Create thread via overlay endpoint with explicit anchor.route on collection page
  const createOverlayRes = await fetch(
    `${env.url}/__pair/api/artifacts/pair-1-preview/threads`,
    {
      method: "POST",
      headers: { "content-type": "application/json", Origin: env.url },
      body: JSON.stringify({
        anchor: {
          kind: "element",
          selector: "#card-1",
          label: "Card 1",
          route: "/s/pair-1-preview/p/interactive-cards",
        },
        markdown: "Should this card stay expanded?",
      }),
    },
  );
  assert.equal(createOverlayRes.status, 201);
  const createdBody = z
    .object({ thread: z.object({ id: z.string() }) })
    .parse(await createOverlayRes.json());
  const storedCollectionThread = env.server.store.getThread(
    "pair-1-preview",
    createdBody.thread.id,
  );
  assert.ok(storedCollectionThread);
  assert.equal(
    storedCollectionThread.anchor.route,
    "/s/pair-1-preview/p/interactive-cards",
  );
  const colMeta = resolveThreadMeta(env.server.store, storedCollectionThread);
  assert.equal(
    colMeta.href,
    `/s/pair-1-preview/p/interactive-cards#thread=${encodeURIComponent(storedCollectionThread.id)}`,
  );
  assert.equal(colMeta.fallbackHref, "/s/pair-1-preview/p/interactive-cards");

  // Artifact with sub-route anchor.route resolves to /a/:id/:route#thread=...
  const artThread = env.server.store.createThread("art-proxy", {
    revision: 1,
    anchor: { type: "element", selector: "#btn", route: "/settings" },
    author: "agent",
    text: "Check settings button",
  });
  const artMeta = resolveThreadMeta(env.server.store, artThread);
  assert.equal(
    artMeta.href,
    `/a/art-proxy/settings#thread=${encodeURIComponent(artThread.id)}`,
  );

  // External thread preserves origin-relative anchor.href as source document link
  const extThread = env.server.store.createThread("ask-ext", {
    revision: 1,
    anchor: {
      type: "external",
      source: "payments",
      label: "Webhook failure cases",
      href: "/s/webhook/p/failure-cases",
    },
    author: "agent",
    text: "Keep claimed event IDs for 7 days?",
  });
  const extMeta = resolveThreadMeta(env.server.store, extThread);
  assert.equal(extMeta.href, "/s/webhook/p/failure-cases");

  // Collection thread with anchor.pageId (no explicit anchor.route) resolves to /s/:id/p/:pageId#thread=...
  const pageIdThread = env.server.store.createThread("pair-1-preview", {
    revision: 1,
    pageId: "overview",
    anchor: {
      type: "text",
      quote: "Overview section",
      pageId: "overview",
    },
    author: "agent",
    text: "Check overview wording",
  });
  const pageIdMeta = resolveThreadMeta(env.server.store, pageIdThread);
  assert.equal(
    pageIdMeta.href,
    `/s/pair-1-preview/p/overview#thread=${encodeURIComponent(pageIdThread.id)}`,
  );
  const snapRes = await fetch(
    `${env.url}/__pair/api/artifacts/pair-1-preview/state`,
  );
  assert.equal(snapRes.status, 200);
  const snapBody = z
    .object({
      feedback: z.object({
        threads: z.array(
          z.object({
            id: z.string(),
            anchor: z.object({
              route: z.string().optional(),
              pageId: z.string().optional(),
            }),
          }),
        ),
      }),
    })
    .parse(await snapRes.json());
  const overlayPageThread = snapBody.feedback.threads.find(
    (item) => item.id === pageIdThread.id,
  );
  assert.equal(overlayPageThread?.anchor.route, "/s/pair-1-preview/p/overview");
  assert.equal(overlayPageThread?.anchor.pageId, "overview");
});

void test("overlay drawing & same-named uploads get unique filenames and never collide on asset URL", async (t) => {
  const env = await startServer(t);

  env.server.store.createArtifact({
    id: "art-sketch",
    title: "Sketch Target",
    kind: "html",
    namespace: "docs",
    content: "<p>Canvas</p>",
  });

  const pngA = Buffer.from([137, 80, 78, 71, 1, 2, 3, 4]);
  const pngB = Buffer.from([137, 80, 78, 71, 9, 8, 7, 6]);
  const uploadDrawing = async (
    bytes: Buffer,
    fileName?: string,
  ): Promise<{ id: string; fileName: string }> => {
    const res = await fetch(
      `${env.url}/__pair/api/artifacts/art-sketch/assets`,
      {
        method: "POST",
        headers: { "content-type": "application/json", Origin: env.url },
        body: JSON.stringify({
          kind: "drawing",
          mimeType: "image/png",
          dataBase64: bytes.toString("base64"),
          ...(fileName ? { fileName } : {}),
        }),
      },
    );
    assert.equal(res.status, 201);
    return z
      .object({ id: z.string(), fileName: z.string() })
      .parse(await res.json());
  };

  const sketch1 = await uploadDrawing(pngA);
  const sketch2 = await uploadDrawing(pngB);
  assert.notEqual(sketch1.fileName, sketch2.fileName);
  assert.match(sketch1.fileName, /^drawing-/);
  assert.match(sketch2.fileName, /^drawing-/);

  const fetchBytes = async (fileName: string): Promise<Buffer> => {
    const res = await fetch(
      `${env.url}/__pair/api/artifacts/art-sketch/assets/${encodeURIComponent(fileName)}`,
    );
    assert.equal(res.status, 200);
    return Buffer.from(await res.arrayBuffer());
  };
  assert.deepEqual(await fetchBytes(sketch1.fileName), pngA);
  assert.deepEqual(await fetchBytes(sketch2.fileName), pngB);

  const dup1 = await uploadDrawing(pngA, "diagram.png");
  const dup2 = await uploadDrawing(pngB, "diagram.png");
  assert.notEqual(dup1.fileName, dup2.fileName);
  assert.deepEqual(await fetchBytes(dup1.fileName), pngA);
  assert.deepEqual(await fetchBytes(dup2.fileName), pngB);
});

void test("GET /api/threads preserves explicit thread namespace even when anchor.source differs", async (t) => {
  const env = await startServer(t);

  const ask = env.server.store.createThread("ask-ns", {
    revision: 1,
    namespace: "payments",
    anchor: {
      type: "external",
      source: "claude-code",
      label: "Checkout repo",
    },
    title: "Retention policy",
    author: "agent",
    text: "Keep webhook IDs for 7 days?",
  });

  const listRes = await fetch(`${env.url}/api/threads?namespace=payments`);
  assert.equal(listRes.status, 200);
  const body = z
    .object({
      threads: z.array(z.object({ id: z.string(), namespace: z.string() })),
    })
    .parse(await listRes.json());
  const match = body.threads.find((item) => item.id === ask.id);
  assert.ok(match, "expected explicit-namespace thread in ?namespace=payments");
  assert.equal(match.namespace, "payments");
});

void test("POST /api/system/broadcast relays SSE events to live listeners and rejects unknown events", async (t) => {
  const env = await startServer(t);
  const received: Array<{ event: string; data: unknown }> = [];
  const unsubscribe = env.server.sse.subscribe((event, data) => {
    received.push({ event, data });
  });
  t.after(unsubscribe);

  const okRes = await fetch(`${env.url}/api/system/broadcast`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      event: "thread:updated",
      data: { targetId: "demo-art", threadId: "thr-1" },
    }),
  });
  assert.equal(okRes.status, 200);
  assert.equal(received.length, 1);
  assert.equal(received[0]?.event, "thread:updated");
  assert.deepEqual(received[0]?.data, {
    targetId: "demo-art",
    threadId: "thr-1",
  });

  const badRes = await fetch(`${env.url}/api/system/broadcast`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ event: "not:a:real:event", data: {} }),
  });
  assert.equal(badRes.status, 400);
});

void test("replying to an existing thread after agent disconnects updates thread delivery to wake_unavailable", async (t) => {
  const env = await startServer(t);
  env.server.store.createArtifact({
    id: "art-disconnect",
    title: "Disconnect Test",
    kind: "html",
    content: "<p>Hello</p>",
    lease: {
      holderId: "antigravity:test-conv",
      cli: "antigravity",
      pid: process.pid,
      startedAt: new Date().toISOString(),
      expiresAt: new Date(Date.now() + 60_000).toISOString(),
    },
  });

  const createRes = await fetch(
    `${env.url}/__pair/api/artifacts/art-disconnect/threads`,
    {
      method: "POST",
      headers: { "content-type": "application/json", Origin: env.url },
      body: JSON.stringify({
        anchor: { kind: "page" },
        text: "First turn while live",
      }),
    },
  );
  assert.equal(createRes.status, 201);
  const created = z
    .object({ thread: z.object({ id: z.string() }) })
    .parse(await createRes.json());

  // Disconnect agent so target lease is null (offline)
  env.server.store.updateArtifact("art-disconnect", { lease: null });

  const replyRes = await fetch(
    `${env.url}/__pair/api/artifacts/art-disconnect/threads/${encodeURIComponent(created.thread.id)}/messages`,
    {
      method: "POST",
      headers: { "content-type": "application/json", Origin: env.url },
      body: JSON.stringify({ text: "Follow-up after disconnect" }),
    },
  );
  assert.equal(replyRes.status, 200);

  const stateRes = await fetch(
    `${env.url}/__pair/api/artifacts/art-disconnect/state`,
  );
  assert.equal(stateRes.status, 200);
  const stateBody = z
    .object({
      feedback: z.object({
        threads: z.array(
          z.object({
            id: z.string(),
            messages: z.array(
              z.object({
                author: z.string(),
                delivery: z.object({ state: z.string() }).optional(),
              }),
            ),
          }),
        ),
      }),
    })
    .parse(await stateRes.json());
  const thread = stateBody.feedback.threads.find(
    (item) => item.id === created.thread.id,
  );
  assert.equal(thread?.messages.at(-1)?.delivery?.state, "wake_unavailable");
});

void test("marking a thread read preserves updatedAt and inbox order while resolve/reopen bumps updatedAt", async (t) => {
  const env = await startServer(t);
  env.server.store.createArtifact({
    id: "art-order",
    title: "Order Test",
    kind: "html",
    content: "<p>Order</p>",
  });

  const older = env.server.store.createThread("art-order", {
    revision: 1,
    anchor: { type: "page" },
    author: "agent",
    text: "Older unread thread",
  });
  await new Promise((r) => setTimeout(r, 15));
  const newer = env.server.store.createThread("art-order", {
    revision: 1,
    anchor: { type: "page" },
    author: "agent",
    text: "Newer unread thread",
  });

  const markReadRes = await fetch(
    `${env.url}/__pair/api/artifacts/art-order/threads/${encodeURIComponent(older.id)}`,
    {
      method: "PATCH",
      headers: { "content-type": "application/json", Origin: env.url },
      body: JSON.stringify({ unread: false }),
    },
  );
  assert.equal(markReadRes.status, 200);

  const afterRead = env.server.store.getThread("art-order", older.id);
  assert.equal(afterRead?.state, "waiting");
  assert.equal(afterRead?.updatedAt, older.updatedAt);

  const inboxBody = z
    .object({ threads: z.array(z.object({ id: z.string() })) })
    .parse(await (await fetch(`${env.url}/api/threads`)).json());
  assert.deepEqual(
    inboxBody.threads.map((item) => item.id),
    [newer.id, older.id],
  );

  await new Promise((r) => setTimeout(r, 15));
  const resolveRes = await fetch(
    `${env.url}/__pair/api/artifacts/art-order/threads/${encodeURIComponent(older.id)}`,
    {
      method: "PATCH",
      headers: { "content-type": "application/json", Origin: env.url },
      body: JSON.stringify({ resolved: true }),
    },
  );
  assert.equal(resolveRes.status, 200);
  const afterResolve = env.server.store.getThread("art-order", older.id);
  assert.equal(afterResolve?.state, "resolved");
  assert.notEqual(afterResolve?.updatedAt, older.updatedAt);
});

void test("GET /api/threads preserves custom plugin route prefixes without /s/:id mangling", async (t) => {
  const env = await startServer(t);
  env.server.store.createCollection({
    id: "pr-412",
    title: "PR #412",
    providerId: "code-review",
    namespace: "code-review",
    round: 1,
    pages: [],
  });
  const thread = env.server.store.createThread("pr-412", {
    anchor: {
      type: "element",
      selector: "#line-14",
      route: "/r/pr-412/files/clipboard",
    },
    text: "Inline diff comment",
  });
  const res = await fetch(`${env.url}/api/threads`);
  assert.equal(res.status, 200);
  const body = z
    .object({
      threads: z.array(z.object({ id: z.string(), href: z.string() })),
    })
    .parse(await res.json());
  const match = body.threads.find((item) => item.id === thread.id);
  assert.equal(match?.href, `/r/pr-412/files/clipboard#thread=${thread.id}`);
});

void test("submission resets thread includeInReview, re-opts in on new activity, and includes newly resolved threads once", async (t) => {
  const env = await startServer(t);
  env.server.store.createArtifact({
    id: "art-send-scope",
    title: "Send Scope",
    kind: "html",
    content: "<p>Hello</p>",
    namespace: "artifact",
  });
  const base = `${env.url}/__pair/api/artifacts/art-send-scope`;
  const headers = { "content-type": "application/json", Origin: env.url };

  // Create two threads (both start includeInReview: true)
  const t1Res = await fetch(`${base}/threads`, {
    method: "POST",
    headers,
    body: JSON.stringify({ anchor: { kind: "page" }, markdown: "First Q" }),
  });
  assert.equal(t1Res.status, 201);
  const t1Id = z
    .object({ thread: z.object({ id: z.string() }) })
    .parse(await t1Res.json()).thread.id;

  const t2Res = await fetch(`${base}/threads`, {
    method: "POST",
    headers,
    body: JSON.stringify({ anchor: { kind: "page" }, markdown: "Second Q" }),
  });
  assert.equal(t2Res.status, 201);
  const t2Id = z
    .object({ thread: z.object({ id: z.string() }) })
    .parse(await t2Res.json()).thread.id;

  // Send 1: both included, then reset to includeInReview: false with lastSentAt
  const sub1Res = await fetch(`${base}/submissions`, {
    method: "POST",
    headers,
    body: JSON.stringify({ summary: "Round 1" }),
  });
  assert.equal(sub1Res.status, 201);
  const sub1 = z
    .object({
      feedback: z.object({
        threads: z.array(
          z.object({
            id: z.string(),
            includeInReview: z.boolean(),
            lastSentAt: z.string().optional(),
            resolvedAt: z.string().optional(),
          }),
        ),
      }),
    })
    .parse(await sub1Res.json());
  for (const th of sub1.feedback.threads) {
    assert.equal(th.includeInReview, false);
    assert.ok(th.lastSentAt);
  }

  // New reviewer reply on t1 flips includeInReview back to true; resolving t2 stamps resolvedAt
  await new Promise((r) => setTimeout(r, 15));
  const replyRes = await fetch(`${base}/threads/${t1Id}/messages`, {
    method: "POST",
    headers,
    body: JSON.stringify({ markdown: "Follow-up on t1" }),
  });
  assert.equal(replyRes.status, 200);
  const resolveRes = await fetch(`${base}/threads/${t2Id}`, {
    method: "PATCH",
    headers,
    body: JSON.stringify({ resolved: true }),
  });
  assert.equal(resolveRes.status, 200);
  const afterPatch = z
    .object({
      feedback: z.object({
        threads: z.array(
          z.object({
            id: z.string(),
            includeInReview: z.boolean(),
            resolved: z.boolean(),
            resolvedAt: z.string().optional(),
          }),
        ),
      }),
    })
    .parse(await resolveRes.json());
  assert.equal(
    afterPatch.feedback.threads.find((x) => x.id === t1Id)?.includeInReview,
    true,
  );
  const t2After = afterPatch.feedback.threads.find((x) => x.id === t2Id);
  assert.equal(t2After?.resolved, true);
  assert.ok(t2After?.resolvedAt);

  // Send 2: batch includes t2 with resolved: true once
  const sub2Res = await fetch(`${base}/submissions`, {
    method: "POST",
    headers,
    body: JSON.stringify({ summary: "Round 2" }),
  });
  assert.equal(sub2Res.status, 201);
  const batches2 = env.server.store.listFeedback("art-send-scope");
  const latestBatch2 = batches2.at(-1);
  const resolvedEntry = latestBatch2?.threads?.find((x) => x.id === t2Id);
  assert.equal(resolvedEntry?.resolved, true);

  // Send 3: t2 does NOT repeat in batch.threads
  const sub3Res = await fetch(`${base}/submissions`, {
    method: "POST",
    headers,
    body: JSON.stringify({ summary: "Round 3" }),
  });
  assert.equal(sub3Res.status, 201);
  const latestBatch3 = env.server.store.listFeedback("art-send-scope").at(-1);
  assert.equal(
    latestBatch3?.threads?.find((x) => x.id === t2Id),
    undefined,
  );
});

void test("namespaced NotificationProvider markRead, buildOverlayHtml, proxy shim bypasses, and Zod field-path errors", async (t) => {
  const markedIds: string[] = [];
  let overlaySnippet = "";
  const rootDir = mkdtempSync(path.join(os.tmpdir(), "pair-vanguard-hard-"));
  const vanguardPlugin: PairPlugin = {
    id: "vanguard-test",
    register(ctx) {
      if ("server" in ctx && ctx.server && typeof ctx.server === "object") {
        const srv: Partial<PluginServerContext> = ctx.server;
        if (typeof srv.buildOverlayHtml === "function") {
          overlaySnippet = srv.buildOverlayHtml({
            artifactId: "vg-1",
            title: "VG",
            apiBase: "/__pair/api/artifacts/vg-1",
            revision: 1,
            hasPrevious: false,
          });
        }
      }
      ctx.registerNotificationProvider({
        id: "vanguard-sla",
        listNotifications() {
          return [
            {
              id: "vanguard-sla:gate-4092",
              providerId: "vanguard-test",
              namespace: "vanguard",
              targetId: "vg-1",
              title: "SLO Breach",
              summary: "Error budget burned",
              category: "status",
              href: "/vanguard/vg-1",
              fallbackHref: "/vanguard/vg-1",
              unread: !markedIds.includes("vanguard-sla:gate-4092"),
              createdAt: "2026-12-20T12:00:00.000Z",
            },
          ];
        },
        markRead(id) {
          markedIds.push(id);
        },
      });
    },
  };
  const server = createPairServer({
    port: 0,
    host: "127.0.0.1",
    stateDir: path.join(rootDir, "state"),
    configDir: path.join(rootDir, "config"),
    env: { PAIR_WAKE: "off" },
    heartbeatMs: 0,
    plugins: [vanguardPlugin],
    loadSettingsPlugins: false,
  });
  const bound = await server.listen();
  t.after(async () => {
    await server.close();
    rmSync(rootDir, { recursive: true, force: true });
  });
  const env = { server, url: bound.url };

  // 1. ctx.server.buildOverlayHtml returns full module + config injection snippet
  assert.match(overlaySnippet, /id="__pair_config__"/);
  assert.match(overlaySnippet, /data-pair-overlay="1"/);

  // 2. Provider notification ID containing `:` marks read cleanly (200) and invokes markRead()
  const readRes = await fetch(
    `${env.url}/api/notifications/${encodeURIComponent("vanguard-sla:gate-4092")}/read`,
    { method: "POST", headers: { Origin: env.url } },
  );
  assert.equal(readRes.status, 200);
  assert.deepEqual(markedIds, ["vanguard-sla:gate-4092"]);

  // 3. Zod validation errors include field path (e.g. anchor.type)
  env.server.store.createArtifact({
    id: "art-zod-path",
    title: "Zod test",
    kind: "html",
    content: "<p>Hi</p>",
  });
  const badThreadRes = await fetch(
    `${env.url}/api/targets/art-zod-path/threads`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json", Origin: env.url },
      body: JSON.stringify({
        revision: 1,
        anchor: { kind: "page" },
        text: "Hello",
      }),
    },
  );
  assert.equal(badThreadRes.status, 400);
  const badBody = z
    .object({ error: z.string() })
    .parse(await badThreadRes.json());
  assert.match(badBody.error, /anchor\.type/);

  // 4. attach_url proxy runtime shim bypasses overlay /api/config, /api/notifications, /api/targets/ and wraps EventSource
  const upstream = http.createServer((_req, res) => {
    res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
    res.end(
      "<!doctype html><html><head></head><body><h1>App</h1></body></html>",
    );
  });
  await new Promise<void>((resolve) =>
    upstream.listen(0, "127.0.0.1", resolve),
  );
  t.after(
    () => new Promise<void>((resolve) => upstream.close(() => resolve())),
  );
  const upAddr = upstream.address();
  assert.ok(upAddr && typeof upAddr === "object");
  env.server.store.createArtifact({
    id: "proxy-shim-check",
    title: "Proxy App",
    kind: "url",
    content: `http://127.0.0.1:${upAddr.port}`,
  });
  const proxiedHtml = await (
    await fetch(`${env.url}/a/proxy-shim-check`)
  ).text();
  assert.match(proxiedHtml, /\/api\/config/);
  assert.match(proxiedHtml, /\/api\/notifications/);
  assert.match(proxiedHtml, /\/api\/targets\//);
  assert.match(proxiedHtml, /window\.EventSource/);
});

void test("deleting an unread thread marks Bell read with notification:read SSE and unreadCount ignores LIMIT", async (t) => {
  const env = await startServer(t);
  env.server.store.createArtifact({
    id: "ghost-bell-art",
    title: "Ghost Bell",
    kind: "html",
    content: "<p>Hello</p>",
  });
  const createRes = await fetch(
    `${env.url}/api/targets/ghost-bell-art/threads`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        revision: 1,
        anchor: { type: "page" },
        author: "agent",
        text: "Unread question",
      }),
    },
  );
  assert.equal(createRes.status, 201);
  const thread = z
    .object({ thread: ThreadSchema })
    .parse(await createRes.json()).thread;

  const before = env.server.indexDb.listNotifications({ unreadOnly: true });
  assert.equal(before.unreadCount, 1);
  const notifId = before.items[0]?.id;
  assert.ok(notifId);

  const readBroadcasts: unknown[] = [];
  const unsubscribe = env.server.sse.subscribe((event, data) => {
    if (event === "notification:read") readBroadcasts.push(data);
  });
  t.after(unsubscribe);

  const delRes = await fetch(
    `${env.url}/__pair/api/artifacts/ghost-bell-art/threads/${encodeURIComponent(thread.id)}`,
    { method: "DELETE", headers: { Origin: env.url } },
  );
  assert.equal(delRes.status, 200);
  assert.deepEqual(readBroadcasts, [{ id: notifId }]);
  assert.equal(env.server.indexDb.listNotifications().unreadCount, 0);

  for (let i = 1; i <= 5; i += 1) {
    env.server.indexDb.upsertNotification({
      id: `limit-notif-${i}`,
      providerId: "artifact",
      namespace: "artifact",
      targetId: "ghost-bell-art",
      title: `Notice ${i}`,
      summary: `Body ${i}`,
      category: "reply",
      href: `/a/ghost-bell-art#n${i}`,
      fallbackHref: "/a/ghost-bell-art",
      unread: true,
      createdAt: new Date(Date.now() + i * 1000).toISOString(),
    });
  }
  const sliced = env.server.indexDb.listNotifications({ limit: 2 });
  assert.equal(sliced.items.length, 2);
  assert.equal(sliced.unreadCount, 5);
});
