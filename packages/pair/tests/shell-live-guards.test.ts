import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import type { TestContext } from "node:test";
import { createToolHandlers } from "@ryansaxe/pair-mcp";
import type { PairToolHandlers } from "@ryansaxe/pair-mcp";
import { createPairServer } from "@ryansaxe/pair-server";
import type { PairServerHandle } from "@ryansaxe/pair-server";
import { z } from "zod";
import { PairSessionStore, createPairPlugin } from "../src/index.ts";

interface TestHarness {
  readonly sessions: PairSessionStore;
  readonly server: PairServerHandle;
  readonly tools: PairToolHandlers;
  readonly url: string;
}

async function startHarness(t: TestContext): Promise<TestHarness> {
  const rootDir = mkdtempSync(path.join(os.tmpdir(), "pair-live-guards-"));
  const stateDir = path.join(rootDir, "state");
  const configDir = path.join(rootDir, "config");
  const env = { ...process.env, PAIR_WAKE: "off" };
  const sessions = new PairSessionStore({ stateDir });
  const plugin = createPairPlugin({ sessions, configDir, env });
  const server = createPairServer({
    port: 0,
    host: "127.0.0.1",
    stateDir,
    configDir,
    env,
    heartbeatMs: 0,
    overlayBundle: "window.__pairOverlayLoaded = true;",
    plugins: [plugin],
    loadSettingsPlugins: false,
  });
  plugin.attachServer(server);
  const bound = await server.listen();
  const tools = createToolHandlers({
    hub: server,
    env,
    allowDefaultAgentsFallback: false,
  });
  t.after(async () => {
    await server.close();
    rmSync(rootDir, { recursive: true, force: true });
  });
  return { sessions, server, tools, url: bound.url };
}

function makeLease(): {
  holderId: string;
  cli: string;
  startedAt: string;
  expiresAt: string;
} {
  return {
    holderId: "holder-codex",
    cli: "codex",
    startedAt: new Date().toISOString(),
    expiresAt: new Date(Date.now() + 120_000).toISOString(),
  };
}

