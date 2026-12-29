import assert from "node:assert/strict";
import { rmSync } from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import {
  ArchiveBatchResponseSchema,
  NotificationItemSchema,
} from "@ryansaxe/pair-protocol";
import { PairIndexDb } from "@ryansaxe/pair-server";
import { z } from "zod";
import {
  createTempDir,
  makeLiveLease,
  startHub,
} from "../../../tests/helpers/hub.ts";

const IndexResponseSchema = z.object({
  artifacts: z.array(
    z.object({
      artifactId: z.string(),
      liveness: z.string(),
      archived: z.boolean().optional(),
      scratch: z.boolean().optional(),
      parentTargetId: z.string().optional(),
    }),
  ),
});

void test("scratch auto-archives only when unheld with no unread replies or unsent drafts, and restore clears scratch", async (t) => {
  const { server, url } = await startHub(t, {
    prefix: "pair-scratch-active-",
    overlayBundle: "",
  });
  const readEntry = async (id: string) => {
    const res = await fetch(`${url}/__pair/api/artifacts`);
    const parsed = IndexResponseSchema.parse(await res.json());
    return parsed.artifacts.find((item) => item.artifactId === id);
  };
  const postArchive = (id: string, archived: boolean) =>
    fetch(`${url}/__pair/api/artifacts/${encodeURIComponent(id)}/archive`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Origin: url },
      body: JSON.stringify({ archived }),
    });

  const lease = makeLiveLease();
  server.store.createArtifact({
    id: "scratch-clean",
    title: "Clean probe",
    scratch: true,
    lease,
  });
  server.store.createArtifact({
    id: "scratch-unread",
    title: "Probe with question",
    scratch: true,
    lease,
  });
  server.store.createThread("scratch-unread", {
    anchor: { type: "page" },
    author: "agent",
    text: "Should I keep this?",
  });
  server.store.createArtifact({
    id: "scratch-draft",
    title: "Probe with draft",
    scratch: true,
    lease,
  });
  const noteRes = await fetch(
    `${url}/__pair/api/artifacts/scratch-draft/notes`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json", Origin: url },
      body: JSON.stringify({
        anchor: { kind: "page" },
        text: "Hold on, check spacing",
      }),
    },
  );
  assert.equal(noteRes.status, 201);

  // Release all three leases.
  for (const id of ["scratch-clean", "scratch-unread", "scratch-draft"]) {
    server.store.updateArtifact(id, { lease: null });
  }

  assert.equal((await readEntry("scratch-clean"))?.liveness, "archived");
  assert.equal((await readEntry("scratch-unread"))?.liveness, "offline");
  assert.equal((await readEntry("scratch-draft"))?.liveness, "offline");

  // Restoring an auto-archived scratch target clears scratch so it stays visible.
  const restoreRes = await postArchive("scratch-clean", false);
  assert.equal(restoreRes.status, 200);
  const restored = await readEntry("scratch-clean");
  assert.equal(restored?.liveness, "offline");
  assert.equal(restored?.scratch, undefined);
});

