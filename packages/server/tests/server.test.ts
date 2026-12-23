import assert from "node:assert/strict";
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
} from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import type { TestContext } from "node:test";
import {
  ArtifactSchema,
  AttachmentSchema,
  FeedbackBatchSchema,
  NotificationItemSchema,
  SearchDocumentSchema,
  ThreadSchema,
} from "@ryansaxe/pair-protocol";
import { z } from "zod";
import { createPairServer, loadConfig } from "../src/index.ts";
import type { PairServerHandle, PairServerOptions } from "../src/index.ts";

interface TestEnv {
  readonly rootDir: string;
  readonly stateDir: string;
  readonly configDir: string;
  readonly server: PairServerHandle;
  readonly url: string;
}

async function startTestServer(
  t: TestContext,
  extraOptions?: Partial<PairServerOptions>,
): Promise<TestEnv> {
  const rootDir = mkdtempSync(path.join(os.tmpdir(), "pair-server-test-"));
  const stateDir = path.join(rootDir, "state");
  const configDir = path.join(rootDir, "config");
  const server = createPairServer({
    port: 0,
    host: "127.0.0.1",
    stateDir,
    configDir,
    heartbeatMs: 0,
    overlayBundle: "window.__pairOverlayLoaded = true;",
    ...extraOptions,
  });
  const bound = await server.listen();
  t.after(async () => {
    await server.close();
    rmSync(rootDir, { recursive: true, force: true });
  });
  return { rootDir, stateDir, configDir, server, url: bound.url };
}

async function fetchJson<T>(
  url: string,
  schema: z.ZodType<T>,
  init?: RequestInit,
): Promise<{ status: number; data: T }> {
  const res = await fetch(url, init);
  const raw: unknown = await res.json();
  return { status: res.status, data: schema.parse(raw) };
}

function jsonReq(
  url: string,
  body: unknown,
  init?: { method?: "POST" | "PATCH"; headers?: Record<string, string> },
): Promise<Response> {
  return fetch(url, {
    method: init?.method ?? "POST",
    headers: { "Content-Type": "application/json", ...init?.headers },
    body: JSON.stringify(body),
  });
}

async function startUpstreamHttpServer(t: TestContext): Promise<{
  url: string;
  close: () => Promise<void>;
}> {
  const upstream = http.createServer((req, res) => {
    if (req.url === "/asset.json") {
      const payload = JSON.stringify({ unchanged: true, tag: "</body>" });
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(payload);
      return;
    }
    if (req.method === "POST" && req.url === "/echo") {
      const chunks: Buffer[] = [];
      req.on("data", (c: Buffer) => chunks.push(c));
      req.on("end", () => {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(
          JSON.stringify({ echoed: Buffer.concat(chunks).toString("utf8") }),
        );
      });
      return;
    }
    res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
    res.end("<!doctype html><html><body><h1>Upstream App</h1></body></html>");
  });

  await new Promise<void>((resolve) => {
    upstream.listen(0, "127.0.0.1", resolve);
  });
  const addr = upstream.address();
  assert.ok(addr && typeof addr === "object");
  const url = `http://127.0.0.1:${addr.port}`;
  const close = (): Promise<void> =>
    new Promise((resolve) => {
      if (!upstream.listening) {
        resolve();
        return;
      }
      upstream.close(() => resolve());
    });
  t.after(close);
  return { url, close };
}