void test("round creation guard blocks unrequested advances, strips allowNewRound, and unlocks after feedback", async (t) => {
  const h = await startHarness(t);
  await h.tools.create_collection({
    id: "guard-ses",
    title: "Guard Session",
    providerId: "pair",
    lease: makeLease(),
    pages: [{ id: "overview", title: "Overview", content: "<h1>R1</h1>" }],
  });

  await assert.rejects(
    () =>
      h.tools.update_collection({
        collectionId: "guard-ses",
        round: 2,
        pages: [{ id: "overview", title: "Overview", content: "<h1>R2</h1>" }],
      }),
    (err: unknown) => {
      assert.ok(err instanceof Error);
      assert.equal(Reflect.get(err, "statusCode"), 400);
      assert.equal(
        err.message,
        "Cannot advance to round 2 before the reviewer clicks Send. Update round 1 in place, or pass metadata.allowNewRound: true if the reviewer explicitly requested a new round.",
      );
      return true;
    },
  );
  assert.equal(h.sessions.getSession("guard-ses")?.round, 1);

  // create_artifact with round > session.round must also be blocked before reviewer clicks Send
  await assert.rejects(
    () =>
      h.tools.create_artifact({
        collectionId: "guard-ses",
        pageId: "sneak",
        title: "Sneak Round 2",
        round: 2,
        content: "<h1>Sneak R2</h1>",
      }),
    (err: unknown) => {
      assert.ok(err instanceof Error);
      assert.equal(Reflect.get(err, "statusCode"), 400);
      assert.equal(
        err.message,
        "Cannot advance to round 2 before the reviewer clicks Send. Update round 1 in place, or pass metadata.allowNewRound: true if the reviewer explicitly requested a new round.",
      );
      return true;
    },
  );
  assert.equal(h.sessions.getSession("guard-ses")?.round, 1);

  await h.tools.update_collection({
    collectionId: "guard-ses",
    round: 2,
    metadata: { allowNewRound: true },
    pages: [{ id: "overview", title: "Overview", content: "<h1>R2</h1>" }],
  });
  assert.equal(h.sessions.getSession("guard-ses")?.round, 2);
  const col = h.server.store.getCollection("guard-ses");
  assert.ok(col?.metadata);
  assert.equal(col.metadata.allowNewRound, undefined);

  // Blocked again for Round 3 until reviewer clicks Send on Round 2
  await assert.rejects(
    () =>
      h.tools.update_collection({
        collectionId: "guard-ses",
        round: 3,
        pages: [{ id: "overview", title: "Overview", content: "<h1>R3</h1>" }],
      }),
    /Cannot advance to round 3 before the reviewer clicks Send/,
  );

  // Reviewer submits feedback on Round 2 -> unlocks Round 3 (even after reply_feedback)
  const batch = h.server.store.createFeedback("guard-ses", {
    revision: 2,
    intent: "keep-iterating",
    summary: "Refine section 2",
    items: [],
  });
  h.server.store.replyFeedback("guard-ses", batch.id, {
    outcome: "updated",
    summary: "Starting round 3",
  });

  await h.tools.update_collection({
    collectionId: "guard-ses",
    round: 3,
    pages: [{ id: "overview", title: "Overview", content: "<h1>R3</h1>" }],
  });
  assert.equal(h.sessions.getSession("guard-ses")?.round, 3);

  // Reviewer submits feedback on Round 3 -> unlocks Round 4 via create_artifact
  h.server.store.createFeedback("guard-ses", {
    revision: 3,
    intent: "keep-iterating",
    summary: "Publish round 4 page",
    items: [],
  });
  await h.tools.create_artifact({
    collectionId: "guard-ses",
    pageId: "overview",
    title: "Overview",
    round: 4,
    content: "<h1>R4</h1>",
  });
  assert.equal(h.sessions.getSession("guard-ses")?.round, 4);
});

function readSessionNotifications(
  sessions: PairSessionStore,
  sessionId: string,
): ReadonlyArray<{ readonly summary: string; readonly href: string }> {
  const session = sessions.getSession(sessionId);
  assert.ok(session);
  return session.notifications;
}

void test("Bell notifications stay quiet on Agreed updates and pending rounds, and count only published pages", async (t) => {
  const h = await startHarness(t);
  await h.tools.create_collection({
    id: "notif-ses",
    title: "Quiet Bell",
    providerId: "pair",
    lease: makeLease(),
    pages: [{ id: "p1", title: "Page 1", content: "<h1>P1</h1>" }],
  });

  await h.tools.update_collection({
    collectionId: "notif-ses",
    metadata: {
      agreed: {
        task: { title: "Ship cleanly" },
        items: [{ title: "No noisy Agreed notifications" }],
      },
    },
  });
  assert.equal(readSessionNotifications(h.sessions, "notif-ses").length, 0);

  await h.tools.update_collection({
    collectionId: "notif-ses",
    round: 2,
    metadata: { allowNewRound: true },
    pages: [
      { id: "a", title: "Page A", status: "started", content: "" },
      { id: "b", title: "Page B", status: "pending", content: "" },
    ],
  });
  assert.equal(readSessionNotifications(h.sessions, "notif-ses").length, 0);

  await h.tools.update_collection({
    collectionId: "notif-ses",
    pages: [
      { id: "a", title: "Page A", status: "published", content: "<p>A</p>" },
    ],
  });
  assert.equal(readSessionNotifications(h.sessions, "notif-ses").length, 0);

  await h.tools.update_collection({
    collectionId: "notif-ses",
    pages: [
      { id: "b", title: "Page B", status: "published", content: "<p>B</p>" },
    ],
  });
  const afterComplete = readSessionNotifications(h.sessions, "notif-ses");
  assert.equal(afterComplete.length, 1);
  assert.equal(afterComplete[0]?.summary, "2 pages published.");
  assert.equal(afterComplete[0]?.href, "/s/notif-ses/p/a");

  await h.tools.update_collection({
    collectionId: "notif-ses",
    round: 3,
    metadata: { allowNewRound: true },
    pages: [
      { id: "c", title: "Page C", status: "published", content: "<p>C</p>" },
      { id: "d", title: "Page D", status: "pending", content: "" },
      { id: "e", title: "Page E", status: "started", content: "" },
    ],
  });
  const afterMixed = readSessionNotifications(h.sessions, "notif-ses");
  assert.equal(afterMixed.length, 2);
  assert.equal(afterMixed[0]?.summary, "1 page published.");
  assert.equal(afterMixed[0]?.href, "/s/notif-ses/p/c");
});

