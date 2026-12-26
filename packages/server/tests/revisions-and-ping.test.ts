import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import { z } from "zod";
import { loadConfig, saveConfig } from "../src/index.ts";
import {
  createTempDir,
  makeLiveLease,
  openSseProbe,
  startHub,
} from "../../../tests/helpers/hub.ts";

function extractSnapshotInputsJson(html: string): Record<string, unknown> {
  const match =
    /<script id="__pair_snapshot_inputs__" type="application\/json">([\s\S]*?)<\/script>/.exec(
      html,
    );
  assert.ok(match?.[1], "Expected __pair_snapshot_inputs__ script tag");
  return z.record(z.unknown()).parse(JSON.parse(match[1]));
}

void test("generic collection SSE forwards backing page revision updates instead of round 1", async (t) => {
  const { server, url } = await startHub(t, { prefix: "pair-rev-sse-" });

  server.store.createArtifact({
    id: "gen-col--overview",
    title: "Overview",
    kind: "html",
    content: "<h1>Overview v1</h1>",
    providerId: "collection",
  });
  server.store.createCollection({
    id: "gen-col",
    title: "Generic Docs",
    providerId: "collection",
    round: 1,
    pages: [
      {
        id: "overview",
        title: "Overview",
        artifactId: "gen-col--overview",
        href: "/s/gen-col/p/overview",
        status: "published",
      },
    ],
  });

  const sse = await openSseProbe(
    `${url}/__pair/api/artifacts/gen-col/events`,
    t,
  );
  await sse.waitForEvent("snapshot");

  const updated = server.store.addRevision("gen-col--overview", {
    title: "Overview",
    kind: "html",
    content: "<h1>Overview v2</h1>",
    summary: "Added rollout benchmarks",
  });
  assert.ok(updated);
  server.sse.broadcast("artifact:updated", { artifact: updated });

  const updateFrame = await sse.waitForEvent("updated");
  const updateEvent = z
    .object({
      revision: z.number(),
      hasPrevious: z.boolean(),
      pageId: z.string(),
    })
    .parse(updateFrame.json);
  assert.equal(updateEvent.revision, 2);
  assert.equal(updateEvent.hasPrevious, true);
  assert.equal(updateEvent.pageId, "overview");
  sse.close();
});

void test("snapshots endpoint returns canonical hrefs for standalone artifacts and collection pages", async (t) => {
  const { server, url } = await startHub(t, { prefix: "pair-snaps-" });

  server.store.createArtifact({
    id: "solo-doc",
    title: "Solo v1",
    kind: "html",
    content: "<p>v1</p>",
    summary: "Initial draft",
  });
  server.store.addRevision("solo-doc", {
    title: "Solo v2",
    kind: "html",
    content: "<p>v2</p>",
    summary: "Second pass",
  });

  server.store.createArtifact({
    id: "docs-col--arch",
    title: "Arch v1",
    kind: "html",
    content: "<p>Arch 1</p>",
    summary: "First arch",
    providerId: "collection",
  });
  server.store.addRevision("docs-col--arch", {
    title: "Arch v2",
    kind: "html",
    content: "<p>Arch 2</p>",
    summary: "Updated arch",
  });
  server.store.createCollection({
    id: "docs-col",
    title: "Docs Collection",
    providerId: "collection",
    round: 1,
    pages: [
      {
        id: "arch",
        title: "Arch v2",
        artifactId: "docs-col--arch",
        href: "/s/docs-col/p/arch",
        status: "published",
      },
    ],
  });

  const SnapSchema = z.object({
    snapshots: z.array(
      z.object({
        revision: z.number(),
        href: z.string(),
        summary: z.string().optional(),
        createdAt: z.string(),
        pageId: z.string().optional(),
      }),
    ),
  });

  const soloSnaps = SnapSchema.parse(
    await (
      await fetch(`${url}/__pair/api/artifacts/solo-doc/snapshots`)
    ).json(),
  ).snapshots;
  assert.equal(soloSnaps.length, 2);
  assert.equal(soloSnaps[0]?.href, "/a/solo-doc?rev=1");
  assert.equal(soloSnaps[0]?.summary, "Initial draft");
  assert.equal(soloSnaps[1]?.href, "/a/solo-doc");
  assert.equal(soloSnaps[1]?.summary, "Second pass");

  const colByPage = SnapSchema.parse(
    await (
      await fetch(`${url}/__pair/api/artifacts/docs-col/snapshots?pageId=arch`)
    ).json(),
  ).snapshots;
  assert.equal(colByPage.length, 2);
  assert.equal(colByPage[0]?.href, "/s/docs-col/p/arch?rev=1");
  assert.equal(colByPage[0]?.pageId, "arch");
  assert.equal(colByPage[1]?.href, "/s/docs-col/p/arch");

  const colByRoute = SnapSchema.parse(
    await (
      await fetch(
        `${url}/__pair/api/artifacts/docs-col/snapshots?route=${encodeURIComponent("/s/docs-col/p/arch?rev=2")}`,
      )
    ).json(),
  ).snapshots;
  assert.deepEqual(colByRoute, colByPage);
});

