import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import {
  PairSessionStore,
  buildPairAfterToolGuidance,
  createInitialPairState,
  transitionPairState,
} from "@ryansaxe/pair";
import { PairIndexDb, PairStore } from "@ryansaxe/pair-server";
import { createTempDir, startPairHarness } from "./helpers.ts";

const T1 = "2026-06-01T10:00:00.000Z";
const T2 = "2026-06-01T10:05:00.000Z";
const T3 = "2026-06-01T10:10:00.000Z";

void test("transitionPairState owns rounds, phases, pages, agreed, work proposals, and minimal sync scopes", () => {
  const initial = createInitialPairState({
    id: "ses-fsm",
    timestamp: T1,
    input: {
      title: "State machine test",
      pages: [
        {
          id: "overview",
          title: "Overview",
          kind: "html",
          status: "published",
          content: "<p>Round 1</p>",
        },
      ],
    },
  });

  const seen = transitionPairState(initial, {
    type: "mark_pages_seen",
    round: 1,
    pages: { overview: 1 },
  });
  assert.equal(seen.changed, true);
  assert.deepEqual(seen.syncScope, { kind: "seen_pages" });
  assert.deepEqual(seen.session.seenPages["1"], { overview: 1 });

  const seenNoop = transitionPairState(seen.session, {
    type: "mark_pages_seen",
    round: 1,
    pages: { overview: 1 },
  });
  assert.equal(seenNoop.changed, false);

  const seenRev2 = transitionPairState(seen.session, {
    type: "mark_pages_seen",
    round: 1,
    pages: { overview: 2 },
  });
  assert.equal(seenRev2.changed, true);
  assert.deepEqual(seenRev2.session.seenPages["1"], { overview: 2 });

  // Monotonic merge never downgrades rev 2 back to rev 1.
  const staleRev1 = transitionPairState(seenRev2.session, {
    type: "mark_pages_seen",
    round: 1,
    pages: { overview: 1 },
  });
  assert.equal(staleRev1.changed, false);
  assert.deepEqual(staleRev1.session.seenPages["1"], { overview: 2 });

  const agreed = transitionPairState(seen.session, {
    type: "update_agreed",
    timestamp: T2,
    input: {
      task: { title: "Ship FSM" },
      items: [{ id: "a1", title: "Single owner" }],
    },
  });
  assert.deepEqual(agreed.syncScope, { kind: "agreed" });
  assert.equal(agreed.session.agreed.items.length, 1);
  assert.equal(agreed.session.rounds[0]?.agreed?.items.length, 1);

  const r2 = transitionPairState(agreed.session, {
    type: "create_round",
    timestamp: T2,
    previousRoundSnapshotInputs: { "overview::pick": "option-a" },
    input: {
      phase: "plan",
      pages: [
        {
          id: "overview",
          title: "Overview",
          kind: "html",
          status: "published",
          content: "<p>Round 2 plan</p>",
        },
      ],
    },
  });
  assert.deepEqual(r2.syncScope, { kind: "full" });
  assert.equal(r2.session.round, 2);
  assert.equal(r2.session.phase, "plan");
  assert.deepEqual(r2.session.rounds[0]?.snapshotInputs, {
    "overview::pick": "option-a",
  });
  assert.equal(r2.session.rounds[0]?.label, undefined);
  assert.equal(r2.session.rounds[1]?.label, "Latest");

  const built = transitionPairState(r2.session, {
    type: "update_phase",
    timestamp: T3,
    input: { phase: "build" },
  });
  assert.deepEqual(built.syncScope, { kind: "collection" });
  assert.equal(built.session.phase, "build");
  assert.equal(built.session.rounds[1]?.phase, "build");

  const prop = transitionPairState(built.session, {
    type: "create_proposal",
    id: "prop-1",
    notificationId: "notif-1",
    timestamp: T3,
    input: {
      title: "Follow-up cleanup",
      delivers: "Removes old helper",
    },
  });
  assert.deepEqual(prop.syncScope, {
    kind: "work",
    notificationIds: ["notif-1"],
  });
  assert.equal(prop.proposal?.id, "prop-1");
  const createdNotif = prop.session.notifications[0];
  assert.ok(createdNotif);
  assert.equal(createdNotif.attention, "review");
  assert.equal(createdNotif.groupKey, "proposal:prop-1");
  assert.equal(createdNotif.statusLabel, "Proposed");

  const glanced = transitionPairState(prop.session, {
    type: "mark_notification_read",
    notificationId: "notif-1",
  });
  assert.deepEqual(glanced.syncScope, {
    kind: "notification",
    notificationId: "notif-1",
  });
  const glancedNotif = glanced.session.notifications[0];
  assert.ok(glancedNotif);
  assert.equal(glancedNotif.unread, false);
  // Undecided proposals keep attention: "review" until started or declined.
  assert.equal(glancedNotif.attention, "review");

  const started = transitionPairState(glanced.session, {
    type: "apply_proposal_action",
    proposalId: "prop-1",
    timestamp: T3,
    input: { action: "here" },
  });
  assert.deepEqual(started.syncScope, {
    kind: "work",
    notificationIds: ["notif-1"],
  });
  assert.equal(started.proposal?.state, "here");
  const settledNotif = started.session.notifications[0];
  assert.ok(settledNotif);
  assert.equal(settledNotif.attention, "quiet");
  assert.equal(settledNotif.statusLabel, "Started");
  assert.equal(settledNotif.unread, false);
});