void test("live set_status syncs pending pages and Work rows, and post-Send /work shows active feedback card", async (t) => {
  const h = await startHarness(t);
  await h.tools.create_collection({
    id: "work-ses",
    title: "Live Work",
    providerId: "pair",
    lease: makeLease(),
    pages: [
      {
        id: "intro",
        title: "Intro",
        status: "published",
        content: "<h1>Intro</h1>",
      },
      { id: "bench", title: "Benchmarks", status: "pending", content: "" },
    ],
  });

  // Before set_status, pending page shows Queued
  const queuedHtml = await (await fetch(`${h.url}/s/work-ses/p/bench`)).text();
  assert.match(queuedHtml, /data-page-id="bench" data-page-status="pending"/);
  assert.match(queuedHtml, /Queued/);

  // set_status with runId === pageId updates BOTH pending page placeholder and /work row
  await h.tools.set_status({
    targetId: "work-ses",
    runId: "bench",
    text: "Running p99 latency sweeps",
    state: "running",
  });

  const liveStubHtml = await (
    await fetch(`${h.url}/s/work-ses/p/bench`)
  ).text();
  assert.match(liveStubHtml, /data-page-id="bench" data-page-status="started"/);
  assert.match(liveStubHtml, /Running p99 latency sweeps/);
  assert.equal(liveStubHtml.includes(">Queued<"), false);

  const liveWorkHtml = await (await fetch(`${h.url}/s/work-ses/work`)).text();
  assert.match(liveWorkHtml, /data-page-id="bench" data-state="now"/);
  assert.match(liveWorkHtml, /Running p99 latency sweeps/);

  // Publish remaining page and finish status -> /work collapses to Round 1 summary
  await h.tools.update_collection({
    collectionId: "work-ses",
    pages: [
      {
        id: "bench",
        title: "Benchmarks",
        status: "published",
        content: "<h1>Benchmarks</h1><p>Done.</p>",
      },
    ],
  });
  await h.tools.set_status({
    targetId: "work-ses",
    runId: "bench",
    text: "Done",
    state: "done",
  });

  const doneWorkHtml = await (await fetch(`${h.url}/s/work-ses/work`)).text();
  assert.match(doneWorkHtml, /Round 1 · 2 pages built/);
  assert.equal(doneWorkHtml.includes("Working on Round 2"), false);

  // Post-Send (QA-14): submitting feedback on completed Round 1 shows active card on /work immediately
  const subRes = await fetch(
    `${h.url}/__pair/api/artifacts/work-ses/submissions`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json", Origin: h.url },
      body: JSON.stringify({
        intent: "keep-iterating",
        summary: "Add cold-start numbers",
      }),
    },
  );
  assert.equal(subRes.status, 201);

  const postSendHtml = await (await fetch(`${h.url}/s/work-ses/work`)).text();
  assert.match(postSendHtml, /Working on Round 2/);
  assert.match(postSendHtml, /Sent to agent/);
  assert.match(postSendHtml, /Round 1 · 2 pages built/);

  // Shell script includes QA-10 Radix Select hotkey guard and QA-08 mobile drawer broadcast
  assert.match(postSendHtml, /data-radix-popper-content-wrapper/);
  assert.match(postSendHtml, /\[role="listbox"\]/);
  assert.match(postSendHtml, /pairHostDrawerOpen/);
  assert.match(postSendHtml, /pair:host-drawer/);
});

