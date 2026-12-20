import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { NotificationItemSchema } from "@ryansaxe/pair-protocol";
import { createPairServer } from "../src/index.ts";

void test("GET / empty state and 302 redirect priority (unread live > pair-last live > newest live > pair-last offline > newest offline)", async (t) => {
  const rootDir = mkdtempSync(path.join(os.tmpdir(), "pair-root-redir-test-"));
  const stateDir = path.join(rootDir, "state");
  const configDir = path.join(rootDir, "config");
  const server = createPairServer({
    port: 0,
    host: "127.0.0.1",
    stateDir,
    configDir,
    heartbeatMs: 0,
    overlayBundle: "window.__pairOverlayLoaded = true;",
  });
  const bound = await server.listen();
  t.after(async () => {
    await server.close();
    rmSync(rootDir, { recursive: true, force: true });
  });

  const emptyRes = await fetch(`${bound.url}/`, { redirect: "manual" });
  assert.equal(emptyRes.status, 200);
  assert.equal(emptyRes.headers.get("cache-control"), "no-store");
  const emptyHtml = await emptyRes.text();
  assert.match(emptyHtml, /No live sessions or artifacts yet\./);

  server.store.createArtifact({
    id: "arch-only",
    title: "Archived",
    kind: "html",
    archived: true,
    content: "<p>archived</p>",
  });
  const archOnlyRes = await fetch(`${bound.url}/`, { redirect: "manual" });
  assert.equal(archOnlyRes.status, 200);

  server.store.createArtifact({
    id: "off-old",
    title: "Offline Old",
    kind: "html",
    content: "<p>old</p>",
  });
  await new Promise((r) => setTimeout(r, 15));
  server.store.createArtifact({
    id: "off-new",
    title: "Offline New",
    kind: "html",
    content: "<p>new</p>",
  });

  const newestOffline = await fetch(`${bound.url}/`, { redirect: "manual" });
  assert.equal(newestOffline.status, 302);
  assert.equal(newestOffline.headers.get("location"), "/a/off-new");

  const cookieOffline = await fetch(`${bound.url}/`, {
    redirect: "manual",
    headers: { Cookie: "pair-last=off-old" },
  });
  assert.equal(cookieOffline.status, 302);
  assert.equal(cookieOffline.headers.get("location"), "/a/off-old");

  const activeLease = {
    holderId: "agent-1",
    cli: "claude-code",
    startedAt: new Date().toISOString(),
    expiresAt: new Date(Date.now() + 120_000).toISOString(),
  };
  server.store.createArtifact({
    id: "live-art",
    title: "Live Artifact",
    kind: "html",
    lease: activeLease,
    content: "<p>live</p>",
  });
  await new Promise((r) => setTimeout(r, 15));
  server.store.createCollection({
    id: "live-sess",
    title: "Live Session",
    round: 1,
    lease: activeLease,
    pages: [],
  });

  const newestLive = await fetch(`${bound.url}/`, {
    redirect: "manual",
    headers: { Cookie: "pair-last=off-old" },
  });
  assert.equal(newestLive.status, 302);
  assert.equal(newestLive.headers.get("location"), "/s/live-sess");

  const cookieLive = await fetch(`${bound.url}/`, {
    redirect: "manual",
    headers: { Cookie: "pair-last=live-art" },
  });
  assert.equal(cookieLive.status, 302);
  assert.equal(cookieLive.headers.get("location"), "/a/live-art");

  const notif = NotificationItemSchema.parse({
    id: "notif-live-sess",
    providerId: "pair",
    namespace: "pair",
    targetId: "live-sess",
    title: "Agent replied",
    summary: "Round 2 ready",
    category: "reply",
    href: "/s/live-sess",
    fallbackHref: "/s/live-sess",
    unread: true,
    createdAt: new Date().toISOString(),
  });
  server.store.saveNotification(notif);
  server.indexDb.upsertNotification(notif);

  const unreadLive = await fetch(`${bound.url}/`, {
    redirect: "manual",
    headers: { Cookie: "pair-last=live-art" },
  });
  assert.equal(unreadLive.status, 302);
  assert.equal(unreadLive.headers.get("location"), "/s/live-sess");
});

