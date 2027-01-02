import assert from "node:assert/strict";
import test from "node:test";
import { z } from "zod";
import {
  fetchText,
  makeLiveLease,
  postJson,
  pressSend,
  startPairHarness,
} from "./helpers.ts";

const makeLease = () => makeLiveLease("codex");
const startHarness = (t: Parameters<typeof startPairHarness>[0]) =>
  startPairHarness(t, "pair-live-guards-");

function expectRoundBlocked(round: number) {
  return (err: unknown): boolean => {
    assert.ok(err instanceof Error);
    assert.equal(Reflect.get(err, "statusCode"), 400);
    assert.equal(
      err.message,
      `Cannot advance to round ${round} before the reviewer clicks Send. Update round ${round - 1} in place.`,
    );
    return true;
  };
}

void test("only the reviewer's Send lets an agent open the next round", async (t) => {
  const h = await startHarness(t);
  await h.tools.create_collection({
    id: "guard-ses",
    title: "Guard Session",
    providerId: "pair",
    lease: makeLease(),
    pages: [{ id: "overview", title: "Overview", content: "<h1>R1</h1>" }],
    metadata: {
      proposals: [
        { id: "start-me", title: "Cache it", delivers: "A cache" },
        { id: "decline-me", title: "Queue it", delivers: "A queue" },
      ],
    },
  });

  await assert.rejects(
    () =>
      h.tools.update_collection({
        collectionId: "guard-ses",
        round: 2,
        pages: [{ id: "overview", title: "Overview", content: "<h1>R2</h1>" }],
      }),
    expectRoundBlocked(2),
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
    expectRoundBlocked(2),
  );
  assert.equal(h.sessions.getSession("guard-ses")?.round, 1);

  // Nothing the agent passes, and no Work decision, stands in for Send.
  for (const [id, action] of [
    ["start-me", "here"],
    ["decline-me", "decline"],
  ]) {
    const res = await postJson(
      `${h.url}/api/pair/sessions/guard-ses/proposals/${id}/action`,
      { action },
    );
    assert.equal(res.status, 200);
  }
  await assert.rejects(
    () =>
      h.tools.update_collection({
        collectionId: "guard-ses",
        round: 2,
        metadata: { allowNewRound: true },
        pages: [{ id: "overview", title: "Overview", content: "<h1>R2</h1>" }],
      }),
    expectRoundBlocked(2),
  );
  await assert.rejects(
    () =>
      h.tools.update_collection({
        collectionId: "guard-ses",
        round: 2,
        pages: [{ id: "overview", title: "Overview", content: "<h1>R2</h1>" }],
      }),
    expectRoundBlocked(2),
  );
  assert.equal(h.sessions.getSession("guard-ses")?.round, 1);

  pressSend(h, "guard-ses");
  await h.tools.update_collection({
    collectionId: "guard-ses",
    round: 2,
    pages: [{ id: "overview", title: "Overview", content: "<h1>R2</h1>" }],
  });
  assert.equal(h.sessions.getSession("guard-ses")?.round, 2);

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

void test("Bell notifications stay quiet on Agreed updates and pending rounds, and count only published pages", async (t) => {
  const h = await startHarness(t);
  const countNotifs = () =>
    h.sessions.getSession("notif-ses")?.notifications.length;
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
  assert.equal(countNotifs(), 0);

  pressSend(h, "notif-ses");
  await h.tools.update_collection({
    collectionId: "notif-ses",
    round: 2,
    pages: [
      { id: "a", title: "Page A", status: "started", content: "" },
      { id: "b", title: "Page B", status: "pending", content: "" },
    ],
  });
  assert.equal(countNotifs(), 0);

  await h.tools.update_collection({
    collectionId: "notif-ses",
    pages: [
      { id: "a", title: "Page A", status: "published", content: "<p>a</p>" },
    ],
  });
  assert.equal(countNotifs(), 0);

  await h.tools.update_collection({
    collectionId: "notif-ses",
    pages: [
      { id: "b", title: "Page B", status: "published", content: "<p>b</p>" },
    ],
  });
  assert.equal(countNotifs(), 1);
  assert.equal(
    h.sessions.getSession("notif-ses")?.notifications[0]?.title,
    "Round 2 is ready",
  );

  pressSend(h, "notif-ses");
  await h.tools.update_collection({
    collectionId: "notif-ses",
    round: 3,
    pages: [
      { id: "c", title: "Page C", status: "published", content: "<p>C</p>" },
      { id: "d", title: "Page D", status: "pending", content: "" },
      { id: "e", title: "Page E", status: "started", content: "" },
    ],
  });
  // Round 3 still has unfinished pages, so only Round 2's notification exists.
  assert.equal(countNotifs(), 1);
});

void test("pair plugin silences plumbing reply_feedback notifications, keeps answered with lead title, and renders proposal result on Done card", async (t) => {
  const h = await startHarness(t);
  await h.tools.create_collection({
    id: "reply-ses",
    title: "Reply Silencing",
    providerId: "pair",
    lease: makeLease(),
    pages: [{ id: "p1", title: "Page 1", content: "<h1>P1</h1>" }],
    metadata: {
      proposals: [
        {
          id: "prop-1",
          title: "Replay webhooks",
          delivers: "Deduplicates webhook retries",
          state: "open",
        },
      ],
    },
  });

  // Start proposal -> silences start-proposal batch reply_feedback notification.
  const startBatch = h.server.store.createFeedback("reply-ses", {
    revision: 1,
    intent: "start-proposal",
    summary: "Start prop-1",
    items: [],
  });
  await h.tools.reply_feedback({
    targetId: "reply-ses",
    batchId: startBatch.id,
    outcome: "answered",
    text: "Started prop-1.",
  });
  const ackBatch = h.server.store.createFeedback("reply-ses", {
    revision: 1,
    summary: "Just ack",
    items: [],
  });
  await h.tools.reply_feedback({
    targetId: "reply-ses",
    batchId: ackBatch.id,
    outcome: "acknowledged",
    text: "Acknowledged.",
  });
  assert.equal(
    h.server.store
      .listNotifications()
      .some((n) => n.targetId === "reply-ses" && n.category === "reply"),
    false,
  );

  // Real answered batch uses the answer's leading sentence as title.
  const realBatch = h.server.store.createFeedback("reply-ses", {
    revision: 1,
    summary: "Question on retry cap",
    items: [],
  });
  await h.tools.reply_feedback({
    targetId: "reply-ses",
    batchId: realBatch.id,
    outcome: "answered",
    text: "Three retries with exponential backoff. More details here.",
  });
  const replyNotif = h.server.store
    .listNotifications()
    .find((n) => n.targetId === "reply-ses" && n.category === "reply");
  assert.equal(replyNotif?.title, "Three retries with exponential backoff.");

  // Done proposal renders result cleanly on the Work Done card.
  await h.tools.update_collection({
    collectionId: "reply-ses",
    metadata: {
      proposals: [
        {
          id: "prop-1",
          state: "done",
          result: "41,200 replayed, 0 double-processed.",
        },
      ],
    },
  });
  const workHtml = await (await fetch(`${h.url}/s/reply-ses/work`)).text();
  assert.match(workHtml, /data-proposal-result="1"/);
  assert.match(workHtml, /41,200 replayed, 0 double-processed\./);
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

  // Post-Send: submitting feedback on completed Round 1 shows active card on /work immediately
  const subRes = await postJson(
    `${h.url}/__pair/api/artifacts/work-ses/submissions`,
    { intent: "keep-iterating", summary: "Add cold-start numbers" },
    h.url,
  );
  assert.equal(subRes.status, 201);

  const postSendHtml = await fetchText(`${h.url}/s/work-ses/work`);
  assert.match(postSendHtml, /Working on Round 2/);
  assert.match(postSendHtml, /Sent to agent/);
  assert.match(postSendHtml, /Round 1 · 2 pages built/);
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
  const threadRes = await postJson(
    `${h.url}/__pair/api/artifacts/timer-ses/threads`,
    { anchor: { kind: "page" }, markdown: "Old q" },
    h.url,
  );
  assert.equal(threadRes.status, 201);
  const createdThread = z
    .object({ thread: z.object({ id: z.string() }) })
    .parse(await threadRes.json());
  const statusRes = await h.tools.set_status({
    targetId: "timer-ses",
    threadId: createdThread.thread.id,
    text: "Working on thread",
    state: "running",
  });
  const oldThreadStartedAt =
    statusRes.runs[`thread:${createdThread.thread.id}`]?.startedAt;
  assert.ok(oldThreadStartedAt);

  // Wait briefly so Send's feedback batch has a strictly newer timestamp
  await new Promise((r) => setTimeout(r, 25));

  const subRes = await postJson(
    `${h.url}/__pair/api/artifacts/timer-ses/submissions`,
    { intent: "keep-iterating", summary: "Please start round 2" },
    h.url,
  );
  assert.equal(subRes.status, 201);
  const batch = h.server.store.listFeedback("timer-ses").at(-1);
  assert.ok(batch && batch.createdAt > oldThreadStartedAt);

  const workHtml = await fetchText(`${h.url}/s/timer-ses/work`);
  assert.match(workHtml, /Working on Round 2/);
  const elapsedMatch =
    /<time class="pair-round-elapsed" data-started-at="([^"]+)"/.exec(workHtml);
  assert.equal(elapsedMatch?.[1], batch.createdAt);
  assert.notEqual(elapsedMatch?.[1], oldThreadStartedAt);
});

