import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import type { TestContext } from "node:test";
import vm from "node:vm";
import { createToolHandlers } from "@ryansaxe/pair-mcp";
import type { PairToolHandlers } from "@ryansaxe/pair-mcp";
import { createPairServer } from "@ryansaxe/pair-server";
import type { PairServerHandle } from "@ryansaxe/pair-server";
import { z } from "zod";
import { PairSessionStore, createPairPlugin } from "../src/index.ts";
import { SHELL_CLIENT_DISMISS_SCRIPT } from "../src/shell-client-chrome.ts";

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
  assert.equal(readSessionNotifications(h.sessions, "notif-ses").length, 0);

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
  assert.equal(readSessionNotifications(h.sessions, "notif-ses").length, 0);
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

void test("per-round Agreed snapshots freeze prior rounds when later rounds update Agreed", async (t) => {
  const h = await startHarness(t);
  await h.tools.create_collection({
    id: "agreed-snap",
    title: "Agreed Snapshots",
    providerId: "pair",
    lease: makeLease(),
    metadata: {
      agreed: {
        task: { title: "Round 1 task" },
        items: [{ title: "Choice A" }],
      },
    },
    pages: [
      {
        id: "overview",
        title: "Overview",
        status: "published",
        content: "<h1>R1</h1>",
      },
    ],
  });

  // In-place update on Round 1 updates Round 1's snapshot
  await h.tools.update_collection({
    collectionId: "agreed-snap",
    metadata: {
      agreed: {
        task: { title: "Round 1 task" },
        items: [{ title: "Choice A" }, { title: "Choice B" }],
      },
    },
  });

  // Advancing to Round 2 with new Agreed must NOT overwrite Round 1's snapshot
  await h.tools.update_collection({
    collectionId: "agreed-snap",
    round: 2,
    metadata: {
      allowNewRound: true,
      agreed: {
        task: { title: "Round 2 task" },
        items: [{ title: "Choice A" }, { title: "Choice C" }],
      },
    },
    pages: [
      {
        id: "overview",
        title: "Overview",
        status: "published",
        content: "<h1>R2</h1>",
      },
    ],
  });

  // Subsequent Round 2 Agreed update also leaves Round 1 frozen
  await h.tools.update_collection({
    collectionId: "agreed-snap",
    metadata: {
      agreed: {
        task: { title: "Round 2 task" },
        items: [{ title: "Choice A" }, { title: "Choice D" }],
      },
    },
  });

  const r1Res = await fetch(`${h.url}/s/agreed-snap/r/1/agreed`);
  assert.equal(r1Res.status, 200);
  const r1Html = await r1Res.text();
  assert.match(r1Html, /data-pair-readonly="1"/);
  assert.match(r1Html, /Round 1 task/);
  assert.match(r1Html, /Choice B/);
  assert.equal(r1Html.includes("Choice C"), false);
  assert.equal(r1Html.includes("Choice D"), false);

  const r2Html = await (await fetch(`${h.url}/s/agreed-snap/agreed`)).text();
  assert.match(r2Html, /Round 2 task/);
  assert.match(r2Html, /Choice D/);
  assert.equal(r2Html.includes("Choice B"), false);

  const r1Frag = z
    .object({
      route: z.string(),
      round: z.number(),
      isSnapshot: z.boolean(),
      html: z.string(),
    })
    .parse(
      await (
        await fetch(
          `${h.url}/api/pair/sessions/agreed-snap/view?view=agreed&round=1`,
        )
      ).json(),
    );
  assert.equal(r1Frag.route, "/s/agreed-snap/r/1/agreed");
  assert.equal(r1Frag.round, 1);
  assert.equal(r1Frag.isSnapshot, true);
  assert.match(r1Frag.html, /Choice B/);
  assert.equal(r1Frag.html.includes("Choice D"), false);
});