void test("artifacts: create, add revision with data.json, serve /a/:id and /a/:id/rev/1, and redirect GET /", async (t) => {
  const env = await startTestServer(t);

  const healthSchema = z.object({
    ok: z.literal(true),
    status: z.literal("ok"),
    port: z.number(),
    uptimeMs: z.number(),
    plugins: z.array(z.string()),
  });
  const health = await fetchJson(`${env.url}/health`, healthSchema);
  assert.equal(health.status, 200);
  assert.deepEqual(health.data.plugins, []);

  const overlayRes = await fetch(`${env.url}/__pair/overlay/overlay.js`);
  assert.equal(overlayRes.status, 200);
  assert.match(await overlayRes.text(), /__pairOverlayLoaded/);

  const createSchema = z.object({
    artifact: ArtifactSchema,
    liveness: z.string(),
    href: z.string(),
  });
  const created = await fetchJson(`${env.url}/api/artifacts`, createSchema, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      id: "spec-doc",
      title: "Architecture Spec",
      kind: "html",
      namespace: "core-app",
      content: "<!doctype html><html><body><h1>Rev 1</h1></body></html>",
      data: { version: 1, metrics: [10, 20] },
      summary: "Initial draft",
    }),
  });
  assert.equal(created.status, 201);
  assert.equal(created.data.artifact.currentRevision, 1);
  assert.equal(created.data.href, "/a/spec-doc");

  const revSchema = z.object({
    artifact: ArtifactSchema,
    liveness: z.string(),
  });
  const rev2 = await fetchJson(
    `${env.url}/api/artifacts/spec-doc/revisions`,
    revSchema,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        content: "<!doctype html><html><body><h1>Rev 2</h1></body></html>",
        data: { version: 2, metrics: [30, 40] },
        summary: "Second draft",
      }),
    },
  );
  assert.equal(rev2.status, 201);
  assert.equal(rev2.data.artifact.currentRevision, 2);

  const curRes = await fetch(`${env.url}/a/spec-doc`);
  assert.equal(curRes.headers.get("cache-control"), "no-store");
  assert.equal(
    curRes.headers.get("set-cookie"),
    "pair-last=spec-doc; Path=/; HttpOnly; SameSite=Lax",
  );
  const curHtml = await curRes.text();
  assert.match(curHtml, /<h1>Rev 2<\/h1>/);
  assert.match(curHtml, /data-pair-overlay="1"/);
  assert.match(curHtml, /"version":2/);

  const rev1Html = await (await fetch(`${env.url}/a/spec-doc/rev/1`)).text();
  assert.match(rev1Html, /<h1>Rev 1<\/h1>/);
  assert.match(rev1Html, /"version":1/);

  const rev1DataRes = await fetch(`${env.url}/a/spec-doc/rev/1/data.json`);
  assert.equal(rev1DataRes.status, 200);
  assert.deepEqual(await rev1DataRes.json(), { version: 1, metrics: [10, 20] });

  const curDataRes = await fetch(`${env.url}/a/spec-doc/data.json`);
  assert.equal(curDataRes.status, 200);
  assert.deepEqual(await curDataRes.json(), { version: 2, metrics: [30, 40] });

  const rootRes = await fetch(`${env.url}/`, { redirect: "manual" });
  assert.equal(rootRes.status, 302);
  assert.equal(rootRes.headers.get("location"), "/a/spec-doc");
  assert.equal(rootRes.headers.get("cache-control"), "no-store");
});