function makeAgreed(task: string, items: string[]) {
  return {
    task: { title: task },
    items: items.map((title) => ({ title })),
  };
}

void test("per-round Agreed snapshots freeze prior rounds when later rounds update Agreed", async (t) => {
  const h = await startHarness(t);
  await h.tools.create_collection({
    id: "agreed-snap",
    title: "Agreed Snapshots",
    providerId: "pair",
    lease: makeLease(),
    metadata: { agreed: makeAgreed("Round 1 task", ["Choice A"]) },
    pages: [
      {
        id: "overview",
        title: "Overview",
        status: "published",
        content: "<h1>R1</h1>",
      },
    ],
  });

  await h.tools.update_collection({
    collectionId: "agreed-snap",
    metadata: { agreed: makeAgreed("Round 1 task", ["Choice A", "Choice B"]) },
  });
  pressSend(h, "agreed-snap");
  await h.tools.update_collection({
    collectionId: "agreed-snap",
    round: 2,
    metadata: {
      agreed: makeAgreed("Round 2 task", ["Choice A", "Choice C"]),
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
  await h.tools.update_collection({
    collectionId: "agreed-snap",
    metadata: { agreed: makeAgreed("Round 2 task", ["Choice A", "Choice D"]) },
  });

  const r1Res = await fetch(`${h.url}/s/agreed-snap/r/1/agreed`);
  assert.equal(r1Res.status, 200);
  const r1Html = await r1Res.text();
  assert.match(r1Html, /data-pair-readonly="1"/);
  assert.match(r1Html, /Round 1 task[\s\S]*Choice B/);
  assert.equal(r1Html.includes("Choice C"), false);
  assert.equal(r1Html.includes("Choice D"), false);

  const r2Html = await fetchText(`${h.url}/s/agreed-snap/agreed`);
  assert.match(r2Html, /Round 2 task[\s\S]*Choice D/);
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

  // Mark v1 seen by a human so the subsequent edit preserves v1 and bumps to v2
  await postJson(
    `${h.url}/api/pair/sessions/rev-polish/seen`,
    { round: 1, pages: { spec: 1 } },
    h.url,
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
  for (const [phase, intentId] of [
    [null, "keep-iterating"],
    ["plan", "update-plan"],
    ["build", "keep-building"],
  ] as const) {
    if (phase) {
      await h.tools.update_collection({
        collectionId: "rev-polish",
        metadata: { phase },
      });
    }
    const frag = FragIntentsSchema.parse(
      await (
        await fetch(`${h.url}/api/pair/sessions/rev-polish/view?view=agreed`)
      ).json(),
    );
    assert.equal(frag.sendIntents[0]?.id, intentId);
  }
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
  const workRes = await postJson(
    `${h.url}/api/pair/sessions/prop-sse/work-items`,
    { title: "Follow-up task", description: "Track docs update", mode: "save" },
    h.url,
  );
  assert.equal(workRes.status, 201);
  assert.equal(createdNotifs.length, 1);
});

void test("post-send round locking: blocks Send while sibling pages stream, auto-opens Preparing Round N+1, freezes Round N read-only, and unlocks on Round N+1 publish", async (t) => {
  const h = await startHarness(t);

  await h.tools.create_collection({
    id: "lock-ses",
    title: "Post-Send Lock Session",
    providerId: "pair",
    lease: makeLease(),
    pages: [
      {
        id: "overview",
        title: "Overview",
        status: "published",
        content: "<h1>Round 1 Overview</h1>",
      },
      { id: "details", title: "Details", status: "started", content: "" },
    ],
  });

  // SSR embeds sendDisabledReason and HTTP submissions returns 409 while sibling page is unfinished
  const pageWhileStreaming = await fetchText(`${h.url}/s/lock-ses/p/overview`);
  assert.match(pageWhileStreaming, /"sendDisabledReason":/);
  assert.match(pageWhileStreaming, /Wait for 1 remaining page in Round 1/);

  const postSubmission = (summary: string) =>
    postJson(
      `${h.url}/__pair/api/artifacts/lock-ses/submissions`,
      { intent: "keep-iterating", summary },
      h.url,
    );

  assert.equal((await postSubmission("Too early")).status, 409);

  // Publish sibling page -> Send returns 201 and auto-opens Preparing Round 2
  await h.tools.create_artifact({
    collectionId: "lock-ses",
    pageId: "details",
    title: "Details",
    content: "<h1>Round 1 Details</h1>",
  });
  assert.equal((await postSubmission("Refine details")).status, 201);

  // Round 1 is frozen read-only, /agreed shows Preparing Round 2 strip, duplicate Send returns 409
  const round1Html = await fetchText(`${h.url}/s/lock-ses/r/1/p/overview`);
  assert.match(round1Html, /data-pair-readonly="1"/);
  assert.match(round1Html, /"readOnlyNotes":true/);

  const agreedHtml = await fetchText(`${h.url}/s/lock-ses/agreed`);
  assert.match(agreedHtml, /data-agreed-preparing="1"/);
  assert.match(agreedHtml, /Preparing Round 2/);
  assert.equal((await postSubmission("Duplicate")).status, 409);

  // Agent publishes Round 2 page -> lands in Round 2 and unlocks Send
  await h.tools.update_collection({
    collectionId: "lock-ses",
    pages: [
      {
        id: "overview",
        title: "Overview",
        status: "published",
        content: "<h1>Round 2 Overview</h1>",
      },
    ],
  });
  const r2Html = await fetchText(`${h.url}/s/lock-ses/p/overview`);
  assert.doesNotMatch(r2Html, /"sendDisabledReason":/);
  assert.match(r2Html, /Round 2 Overview/);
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
  for (const [v, summary] of [
    [2, "Round 1 edit 2"],
    [3, "Round 1 edit 3"],
  ] as const) {
    await postJson(
      `${h.url}/api/pair/sessions/mono-ses/seen`,
      { round: 1, pages: { spec: v - 1 } },
      h.url,
    );
    await h.tools.update_collection({
      collectionId: "mono-ses",
      pages: [
        {
          id: "spec",
          title: "Spec",
          status: "published",
          content: `<h1>Spec v${v}</h1>`,
          summary,
        },
      ],
    });
  }

  await postJson(
    `${h.url}/__pair/api/artifacts/mono-ses/inputs`,
    { inputs: { "spec::decision": "r1-choice" } },
    h.url,
  );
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
  await postJson(
    `${h.url}/__pair/api/artifacts/mono-ses/inputs`,
    { inputs: { "spec::decision": "r2-choice" } },
    h.url,
  );

  const r2Html = await fetchText(`${h.url}/s/mono-ses/p/spec`);
  assert.match(r2Html, /data-nav-ver="spec"[^>]*><span>v4<\/span>/);
  assert.match(r2Html, /<b>v4<\/b> · Round 2, latest/);
  assert.match(r2Html, /<b>v3<\/b> · Round 1/);
  assert.match(r2Html, /<b>v1<\/b> · Round 1/);

  const r1Html = await fetchText(`${h.url}/s/mono-ses/r/1/p/spec`);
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

  // Snapshot round revision links preserve /r/1 prefix for Round 1 revisions
  assert.match(r1Html, /href="\/s\/mono-ses\/r\/1\/p\/spec"/);
  assert.match(r1Html, /href="\/s\/mono-ses\/r\/1\/p\/spec\?rev=1"/);

  // Viewing an older ?rev=<old> on the latest round sets isSnapshot: true
  const oldRevFrag = z
    .object({ isSnapshot: z.boolean() })
    .parse(
      await (
        await fetch(
          `${h.url}/api/pair/sessions/mono-ses/view?view=page&page=spec&rev=1`,
        )
      ).json(),
    );
  assert.equal(oldRevFrag.isSnapshot, true);
});

void test("cross-round seen persistence avoids re-badging unchanged pages or showing phantom v2", async (t) => {
  const h = await startHarness(t);
  await h.tools.create_collection({
    id: "carry-ses",
    title: "Carry Forward",
    providerId: "pair",
    lease: makeLease(),
    pages: [
      {
        id: "overview",
        title: "Overview",
        status: "published",
        content: "<h1>Same content</h1>",
      },
    ],
  });

  // Reviewer sees overview rev 1 in Round 1 -> collection.pages marks unseen: false
  const seenRes = await postJson(
    `${h.url}/api/pair/sessions/carry-ses/seen`,
    { round: 1, pages: { overview: 1 } },
    h.url,
  );
  assert.equal(seenRes.status, 200);
  const colAfterSeen = h.server.store.getCollection("carry-ses");
  assert.equal(colAfterSeen?.pages[0]?.unseen, false);

  // Advance to Round 2 carrying overview unchanged + adding a brand-new page
  pressSend(h, "carry-ses");
  await h.tools.update_collection({
    collectionId: "carry-ses",
    round: 2,
    pages: [
      {
        id: "overview",
        title: "Overview",
        status: "published",
        content: "<h1>Same content</h1>",
      },
      {
        id: "details",
        title: "Details",
        status: "published",
        content: "<h1>New in Round 2</h1>",
      },
    ],
  });

  const colR2 = h.server.store.getCollection("carry-ses");
  assert.equal(colR2?.pages.find((p) => p.id === "overview")?.unseen, false);
  assert.equal(colR2?.pages.find((p) => p.id === "details")?.unseen, true);

  const agreedR2 = await fetchText(`${h.url}/s/carry-ses/agreed`);
  // Unchanged carried-forward overview has NO "new" badge and NO phantom "v2" button
  assert.equal(agreedR2.includes('data-new-badge="overview"'), false);
  assert.equal(agreedR2.includes('data-nav-ver="overview"'), false);
  // New page in Round 2 still gets "new" badge
  assert.match(agreedR2, /data-new-badge="details"/);
});