void test("unpublished blank pages skip blank v1 artifacts, past page rev sets readonly, sidebar shows timestamps without Current, and view fragments include phase sendIntents", async (t) => {
  const h = await startHarness(t);
  await h.tools.create_collection({
    id: "rev-polish",
    title: "Revision Polish",
    providerId: "pair",
    lease: makeLease(),
    pages: [
      { id: "spec", title: "Spec", status: "started", content: "" },
      { id: "queue", title: "Queue", status: "pending", content: "   " },
    ],
  });

  assert.equal(h.server.store.getArtifact("rev-polish--spec"), null);
  assert.equal(h.server.store.getArtifact("rev-polish--queue"), null);

  await h.tools.update_collection({
    collectionId: "rev-polish",
    pages: [
      {
        id: "spec",
        title: "Spec",
        status: "published",
        content: "<h1>Spec v1</h1>",
      },
    ],
  });
  assert.equal(
    h.server.store.getArtifact("rev-polish--spec")?.revisions.length,
    1,
  );

  await h.tools.update_collection({
    collectionId: "rev-polish",
    pages: [
      {
        id: "spec",
        title: "Spec",
        status: "published",
        content: "<h1>Spec v2</h1>",
        summary: "Refined architecture",
      },
    ],
  });
  assert.equal(
    h.server.store.getArtifact("rev-polish--spec")?.revisions.length,
    2,
  );

  const latestHtml = await (await fetch(`${h.url}/s/rev-polish/p/spec`)).text();
  assert.match(latestHtml, /<b>Rev 2<\/b>/);
  assert.match(latestHtml, /<b>Rev 1<\/b>/);
  assert.match(latestHtml, /class="pair-nav-ver-time"[^>]*data-rev-rel-at="/);
  assert.equal(latestHtml.includes("· Current"), false);
  assert.equal(latestHtml.includes('data-pair-readonly="1"'), false);

  const pastRevHtml = await (
    await fetch(`${h.url}/s/rev-polish/p/spec?rev=1`)
  ).text();
  assert.match(pastRevHtml, /<html[^>]*data-pair-readonly="1"/);
  assert.match(pastRevHtml, /<main[^>]*data-pair-readonly="1"/);
  assert.match(pastRevHtml, /"readOnlyNotes":true/);

  // Phase transition updates sendIntents in SPA view fragments
  const FragIntentsSchema = z.object({
    sendIntents: z.array(
      z.object({ id: z.string(), isDefault: z.boolean().optional() }),
    ),
  });
  const iterFrag = FragIntentsSchema.parse(
    await (
      await fetch(`${h.url}/api/pair/sessions/rev-polish/view?view=agreed`)
    ).json(),
  );
  assert.equal(iterFrag.sendIntents[0]?.id, "keep-iterating");

  await h.tools.update_collection({
    collectionId: "rev-polish",
    metadata: { phase: "plan" },
  });
  const planFrag = FragIntentsSchema.parse(
    await (
      await fetch(`${h.url}/api/pair/sessions/rev-polish/view?view=agreed`)
    ).json(),
  );
  assert.equal(planFrag.sendIntents[0]?.id, "update-plan");

  await h.tools.update_collection({
    collectionId: "rev-polish",
    metadata: { phase: "build" },
  });
  const buildFrag = FragIntentsSchema.parse(
    await (
      await fetch(`${h.url}/api/pair/sessions/rev-polish/view?view=agreed`)
    ).json(),
  );
  assert.equal(buildFrag.sendIntents[0]?.id, "keep-building");
});

void test("new agent proposals broadcast notification:created over SSE without duplicating on update or reviewer work items", async (t) => {
  const h = await startHarness(t);
  await h.tools.create_collection({
    id: "prop-sse",
    title: "Proposal SSE",
    providerId: "pair",
    lease: makeLease(),
    pages: [{ id: "overview", title: "Overview", content: "<h1>Hi</h1>" }],
  });

  const createdNotifs: unknown[] = [];
  const unsubscribe = h.server.sse.subscribe((event, data) => {
    if (event === "notification:created") createdNotifs.push(data);
  });
  t.after(unsubscribe);

  await h.tools.update_collection({
    collectionId: "prop-sse",
    metadata: {
      proposals: [
        {
          id: "prop-cache",
          title: "Add query cache",
          delivers: "Cuts p95 latency in half.",
          steps: ["Cache reads"],
        },
      ],
    },
  });
  assert.equal(createdNotifs.length, 1);
  const notif = z
    .object({
      category: z.string(),
      targetId: z.string(),
      href: z.string(),
      unread: z.boolean(),
      title: z.string(),
    })
    .parse(createdNotifs[0]);
  assert.equal(notif.category, "proposal");
  assert.equal(notif.targetId, "prop-sse");
  assert.equal(notif.href, "/s/prop-sse/work#proposal=prop-cache");
  assert.equal(notif.unread, true);
  assert.match(notif.title, /Add query cache/);

  // Updating the same existing proposal must NOT emit a duplicate notification:created
  await h.tools.update_collection({
    collectionId: "prop-sse",
    metadata: {
      proposals: [
        {
          id: "prop-cache",
          title: "Add query cache v2",
          delivers: "Cuts p95 latency further.",
          steps: ["Cache reads", "Add metrics"],
        },
      ],
    },
  });
  assert.equal(createdNotifs.length, 1);

  // Reviewer-created work item must NOT re-broadcast an earlier agent proposal notification
  const workRes = await fetch(
    `${h.url}/api/pair/sessions/prop-sse/work-items`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json", Origin: h.url },
      body: JSON.stringify({
        title: "Follow-up task",
        description: "Track docs update",
        mode: "save",
      }),
    },
  );
  assert.equal(workRes.status, 201);
  assert.equal(createdNotifs.length, 1);
});