void test("search: FTS5 namespace filtering, tier ranking (pinned > live > archived), exclusion, and deleting index.sqlite + rebuild()", async (t) => {
  const env = await startTestServer(t);
  const futureExpiry = new Date(Date.now() + 120_000).toISOString();

  for (const doc of [
    {
      id: "doc-archived",
      title: "Billing Archived",
      namespace: "billing",
      archived: true,
      content: "<p>Quantum invoice ledger archived</p>",
    },
    {
      id: "doc-live",
      title: "Billing Live",
      namespace: "billing",
      lease: {
        holderId: "agent-1",
        cli: "claude-code",
        startedAt: new Date().toISOString(),
        expiresAt: futureExpiry,
      },
      content: "<p>Quantum invoice ledger live</p>",
    },
    {
      id: "doc-pinned",
      title: "Billing Pinned",
      namespace: "billing",
      archived: true,
      content: "<p>Quantum invoice ledger pinned</p>",
    },
    {
      id: "doc-other-ns",
      title: "Other Namespace",
      namespace: "analytics",
      content: "<p>Quantum invoice ledger analytics</p>",
    },
  ]) {
    await jsonReq(`${env.url}/api/artifacts`, doc);
  }

  const pinRes = await jsonReq(
    `${env.url}/api/search/${encodeURIComponent("artifact:doc-pinned")}/curation`,
    { tier: "pinned" },
  );
  assert.equal(pinRes.status, 200);

  const searchSchema = z.object({
    hits: z.array(
      z.object({
        document: SearchDocumentSchema,
        snippet: z.string(),
        score: z.number(),
      }),
    ),
  });

  const ranked = await fetchJson(
    `${env.url}/api/search?q=Quantum&namespace=billing`,
    searchSchema,
  );
  assert.equal(ranked.status, 200);
  assert.deepEqual(
    ranked.data.hits.map((h) => h.document.targetId),
    ["doc-pinned", "doc-live", "doc-archived"],
  );
  assert.equal(ranked.data.hits[0]?.document.tier, "pinned");
  assert.equal(ranked.data.hits[1]?.document.tier, "live");
  assert.equal(ranked.data.hits[2]?.document.tier, "archived");
  assert.ok((ranked.data.hits[0]?.snippet.length ?? 0) > 0);

  await fetch(
    `${env.url}/api/search/${encodeURIComponent("artifact:doc-archived")}/curation`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ tier: "excluded" }),
    },
  );

  const withoutExcluded = await fetchJson(
    `${env.url}/api/search?q=Quantum&namespace=billing`,
    searchSchema,
  );
  assert.deepEqual(
    withoutExcluded.data.hits.map((h) => h.document.targetId),
    ["doc-pinned", "doc-live"],
  );

  const withExcluded = await fetchJson(
    `${env.url}/api/search?q=Quantum&namespace=billing&includeExcluded=true`,
    searchSchema,
  );
  assert.deepEqual(
    withExcluded.data.hits.map((h) => h.document.targetId),
    ["doc-pinned", "doc-live", "doc-archived"],
  );

  // Delete index.sqlite completely and prove rebuild() restores docs + curation!
  const dbPath = env.server.indexDb.dbPath;
  assert.equal(existsSync(dbPath), true);
  env.server.indexDb.close();
  rmSync(dbPath, { force: true });
  rmSync(`${dbPath}-wal`, { force: true });
  rmSync(`${dbPath}-shm`, { force: true });
  assert.equal(existsSync(dbPath), false);

  env.server.indexDb.rebuild();
  assert.equal(existsSync(dbPath), true);

  const afterRebuild = await fetchJson(
    `${env.url}/api/search?q=Quantum&namespace=billing`,
    searchSchema,
  );
  assert.deepEqual(
    afterRebuild.data.hits.map((h) => h.document.targetId),
    ["doc-pinned", "doc-live"],
  );
  assert.equal(afterRebuild.data.hits[0]?.document.tier, "pinned");
});

