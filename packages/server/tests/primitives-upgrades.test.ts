import assert from "node:assert/strict";
import test from "node:test";
import type {
  PairPlugin,
  PluginThreadCreatedInput,
  PluginThreadRepliedInput,
  PluginThreadResolvedInput,
} from "@ryansaxe/pair-protocol";
import { z } from "zod";
import {
  extractOverlayConfig,
  makeLiveLease,
  openSseProbe,
  startHub,
  startUpstreamServer,
} from "../../../tests/helpers/hub.ts";

const OutlinePagesSchema = z.object({
  pages: z.array(z.object({ id: z.string() })),
});

function extractOutlinePageIds(cfg: Record<string, unknown>): string[] {
  return OutlinePagesSchema.parse(cfg.outline).pages.map((p) => p.id);
}

function sendJsonReq(
  url: string,
  method: "POST" | "PATCH",
  body: unknown,
): Promise<Response> {
  return fetch(url, {
    method,
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

function extractRevisionDataTag(html: string): {
  readonly dataUrl: string | undefined;
  readonly json: unknown;
} {
  const match =
    /<script\b([^>]*\bid="pair-revision-data"[^>]*)>([\s\S]*?)<\/script>/i.exec(
      html,
    );
  assert.ok(match?.[1] !== undefined && match[2] !== undefined);
  const urlMatch = /\bdata-url="([^"]+)"/i.exec(match[1]);
  return {
    dataUrl: urlMatch?.[1],
    json: JSON.parse(match[2]),
  };
}

void test("updateArtifactData updates data.json in place with no-store headers, emits data-url on HTML/TSX, and forwards artifact_data_updated SSE", async (t) => {
  const env = await startHub(t, {
    prefix: "pair-server-data-only-",
    overlayBundle: "window.__pairOverlayLoaded = true;",
  });

  // Missing artifact returns null.
  assert.equal(
    env.server.store.updateArtifactData("missing-art", { a: 1 }),
    null,
  );

  // URL proxy artifact rejects data updates.
  env.server.store.createArtifact({
    id: "proxy-art",
    title: "Live Proxy",
    kind: "url",
    content: "http://127.0.0.1:4100",
    upstreamUrl: "http://127.0.0.1:4100",
  });
  assert.throws(
    () => env.server.store.updateArtifactData("proxy-art", { a: 1 }),
    /URL proxy artifact/,
  );

  // HTML artifact created WITHOUT initial data still renders pair-revision-data with data-url and {}.
  const htmlArt = env.server.store.createArtifact({
    id: "dash-html",
    title: "HTML Dashboard",
    kind: "html",
    content: "<main><h1>Dashboard</h1></main>",
  });
  const initialHtmlRes = await fetch(`${env.url}/a/dash-html`);
  assert.equal(initialHtmlRes.status, 200);
  const initialHtmlTag = extractRevisionDataTag(await initialHtmlRes.text());
  assert.equal(initialHtmlTag.dataUrl, "/a/dash-html/data.json");
  assert.deepEqual(initialHtmlTag.json, {});

  // TSX artifact created WITHOUT initial data also renders pair-revision-data with data-url and {}.
  env.server.store.createArtifact({
    id: "dash-tsx",
    title: "TSX Dashboard",
    kind: "tsx",
    content:
      'import { Page } from "@/ui"; export default function Dash() { return <Page title="Dash"><p>Live</p></Page>; }',
  });
  const initialTsxRes = await fetch(`${env.url}/a/dash-tsx`);
  assert.equal(initialTsxRes.status, 200);
  const initialTsxTag = extractRevisionDataTag(await initialTsxRes.text());
  assert.equal(initialTsxTag.dataUrl, "/a/dash-tsx/data.json");
  assert.deepEqual(initialTsxTag.json, {});

  // In-place data update does not increment currentRevision and updates data.json with Cache-Control: no-store.
  const updated1 = env.server.store.updateArtifactData("dash-html", {
    cpu: 42,
    status: "ok",
  });
  assert.ok(updated1);
  assert.equal(updated1.currentRevision, htmlArt.currentRevision);
  assert.equal(updated1.revisions.length, 1);

  const dataRes1 = await fetch(`${env.url}/a/dash-html/data.json`);
  assert.equal(dataRes1.status, 200);
  assert.equal(dataRes1.headers.get("cache-control"), "no-store");
  assert.deepEqual(await dataRes1.json(), { cpu: 42, status: "ok" });

  // Second in-place update overwrites existing data.json cleanly.
  const updated2 = env.server.store.updateArtifactData("dash-html", {
    cpu: 88,
    status: "warm",
  });
  assert.ok(updated2);
  assert.equal(updated2.currentRevision, 1);
  const dataRes2 = await fetch(`${env.url}/a/dash-html/data.json`);
  assert.equal(dataRes2.headers.get("cache-control"), "no-store");
  assert.deepEqual(await dataRes2.json(), { cpu: 88, status: "warm" });

  // Overlay SSE forwarding: matching subscriber receives artifact_data_updated; unrelated subscriber does not.
  const matchingProbe = await openSseProbe(
    `${env.url}/__pair/api/artifacts/dash-html/events`,
    t,
  );
  const otherProbe = await openSseProbe(
    `${env.url}/__pair/api/artifacts/dash-tsx/events`,
    t,
  );
  await matchingProbe.waitForEvent("snapshot");
  await otherProbe.waitForEvent("snapshot");

  env.server.sse.broadcast("artifact:data-updated", {
    targetId: "dash-html",
    artifactId: "dash-html",
    revision: 1,
    updatedAt: updated2.updatedAt,
  });

  const sseFrame = await matchingProbe.waitForEvent("artifact_data_updated");
  assert.deepEqual(sseFrame.json, {
    type: "artifact_data_updated",
    targetId: "dash-html",
    artifactId: "dash-html",
    revision: 1,
    updatedAt: updated2.updatedAt,
  });

  // Trigger a harmless event on otherProbe to flush socket, then verify no artifact_data_updated leaked.
  env.server.sse.broadcast("liveness:updated", {
    targetId: "dash-tsx",
    liveness: "live",
  });
  await otherProbe.waitForEvent("liveness");
  assert.equal(
    otherProbe.events.some(
      (ev) =>
        typeof ev.json === "object" &&
        ev.json !== null &&
        Reflect.get(ev.json, "type") === "artifact_data_updated",
    ),
    false,
  );
});

void test("collection page kind: url proxies GET/POST/CSS/redirects under /s/:id/p/:pageId and injects collection Outline", async (t) => {
  const upstream = await startUpstreamServer(t, (req, res) => {
    const reqUrl = req.url ?? "/";
    if (req.method === "POST" && reqUrl === "/api/echo") {
      const chunks: Buffer[] = [];
      req.on("data", (chunk: Buffer) => chunks.push(chunk));
      req.on("end", () => {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(
          JSON.stringify({
            method: req.method,
            path: reqUrl,
            body: Buffer.concat(chunks).toString("utf8"),
          }),
        );
      });
      return;
    }
    if (reqUrl === "/styles.css") {
      res.writeHead(200, { "Content-Type": "text/css; charset=utf-8" });
      res.end("body { background: url(/assets/bg.png); }");
      return;
    }
    if (reqUrl === "/go") {
      res.writeHead(302, { Location: "/target?from=1" });
      res.end();
      return;
    }
    res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
    res.end(
      '<!doctype html><html><head><link rel="stylesheet" href="/styles.css" /></head><body><h1>Upstream App</h1><a href="/go">Go</a><script src="/app.js"></script></body></html>',
    );
  });

  const env = await startHub(t, {
    prefix: "pair-server-url-col-",
    overlayBundle: "window.__pairOverlayLoaded = true;",
  });

  const lease = makeLiveLease();
  const tsxArt = env.server.store.createArtifact({
    id: "mix-col--notes",
    title: "Design Notes",
    kind: "tsx",
    content:
      'import { Page } from "@/ui"; export default function Notes() { return <Page title="Notes"><p>Architecture</p></Page>; }',
    data: { rev: 1 },
    lease,
  });
  const urlArt = env.server.store.createArtifact({
    id: "mix-col--app",
    title: "Live App",
    kind: "url",
    content: upstream.url,
    upstreamUrl: upstream.url,
    lease,
  });
  env.server.store.createCollection({
    id: "mix-col",
    title: "Mixed Workspace",
    lease,
    pages: [
      {
        id: "notes",
        title: "Design Notes",
        artifactId: tsxArt.id,
        href: "/s/mix-col/p/notes",
        status: "published",
      },
      {
        id: "app",
        title: "Live App",
        artifactId: urlArt.id,
        href: "/s/mix-col/p/app",
        status: "published",
      },
    ],
  });

  // Proxied HTML page rewrites root-relative URLs and injects proxy shim + collection overlay Outline.
  const pageRes = await fetch(`${env.url}/s/mix-col/p/app`);
  assert.equal(pageRes.status, 200);
  const pageHtml = await pageRes.text();
  assert.match(pageHtml, /<h1>Upstream App<\/h1>/);
  assert.match(pageHtml, /href="\/s\/mix-col\/p\/app\/styles\.css"/);
  assert.match(pageHtml, /href="\/s\/mix-col\/p\/app\/go"/);
  assert.match(pageHtml, /src="\/s\/mix-col\/p\/app\/app\.js"/);
  assert.match(pageHtml, /data-pair-proxy-shim="1"/);
  assert.match(pageHtml, /"\/s\/mix-col\/p\/app"/);

  const cfg = extractOverlayConfig(pageHtml);
  assert.equal(cfg.artifactId, "mix-col");
  assert.equal(cfg.proxyOrigin, upstream.url);
  assert.deepEqual(extractOutlinePageIds(cfg), ["notes", "app"]);

  // CSS rewrite under /s/:id/p/:pageId/styles.css.
  const cssRes = await fetch(`${env.url}/s/mix-col/p/app/styles.css`);
  assert.equal(cssRes.status, 200);
  assert.match(
    await cssRes.text(),
    /url\(\/s\/mix-col\/p\/app\/assets\/bg\.png\)/,
  );

  // Redirect Location rewrite under /s/:id/p/:pageId/go.
  const redirRes = await fetch(`${env.url}/s/mix-col/p/app/go`, {
    redirect: "manual",
  });
  assert.equal(redirRes.status, 302);
  assert.equal(
    redirRes.headers.get("location"),
    "/s/mix-col/p/app/target?from=1",
  );

  // POST forwarding under /s/:id/p/:pageId/api/echo.
  const postRes = await fetch(`${env.url}/s/mix-col/p/app/api/echo`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ hello: "world" }),
  });
  assert.equal(postRes.status, 200);
  assert.deepEqual(await postRes.json(), {
    method: "POST",
    path: "/api/echo",
    body: '{"hello":"world"}',
  });

  // Sibling TSX page continues to serve page HTML with collection data-url and no-store data.json.
  const tsxRes = await fetch(`${env.url}/s/mix-col/p/notes`);
  assert.equal(tsxRes.status, 200);
  const tsxTag = extractRevisionDataTag(await tsxRes.text());
  assert.equal(tsxTag.dataUrl, "/s/mix-col/p/notes/data.json");
  assert.deepEqual(tsxTag.json, { rev: 1 });

  const tsxDataRes = await fetch(`${env.url}/s/mix-col/p/notes/data.json`);
  assert.equal(tsxDataRes.status, 200);
  assert.equal(tsxDataRes.headers.get("cache-control"), "no-store");
  assert.deepEqual(await tsxDataRes.json(), { rev: 1 });
});

