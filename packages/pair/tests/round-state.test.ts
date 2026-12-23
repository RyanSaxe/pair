import assert from "node:assert/strict";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import {
  PairSessionStore,
  buildPairAfterToolGuidance,
  createInitialPairState,
  transitionPairState,
} from "@ryansaxe/pair";
import { PairIndexDb, PairStore } from "@ryansaxe/pair-server";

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
    pageIds: ["overview"],
  });
  assert.equal(seen.changed, true);
  assert.deepEqual(seen.syncScope, { kind: "none" });
  assert.deepEqual(seen.session.seenPages["1"], ["overview"]);

  const seenNoop = transitionPairState(seen.session, {
    type: "mark_pages_seen",
    round: 1,
    pageIds: ["overview"],
  });
  assert.equal(seenNoop.changed, false);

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
    notificationId: "notif-1",
  });
  assert.equal(prop.proposal?.id, "prop-1");

  const started = transitionPairState(prop.session, {
    type: "apply_proposal_action",
    proposalId: "prop-1",
    timestamp: T3,
    input: { action: "here" },
  });
  assert.deepEqual(started.syncScope, { kind: "work" });
  assert.equal(started.proposal?.state, "here");

  const readNotif = transitionPairState(started.session, {
    type: "mark_notification_read",
    notificationId: "notif-1",
  });
  assert.deepEqual(readNotif.syncScope, {
    kind: "notification",
    notificationId: "notif-1",
  });
  assert.equal(readNotif.session.notifications[0]?.unread, false);
});