void test("uploads: raw binary streaming (.png and .pdf), byte-exact retrieval, and 413 size cap with partial cleanup", async (t) => {
  const maxBytes = 1024;
  const env = await startTestServer(t, { maxUploadBytes: maxBytes });

  const uploadSchema = z.object({
    attachment: AttachmentSchema,
    url: z.string(),
  });

  // Upload raw PNG bytes
  const pngBytes = Buffer.from([
    0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x01, 0x02, 0xff,
  ]);
  const pngUp = await fetchJson(
    `${env.url}/api/targets/t-up/uploads?filename=diagram.png`,
    uploadSchema,
    {
      method: "POST",
      headers: { "Content-Type": "image/png" },
      body: pngBytes,
    },
  );
  assert.equal(pngUp.status, 201);
  assert.equal(pngUp.data.attachment.kind, "image");
  assert.equal(pngUp.data.attachment.bytes, pngBytes.length);

  const pngDown = await fetch(`${env.url}${pngUp.data.url}`);
  assert.equal(pngDown.status, 200);
  assert.equal(pngDown.headers.get("content-type"), "image/png");
  const downloadedPng = Buffer.from(await pngDown.arrayBuffer());
  assert.deepEqual(downloadedPng, pngBytes);

  // Upload raw PDF bytes via X-Filename header
  const pdfBytes = Buffer.from("%PDF-1.7\n1 0 obj\n<<>>\nendobj\n%%EOF\n");
  const pdfUp = await fetchJson(
    `${env.url}/api/targets/t-up/uploads`,
    uploadSchema,
    {
      method: "POST",
      headers: {
        "Content-Type": "application/pdf",
        "X-Filename": "notes.pdf",
      },
      body: pdfBytes,
    },
  );
  assert.equal(pdfUp.status, 201);
  assert.equal(pdfUp.data.attachment.kind, "file");
  assert.equal(pdfUp.data.attachment.name, "notes.pdf");

  const pdfDown = await fetch(`${env.url}${pdfUp.data.url}`);
  assert.equal(pdfDown.status, 200);
  assert.deepEqual(Buffer.from(await pdfDown.arrayBuffer()), pdfBytes);

  // Early 413 check via Content-Length
  const tooBig = Buffer.alloc(maxBytes + 256, 0x61);
  const earlyReject = await fetch(
    `${env.url}/api/targets/t-big/uploads?filename=huge.bin`,
    {
      method: "POST",
      headers: { "Content-Type": "application/octet-stream" },
      body: tooBig,
    },
  );
  assert.equal(earlyReject.status, 413);

  // Streaming 413 check (chunked transfer without Content-Length) + verify partial file cleanup
  const streamStatus = await new Promise<number>((resolve, reject) => {
    const req = http.request(
      `${env.url}/api/targets/t-stream-cap/uploads?filename=overflow.bin`,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/octet-stream",
          "Transfer-Encoding": "chunked",
        },
      },
      (res) => {
        res.resume();
        res.on("end", () => resolve(res.statusCode ?? 0));
      },
    );
    req.on("error", reject);
    req.write(Buffer.alloc(600, 0x42));
    req.write(Buffer.alloc(700, 0x43));
    req.end();
  });
  assert.equal(streamStatus, 413);

  const streamUploadDir = path.join(env.stateDir, "uploads", "t-stream-cap");
  const leftovers = existsSync(streamUploadDir)
    ? readdirSync(streamUploadDir)
    : [];
  assert.deepEqual(leftovers, []);

  // Multipart/form-data upload extracts real file bytes, name, and MIME type (not envelope bytes)
  const form = new FormData();
  form.append(
    "file",
    new File([pngBytes], "capture.png", { type: "image/png" }),
  );
  const multipartUp = await fetchJson(
    `${env.url}/api/targets/t-multipart/uploads`,
    uploadSchema,
    {
      method: "POST",
      body: form,
    },
  );
  assert.equal(multipartUp.status, 201);
  assert.equal(multipartUp.data.attachment.name, "capture.png");
  assert.equal(multipartUp.data.attachment.mimeType, "image/png");
  assert.equal(multipartUp.data.attachment.kind, "image");
  assert.equal(multipartUp.data.attachment.bytes, pngBytes.length);

  const multipartDown = await fetch(`${env.url}${multipartUp.data.url}`);
  assert.equal(multipartDown.status, 200);
  assert.equal(multipartDown.headers.get("content-type"), "image/png");
  assert.deepEqual(Buffer.from(await multipartDown.arrayBuffer()), pngBytes);

  // Oversized multipart upload is rejected with 413
  const bigForm = new FormData();
  bigForm.append(
    "file",
    new File([Buffer.alloc(maxBytes + 128, 0x7a)], "too-big.bin", {
      type: "application/octet-stream",
    }),
  );
  const bigMultipartRes = await fetch(
    `${env.url}/api/targets/t-multipart-big/uploads`,
    {
      method: "POST",
      body: bigForm,
    },
  );
  assert.equal(bigMultipartRes.status, 413);
});

