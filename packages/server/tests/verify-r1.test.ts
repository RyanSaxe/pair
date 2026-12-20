import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import type { TestContext } from "node:test";
import { z } from "zod";
import {
  createPairServer,
  extractIndexableText,
  loadMcpSettings,
  resolveMcpSettingsPath,
} from "../src/index.ts";
import type { PairServerHandle } from "../src/index.ts";

async function startServer(t: TestContext): Promise<{
  readonly root: string;
  readonly stateDir: string;
  readonly configDir: string;
  readonly server: PairServerHandle;
  readonly url: string;
}> {
  const root = mkdtempSync(path.join(os.tmpdir(), "pair-server-vr1-"));
  const stateDir = path.join(root, "state");
  const configDir = path.join(root, "config");
  const server = createPairServer({
    port: 0,
    host: "127.0.0.1",
    stateDir,
    configDir,
    env: { PAIR_WAKE: "off" },
    heartbeatMs: 0,
    overlayBundle: "window.__pairTestOverlay = true;",
  });
  const bound = await server.listen();
  t.after(async () => {
    await server.close();
    rmSync(root, { recursive: true, force: true });
  });
  return { root, stateDir, configDir, server, url: bound.url };
}

void test("B01: loadMcpSettings includes settings file path on malformed JSON and invalid schema", (t) => {
  const root = mkdtempSync(path.join(os.tmpdir(), "pair-settings-err-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const settingsPath = resolveMcpSettingsPath({ configDir: root });
  mkdirSync(path.dirname(settingsPath), { recursive: true });

  writeFileSync(settingsPath, "{malformed", "utf8");
  assert.throws(
    () => loadMcpSettings({ configDir: root }),
    (err: unknown) =>
      err instanceof Error && err.message.includes(settingsPath),
  );

  writeFileSync(settingsPath, JSON.stringify({ plugins: "not-array" }), "utf8");
  assert.throws(
    () => loadMcpSettings({ configDir: root }),
    (err: unknown) =>
      err instanceof Error && err.message.includes(settingsPath),
  );
});

void test("B04 + B11: overlay Send preserves note attachments and structured input metadata", async (t) => {
  const env = await startServer(t);
  env.server.store.createArtifact({
    id: "att-art",
    title: "Attachment & Input Test",
    kind: "html",
    content: "<p>Review me</p>",
  });

  // Upload an image attachment and attach it to a general note
  const pngBytes = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10, 1, 2, 3, 4]);
  const uploadRes = await fetch(
    `${env.url}/__pair/api/att-art/attachments?filename=shot.png`,
    {
      method: "POST",
      headers: { "Content-Type": "image/png", Origin: env.url },
      body: pngBytes,
    },
  );
  assert.equal(uploadRes.status, 201);
  const uploaded = z
    .object({
      id: z.string(),
      kind: z.enum(["image", "drawing", "file"]),
      mimeType: z.string(),
      fileName: z.string(),
      filePath: z.string(),
    })
    .parse(await uploadRes.json());

  const noteRes = await fetch(`${env.url}/__pair/api/att-art/notes`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Origin: env.url },
    body: JSON.stringify({
      anchor: { kind: "page", pageId: "overview" },
      text: "See attached screenshot",
      attachments: [uploaded],
    }),
  });
  assert.equal(noteRes.status, 201);

  // Merge both structured input objects and plain inputs with inputMeta
  const inputsRes = await fetch(`${env.url}/__pair/api/att-art/inputs`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Origin: env.url },
    body: JSON.stringify({
      inputs: {
        cap: {
          value: "60s",
          label: "Maximum delay",
          valueLabel: "60 seconds",
          kind: "decision",
          pageId: "change",
        },
        reason: {
          value: "Three failed charges.",
          label: "Failure scenario",
          kind: "text",
          pageId: "change",
        },
        legacy_check: ["a", "b"],
      },
      inputMeta: {
        legacy_check: {
          label: "Preflight",
          options: { a: "Runbook updated", b: "Alerts ready" },
        },
      },
    }),
  });
  assert.equal(inputsRes.status, 200);

  const subRes = await fetch(`${env.url}/__pair/api/att-art/submissions`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Origin: env.url },
    body: JSON.stringify({ summary: "Batch with attachments and labels" }),
  });
  assert.equal(subRes.status, 201);

  const batches = env.server.store.listFeedback("att-art");
  assert.equal(batches.length, 1);
  const firstBatch = batches[0];
  assert.ok(firstBatch);
  const items = firstBatch.items;
  const noteItem = items.find((i) => i.kind === "note");
  assert.ok(noteItem && noteItem.attachments);
  assert.equal(noteItem.pageId, "overview");
  assert.equal(noteItem.attachments.length, 1);
  assert.equal(noteItem.attachments[0]?.id, uploaded.id);

  const capItem = items.find((i) => i.id === "input-cap");
  assert.ok(capItem);
  assert.equal(capItem.kind, "decision");
  assert.equal(capItem.label, "Maximum delay");
  assert.equal(capItem.value, "60s");
  assert.equal(capItem.text, "60 seconds (60s)");
  assert.equal(capItem.pageId, "change");

  const reasonItem = items.find((i) => i.id === "input-reason");
  assert.ok(reasonItem);
  assert.equal(reasonItem.kind, "question");
  assert.equal(reasonItem.label, "Failure scenario");
  assert.equal(reasonItem.value, "Three failed charges.");
  assert.equal(reasonItem.pageId, "change");

  const checkItem = items.find((i) => i.id === "input-legacy_check");
  assert.ok(checkItem);
  assert.equal(checkItem.kind, "checklist");
  assert.equal(checkItem.label, "Preflight");
  assert.deepEqual(checkItem.value, ["a", "b"]);
  assert.equal(checkItem.text, "Runbook updated, Alerts ready");
});