void test("Round N is ready emits once all planned pages publish and settles once seen", () => {
  const initial = createInitialPairState({
    id: "ses-hybrid",
    timestamp: T1,
    input: {
      title: "Hybrid Bell",
      pages: [
        { id: "a", title: "Alpha", status: "started", content: "" },
        { id: "b", title: "Beta", status: "pending", content: "" },
      ],
    },
  });
  assert.equal(initial.notifications.length, 0);

  const pubA = transitionPairState(initial, {
    type: "upsert_page",
    timestamp: T2,
    input: {
      id: "a",
      title: "Alpha",
      status: "published",
      content: "<p>A</p>",
    },
  });
  assert.equal(pubA.session.notifications.length, 0);

  const pubB = transitionPairState(pubA.session, {
    type: "upsert_page",
    timestamp: T2,
    input: { id: "b", title: "Beta", status: "published", content: "<p>B</p>" },
  });
  const roundNotif = pubB.session.notifications[0];
  assert.ok(roundNotif);
  assert.equal(roundNotif.title, "Round 1 is ready");
  assert.equal(roundNotif.summary, "Alpha · Beta");
  assert.equal(roundNotif.unread, true);
  assert.equal(roundNotif.attention, undefined);
  assert.equal(roundNotif.href, "/s/ses-hybrid/p/a");

  const seenA = transitionPairState(pubB.session, {
    type: "mark_pages_seen",
    round: 1,
    pages: { a: 1 },
  });
  const settled = seenA.session.notifications[0];
  assert.ok(settled);
  assert.equal(settled.attention, "quiet");
  assert.equal(settled.unread, false);
});