void test("notifications, Here vs Elsewhere grouping, mark-read, and plugin NotificationProvider + SearchAdapter + routes", async (t) => {
  const providerMarked: string[] = [];
  const env = await startTestServer(t, {
    plugins: [
      {
        id: "demo-plugin",
        register(ctx) {
          ctx.registerNotificationProvider({
            id: "demo-notifs",
            listNotifications() {
              return [
                {
                  id: "plug-n-1",
                  providerId: "demo-plugin",
                  namespace: "demo-ns",
                  targetId: "t-elsewhere",
                  title: "Plugin Update",
                  summary: "Background build finished",
                  category: "status",
                  href: "/p/demo#done",
                  fallbackHref: "/p/demo",
                  unread: !providerMarked.includes("plug-n-1"),
                  createdAt: "2026-12-09T12:00:00.000Z",
                },
              ];
            },
            markRead(id) {
              providerMarked.push(id);
            },
          });
          ctx.registerSearchAdapter({
            id: "demo-search",
            listDocuments() {
              return [
                {
                  id: "demo:doc-1",
                  providerId: "demo-plugin",
                  namespace: "demo-ns",
                  targetId: "t-elsewhere",
                  title: "Plugin Guide",
                  body: "Helios plugin search document",
                  href: "/p/demo",
                  tier: "live",
                  tags: ["plugin"],
                  updatedAt: "2026-12-09T12:00:00.000Z",
                },
              ];
            },
          });
        },
      },
    ],
  });

  env.server.plugins.registerRoute({
    method: "GET",
    prefix: "/p/demo",
    handle(ctx) {
      const body = JSON.stringify({ plugin: "ok" });
      ctx.res.writeHead(200, { "Content-Type": "application/json" });
      ctx.res.end(body);
      return true;
    },
  });

  const healthWithPlugins = await fetchJson(
    `${env.url}/health`,
    z.object({ ok: z.literal(true), plugins: z.array(z.string()) }),
  );
  assert.deepEqual(healthWithPlugins.data.plugins, ["demo-plugin"]);

  const pluginRouteRes = await fetch(`${env.url}/p/demo`);
  assert.equal(pluginRouteRes.status, 200);
  assert.deepEqual(await pluginRouteRes.json(), { plugin: "ok" });

  // Create a thread on target t-here which emits a notification with origin-relative href
  const threadSchema = z.object({ thread: ThreadSchema });
  const threadRes = await fetchJson(
    `${env.url}/api/targets/t-here/threads`,
    threadSchema,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        revision: 1,
        anchor: { type: "page" },
        author: "reviewer",
        text: "Please check this section",
      }),
    },
  );
  assert.equal(threadRes.status, 201);
  assert.equal(threadRes.data.thread.state, "waiting");

  // Agent ack -> waiting (quiet receipt), then reply -> unread, then agree -> resolved
  const ackRes = await fetchJson(
    `${env.url}/api/targets/t-here/threads/${threadRes.data.thread.id}/messages`,
    threadSchema,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ author: "agent", ack: true }),
    },
  );
  assert.equal(ackRes.data.thread.state, "waiting");

  const replyRes = await fetchJson(
    `${env.url}/api/targets/t-here/threads/${threadRes.data.thread.id}/messages`,
    threadSchema,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ author: "agent", text: "Fixed it!" }),
    },
  );
  assert.equal(replyRes.data.thread.state, "unread");

  const agreeRes = await fetchJson(
    `${env.url}/api/targets/t-here/threads/${threadRes.data.thread.id}/agree`,
    threadSchema,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({}),
    },
  );
  assert.equal(agreeRes.data.thread.state, "resolved");
  assert.equal(agreeRes.data.thread.messages.length, 3);
  assert.equal(
    agreeRes.data.thread.messages.some((m) => m.agreed === true),
    true,
  );

  const notifListSchema = z.object({
    items: z.array(NotificationItemSchema),
    here: z.array(NotificationItemSchema),
    elsewhere: z.array(NotificationItemSchema),
    unreadCount: z.number(),
  });
  const notifs = await fetchJson(
    `${env.url}/api/notifications?targetId=t-here`,
    notifListSchema,
  );
  assert.equal(notifs.status, 200);
  assert.ok(notifs.data.here.length >= 1);
  assert.equal(
    notifs.data.elsewhere.some((n) => n.id === "plug-n-1"),
    true,
  );

  // Mark plugin notification read
  const markRes = await fetch(`${env.url}/api/notifications/plug-n-1/read`, {
    method: "POST",
  });
  assert.equal(markRes.status, 200);
  assert.deepEqual(providerMarked, ["plug-n-1"]);

  const afterRead = await fetchJson(
    `${env.url}/api/notifications?targetId=t-here`,
    notifListSchema,
  );
  const plugItem = afterRead.data.items.find((n) => n.id === "plug-n-1");
  assert.equal(plugItem?.unread, false);

  // Search finds plugin SearchAdapter document
  const searchSchema = z.object({
    hits: z.array(
      z.object({
        document: SearchDocumentSchema,
        snippet: z.string(),
        score: z.number(),
      }),
    ),
  });
  const plugSearch = await fetchJson(
    `${env.url}/api/search?q=Helios&namespace=demo-ns`,
    searchSchema,
  );
  assert.equal(plugSearch.data.hits.length, 1);
  assert.equal(plugSearch.data.hits[0]?.document.id, "demo:doc-1");
});

