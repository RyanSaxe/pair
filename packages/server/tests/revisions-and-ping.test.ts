import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { z } from "zod";
import { createPairServer, loadConfig, saveConfig } from "../src/index.ts";

function makeTempDir(prefix: string, t?: test.TestContext): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), prefix));
  t?.after(() => {
    rmSync(dir, {
      recursive: true,
      force: true,
      maxRetries: 5,
      retryDelay: 50,
    });
  });
  return dir;
}

function makeLiveLease(holderId = "claude-code:test-worker") {
  const now = Date.now();
  return {
    holderId,
    cli: "claude-code",
    pid: process.pid,
    startedAt: new Date(now).toISOString(),
    expiresAt: new Date(now + 60_000).toISOString(),
  };
}

function extractSnapshotInputsJson(html: string): Record<string, unknown> {
  const match =
    /<script id="__pair_snapshot_inputs__" type="application\/json">([\s\S]*?)<\/script>/.exec(
      html,
    );
  assert.ok(match?.[1], "Expected __pair_snapshot_inputs__ script tag");
  return z.record(z.unknown()).parse(JSON.parse(match[1]));
}

async function readFirstMatchingSseEvent(
  reader: ReadableStreamDefaultReader<Uint8Array>,
  predicate: (event: Record<string, unknown>) => boolean,
): Promise<Record<string, unknown>> {
  const decoder = new TextDecoder();
  let buffer = "";
  const deadline = Date.now() + 5000;
  while (Date.now() < deadline) {
    const chunk = await reader.read();
    if (chunk.done) break;
    buffer += decoder.decode(chunk.value, { stream: true });
    let idx = buffer.indexOf("\n\n");
    while (idx !== -1) {
      const block = buffer.slice(0, idx);
      buffer = buffer.slice(idx + 2);
      const dataLine = block
        .split("\n")
        .find((line) => line.startsWith("data: "));
      if (dataLine) {
        const parsed = z
          .record(z.unknown())
          .parse(JSON.parse(dataLine.slice(6)));
        if (predicate(parsed)) return parsed;
      }
      idx = buffer.indexOf("\n\n");
    }
  }
  throw new Error("Timed out waiting for matching SSE event");
}

async function startServer(
  t: test.TestContext,
  options: { stateDir: string; configDir: string; env?: NodeJS.ProcessEnv },
) {
  const server = createPairServer({
    stateDir: options.stateDir,
    configDir: options.configDir,
    port: 0,
    host: "127.0.0.1",
    heartbeatMs: 0,
    ...(options.env ? { env: options.env } : {}),
  });
  const bound = await server.listen();
  t.after(async () => {
    await server.close();
    rmSync(options.stateDir, {
      recursive: true,
      force: true,
      maxRetries: 5,
      retryDelay: 50,
    });
    rmSync(options.configDir, {
      recursive: true,
      force: true,
      maxRetries: 5,
      retryDelay: 50,
    });
  });
  return { server, url: bound.url };
}

void test("generic collection SSE forwards backing page revision updates instead of round 1", async (t) => {
  const stateDir = makeTempDir("pair-rev-sse-state-");
  const configDir = makeTempDir("pair-rev-sse-cfg-");
  const { server, url } = await startServer(t, { stateDir, configDir });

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

  const controller = new AbortController();
  t.after(() => controller.abort());
  const sseRes = await fetch(`${url}/__pair/api/artifacts/gen-col/events`, {
    signal: controller.signal,
  });
  assert.equal(sseRes.status, 200);
  const reader = sseRes.body?.getReader();
  assert.ok(reader);
  await readFirstMatchingSseEvent(reader, (ev) => ev.type === "snapshot");

  const updated = server.store.addRevision("gen-col--overview", {
    title: "Overview",
    kind: "html",
    content: "<h1>Overview v2</h1>",
    summary: "Added rollout benchmarks",
  });
  assert.ok(updated);
  server.sse.broadcast("artifact:updated", { artifact: updated });

  const updateEvent = await readFirstMatchingSseEvent(
    reader,
    (ev) => ev.type === "updated",
  );
  assert.equal(updateEvent.revision, 2);
  assert.equal(updateEvent.hasPrevious, true);
  assert.equal(updateEvent.pageId, "overview");
  controller.abort();
});

void test("snapshots endpoint returns canonical hrefs for standalone artifacts and collection pages", async (t) => {
  const stateDir = makeTempDir("pair-snaps-state-");
  const configDir = makeTempDir("pair-snaps-cfg-");
  const { server, url } = await startServer(t, { stateDir, configDir });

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

void test("canonical ?rev=N redirect, thread route normalization, frozen inputs, and note revision tracking", async (t) => {
  const stateDir = makeTempDir("pair-rev-inputs-state-");
  const configDir = makeTempDir("pair-rev-inputs-cfg-");
  const { server, url } = await startServer(t, { stateDir, configDir });

  server.store.createArtifact({
    id: "form-doc",
    title: "Form Doc",
    kind: "html",
    content: "<h1>Rev 1</h1>",
  });

  // Save reviewer inputs and a note on revision 1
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

  // Thread created on /a/form-doc/rev/1 normalizes its route to /a/form-doc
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

  // Add revision 2 and mutate live inputs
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

  // Legacy /a/form-doc/rev/1 redirects cleanly to canonical /a/form-doc?rev=1
  const redir = await fetch(`${url}/a/form-doc/rev/1`, {
    redirect: "manual",
  });
  assert.equal(redir.status, 302);
  assert.equal(redir.headers.get("location"), "/a/form-doc?rev=1");

  // Past revision injects frozen rev-1 inputs instead of live rev-2 inputs
  const rev1Html = await (await fetch(`${url}/a/form-doc?rev=1`)).text();
  assert.deepEqual(extractSnapshotInputsJson(rev1Html), {
    choice: "option-a",
  });

  const rev2Html = await (await fetch(`${url}/a/form-doc`)).text();
  assert.equal(rev2Html.includes("__pair_snapshot_inputs__"), false);
});

void test("staleRunMinutes config persists and POST /ping-run wakes live lease or returns 404/409 gracefully", async (t) => {
  const stateDir = makeTempDir("pair-ping-state-");
  const configDir = makeTempDir("pair-ping-cfg-");
  const wakeLog = path.join(stateDir, "wake-log.json");
  const mockProvider = path.join(stateDir, "mock-wake.mjs");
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

  const { server, url } = await startServer(t, {
    stateDir,
    configDir,
    env: { ...process.env, PAIR_WAKE: "on" },
  });

  // 404 for unknown target
  const missingRes = await fetch(
    `${url}/__pair/api/artifacts/no-such-art/ping-run`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json", Origin: url },
      body: JSON.stringify({ runId: "main" }),
    },
  );
  assert.equal(missingRes.status, 404);

  // 409 for offline/unleased target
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

  // 200 for live leased target delivers concise non-thread status-check prompt
  server.store.createArtifact({
    id: "live-art",
    title: "Live",
    kind: "html",
    content: "<p>live</p>",
    lease: makeLiveLease(),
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
  const configDir = makeTempDir("pair-config-preserve-", t);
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