void test("already-started proposals stay silent and finishing a proposal emits a distinct quiet Done notification with result and threadId", () => {
  const initial = createInitialPairState({
    id: "ses-props",
    timestamp: T1,
    input: { title: "Proposals" },
  });
  const alreadyStarted = transitionPairState(initial, {
    type: "create_proposal",
    id: "prop-running",
    notificationId: "pnotif-running",
    timestamp: T3,
    input: {
      title: "Already running",
      delivers: "Background work",
      state: "here",
    },
  });
  assert.equal(alreadyStarted.session.notifications.length, 0);

  const opened = transitionPairState(alreadyStarted.session, {
    type: "upsert_proposal",
    idIfCreated: "prop-csv",
    notificationIdIfCreated: "pnotif-open",
    timestamp: T3,
    input: {
      id: "prop-csv",
      title: "Export CSV",
      delivers: "Streams CSV rows",
      threadId: "thr-42",
    },
  });
  const done = transitionPairState(opened.session, {
    type: "upsert_proposal",
    idIfCreated: "prop-unused",
    notificationIdIfCreated: "pnotif-done",
    timestamp: T3,
    input: {
      id: "prop-csv",
      state: "done",
      result: "Exported 41,200 rows in 180ms.",
    },
  });
  const doneNotif = done.session.notifications.find(
    (n) => n.id === "pnotif-done",
  );
  const openNotif = done.session.notifications.find(
    (n) => n.id === "pnotif-open",
  );
  assert.ok(doneNotif);
  assert.ok(openNotif);
  assert.equal(doneNotif.title, "Done: Export CSV");
  assert.equal(doneNotif.summary, "Exported 41,200 rows in 180ms.");
  assert.equal(doneNotif.attention, "quiet");
  assert.equal(doneNotif.unread, false);
  assert.equal(doneNotif.groupKey, "proposal:prop-csv");
  assert.equal(doneNotif.threadId, "thr-42");
  assert.equal(doneNotif.statusLabel, "Done");
  assert.equal(openNotif.attention, "quiet");
  assert.equal(openNotif.unread, false);
});

void test("PairSessionStore persists pointer-only plugin-pair.json with bodies solely in PairStore revisions", (t) => {
  const dir = createTempDir(t, "pair-pointers-");
  const pairStore = new PairStore(dir);
  const sessions = new PairSessionStore({ stateDir: dir, pairStore });

  sessions.createSession({
    id: "ses-ptr",
    title: "Pointer storage",
    pages: [
      {
        id: "spec",
        title: "Spec",
        kind: "tsx",
        status: "published",
        content: "export default function Page() { return <p>Rev 1</p>; }",
        data: { version: 1 },
      },
      {
        id: "draft-page",
        title: "Draft",
        kind: "html",
        status: "pending",
        content: "",
      },
    ],
  });
  sessions.createRound("ses-ptr", {
    pages: [
      {
        id: "spec",
        title: "Spec",
        kind: "tsx",
        status: "published",
        content: "export default function Page() { return <p>Rev 2</p>; }",
        data: { version: 2 },
      },
    ],
  });

  const pluginFile = path.join(
    dir,
    "collections",
    "ses-ptr",
    "plugin-pair.json",
  );
  assert.equal(existsSync(pluginFile), true);

  const rawText = readFileSync(pluginFile, "utf8");
  assert.doesNotMatch(rawText, /Rev 1/);
  assert.doesNotMatch(rawText, /Rev 2/);
  assert.doesNotMatch(rawText, /"content"/);
  assert.doesNotMatch(rawText, /"data"/);

  const hydrated = sessions.getSession("ses-ptr");
  assert.ok(hydrated);
  const r1Spec = hydrated.rounds[0]?.pages.find((p) => p.id === "spec");
  const r2Spec = hydrated.rounds[1]?.pages.find((p) => p.id === "spec");
  assert.ok(r1Spec);
  assert.ok(r2Spec);
  assert.equal(r1Spec.revision, 1);
  assert.match(r1Spec.content, /Rev 1/);
  assert.deepEqual(r1Spec.data, { version: 1 });
  assert.equal(r2Spec.revision, 2);
  assert.match(r2Spec.content, /Rev 2/);
  assert.deepEqual(r2Spec.data, { version: 2 });

  assert.equal(pairStore.getArtifact("ses-ptr--spec")?.revisions.length, 2);

  // Core fields live only on the Collection, so a core write is what a session reads back
  const storedKeys = Object.keys(JSON.parse(rawText));
  for (const coreField of [
    "title",
    "namespace",
    "round",
    "lease",
    "archived",
  ]) {
    assert.equal(storedKeys.includes(coreField), false, coreField);
  }
  pairStore.updateCollection("ses-ptr", { title: "Renamed", archived: true });
  const renamed = sessions.getSession("ses-ptr");
  assert.equal(renamed?.title, "Renamed");
  assert.equal(renamed?.archived, true);
  assert.equal(renamed?.round, 2);
});