void test("attach_url reverse proxy rewrites 3xx Location redirects, root-relative HTML/CSS URLs, and injects proxy shim", async (t) => {
  let upstreamHeadProbes = 0;
  let sseUpstreamClosed = false;
  const upstream = http.createServer((req, res) => {
    const reqUrl = req.url ?? "/";
    if (req.method === "HEAD") {
      upstreamHeadProbes += 1;
      res.writeHead(200, { "X-Probe-Method": "HEAD" });
      res.end();
      return;
    }
    if (reqUrl === "/") {
      res.writeHead(302, { Location: "/overview" });
      res.end();
      return;
    }
    if (reqUrl === "/overview") {
      res.writeHead(200, {
        "Content-Type": "text/html; charset=utf-8",
        "Content-Security-Policy": "script-src 'self'",
        "Content-Security-Policy-Report-Only": "default-src 'none'",
      });
      res.end(
        '<!doctype html><html><head><link rel="stylesheet" href="/assets/app.css"></head><body><a href="/billing?plan=pro">Billing</a><img src="/assets/logo.svg"><form action="/submit"></form></body></html>',
      );
      return;
    }
    if (reqUrl === "/assets/app.css") {
      res.writeHead(200, { "Content-Type": "text/css; charset=utf-8" });
      res.end("body{background:url(/assets/bg.png)}");
      return;
    }
    if (reqUrl === "/api/method") {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ method: req.method }));
      return;
    }
    if (reqUrl === "/events") {
      res.writeHead(200, {
        "Content-Type": "text/event-stream",
        "Cache-Control": "no-cache",
      });
      res.write("data: first\n\n");
      const timer = setTimeout(() => {
        if (!res.writableEnded) {
          res.write("data: second\n\n");
        }
      }, 140);
      res.on("close", () => {
        clearTimeout(timer);
        sseUpstreamClosed = true;
      });
      return;
    }
    res.writeHead(404);
    res.end("not found");
  });
  await new Promise<void>((resolve) =>
    upstream.listen(0, "127.0.0.1", resolve),
  );
  t.after(
    () =>
      new Promise<void>((resolve) => {
        upstream.closeAllConnections();
        upstream.close(() => resolve());
      }),
  );
  const addr = upstream.address();
  assert.ok(addr && typeof addr === "object");

  const rootDir = mkdtempSync(path.join(os.tmpdir(), "pair-proxy-rw-test-"));
  const server = createPairServer({
    port: 0,
    host: "127.0.0.1",
    stateDir: path.join(rootDir, "state"),
    configDir: path.join(rootDir, "config"),
    heartbeatMs: 0,
    upstreamTimeoutMs: 80,
  });
  const bound = await server.listen();
  t.after(async () => {
    await server.close();
    rmSync(rootDir, { recursive: true, force: true });
  });

  server.store.createArtifact({
    id: "proxy-app",
    title: "Proxy App",
    kind: "url",
    upstreamUrl: `http://127.0.0.1:${addr.port}`,
    content: `http://127.0.0.1:${addr.port}`,
  });

  const redirRes = await fetch(`${bound.url}/a/proxy-app`, {
    redirect: "manual",
  });
  assert.equal(redirRes.status, 302);
  assert.equal(redirRes.headers.get("location"), "/a/proxy-app/overview");

  const htmlRes = await fetch(`${bound.url}/a/proxy-app/overview`);
  assert.equal(htmlRes.status, 200);
  assert.equal(htmlRes.headers.get("content-security-policy"), null);
  assert.equal(
    htmlRes.headers.get("content-security-policy-report-only"),
    null,
  );
  const html = await htmlRes.text();
  assert.match(html, /href="\/a\/proxy-app\/assets\/app\.css"/);
  assert.match(html, /href="\/a\/proxy-app\/billing\?plan=pro"/);
  assert.match(html, /src="\/a\/proxy-app\/assets\/logo\.svg"/);
  assert.match(html, /action="\/a\/proxy-app\/submit"/);
  assert.match(html, /data-pair-proxy-shim="1"/);
  assert.match(html, /instanceof Request/);

  const cssRes = await fetch(`${bound.url}/a/proxy-app/assets/app.css`);
  assert.equal(cssRes.status, 200);
  assert.match(await cssRes.text(), /url\(\/a\/proxy-app\/assets\/bg\.png\)/);

  // Proxied requests do not trigger extra HEAD liveness probes
  assert.equal(upstreamHeadProbes, 0);

  // Standard HTTP methods (PUT/PATCH/DELETE/OPTIONS/HEAD) proxy cleanly
  for (const method of ["PUT", "PATCH", "DELETE", "OPTIONS"] as const) {
    const methodRes = await fetch(`${bound.url}/a/proxy-app/api/method`, {
      method,
    });
    assert.equal(methodRes.status, 200);
    assert.deepEqual(await methodRes.json(), { method });
  }
  const headRes = await fetch(`${bound.url}/a/proxy-app/api/method`, {
    method: "HEAD",
  });
  assert.equal(headRes.status, 200);
  assert.equal(headRes.headers.get("x-probe-method"), "HEAD");
  assert.equal(upstreamHeadProbes, 1);

  // SSE streaming survives past upstreamTimeoutMs (80ms) and aborts upstream on client close
  const ac = new AbortController();
  const sseRes = await fetch(`${bound.url}/a/proxy-app/events`, {
    signal: ac.signal,
  });
  assert.equal(sseRes.status, 200);
  const reader = sseRes.body?.getReader();
  assert.ok(reader);
  const decoder = new TextDecoder();
  let received = "";
  while (!received.includes("data: second")) {
    const chunk = await reader.read();
    if (chunk.done) break;
    received += decoder.decode(chunk.value, { stream: true });
  }
  assert.match(received, /data: first/);
  assert.match(received, /data: second/);
  ac.abort();
  await reader.cancel().catch(() => undefined);
  await new Promise((r) => setTimeout(r, 40));
  assert.equal(sseUpstreamClosed, true);
});
