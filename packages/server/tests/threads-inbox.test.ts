import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import type { TestContext } from "node:test";
import { ThreadSchema } from "@ryansaxe/pair-protocol";
import { z } from "zod";
import { createPairServer } from "../src/index.ts";
import type { PairServerHandle } from "../src/index.ts";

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
  assert.match(inboxHtml, /--accent: #1e66f5;/);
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

  // Reply to thread 1 via overlay artifact /reply endpoint with selectedOptionId only
  const reply1 = await fetch(
    `${env.url}/__pair/api/artifacts/spec-1/threads/${t1.id}/reply`,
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