void test("Working on Round N+1 timer uses pending feedback createdAt instead of an older open thread run", async (t) => {
  const h = await startHarness(t);
  await h.tools.create_collection({
    id: "timer-ses",
    title: "Timer Guard",
    providerId: "pair",
    lease: makeLease(),
    pages: [
      {
        id: "overview",
        title: "Overview",
        status: "published",
        content: "<h1>Round 1</h1>",
      },
    ],
  });

  // Start an older open thread run BEFORE reviewer clicks Send
  const threadRes = await fetch(
    `${h.url}/__pair/api/artifacts/timer-ses/threads`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json", Origin: h.url },
      body: JSON.stringify({ anchor: { kind: "page" }, markdown: "Old q" }),
    },
  );
  assert.equal(threadRes.status, 201);
  const threadJson = z
    .object({
      feedback: z.object({
        runs: z.record(z.object({ startedAt: z.string() })),
      }),
    })
    .parse(await threadRes.json());
  const oldThreadStartedAt = Object.values(threadJson.feedback.runs)[0]
    ?.startedAt;
  assert.ok(oldThreadStartedAt);

  // Wait briefly so Send's feedback batch has a strictly newer timestamp
  await new Promise((r) => setTimeout(r, 25));

  const subRes = await fetch(
    `${h.url}/__pair/api/artifacts/timer-ses/submissions`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json", Origin: h.url },
      body: JSON.stringify({
        intent: "keep-iterating",
        summary: "Please start round 2",
      }),
    },
  );
  assert.equal(subRes.status, 201);
  const batch = h.server.store.listFeedback("timer-ses").at(-1);
  assert.ok(batch);
  assert.ok(batch.createdAt > oldThreadStartedAt);

  const workHtml = await (await fetch(`${h.url}/s/timer-ses/work`)).text();
  assert.match(workHtml, /Working on Round 2/);
  const elapsedMatch =
    /<time class="pair-round-elapsed" data-started-at="([^"]+)"/.exec(workHtml);
  assert.ok(elapsedMatch?.[1]);
  assert.equal(elapsedMatch[1], batch.createdAt);
  assert.notEqual(elapsedMatch[1], oldThreadStartedAt);
});

void test("pair session search documents separate Agreed items and Work proposals with middle dots", async (t) => {
  const h = await startHarness(t);
  await h.tools.create_collection({
    id: "checkout-ses",
    title: "Checkout reliability",
    providerId: "pair",
    lease: makeLease(),
    metadata: {
      agreed: {
        task: { title: "Retry policy", summary: "Cap retries at 3" },
        items: [
          { title: "Jitter", detail: "Full jitter backoff" },
          { title: "Idempotency" },
        ],
      },
      proposals: [
        {
          id: "prop-1",
          title: "Canary rollout",
          delivers: "Staged 5% ramp",
          steps: ["Enable flag", "Monitor p99"],
        },
      ],
    },
    pages: [
      {
        id: "overview",
        title: "Checkout retry overview",
        status: "published",
        content: "<h1>Checkout retry overview</h1><p>Backoff details.</p>",
      },
    ],
  });

  const session = h.sessions.getSession("checkout-ses");
  assert.ok(session);
  const docs = h.sessions.buildSessionSearchDocuments(session);
  const agreedDoc = docs.find((d) => d.id === "pair:checkout-ses:agreed");
  const workDoc = docs.find((d) => d.id === "pair:checkout-ses:work");
  assert.equal(
    agreedDoc?.body,
    "Retry policy · Cap retries at 3 · Jitter: Full jitter backoff · Idempotency",
  );
  assert.equal(
    workDoc?.body,
    "Canary rollout · Staged 5% ramp · Enable flag · Monitor p99",
  );
});