void test("PairSessionStore updates observable FTS5 search results on agreed/page/proposal writes and read_thread guidance covers quiet reactions", (t) => {
  const dir = createTempDir(t, "pair-fts-scope-");
  const indexDb = new PairIndexDb(path.join(dir, "index.sqlite"));
  t.after(() => indexDb.close());

  const pairStore = new PairStore(dir);
  const sessions = new PairSessionStore({ stateDir: dir, pairStore, indexDb });
  sessions.createSession({
    id: "ses-fts",
    title: "Scoped FTS",
    pages: [
      {
        id: "p1",
        title: "Page One",
        kind: "html",
        status: "published",
        content: "<p>Alpha content</p>",
      },
    ],
  });

  sessions.updateAgreed("ses-fts", {
    task: { title: "Scoped updates" },
    items: [{ id: "a1", title: "Incremental FTS5 token" }],
  });
  assert.equal(
    indexDb
      .search({ text: "Incremental FTS5 token" })
      .some((h) => h.document.href === "/s/ses-fts/agreed"),
    true,
  );

  sessions.upsertPage("ses-fts", {
    id: "p1",
    title: "Page One Updated",
    kind: "html",
    status: "published",
    content: "<p>Gamma unique token</p>",
  });
  assert.equal(
    indexDb
      .search({ text: "Gamma unique token" })
      .some((h) => h.document.href === "/s/ses-fts/p/p1"),
    true,
  );

  const { proposal } = sessions.createProposal("ses-fts", {
    title: "Follow up",
    delivers: "Ships delta milestone",
  });
  assert.ok(proposal.id.length > 0);
  assert.equal(
    indexDb
      .search({ text: "Ships delta milestone" })
      .some((h) => h.document.href === "/s/ses-fts/work"),
    true,
  );

  const notif = sessions.getSession("ses-fts")?.notifications[0];
  assert.ok(notif);
  assert.equal(notif.attention, "review");
  assert.equal(indexDb.listNotifications().unreadCount, 1);
  assert.equal(sessions.markNotificationRead(notif.id), true);
  assert.equal(sessions.getSession("ses-fts")?.notifications[0]?.unread, false);
  assert.equal(indexDb.listNotifications().unreadCount, 0);

  const guidance = buildPairAfterToolGuidance({
    event: {
      tool: "read_thread",
      targetId: "ses-fts",
      providerId: "pair",
      input: {},
      result: {},
    },
    configDir: dir,
  });
  assert.match(guidance ?? "", /Emoji reactions stay quiet/i);
  assert.match(guidance ?? "", /do not wake/i);
});

void test("create_artifact on a Pair collection writes one revision and preserves reply_feedback updated guard after Send", async (t) => {
  const h = await startPairHarness(t, "pair-single-rev-");
  const created = await h.tools.create_collection({
    providerId: "pair",
    title: "Single Rev Guard",
    pages: [{ id: "p1", title: "Page 1", kind: "html", status: "started" }],
  });
  const pub = await h.tools.create_artifact({
    collectionId: created.id,
    pageId: "p1",
    title: "Page 1",
    kind: "html",
    content: "<p>Round 1 body</p>",
  });
  assert.equal(pub.revision, 1);
  assert.equal(
    h.server.store.getArtifact(`${created.id}--p1`)?.revisions.length,
    1,
  );

  const submitRes = await fetch(
    `${h.url}/__pair/api/artifacts/${encodeURIComponent(created.id)}/submissions`,
    {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ summary: "Please tighten copy" }),
    },
  );
  assert.equal(submitRes.status, 201);
  const fb = await h.tools.read_feedback({ targetId: created.id });
  const batchId = fb.batches[0]?.id;
  assert.ok(batchId);

  await assert.rejects(
    () =>
      h.tools.reply_feedback({
        targetId: created.id,
        batchId,
        outcome: "updated",
        summary: "Claiming updated before any edit",
      }),
    /must publish an updated revision|before marking feedback|newer revision|update/i,
  );
});