void test("GET / excludes raw backing pages, archived, scratch, and attached child targets; parentTargetId cascades archive & restore", async (t) => {
  const { server, url } = await startHub(t, {
    prefix: "pair-root-parent-",
    overlayBundle: "",
  });
  const lease = makeLiveLease();

  // Real workspace (older)
  server.store.createArtifact({
    id: "real-doc",
    title: "Real Doc",
    lease,
    content: "<p>Real</p>",
  });
  await new Promise((r) => setTimeout(r, 15));

  // Newer collection + raw backing page
  server.store.createArtifact({
    id: "col-main--page1",
    title: "Backing Page",
    lease,
    content: "<p>Backing</p>",
  });
  server.store.createCollection({
    id: "col-main",
    title: "Archived Collection",
    archived: true,
    lease,
    pages: [
      {
        id: "page1",
        title: "Page 1",
        artifactId: "col-main--page1",
        href: "/s/col-main/p/page1",
        status: "published",
      },
    ],
  });
  // Newer scratch target
  server.store.createArtifact({
    id: "scratch-probe",
    title: "Scratch Probe",
    scratch: true,
    lease,
    content: "<p>Scratch</p>",
  });
  // Newer attached child target
  server.store.createArtifact({
    id: "child-embed",
    title: "Embedded Prototype",
    parentTargetId: "real-doc",
    lease,
    content: "<p>Child</p>",
  });

  // GET / must redirect to real-doc, never to backing page, scratch, archived, or child!
  const rootRes = await fetch(`${url}/`, { redirect: "manual" });
  assert.equal(rootRes.status, 302);
  assert.equal(rootRes.headers.get("location"), "/a/real-doc");

  // Hub index surfaces parentTargetId.
  const indexRes = await fetch(`${url}/__pair/api/artifacts`);
  const entries = IndexResponseSchema.parse(await indexRes.json()).artifacts;
  assert.equal(
    entries.find((e) => e.artifactId === "child-embed")?.parentTargetId,
    "real-doc",
  );

  // Archiving real-doc cascades to child-embed; restoring restores both.
  const archRes = await fetch(`${url}/__pair/api/artifacts/real-doc/archive`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Origin: url },
    body: JSON.stringify({ archived: true }),
  });
  assert.equal(archRes.status, 200);
  assert.equal(server.store.getArtifact("real-doc")?.archived, true);
  assert.equal(server.store.getArtifact("child-embed")?.archived, true);

  const restRes = await fetch(`${url}/__pair/api/artifacts/real-doc/archive`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Origin: url },
    body: JSON.stringify({ archived: false }),
  });
  assert.equal(restRes.status, 200);
  assert.equal(server.store.getArtifact("real-doc")?.archived, false);
  assert.equal(server.store.getArtifact("child-embed")?.archived, false);
});

void test("POST /__pair/api/targets/archive-batch supports skipActive, cascades children, and enables atomic Undo", async (t) => {
  const { server, url } = await startHub(t, {
    prefix: "pair-archive-batch-",
    overlayBundle: "",
  });

  server.store.createArtifact({ id: "t-plain", title: "Plain" });
  server.store.createArtifact({
    id: "t-child",
    title: "Child",
    parentTargetId: "t-plain",
  });
  server.store.createArtifact({ id: "t-active", title: "Has Unread" });
  server.store.createThread("t-active", {
    anchor: { type: "page" },
    author: "agent",
    text: "Question pending",
  });

  const batchRes = await fetch(`${url}/__pair/api/targets/archive-batch`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Origin: url },
    body: JSON.stringify({
      targetIds: ["t-plain", "t-active"],
      archived: true,
      skipActive: true,
    }),
  });
  assert.equal(batchRes.status, 200);
  const body = ArchiveBatchResponseSchema.parse(await batchRes.json());
  assert.deepEqual(body.updatedIds, ["t-plain", "t-child"]);
  assert.deepEqual(body.cascadedIds, ["t-child"]);
  assert.deepEqual(body.skippedIds, ["t-active"]);
  assert.equal(server.store.getArtifact("t-plain")?.archived, true);
  assert.equal(server.store.getArtifact("t-child")?.archived, true);
  assert.equal(server.store.getArtifact("t-active")?.archived, false);

  // Undo restores all updatedIds cleanly.
  const undoRes = await fetch(`${url}/__pair/api/targets/archive-batch`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Origin: url },
    body: JSON.stringify({ targetIds: body.updatedIds, archived: false }),
  });
  assert.equal(undoRes.status, 200);
  assert.equal(server.store.getArtifact("t-plain")?.archived, false);
  assert.equal(server.store.getArtifact("t-child")?.archived, false);
});

