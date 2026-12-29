import assert from "node:assert/strict";
import test from "node:test";
import { NotificationItemSchema } from "@ryansaxe/pair-protocol";
import {
  makeLiveLease,
  startHub,
  startUpstreamServer,
} from "../../../tests/helpers/hub.ts";

void test("GET / empty state and 302 redirect priority (unread live > pair-last live > newest live > pair-last offline > newest offline)", async (t) => {
  const { server, url } = await startHub(t, {
    prefix: "pair-root-redir-test-",
    overlayBundle: "window.__pairOverlayLoaded = true;",
  });

  const emptyRes = await fetch(`${url}/`, { redirect: "manual" });
  assert.equal(emptyRes.status, 200);
  assert.equal(emptyRes.headers.get("cache-control"), "no-store");
  assert.match(await emptyRes.text(), /No live workspaces or artifacts yet\./);

  server.store.createArtifact({
    id: "arch-only",
    title: "Archived",
    kind: "html",
    archived: true,
    content: "<p>archived</p>",
  });
  const archOnlyRes = await fetch(`${url}/`, { redirect: "manual" });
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

  const newestOffline = await fetch(`${url}/`, { redirect: "manual" });
  assert.equal(newestOffline.status, 302);
  assert.equal(newestOffline.headers.get("location"), "/a/off-new");

  const cookieOffline = await fetch(`${url}/`, {
    redirect: "manual",
    headers: { Cookie: "pair-last=off-old" },
  });
  assert.equal(cookieOffline.status, 302);
  assert.equal(cookieOffline.headers.get("location"), "/a/off-old");

  const activeLease = makeLiveLease("claude-code", { holderId: "agent-1" });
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

  const newestLive = await fetch(`${url}/`, {
    redirect: "manual",
    headers: { Cookie: "pair-last=off-old" },
  });
  assert.equal(newestLive.status, 302);
  assert.equal(newestLive.headers.get("location"), "/s/live-sess");

  const cookieLive = await fetch(`${url}/`, {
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

  const unreadLive = await fetch(`${url}/`, {
    redirect: "manual",
    headers: { Cookie: "pair-last=live-art" },
  });
  assert.equal(unreadLive.status, 302);
  assert.equal(unreadLive.headers.get("location"), "/s/live-sess");
});

void test("attach_url reverse proxy rewrites 3xx Location redirects, root-relative HTML/CSS URLs, and injects proxy shim", async (t) => {
  let upstreamHeadProbes = 0;
  let sseUpstreamClosed = false;
  const upstream = await startUpstreamServer(t, (req, res) => {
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
      }, 450);
      res.on("close", () => {
        clearTimeout(timer);
        sseUpstreamClosed = true;
      });
      return;
    }
    res.writeHead(404);
    res.end("not found");
  });

  const { server, url } = await startHub(t, {
    prefix: "pair-proxy-rw-test-",
    upstreamTimeoutMs: 300,
  });

  server.store.createArtifact({
    id: "proxy-app",
    title: "Proxy App",
    kind: "url",
    upstreamUrl: upstream.url,
    content: upstream.url,
  });

  const slashRes = await fetch(`${url}/a/proxy-app`, {
    redirect: "manual",
  });
  assert.equal(slashRes.status, 307);
  assert.equal(slashRes.headers.get("location"), "/a/proxy-app/");

  const redirRes = await fetch(`${url}/a/proxy-app/`, {
    redirect: "manual",
  });
  assert.equal(redirRes.status, 302);
  assert.equal(redirRes.headers.get("location"), "/a/proxy-app/overview");

  const htmlRes = await fetch(`${url}/a/proxy-app/overview`);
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

  const cssRes = await fetch(`${url}/a/proxy-app/assets/app.css`);
  assert.equal(cssRes.status, 200);
  assert.match(await cssRes.text(), /url\(\/a\/proxy-app\/assets\/bg\.png\)/);

  assert.equal(upstreamHeadProbes, 0);

  for (const method of ["PUT", "PATCH", "DELETE", "OPTIONS"] as const) {
    const methodRes = await fetch(`${url}/a/proxy-app/api/method`, {
      method,
    });
    assert.equal(methodRes.status, 200);
    assert.deepEqual(await methodRes.json(), { method });
  }
  const headRes = await fetch(`${url}/a/proxy-app/api/method`, {
    method: "HEAD",
  });
  assert.equal(headRes.status, 200);
  assert.equal(headRes.headers.get("x-probe-method"), "HEAD");
  assert.equal(upstreamHeadProbes, 1);

  const ac = new AbortController();
  const sseRes = await fetch(`${url}/a/proxy-app/events`, {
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