void test("config: GET/OPTIONS/PATCH /api/config returns live CSS, enforces CORS, and persists theme + wake.provider", async (t) => {
  const env = await startTestServer(t);
  const cfgUrl = `${env.url}/api/config`;
  const origin = { Origin: env.url };
  const cfgSchema = z.object({
    config: z.object({
      theme: z.object({ preset: z.string(), mode: z.string() }),
    }),
    palettes: z.object({ preset: z.string(), mode: z.string() }),
    themeCss: z.string(),
    overlayThemeCss: z.string(),
  });

  const getRes = await fetch(cfgUrl, { headers: origin });
  assert.equal(getRes.status, 200);
  assert.equal(getRes.headers.get("access-control-allow-origin"), env.url);
  const initial = cfgSchema.parse(await getRes.json());
  assert.equal(initial.config.theme.preset, "catppuccin");
  assert.match(initial.themeCss, /--page:/);
  assert.match(initial.overlayThemeCss, /\.ov-root\[data-theme="light"\]/);

  const okOpt = await fetch(cfgUrl, { method: "OPTIONS", headers: origin });
  assert.equal(okOpt.status, 204);
  assert.equal(okOpt.headers.get("access-control-allow-origin"), env.url);
  assert.match(
    okOpt.headers.get("access-control-allow-methods") ?? "",
    /PATCH/,
  );
  const badOpt = await fetch(cfgUrl, {
    method: "OPTIONS",
    headers: { Origin: "https://evil.example" },
  });
  assert.equal(badOpt.status, 403);

  const wakeProvider = ["/usr/local/bin/my-wake-provider", "--json"];
  const patchCfg = (body: unknown): Promise<Response> =>
    jsonReq(cfgUrl, body, { method: "PATCH", headers: origin });
  assert.equal(
    (await patchCfg({ wake: { provider: wakeProvider } })).status,
    200,
  );
  assert.deepEqual(loadConfig(env.configDir).wake?.provider, wakeProvider);

  const patchRes = await patchCfg({
    theme: { preset: "tokyo-night", mode: "dark" },
  });
  assert.equal(patchRes.status, 200);
  assert.equal(patchRes.headers.get("access-control-allow-origin"), env.url);
  const updated = cfgSchema.parse(await patchRes.json());
  assert.deepEqual(updated.config.theme, {
    preset: "tokyo-night",
    mode: "dark",
  });
  assert.match(updated.themeCss, /--accent: #7aa2f7;/);
  assert.match(
    updated.overlayThemeCss,
    /\.ov-root\[data-theme="dark"\][\s\S]*--accent: #7aa2f7;/,
  );
  assert.deepEqual(loadConfig(env.configDir).wake?.provider, wakeProvider);
  assert.match(
    readFileSync(path.join(env.configDir, "config.json"), "utf8"),
    /"tokyo-night"[\s\S]*"dark"/,
  );
  assert.equal((await patchCfg({ wake: { provider: [] } })).status, 400);

  const indexHtml = await (await fetch(`${env.url}/`)).text();
  assert.match(indexHtml, /data-theme-preset="tokyo-night"/);
  assert.match(indexHtml, /data-theme="dark"/);
  assert.match(indexHtml, /--accent: #7aa2f7;/);
});

void test("liveness and attach_url reverse proxy: lease expiry, HTML overlay injection, non-HTML passthrough, and upstream offline", async (t) => {
  const env = await startTestServer(t, { upstreamTimeoutMs: 500 });
  const upstream = await startUpstreamHttpServer(t);

  const futureExpiry = new Date(Date.now() + 60_000).toISOString();
  await fetch(`${env.url}/api/artifacts`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      id: "dev-app",
      title: "Local Dev App",
      kind: "url",
      upstreamUrl: upstream.url,
      lease: {
        holderId: "agent-dev",
        cli: "codex",
        startedAt: new Date().toISOString(),
        expiresAt: futureExpiry,
      },
    }),
  });

  const artifactDetailSchema = z.object({
    artifact: ArtifactSchema,
    liveness: z.enum(["live", "offline", "archived"]),
  });
  const liveDetail = await fetchJson(
    `${env.url}/api/artifacts/dev-app`,
    artifactDetailSchema,
  );
  assert.equal(liveDetail.data.liveness, "live");

  // Proxied HTML injects overlay config + module script right before </body>
  const proxiedHtml = await (await fetch(`${env.url}/a/dev-app`)).text();
  assert.match(proxiedHtml, /<h1>Upstream App<\/h1>/);
  assert.match(proxiedHtml, /id="__pair_config__"/);
  assert.match(proxiedHtml, /window\.__PAIR_OVERLAY_CONFIG__/);
  assert.match(
    proxiedHtml,
    /<script type="module" src="\/__pair\/overlay\/overlay\.js" data-pair-overlay="1" data-pair-target-id="dev-app" data-pair-revision="1"><\/script>\n<\/body>/,
  );

  // Non-HTML asset is NOT mutated even if it contains </body>
  const assetRes = await fetch(`${env.url}/a/dev-app/asset.json`);
  assert.equal(assetRes.status, 200);
  assert.deepEqual(await assetRes.json(), { unchanged: true, tag: "</body>" });

  // POST forwarding works
  const echoRes = await fetch(`${env.url}/a/dev-app/echo`, {
    method: "POST",
    headers: { "Content-Type": "text/plain" },
    body: "hello-upstream",
  });
  assert.equal(echoRes.status, 200);
  assert.deepEqual(await echoRes.json(), { echoed: "hello-upstream" });

  // Expired lease transitions liveness to offline
  const pastExpiry = new Date(Date.now() - 5000).toISOString();
  const leaseRes = await fetch(`${env.url}/api/targets/dev-app/lease`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      holderId: "agent-dev",
      cli: "codex",
      expiresAt: pastExpiry,
    }),
  });
  assert.equal(leaseRes.status, 200);
  const expiredDetail = await fetchJson(
    `${env.url}/api/artifacts/dev-app`,
    artifactDetailSchema,
  );
  assert.equal(expiredDetail.data.liveness, "offline");

  // Restore active lease, then shut down upstream -> liveness offline + 502 on proxy
  await fetch(`${env.url}/api/targets/dev-app/lease`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      holderId: "agent-dev",
      cli: "codex",
      ttlMs: 60_000,
    }),
  });
  await upstream.close();

  const downDetail = await fetchJson(
    `${env.url}/api/artifacts/dev-app`,
    artifactDetailSchema,
  );
  assert.equal(downDetail.data.liveness, "offline");

  const badGateway = await fetch(`${env.url}/a/dev-app`);
  assert.equal(badGateway.status, 502);
});