void test("PairIndexDb safely migrates legacy notifications table and computes attention-aware unreadCount", (t) => {
  const dir = createTempDir(t, "pair-sqlite-migrate-");
  const dbPath = path.join(dir, "cache", "index.sqlite");
  // Seed a legacy DB without attention/group_key/thread_id/status_label columns.
  const init = new PairIndexDb(dir);
  init.close();
  rmSync(dbPath, { force: true });

  const legacy = new DatabaseSync(dbPath);
  legacy.exec(`
    CREATE TABLE notifications (
      id TEXT PRIMARY KEY,
      provider_id TEXT NOT NULL,
      namespace TEXT NOT NULL,
      target_id TEXT NOT NULL,
      title TEXT NOT NULL,
      summary TEXT NOT NULL,
      category TEXT NOT NULL,
      href TEXT NOT NULL,
      fallback_href TEXT NOT NULL,
      unread INTEGER NOT NULL,
      created_at TEXT NOT NULL
    );
    INSERT INTO notifications VALUES (
      'legacy-1', 'artifact', 'artifact', 'art-1', 'Legacy', 'Summary',
      'reply', '/a/art-1', '/a/art-1', 1, '2026-12-09T10:00:00.000Z'
    );
  `);
  legacy.close();

  const migrated = new PairIndexDb(dir);
  t.after(() => migrated.close());

  migrated.upsertNotification(
    NotificationItemSchema.parse({
      id: "review-1",
      providerId: "pair",
      namespace: "pair",
      targetId: "ses-1",
      title: "Proposal: Export CSV",
      summary: "Streams CSV rows",
      category: "proposal",
      attention: "review",
      groupKey: "proposal:csv",
      threadId: "thr-1",
      statusLabel: "Proposed",
      href: "/s/ses-1/work#proposal=csv",
      fallbackHref: "/s/ses-1/work",
      unread: true,
      createdAt: "2026-12-09T11:00:00.000Z",
    }),
  );
  migrated.upsertNotification(
    NotificationItemSchema.parse({
      id: "quiet-1",
      providerId: "pair",
      namespace: "pair",
      targetId: "ses-1",
      title: "Done: Export CSV",
      summary: "41,200 rows exported",
      category: "work-done",
      attention: "quiet",
      groupKey: "proposal:csv",
      threadId: "thr-1",
      statusLabel: "Done",
      href: "/s/ses-1/work#proposal=csv",
      fallbackHref: "/s/ses-1/work",
      unread: true,
      createdAt: "2026-12-09T12:00:00.000Z",
    }),
  );

  const listed = migrated.listNotifications();
  // legacy-1 (unread standard) + review-1 (unread review) = 2; quiet-1 excluded.
  assert.equal(listed.unreadCount, 2);
  const reviewItem = listed.items.find((n) => n.id === "review-1");
  assert.equal(reviewItem?.groupKey, "proposal:csv");
  assert.equal(reviewItem?.threadId, "thr-1");
  assert.equal(reviewItem?.statusLabel, "Proposed");

  // Marking a review-attention notification read clears unread and drops unreadCount.
  assert.equal(migrated.markRead("review-1"), true);
  assert.equal(migrated.listNotifications().unreadCount, 1);
  assert.equal(
    migrated
      .listNotifications({ unreadOnly: true })
      .items.some((n) => n.id === "review-1"),
    false,
  );
  assert.equal(migrated.markRead("legacy-1"), true);
  assert.equal(migrated.listNotifications().unreadCount, 0);
});