void test("PairPlugin thread lifecycle hooks fire on HTTP create/reply/resolve transitions and tolerate hook errors", async (t) => {
  const createdEvents: PluginThreadCreatedInput[] = [];
  const repliedEvents: PluginThreadRepliedInput[] = [];
  const resolvedEvents: PluginThreadResolvedInput[] = [];
  let shouldThrow = false;

  const hookPlugin: PairPlugin = {
    id: "thread-hook-plugin",
    register() {},
    onThreadCreated(input) {
      createdEvents.push(input);
      if (shouldThrow) throw new Error("boom on create");
    },
    onThreadReplied(input) {
      repliedEvents.push(input);
      if (shouldThrow) throw new Error("boom on reply");
    },
    onThreadResolved(input) {
      resolvedEvents.push(input);
      if (shouldThrow) throw new Error("boom on resolve");
    },
  };

  const env = await startHub(t, {
    prefix: "pair-server-thread-hooks-",
    env: { PAIR_WAKE: "off" },
    plugins: [hookPlugin],
  });

  env.server.store.createCollection({
    id: "hook-col",
    title: "Hooked Collection",
    providerId: "thread-hook-plugin",
    pages: [],
  });

  // Create thread via HTTP -> fires onThreadCreated.
  const baseApi = `${env.url}/__pair/api/artifacts/hook-col/threads`;
  const createRes = await sendJsonReq(baseApi, "POST", {
    anchor: { kind: "page" },
    markdown: "First reviewer comment",
  });
  assert.equal(createRes.status, 201);
  assert.equal(createdEvents.length, 1);
  const firstCreated = createdEvents[0];
  assert.ok(firstCreated);
  const threadId = firstCreated.thread.id;
  assert.equal(firstCreated.targetId, "hook-col");
  assert.equal(firstCreated.collection?.id, "hook-col");
  assert.equal(firstCreated.message.text, "First reviewer comment");

  // Reply to thread via HTTP -> fires onThreadReplied.
  const threadUrl = `${baseApi}/${encodeURIComponent(threadId)}`;
  const replyRes = await sendJsonReq(`${threadUrl}/messages`, "POST", {
    markdown: "Follow-up note",
  });
  assert.equal(replyRes.status, 200);
  assert.equal(repliedEvents.length, 1);
  assert.equal(repliedEvents[0]?.message.text, "Follow-up note");

  // Patch unread only -> does NOT fire onThreadResolved.
  assert.equal(
    (await sendJsonReq(threadUrl, "PATCH", { unread: false })).status,
    200,
  );
  assert.equal(resolvedEvents.length, 0);

  // Resolve thread -> fires onThreadResolved({ resolved: true }).
  assert.equal(
    (await sendJsonReq(threadUrl, "PATCH", { resolved: true })).status,
    200,
  );
  assert.equal(resolvedEvents.length, 1);
  assert.equal(resolvedEvents[0]?.resolved, true);

  // Redundant resolve (no transition) -> does NOT fire again.
  assert.equal(
    (await sendJsonReq(threadUrl, "PATCH", { resolved: true })).status,
    200,
  );
  assert.equal(resolvedEvents.length, 1);

  // Reopen thread -> fires onThreadResolved({ resolved: false }).
  assert.equal(
    (await sendJsonReq(threadUrl, "PATCH", { resolved: false })).status,
    200,
  );
  assert.equal(resolvedEvents.length, 2);
  assert.equal(resolvedEvents[1]?.resolved, false);

  // Throwing hooks never break thread persistence on create/reply/resolve.
  shouldThrow = true;
  assert.equal(
    (
      await sendJsonReq(baseApi, "POST", {
        anchor: { kind: "page" },
        markdown: "Survives throwing hook",
      })
    ).status,
    201,
  );
  const thread2Id = createdEvents[1]?.thread.id ?? "";
  assert.ok(thread2Id);
  assert.ok(env.server.store.getThread("hook-col", thread2Id));

  const thread2Url = `${baseApi}/${encodeURIComponent(thread2Id)}`;
  assert.equal(
    (
      await sendJsonReq(`${thread2Url}/messages`, "POST", {
        markdown: "Reply survives throw",
      })
    ).status,
    200,
  );
  assert.equal(
    env.server.store.getThread("hook-col", thread2Id)?.messages.length,
    2,
  );

  assert.equal(
    (await sendJsonReq(thread2Url, "PATCH", { resolved: true })).status,
    200,
  );
  assert.equal(
    env.server.store.getThread("hook-col", thread2Id)?.state,
    "resolved",
  );
});