void test("Escape closes an open mobile sidebar drawer in SHELL_CLIENT_DISMISS_SCRIPT", () => {
  let keydownHandler: ((evt: Record<string, unknown>) => void) | null = null;
  let mobile = true;
  let railCollapsed = false;
  let openDialog = false;
  let openPop: string | null = null;
  const collapseCalls: Array<[boolean, boolean]> = [];

  const sandbox = {
    openPop,
    newWorkPanelOpen: false,
    swallowNextOutsideClick: false,
    clearOutsideClickSwallow: () => {},
    armOutsideClickSwallow: () => {},
    hasOpenProposalMenu: () => false,
    isInsideOpenPopOrTrigger: () => false,
    closeAllPops: () => {
      openPop = null;
      sandbox.openPop = null;
    },
    closeProposalMenus: () => {},
    setNewWorkPanelOpen: () => {},
    handleProposalKeydown: () => {},
    isMobileViewport: () => mobile,
    isRailCollapsed: () => railCollapsed,
    hasOpenDialog: () => openDialog,
    setRailCollapsed: (collapsed: boolean, persist: boolean) => {
      railCollapsed = collapsed;
      collapseCalls.push([collapsed, persist]);
    },
    Node: Object,
    HTMLButtonElement: Object,
    document: {
      getElementById: () => null,
      querySelector: () => null,
    },
    window: {
      addEventListener: (
        type: string,
        fn: (evt: Record<string, unknown>) => void,
      ) => {
        if (type === "keydown") keydownHandler = fn;
      },
    },
  };

  vm.runInNewContext(SHELL_CLIENT_DISMISS_SCRIPT, sandbox);
  assert.ok(keydownHandler);

  const fireEscape = (): { prevented: boolean; stopped: boolean } => {
    let prevented = false;
    let stopped = false;
    keydownHandler?.({
      key: "Escape",
      preventDefault: () => {
        prevented = true;
      },
      stopPropagation: () => {
        stopped = true;
      },
      stopImmediatePropagation: () => {},
    });
    return { prevented, stopped };
  };

  // Desktop viewport does not collapse the rail on Escape
  mobile = false;
  assert.deepEqual(fireEscape(), { prevented: false, stopped: false });
  assert.equal(collapseCalls.length, 0);

  // Open dialog takes precedence over mobile drawer
  mobile = true;
  openDialog = true;
  assert.deepEqual(fireEscape(), { prevented: false, stopped: false });
  assert.equal(collapseCalls.length, 0);

  // Mobile open drawer closes on Escape
  openDialog = false;
  assert.deepEqual(fireEscape(), { prevented: true, stopped: true });
  assert.deepEqual(collapseCalls, [[true, false]]);
  assert.equal(railCollapsed, true);
});