void test("canonical ?rev=N redirect, thread route normalization, frozen inputs, data-pair-readonly, and note revision tracking", async (t) => {
  const { server, url } = await startHub(t, { prefix: "pair-rev-inputs-" });

  server.store.createArtifact({
    id: "form-doc",
    title: "Form Doc",
    kind: "html",
    content: "<h1>Rev 1</h1>",
  });

  const merge1 = await fetch(`${url}/__pair/api/artifacts/form-doc/inputs`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Origin: url },
    body: JSON.stringify({ inputs: { choice: "option-a" } }),
  });
  assert.equal(merge1.status, 200);

  const noteRes = await fetch(`${url}/__pair/api/artifacts/form-doc/notes`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Origin: url },
    body: JSON.stringify({
      anchor: { kind: "page", route: "/a/form-doc/rev/1" },
      text: "Check section 1",
    }),
  });
  assert.equal(noteRes.status, 201);
  const createdNote = z
    .object({
      note: z.object({
        revision: z.number(),
        anchor: z.object({ route: z.string().optional() }),
      }),
    })
    .parse(await noteRes.json()).note;
  assert.equal(createdNote.revision, 1);
  assert.equal(createdNote.anchor.route, "/a/form-doc");

  const threadRes = await fetch(
    `${url}/__pair/api/artifacts/form-doc/threads`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json", Origin: url },
      body: JSON.stringify({
        anchor: { kind: "page", route: "/a/form-doc/rev/1" },
        markdown: "Question on rev 1",
      }),
    },
  );
  assert.equal(threadRes.status, 201);
  const createdThread = z
    .object({
      thread: z.object({
        anchor: z.object({ route: z.string().optional() }),
      }),
    })
    .parse(await threadRes.json()).thread;
  assert.equal(createdThread.anchor.route, "/a/form-doc");

  server.store.addRevision("form-doc", {
    title: "Form Doc",
    kind: "html",
    content: "<h1>Rev 2</h1>",
  });
  await fetch(`${url}/__pair/api/artifacts/form-doc/inputs`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Origin: url },
    body: JSON.stringify({ inputs: { choice: "option-b" } }),
  });

  const redir = await fetch(`${url}/a/form-doc/rev/1`, {
    redirect: "manual",
  });
  assert.equal(redir.status, 302);
  assert.equal(redir.headers.get("location"), "/a/form-doc?rev=1");

  const rev1Html = await (await fetch(`${url}/a/form-doc?rev=1`)).text();
  assert.deepEqual(extractSnapshotInputsJson(rev1Html), {
    choice: "option-a",
  });
  assert.match(rev1Html, /<html[^>]*data-pair-readonly="1"/);

  const rev2Html = await (await fetch(`${url}/a/form-doc`)).text();
  assert.equal(rev2Html.includes("__pair_snapshot_inputs__"), false);
  assert.doesNotMatch(rev2Html, /data-pair-readonly="1"/);
});