void test("feedback batches and strict CSRF Origin rejection on cross-origin mutating requests", async (t) => {
  const env = await startTestServer(t, { publicHost: "pair.tailnet.ts.net" });

  // Cross-origin, wrong localhost port, and cross-site rejected with 403
  const deniedHeaders: Record<string, string>[] = [
    { Origin: "https://evil.example" },
    { Origin: "http://127.0.0.1:1" },
    { "Sec-Fetch-Site": "cross-site" },
  ];
  for (const headers of deniedHeaders) {
    const res = await jsonReq(
      `${env.url}/api/config`,
      { theme: { preset: "warm" } },
      { method: "PATCH", headers },
    );
    assert.equal(res.status, 403);
  }

  // Same-origin localhost and configured PAIR_HOST allowed
  for (const [origin, preset] of [
    [env.url, "warm"],
    ["https://pair.tailnet.ts.net", "rose-pine"],
  ] as const) {
    const res = await jsonReq(
      `${env.url}/api/config`,
      { theme: { preset } },
      { method: "PATCH", headers: { Origin: origin } },
    );
    assert.equal(res.status, 200);
  }

  // Feedback batch creation keeps intent optional & generic + reply outcome
  const fbSchema = z.object({ feedback: FeedbackBatchSchema });
  const withoutIntent = await fetchJson(
    `${env.url}/api/targets/fb-target/feedback`,
    fbSchema,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        revision: 1,
        summary: "Quick check without intent",
        items: [],
      }),
    },
  );
  assert.equal(withoutIntent.status, 201);
  assert.equal(withoutIntent.data.feedback.intent, undefined);

  const createdFb = await fetchJson(
    `${env.url}/api/targets/fb-target/feedback`,
    fbSchema,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        revision: 1,
        intent: "custom-approve",
        summary: "Adjust milestone 2",
        items: [{ id: "i-1", kind: "note", text: "Split phase 2" }],
      }),
    },
  );
  assert.equal(createdFb.status, 201);
  assert.equal(createdFb.data.feedback.intent, "custom-approve");

  const repliedFb = await fetchJson(
    `${env.url}/api/targets/fb-target/feedback/${createdFb.data.feedback.id}/reply`,
    fbSchema,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ outcome: "updated" }),
    },
  );
  assert.equal(repliedFb.status, 200);
  assert.equal(repliedFb.data.feedback.outcome, "updated");
  assert.ok(repliedFb.data.feedback.repliedAt);
});