void test("B09 + B12 + B15 + B16: generic collection overlay, lease-only timestamp, thread TSX validation, and /favicon.ico", async (t) => {
  const env = await startServer(t);

  // B16: /favicon.ico returns 204 instead of 404
  const favRes = await fetch(`${env.url}/favicon.ico`);
  assert.equal(favRes.status, 204);

  // B09: generic collection /s/:id injects overlay script & config
  const col = env.server.store.createCollection({
    id: "gen-col",
    title: "Billing Collection",
    round: 1,
    pages: [],
  });
  const colRes = await fetch(`${env.url}/s/gen-col`);
  assert.equal(colRes.status, 200);
  const colHtml = await colRes.text();
  assert.match(colHtml, /window\.__PAIR_OVERLAY_CONFIG__/);
  assert.match(colHtml, /"artifactId":"gen-col"/);
  assert.match(colHtml, /data-pair-overlay="1"/);

  // B12: lease-only update does NOT bump contentUpdatedAt or updatedAt
  const initialUpdatedAt = col.updatedAt;
  const initialContentAt =
    env.server.store.getCollectionContentUpdatedAt("gen-col");
  await new Promise((r) => setTimeout(r, 15));
  const afterLease = env.server.store.updateCollection("gen-col", {
    lease: {
      holderId: "mcp-1",
      cli: "codex",
      startedAt: new Date().toISOString(),
      expiresAt: new Date(Date.now() + 60_000).toISOString(),
    },
  });
  assert.equal(afterLease?.updatedAt, initialUpdatedAt);
  assert.equal(
    env.server.store.getCollectionContentUpdatedAt("gen-col"),
    initialContentAt,
  );

  // B15: HTTP thread message API rejects unbound TSX <Callout> with 400
  const thread = env.server.store.createThread("gen-col", {
    revision: 1,
    anchor: { type: "page" },
    author: "reviewer",
    text: "Check this",
  });
  const badReply = await fetch(
    `${env.url}/api/targets/gen-col/threads/${thread.id}/messages`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json", Origin: env.url },
      body: JSON.stringify({
        author: "agent",
        tsx: `export default function R() { return <Callout title="Oops">Unbound</Callout>; }`,
      }),
    },
  );
  assert.equal(badReply.status, 400);
  assert.match(await badReply.text(), /Unbound UI component.*Callout/i);
});

void test("search: exact page-title query ranks page ahead of parent collection and separates collection page titles", async (t) => {
  const env = await startServer(t);
  const now = new Date().toISOString();
  const futureExpiry = new Date(Date.now() + 120_000).toISOString();
  const col = env.server.store.createCollection({
    id: "auth-col",
    title: "Auth hardening",
    namespace: "pair",
    round: 1,
    lease: {
      holderId: "agent-1",
      cli: "codex",
      startedAt: now,
      expiresAt: futureExpiry,
    },
    pages: [
      {
        id: "rotation",
        title: "Token rotation flow",
        artifactId: "auth-col--rotation",
        href: "/s/auth-col/p/rotation",
        status: "published",
      },
      {
        id: "rollout",
        title: "Rollout plan",
        artifactId: "auth-col--rollout",
        href: "/s/auth-col/p/rollout",
        status: "published",
      },
    ],
  });
  const colDoc = env.server.store.buildCollectionSearchDocument(col);
  assert.equal(colDoc.body, "Token rotation flow · Rollout plan");
  assert.equal(
    extractIndexableText(
      "<h1>Checkout retry overview</h1><p>Retries use jitter.</p>",
      "html",
    ),
    "Checkout retry overview · Retries use jitter.",
  );
  assert.equal(
    extractIndexableText(
      'export default function P() { return <Page title="Checkout retry overview"><p>Retries use jitter.</p></Page>; }',
      "tsx",
    ),
    "Checkout retry overview · Retries use jitter.",
  );
  env.server.indexDb.upsertDocument(colDoc);
  env.server.indexDb.upsertDocument({
    id: "pair:auth-col:page:rotation",
    providerId: "pair",
    namespace: "pair",
    targetId: "auth-col",
    title: "Token rotation flow",
    subtitle: "Auth hardening · Round 1",
    body: `Token rotation flow · ${"Refresh keys expire every 15 minutes with automatic revocation. ".repeat(80)}`,
    href: "/s/auth-col/p/rotation",
    tier: "live",
    tags: ["pair", "page"],
    updatedAt: now,
  });

  const hits = env.server.indexDb.search({
    text: "Token rotation flow",
    namespace: "pair",
  });
  assert.equal(hits.length, 2);
  assert.equal(hits[0]?.document.id, "pair:auth-col:page:rotation");
  assert.equal(hits[1]?.document.id, "collection:auth-col");
  assert.ok((hits[0]?.score ?? 0) > (hits[1]?.score ?? 0));
  assert.match(hits[1]?.snippet ?? "", /· Rollout plan/);
});