void test("staleRunMinutes config persists and POST /ping-run wakes live lease or returns 404/409 gracefully", async (t) => {
  const configDir = createTempDir(t, "pair-ping-");
  const wakeLog = path.join(configDir, "wake-log.json");
  const mockProvider = path.join(configDir, "mock-wake.mjs");
  writeFileSync(
    mockProvider,
    `import { readFileSync, writeFileSync } from "node:fs";
const raw = readFileSync(0, "utf8").trim();
const input = raw ? JSON.parse(raw) : {};
if (input.verb === "list") {
  process.stdout.write(JSON.stringify({ agents: [] }));
} else {
  writeFileSync(${JSON.stringify(wakeLog)}, JSON.stringify(input), "utf8");
  process.stdout.write(JSON.stringify({ ok: true, mode: "delivered", cli: "claude-code" }));
}
`,
    "utf8",
  );
  saveConfig(
    {
      wake: { provider: [process.execPath, mockProvider] },
      overlay: { staleRunMinutes: 15 },
    },
    configDir,
  );
  assert.equal(loadConfig(configDir).overlay?.staleRunMinutes, 15);
  saveConfig({ overlay: { staleRunMinutes: 0 } }, configDir);
  assert.equal(loadConfig(configDir).overlay?.staleRunMinutes, 0);

  const { server, url } = await startHub(t, {
    configDir,
    env: { ...process.env, PAIR_WAKE: "on" },
  });

  const missingRes = await fetch(
    `${url}/__pair/api/artifacts/no-such-art/ping-run`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json", Origin: url },
      body: JSON.stringify({ runId: "main" }),
    },
  );
  assert.equal(missingRes.status, 404);

  server.store.createArtifact({
    id: "offline-art",
    title: "Offline",
    kind: "html",
    content: "<p>hi</p>",
  });
  const offlineRes = await fetch(
    `${url}/__pair/api/artifacts/offline-art/ping-run`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json", Origin: url },
      body: JSON.stringify({ runId: "main" }),
    },
  );
  assert.equal(offlineRes.status, 409);
  const offlineJson = z
    .object({ ok: z.literal(false), delivery: z.object({ state: z.string() }) })
    .parse(await offlineRes.json());
  assert.equal(offlineJson.delivery.state, "wake_unavailable");

  server.store.createArtifact({
    id: "live-art",
    title: "Live",
    kind: "html",
    content: "<p>live</p>",
    lease: makeLiveLease("claude-code", { pid: process.pid }),
  });
  const liveRes = await fetch(`${url}/__pair/api/artifacts/live-art/ping-run`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Origin: url },
    body: JSON.stringify({ runId: "build-page" }),
  });
  assert.equal(liveRes.status, 200);
  const liveJson = z
    .object({ ok: z.literal(true), delivery: z.object({ state: z.string() }) })
    .parse(await liveRes.json());
  assert.equal(liveJson.delivery.state, "delivered");

  const logged = z
    .object({ message: z.string() })
    .parse(JSON.parse(readFileSync(wakeLog, "utf8")));
  assert.match(logged.message, /run build-page for target live-art/);
  assert.match(logged.message, /Do not post in any review thread/);
  assert.match(logged.message, /set_status/);
});

void test("saveConfig preserves compiler UserConfigSchema fields (codeTheme, cdn, componentsDir) across UI config updates", (t) => {
  const configDir = createTempDir(t, "pair-config-preserve-");
  const cfgPath = path.join(configDir, "config.json");
  writeFileSync(
    cfgPath,
    JSON.stringify({
      codeTheme: { light: "github-light", dark: "catppuccin-mocha" },
      cdn: "off",
      componentsDir: "~/custom-components",
    }),
    "utf8",
  );

  const saved = saveConfig(
    { theme: { preset: "tokyo-night", mode: "dark" } },
    configDir,
  );
  assert.deepEqual(saved.codeTheme, {
    light: "github-light",
    dark: "catppuccin-mocha",
  });
  assert.equal(saved.cdn, "off");
  assert.equal(saved.componentsDir, "~/custom-components");

  const reloaded = loadConfig(configDir);
  assert.deepEqual(reloaded.codeTheme, saved.codeTheme);
  assert.equal(reloaded.cdn, "off");
  assert.equal(reloaded.componentsDir, "~/custom-components");
  assert.equal(reloaded.theme.preset, "tokyo-night");
});