void test("Pair SSR emits compact edge clearance CSS vars matching config across visible, active, tucked, and hidden", async (t) => {
  const h = await startHarness(t);
  const now = new Date().toISOString();
  const exp = new Date(Date.now() + 3600_000).toISOString();
  await h.tools.create_collection({
    id: "ssr-pad",
    title: "SSR Padding",
    providerId: "pair",
    lease: {
      holderId: "a-1",
      cli: "Claude Code",
      startedAt: now,
      expiresAt: exp,
    },
    pages: [{ id: "p1", title: "P1", kind: "html", content: "<p>Hi</p>" }],
  });

  const defaultHtml = await (await fetch(`${h.url}/s/ssr-pad/p/p1`)).text();
  assert.match(
    defaultHtml,
    /--pair-ssr-dock-top:0px;--pair-ssr-dock-bottom:48px;--pair-ssr-status-top:44px;--pair-ssr-status-bottom:0px;/,
  );

  await fetch(`${h.url}/api/config`, {
    method: "PATCH",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      overlay: {
        compact: {
          dockSlot: "bc",
          statusSlot: "tc",
          statusVisibility: "active",
        },
      },
    }),
  });
  const activeOnlyHtml = await (await fetch(`${h.url}/s/ssr-pad/p/p1`)).text();
  assert.match(
    activeOnlyHtml,
    /--pair-ssr-dock-top:0px;--pair-ssr-dock-bottom:48px;--pair-ssr-status-top:0px;--pair-ssr-status-bottom:0px;/,
  );

  await fetch(`${h.url}/api/config`, {
    method: "PATCH",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      overlay: {
        compact: {
          dockSlot: "tc",
          statusSlot: "bc",
          statusVisibility: "hidden",
        },
      },
    }),
  });
  const swappedHiddenHtml = await (
    await fetch(`${h.url}/s/ssr-pad/p/p1`)
  ).text();
  assert.match(
    swappedHiddenHtml,
    /--pair-ssr-dock-top:48px;--pair-ssr-dock-bottom:0px;--pair-ssr-status-top:0px;--pair-ssr-status-bottom:0px;/,
  );
});

void test("monotonic per-page edit versions across Rounds and frozen past-round __pair_snapshot_inputs__", async (t) => {
  const h = await startHarness(t);

  await h.tools.create_collection({
    id: "mono-ses",
    title: "Monotonic Session",
    providerId: "pair",
    lease: makeLease(),
    pages: [
      {
        id: "spec",
        title: "Spec",
        status: "published",
        content: "<h1>Spec v1</h1>",
        summary: "Initial draft",
      },
    ],
  });
  await h.tools.update_collection({
    collectionId: "mono-ses",
    pages: [
      {
        id: "spec",
        title: "Spec",
        status: "published",
        content: "<h1>Spec v2</h1>",
        summary: "Round 1 edit 2",
      },
    ],
  });
  await h.tools.update_collection({
    collectionId: "mono-ses",
    pages: [
      {
        id: "spec",
        title: "Spec",
        status: "published",
        content: "<h1>Spec v3</h1>",
        summary: "Round 1 edit 3",
      },
    ],
  });

  await fetch(`${h.url}/__pair/api/artifacts/mono-ses/inputs`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Origin: h.url },
    body: JSON.stringify({ inputs: { "spec::decision": "r1-choice" } }),
  });
  h.server.store.createFeedback("mono-ses", {
    revision: 1,
    summary: "Advance to round 2",
  });

  await h.tools.update_collection({
    collectionId: "mono-ses",
    round: 2,
    pages: [
      {
        id: "spec",
        title: "Spec",
        status: "published",
        content: "<h1>Spec v4</h1>",
        summary: "Round 2 revision",
      },
    ],
  });
  await fetch(`${h.url}/__pair/api/artifacts/mono-ses/inputs`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Origin: h.url },
    body: JSON.stringify({ inputs: { "spec::decision": "r2-choice" } }),
  });

  const r2Html = await (await fetch(`${h.url}/s/mono-ses/p/spec`)).text();
  assert.match(
    r2Html,
    /<button type="button" class="pair-nav-ver" data-nav-ver="spec"[^>]*><span>v4<\/span>/,
  );
  assert.match(r2Html, /<b>v4<\/b> · Round 2, latest/);
  assert.match(r2Html, /<b>v3<\/b> · Round 1/);
  assert.match(r2Html, /<b>v1<\/b> · Round 1/);

  const r1Html = await (await fetch(`${h.url}/s/mono-ses/r/1/p/spec`)).text();
  const snapMatch =
    /<script id="__pair_snapshot_inputs__" type="application\/json">([\s\S]*?)<\/script>/.exec(
      r1Html,
    );
  assert.ok(
    snapMatch?.[1],
    "Expected frozen __pair_snapshot_inputs__ on Round 1",
  );
  assert.deepEqual(JSON.parse(snapMatch[1]), { "spec::decision": "r1-choice" });

  const r1Frag = z
    .object({
      isSnapshot: z.boolean(),
      snapshotInputs: z.record(z.unknown()).nullable(),
    })
    .parse(
      await (
        await fetch(
          `${h.url}/api/pair/sessions/mono-ses/view?view=page&page=spec&round=1`,
        )
      ).json(),
    );
  assert.equal(r1Frag.isSnapshot, true);
  assert.deepEqual(r1Frag.snapshotInputs, { "spec::decision": "r1-choice" });
});