void test("non-published placeholders skip backing artifacts, unviewed same-round self-fixes replace v1 in place, and seen/annotated/new-round edits bump to v2", async (t) => {
  const h = await startPairHarness(t, "pair-rev-churn-");
  const created = await h.tools.create_collection({
    id: "rev-churn-ses",
    providerId: "pair",
    title: "No Churn",
    pages: [{ id: "spec", title: "Spec", kind: "html", status: "pending" }],
  });

  // create_artifact with status: "started" must NOT create a phantom empty v1 artifact
  const started = await h.tools.create_artifact({
    collectionId: created.id,
    pageId: "spec",
    title: "Spec",
    kind: "html",
    status: "started",
    content: "<p>draft scratch</p>",
  });
  assert.equal(started.revision, 0);
  assert.equal(h.server.store.getArtifact("rev-churn-ses--spec"), null);

  // First real publish creates v1 with summary preserved
  const pub1 = await h.tools.create_artifact({
    collectionId: created.id,
    pageId: "spec",
    title: "Spec",
    kind: "html",
    status: "published",
    content: "<h1>Spec v1 typo</h1>",
    summary: "Initial draft",
  });
  assert.equal(pub1.revision, 1);
  assert.equal(
    h.server.store.getArtifact("rev-churn-ses--spec")?.revisions.length,
    1,
  );

  // Unviewed, unannotated same-round self-fix replaces v1 in place (no v1->v2 churn!)
  await h.tools.update_collection({
    collectionId: created.id,
    pages: [
      {
        id: "spec",
        title: "Spec",
        kind: "html",
        status: "published",
        content: "<h1>Spec v1 fixed</h1>",
        summary: "Self-fixed typo",
      },
    ],
  });
  const afterFix = h.server.store.getArtifact("rev-churn-ses--spec");
  assert.ok(afterFix);
  assert.equal(afterFix.currentRevision, 1);
  assert.equal(afterFix.revisions.length, 1);
  assert.equal(afterFix.revisions[0]?.summary, "Self-fixed typo");
  const readV1 = h.server.store.readRevision("rev-churn-ses--spec", 1);
  assert.ok(readV1);
  assert.match(readV1.content, /v1 fixed/);

  // Once a human views v1, subsequent edit MUST preserve v1 and bump to v2
  const seenRes = await fetch(`${h.url}/api/pair/sessions/rev-churn-ses/seen`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      Origin: h.url,
      "User-Agent": "Mozilla/5.0 Safari/605.1",
    },
    body: JSON.stringify({ round: 1, pages: { spec: 1 } }),
  });
  assert.equal(seenRes.status, 200);

  await h.tools.update_collection({
    collectionId: created.id,
    pages: [
      {
        id: "spec",
        title: "Spec",
        kind: "html",
        status: "published",
        content: "<h1>Spec v2</h1>",
        summary: "After review",
      },
    ],
  });
  const afterV2 = h.server.store.getArtifact("rev-churn-ses--spec");
  assert.ok(afterV2);
  assert.equal(afterV2.currentRevision, 2);
  assert.equal(afterV2.revisions.length, 2);

  // Even without marking v2 seen, attaching a thread on v2 makes v2 immutable -> bumps to v3
  h.server.store.createThread("rev-churn-ses", {
    pageId: "spec",
    revision: 1,
    anchor: {
      type: "text",
      quote: "Spec v2",
      pageId: "spec",
      route: "/s/rev-churn-ses/p/spec",
    },
    text: "Please adjust heading",
  });
  await h.tools.update_collection({
    collectionId: created.id,
    pages: [
      {
        id: "spec",
        title: "Spec",
        kind: "html",
        status: "published",
        content: "<h1>Spec v3</h1>",
      },
    ],
  });
  const afterV3 = h.server.store.getArtifact("rev-churn-ses--spec");
  assert.ok(afterV3);
  assert.equal(afterV3.currentRevision, 3);
});