void test("PairStore.replaceLatestRevision updates latest revision in place without bumping revision count and preview guard protects notification read state", async (t) => {
  const { server, url } = await startHub(t);

  const created = server.store.createArtifact({
    id: "self-fix-art",
    title: "Draft Title",
    kind: "html",
    content: "<p>v1 typo</p>",
    data: { draft: true },
    summary: "Initial",
  });
  assert.equal(created.currentRevision, 1);

  const replaced = server.store.replaceLatestRevision("self-fix-art", {
    title: "Clean Title",
    kind: "tsx",
    content: "export default function Page() { return <p>v1 clean</p>; }",
    summary: "Fixed typo",
  });
  assert.ok(replaced);
  assert.equal(replaced.currentRevision, 1);
  assert.equal(replaced.revisions.length, 1);
  assert.equal(replaced.kind, "tsx");
  assert.equal(replaced.title, "Clean Title");
  assert.equal(replaced.revisions[0]?.summary, "Fixed typo");
  assert.equal(replaced.revisions[0]?.dataPath, undefined);
  assert.ok(replaced.updatedAt >= created.updatedAt);

  const readBack = server.store.readRevision("self-fix-art", 1);
  assert.ok(readBack);
  assert.equal(readBack.title, "Clean Title");
  assert.equal(readBack.hasData, false);
  assert.match(readBack.content, /v1 clean/);

  const notif = server.store.saveNotification({
    id: "notif-preview-guard",
    providerId: "artifact",
    namespace: "artifact",
    targetId: "self-fix-art",
    title: "New reply",
    summary: "Check this",
    category: "reply",
    href: "/a/self-fix-art",
    fallbackHref: "/a/self-fix-art",
    unread: true,
    createdAt: new Date().toISOString(),
  });
  server.indexDb.upsertNotification(notif);

  const previewCases: Array<{
    readonly query: string;
    readonly headers: Record<string, string>;
  }> = [
    { query: "", headers: { "X-Pair-Preview": "1" } },
    { query: "?pair_preview=1", headers: {} },
    { query: "?__pair_preview=1", headers: {} },
    { query: "", headers: { Referer: `${url}/a/demo?pair_preview=1` } },
    { query: "", headers: { Referer: `${url}/a/demo?__pair_preview=1` } },
  ];

  for (const c of previewCases) {
    const res = await fetch(
      `${url}/api/notifications/${notif.id}/read${c.query}`,
      { method: "POST", headers: { Origin: url, ...c.headers } },
    );
    assert.equal(res.status, 200);
    assert.deepEqual(await res.json(), { ok: true, ignored: true });
    assert.equal(
      server.indexDb.listNotifications({ unreadOnly: true }).items.length,
      1,
    );
  }

  const humanRes = await fetch(`${url}/api/notifications/${notif.id}/read`, {
    method: "POST",
    headers: { Origin: url, "User-Agent": "Mozilla/5.0 Safari/605.1" },
  });
  assert.equal(humanRes.status, 200);
  assert.equal(
    server.indexDb.listNotifications({ unreadOnly: true }).items.length,
    0,
  );

  // Explicit preview requests must never clear unread state on PATCH /threads/:id
  const thread = server.store.createThread("self-fix-art", {
    revision: 1,
    anchor: { type: "page" },
    author: "agent",
    text: "Please check this question.",
  });
  assert.equal(thread.state, "unread");
  const threadNotif = server.store.saveNotification({
    id: "notif-thread-preview-guard",
    providerId: "artifact",
    namespace: "artifact",
    targetId: "self-fix-art",
    title: "Agent question",
    summary: "Please check this question.",
    category: "reply",
    href: `/a/self-fix-art#thread=${thread.id}`,
    fallbackHref: "/a/self-fix-art",
    unread: true,
    createdAt: new Date().toISOString(),
  });
  server.indexDb.upsertNotification(threadNotif);

  for (const c of previewCases) {
    const res = await fetch(
      `${url}/__pair/api/artifacts/self-fix-art/threads/${thread.id}${c.query}`,
      {
        method: "PATCH",
        headers: {
          "Content-Type": "application/json",
          Origin: url,
          ...c.headers,
        },
        body: JSON.stringify({ unread: false }),
      },
    );
    assert.equal(res.status, 200);
    const body: { thread?: { id: string; unread: boolean } } = await res.json();
    assert.equal(body.thread?.id, thread.id);
    assert.equal(body.thread?.unread, true);
    assert.equal(
      server.store.getThread("self-fix-art", thread.id)?.state,
      "unread",
    );
    assert.equal(
      server.indexDb.listNotifications({ unreadOnly: true }).items.length,
      1,
    );
  }

  const nonPreviewThreadRes = await fetch(
    `${url}/__pair/api/artifacts/self-fix-art/threads/${thread.id}`,
    {
      method: "PATCH",
      headers: { "Content-Type": "application/json", Origin: url },
      body: JSON.stringify({ unread: false }),
    },
  );
  assert.equal(nonPreviewThreadRes.status, 200);
  const nonPreviewBody: { thread?: { id: string; unread: boolean } } =
    await nonPreviewThreadRes.json();
  assert.equal(nonPreviewBody.thread?.unread, false);
  assert.equal(
    server.store.getThread("self-fix-art", thread.id)?.state,
    "waiting",
  );
  assert.equal(
    server.indexDb.listNotifications({ unreadOnly: true }).items.length,
    0,
  );
});