void test("orphaned backing pages stay out of hub index and GET /, collection archive syncs backing pages, and POST /seen persists cross-device seen state", async (t) => {
  const { server, url } = await startHub(t, {
    prefix: "pair-orphan-seen-",
    overlayBundle: "",
  });
  const lease = makeLiveLease();

  // Orphaned collection backing page whose parent collection no longer exists.
  server.store.createArtifact({
    id: "ghost-col--overview",
    title: "Overview",
    providerId: "collection",
    lease,
    content: "<p>Orphan</p>",
  });
  server.store.addRevision("ghost-col--overview", {
    title: "Overview",
    kind: "html",
    content: "<p>Orphan v2</p>",
  });

  // Live generic collection + backing page + standalone v2 artifact.
  server.store.createArtifact({
    id: "live-col--intro",
    title: "Intro",
    providerId: "collection",
    lease,
    content: "<p>Intro</p>",
  });
  server.store.createCollection({
    id: "live-col",
    title: "Live Generic Collection",
    providerId: "collection",
    lease,
    pages: [
      {
        id: "intro",
        title: "Intro",
        artifactId: "live-col--intro",
        href: "/s/live-col/p/intro",
        status: "published",
      },
    ],
  });
  server.store.createArtifact({
    id: "solo-v2",
    title: "Standalone Doc",
    lease,
    content: "<p>v1</p>",
  });
  server.store.addRevision("solo-v2", {
    title: "Standalone Doc",
    kind: "html",
    content: "<p>v2</p>",
  });

  const DetailIndexSchema = z.object({
    artifacts: z.array(
      z.object({
        artifactId: z.string(),
        revision: z.number(),
        seenRevision: z.number().optional(),
        pages: z
          .array(z.object({ id: z.string(), unseen: z.boolean().optional() }))
          .optional(),
      }),
    ),
  });
  const readIndex = async () =>
    DetailIndexSchema.parse(
      await (await fetch(`${url}/__pair/api/artifacts`)).json(),
    ).artifacts;

  const initial = await readIndex();
  assert.equal(
    initial.some((e) => e.artifactId === "ghost-col--overview"),
    false,
    "Orphaned collection backing page must not appear in /__pair/api/artifacts",
  );
  assert.equal(
    initial.some((e) => e.artifactId === "live-col--intro"),
    false,
  );

  // Preview POST /seen must not mutate server seen state.
  const previewRes = await fetch(
    `${url}/__pair/api/artifacts/solo-v2/seen?pair_preview=1`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json", Origin: url },
      body: JSON.stringify({ revision: 2 }),
    },
  );
  assert.equal(previewRes.status, 200);
  assert.equal(
    (await readIndex()).find((e) => e.artifactId === "solo-v2")?.seenRevision,
    undefined,
  );

  // Real POST /seen persists seenRevision for standalone and seenPages for collections.
  const seenSoloRes = await fetch(`${url}/__pair/api/artifacts/solo-v2/seen`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Origin: url },
    body: JSON.stringify({ revision: 2 }),
  });
  assert.equal(seenSoloRes.status, 200);
  const seenColRes = await fetch(`${url}/__pair/api/artifacts/live-col/seen`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Origin: url },
    body: JSON.stringify({ pageId: "intro", pageRevision: 1 }),
  });
  assert.equal(seenColRes.status, 200);

  const afterSeen = await readIndex();
  assert.equal(
    afterSeen.find((e) => e.artifactId === "solo-v2")?.seenRevision,
    2,
  );
  assert.equal(
    afterSeen
      .find((e) => e.artifactId === "live-col")
      ?.pages?.find((p) => p.id === "intro")?.unseen,
    false,
  );

  // Archiving a collection also archives its backing page without polluting cascadedIds.
  const archColRes = await fetch(
    `${url}/__pair/api/artifacts/live-col/archive`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json", Origin: url },
      body: JSON.stringify({ archived: true }),
    },
  );
  assert.equal(archColRes.status, 200);
  const archBody = z
    .object({ cascadedIds: z.array(z.string()) })
    .parse(await archColRes.json());
  assert.deepEqual(archBody.cascadedIds, []);
  assert.equal(server.store.getArtifact("live-col--intro")?.archived, true);

  const restColRes = await fetch(
    `${url}/__pair/api/artifacts/live-col/archive`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json", Origin: url },
      body: JSON.stringify({ archived: false }),
    },
  );
  assert.equal(restColRes.status, 200);
  assert.equal(server.store.getArtifact("live-col--intro")?.archived, false);
});