void test("revision-aware seenPages re-marks v2 as new, and server preview guard ignores automation requests", async (t) => {
  const h = await startPairHarness(t, "pair-seen-revisions-");
  await h.tools.create_collection({
    id: "seen-ses",
    providerId: "pair",
    title: "Seen Revisions",
    pages: [
      {
        id: "overview",
        title: "Overview",
        status: "published",
        content: "<h1>Overview v1</h1>",
      },
    ],
  });

  // Preview/automation requests MUST return { ok: true, ignored: true } without mutating seenPages
  for (const [query, headers] of [
    ["", { "X-Pair-Preview": "1" }],
    ["?pair_preview=1", {}],
    ["?__pair_preview=1", {}],
    ["", { "User-Agent": "Playwright/1.50" }],
    ["", { "User-Agent": "HeadlessChrome/130.0" }],
  ] as const) {
    const res = await fetch(
      `${h.url}/api/pair/sessions/seen-ses/seen${query}`,
      {
        method: "POST",
        headers: {
          "content-type": "application/json",
          Origin: h.url,
          ...headers,
        },
        body: JSON.stringify({ round: 1, pages: { overview: 1 } }),
      },
    );
    assert.equal(res.status, 200);
    assert.deepEqual(await res.json(), { ok: true, ignored: true });
    assert.deepEqual(h.sessions.getSession("seen-ses")?.seenPages, {});
  }

  // Real human marks rev 1 seen -> Agreed view clears new badge & dock badge
  const seenEvents: unknown[] = [];
  const unsub = h.server.sse.subscribe((ev, data) => {
    if (ev === "collection:updated") seenEvents.push(data);
  });
  t.after(unsub);

  const humanSeen = await fetch(`${h.url}/api/pair/sessions/seen-ses/seen`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      Origin: h.url,
      "User-Agent": "Mozilla/5.0 Safari/605.1",
    },
    body: JSON.stringify({ round: 1, pages: { overview: 1 } }),
  });
  assert.equal(humanSeen.status, 200);
  assert.deepEqual(await humanSeen.json(), {
    ok: true,
    round: 1,
    seenPages: { overview: 1 },
  });
  assert.equal(seenEvents.length, 1);

  const agreedAfterV1 = await (
    await fetch(`${h.url}/s/seen-ses/agreed`)
  ).text();
  assert.match(agreedAfterV1, /data-page-id="overview" data-page-rev="1"/);
  assert.equal(agreedAfterV1.includes('data-new-badge="overview"'), false);

  // Publishing v2 bumps revision to 2 -> seenRev (1) < latestRev (2) re-shows new badge & dock badge!
  await h.tools.update_collection({
    collectionId: "seen-ses",
    pages: [
      {
        id: "overview",
        title: "Overview",
        status: "published",
        content: "<h1>Overview v2</h1>",
      },
    ],
  });
  const agreedAfterV2 = await (
    await fetch(`${h.url}/s/seen-ses/agreed`)
  ).text();
  assert.match(agreedAfterV2, /data-page-id="overview" data-page-rev="2"/);
  assert.match(agreedAfterV2, /data-new-badge="overview"/);
  assert.match(agreedAfterV2, /"id":"pair-sidebar"[^}]*"badge":1/);
});