void test("SSE: GET /api/events streams typed broadcasts in real time", async (t) => {
  const env = await startTestServer(t);

  const eventPromise = new Promise<string>((resolve, reject) => {
    const req = http.get(`${env.url}/api/events`, (res) => {
      let buffer = "";
      res.setEncoding("utf8");
      res.on("data", (chunk: string) => {
        buffer += chunk;
        if (buffer.includes("event: config:updated")) {
          req.destroy();
          resolve(buffer);
        }
      });
    });
    req.on("error", (err) => {
      if (!err.message.includes("socket hang up")) {
        reject(err);
      }
    });
  });

  await new Promise((resolve) => setTimeout(resolve, 40));
  const patchRes = await fetch(`${env.url}/api/config`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ theme: { preset: "neutral" } }),
  });
  assert.equal(patchRes.status, 200);

  const streamText = await eventPromise;
  assert.match(streamText, /: connected/);
  assert.match(streamText, /event: config:updated/);
  assert.match(streamText, /"preset":"neutral"/);
});

void test("GET /api/artifacts/:id/export returns clean self-contained downloadable HTML without overlay script", async (t) => {
  const env = await startTestServer(t);

  const createRes = await fetch(`${env.url}/api/artifacts`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      id: "export-doc",
      title: "Exportable Spec",
      kind: "html",
      content: "<main><h1>Spec v1</h1><p>Initial draft.</p></main>",
    }),
  });
  assert.equal(createRes.status, 201);

  const rev2Res = await fetch(`${env.url}/api/artifacts/export-doc/revisions`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      title: "Exportable Spec v2",
      content: "<main><h1>Spec v2</h1><p>Final release.</p></main>",
    }),
  });
  assert.equal(rev2Res.status, 201);

  const latestRes = await fetch(`${env.url}/api/artifacts/export-doc/export`);
  assert.equal(latestRes.status, 200);
  assert.equal(latestRes.headers.get("cache-control"), "no-store");
  assert.equal(
    latestRes.headers.get("content-disposition"),
    'attachment; filename="export-doc-rev-2.html"',
  );
  const latestHtml = await latestRes.text();
  assert.match(latestHtml, /Spec v2/);
  assert.match(latestHtml, /Final release\./);
  assert.equal(latestHtml.includes("__PAIR_OVERLAY_CONFIG__"), false);
  assert.equal(latestHtml.includes("overlay.js"), false);

  const rev1Res = await fetch(
    `${env.url}/api/artifacts/export-doc/export?rev=1`,
  );
  assert.equal(rev1Res.status, 200);
  assert.equal(
    rev1Res.headers.get("content-disposition"),
    'attachment; filename="export-doc-rev-1.html"',
  );
  const rev1Html = await rev1Res.text();
  assert.match(rev1Html, /Spec v1/);
  assert.equal(rev1Html.includes("Spec v2"), false);

  const badRevRes = await fetch(
    `${env.url}/api/artifacts/export-doc/export?rev=0`,
  );
  assert.equal(badRevRes.status, 400);

  const missingRes = await fetch(
    `${env.url}/api/artifacts/does-not-exist/export`,
  );
  assert.equal(missingRes.status, 404);
});