void test("thread seq is assigned monotonically on creation and never drifts as notes or threads are added", async (t) => {
  const { server, url } = await startHub(t, { prefix: "pair-seq-stable-" });
  const art = server.store.createArtifact({
    id: "seq-art",
    title: "Seq Stability",
    kind: "html",
    content: "<p>Hello</p>",
  });

  // Thread created directly (same path as ask_user) gets a persistent seq immediately
  const askThread = server.store.createThread(art.id, {
    revision: 1,
    anchor: { type: "page" },
    author: "agent",
    text: "First question",
  });

  // Add several notes and an overlay thread via HTTP
  const noteSeqs: number[] = [];
  for (let i = 1; i <= 5; i += 1) {
    const noteRes = await fetch(`${url}/__pair/api/artifacts/${art.id}/notes`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Origin: url },
      body: JSON.stringify({
        anchor: { kind: "page" },
        text: `Note ${i}`,
      }),
    });
    assert.equal(noteRes.status, 201);
    const noteBody: {
      note: { seq: number };
      feedback: { threads: Array<{ id: string; seq?: number }> };
    } = await noteRes.json();
    noteSeqs.push(noteBody.note.seq);
    const askAfter = noteBody.feedback.threads.find(
      (tr) => tr.id === askThread.id,
    );
    assert.equal(askAfter?.seq, 1);
  }
  assert.deepEqual(noteSeqs, [2, 3, 4, 5, 6]);

  const overlayThreadRes = await fetch(
    `${url}/__pair/api/artifacts/${art.id}/threads`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json", Origin: url },
      body: JSON.stringify({
        anchor: { kind: "page" },
        markdown: "Overlay thread after notes",
      }),
    },
  );
  assert.equal(overlayThreadRes.status, 201);
  const overlayThreadBody: {
    thread: { id: string; seq: number };
    feedback: {
      nextSeq: number;
      threads: Array<{ id: string; seq?: number }>;
    };
  } = await overlayThreadRes.json();
  assert.equal(overlayThreadBody.thread.seq, 7);
  assert.equal(overlayThreadBody.feedback.nextSeq, 8);
  assert.equal(
    overlayThreadBody.feedback.threads.find((tr) => tr.id === askThread.id)
      ?.seq,
    1,
  );
});