void test("PairSessionStore persists pointer-only plugin-pair.json with bodies solely in PairStore revisions", () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "pair-pointers-"));
  try {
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
    assert.equal(
      existsSync(path.join(dir, "pair-sessions", "ses-ptr", "session.json")),
      false,
    );

    const rawText = readFileSync(pluginFile, "utf8");
    assert.doesNotMatch(rawText, /Rev 1/);
    assert.doesNotMatch(rawText, /Rev 2/);
    assert.doesNotMatch(rawText, /"content"/);
    assert.doesNotMatch(rawText, /"data"/);

    const hydrated = sessions.getSession("ses-ptr");
    assert.ok(hydrated);
    const r1 = hydrated.rounds[0];
    const r2 = hydrated.rounds[1];
    assert.ok(r1);
    assert.ok(r2);
    const r1Spec = r1.pages.find((p) => p.id === "spec");
    const r2Spec = r2.pages.find((p) => p.id === "spec");
    assert.ok(r1Spec);
    assert.ok(r2Spec);
    assert.equal(r1Spec.revision, 1);
    assert.match(r1Spec.content, /Rev 1/);
    assert.deepEqual(r1Spec.data, { version: 1 });
    assert.equal(r2Spec.revision, 2);
    assert.match(r2Spec.content, /Rev 2/);
    assert.deepEqual(r2Spec.data, { version: 2 });

    const backing = pairStore.getArtifact("ses-ptr--spec");
    assert.ok(backing);
    assert.equal(backing.revisions.length, 2);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

void test("PairSessionStore lazily migrates legacy pair-sessions/<id>/session.json non-destructively without duplicating revisions", () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "pair-legacy-migrate-"));
  try {
    const pairStore = new PairStore(dir);
    pairStore.createArtifact({
      id: "legacy-ses--overview",
      title: "Overview",
      kind: "html",
      content: "<h1>Legacy R1</h1>",
      round: 1,
      providerId: "pair",
      namespace: "pair",
    });

    const legacyDir = path.join(dir, "pair-sessions", "legacy-ses");
    mkdirSync(legacyDir, { recursive: true });
    const legacyPath = path.join(legacyDir, "session.json");
    const legacyPayload = {
      id: "legacy-ses",
      title: "Live hub legacy session",
      namespace: "pair",
      round: 2,
      phase: "iterate",
      archived: false,
      lease: null,
      agreed: {
        task: { title: "Keep live data readable" },
        items: [{ id: "g1", title: "Zero data loss" }],
        updatedAt: T2,
      },
      rounds: [
        {
          number: 1,
          phase: "iterate",
          pages: [
            {
              id: "overview",
              title: "Overview",
              kind: "html",
              status: "published",
              content: "<h1>Legacy R1</h1>",
              artifactId: "legacy-ses--overview",
              updated: true,
              updatedAt: T1,
            },
          ],
          createdAt: T1,
          updatedAt: T1,
        },
        {
          number: 2,
          phase: "iterate",
          label: "Latest",
          pages: [
            {
              id: "overview",
              title: "Overview",
              kind: "html",
              status: "published",
              content: "<h1>Legacy R2</h1>",
              artifactId: "legacy-ses--overview",
              updated: true,
              updatedAt: T2,
            },
          ],
          createdAt: T2,
          updatedAt: T2,
        },
      ],
      proposals: [],
      progress: [],
      notifications: [],
      seenPages: { "1": ["overview"] },
      createdAt: T1,
      updatedAt: T2,
    };
    const rawLegacy = `${JSON.stringify(legacyPayload, null, 2)}\n`;
    writeFileSync(legacyPath, rawLegacy, "utf8");

    const sessions = new PairSessionStore({ stateDir: dir, pairStore });
    const listed = sessions.listSessions();
    assert.equal(listed.length, 1);
    const migrated = listed[0];
    assert.ok(migrated);
    assert.equal(migrated.id, "legacy-ses");
    const r1Page = migrated.rounds[0]?.pages[0];
    const r2Page = migrated.rounds[1]?.pages[0];
    assert.equal(r1Page?.content, "<h1>Legacy R1</h1>");
    assert.equal(r2Page?.content, "<h1>Legacy R2</h1>");
    assert.equal(migrated.agreed.items[0]?.title, "Zero data loss");

    // Existing R1 revision was reused (only R2 added => 2 revisions total, not 3).
    const backing = pairStore.getArtifact("legacy-ses--overview");
    assert.ok(backing);
    assert.equal(backing.revisions.length, 2);

    // Lightweight plugin-pair.json exists with zero inline bodies; legacy file untouched.
    const pluginPath = path.join(
      dir,
      "collections",
      "legacy-ses",
      "plugin-pair.json",
    );
    assert.equal(existsSync(pluginPath), true);
    assert.doesNotMatch(
      readFileSync(pluginPath, "utf8"),
      /Legacy R1|Legacy R2/,
    );
    assert.equal(readFileSync(legacyPath, "utf8"), rawLegacy);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

void test("PairSessionStore performs incremental mutation-scoped FTS5 sync and read_thread guidance covers quiet reactions", () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "pair-fts-scope-"));
  const indexDb = new PairIndexDb(path.join(dir, "index.sqlite"));
  try {
    const pairStore = new PairStore(dir);
    const upsertedDocIds: string[] = [];
    const origUpsertDoc = indexDb.upsertDocument.bind(indexDb);
    indexDb.upsertDocument = (doc) => {
      upsertedDocIds.push(doc.id);
      return origUpsertDoc(doc);
    };

    const sessions = new PairSessionStore({
      stateDir: dir,
      pairStore,
      indexDb,
    });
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
        {
          id: "p2",
          title: "Page Two",
          kind: "html",
          status: "published",
          content: "<p>Beta content</p>",
        },
      ],
    });
    upsertedDocIds.length = 0;

    sessions.markPagesSeen("ses-fts", 1, ["p1"]);
    assert.deepEqual(upsertedDocIds, []);

    sessions.updateAgreed("ses-fts", {
      task: { title: "Scoped updates" },
      items: [{ id: "a1", title: "Incremental FTS5" }],
    });
    assert.deepEqual(upsertedDocIds, [
      "collection:ses-fts",
      "pair:ses-fts:agreed",
    ]);
    upsertedDocIds.length = 0;

    sessions.upsertPage("ses-fts", {
      id: "p1",
      title: "Page One Updated",
      kind: "html",
      status: "published",
      content: "<p>Gamma unique token</p>",
    });
    assert.deepEqual(upsertedDocIds, [
      "collection:ses-fts",
      "pair:ses-fts:page:p1",
    ]);
    const hits = indexDb.search({ text: "Gamma unique token" });
    assert.equal(
      hits.some((h) => h.document.id === "pair:ses-fts:page:p1"),
      true,
    );
    upsertedDocIds.length = 0;

    sessions.updatePhase("ses-fts", { phase: "build" });
    assert.deepEqual(upsertedDocIds, ["collection:ses-fts"]);
    upsertedDocIds.length = 0;

    const { proposal } = sessions.createProposal("ses-fts", {
      title: "Follow up",
      delivers: "Ships delta",
    });
    assert.deepEqual(upsertedDocIds, [
      "collection:ses-fts",
      "pair:ses-fts:work",
    ]);
    upsertedDocIds.length = 0;

    const notif = sessions.getSession("ses-fts")?.notifications[0];
    assert.ok(notif);
    assert.equal(proposal.id.length > 0, true);
    assert.equal(sessions.markNotificationRead(notif.id), true);
    assert.deepEqual(upsertedDocIds, []);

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
  } finally {
    indexDb.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

void test("create_artifact on a Pair collection writes one revision and preserves reply_feedback updated guard after Send", async (t) => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "pair-single-rev-"));
  const { createPairServer } = await import("@ryansaxe/pair-server");
  const { createToolHandlers } = await import("@ryansaxe/pair-mcp");
  const { createPairPlugin } = await import("../src/index.ts");
  const sessions = new PairSessionStore({ stateDir: dir });
  const plugin = createPairPlugin({ sessions, configDir: dir });
  const hub = createPairServer({
    stateDir: dir,
    configDir: dir,
    port: 0,
    loadSettingsPlugins: false,
    plugins: [plugin],
  });
  await hub.listen();
  t.after(async () => {
    await hub.close();
    rmSync(dir, { recursive: true, force: true });
  });

  const tools = createToolHandlers({ hub, env: { PAIR_WAKE: "off" } });
  const created = await tools.create_collection({
    providerId: "pair",
    title: "Single Rev Guard",
    pages: [{ id: "p1", title: "Page 1", kind: "html", status: "started" }],
  });
  const pub = await tools.create_artifact({
    collectionId: created.id,
    pageId: "p1",
    title: "Page 1",
    kind: "html",
    content: "<p>Round 1 body</p>",
  });
  assert.equal(pub.revision, 1);
  const backing = hub.store.getArtifact(`${created.id}--p1`);
  assert.equal(backing?.revisions.length, 1);

  const submitRes = await fetch(
    `${hub.url}/__pair/api/artifacts/${encodeURIComponent(created.id)}/submissions`,
    {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ summary: "Please tighten copy" }),
    },
  );
  assert.equal(submitRes.status, 201);
  const fb = await tools.read_feedback({ targetId: created.id });
  const batchId = fb.batches[0]?.id;
  assert.ok(batchId);

  await assert.rejects(
    () =>
      tools.reply_feedback({
        targetId: created.id,
        batchId,
        outcome: "updated",
        summary: "Claiming updated before any edit",
      }),
    /must publish an updated revision|before marking feedback|newer revision|update/i,
  );
});
