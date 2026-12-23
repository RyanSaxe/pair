import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import type { TestContext } from "node:test";
import { fileURLToPath } from "node:url";
import esbuild from "esbuild";
import { z } from "zod";
import {
  UI_VALUE_EXPORTS,
  compileTsxArtifact,
  createPairServer,
  extractIndexableText,
} from "../src/index.ts";
import type { PairServerHandle, PairServerOptions } from "../src/index.ts";

interface TestEnv {
  readonly rootDir: string;
  readonly server: PairServerHandle;
  readonly url: string;
}

async function startRealAssetServer(
  t: TestContext,
  extraOptions?: Partial<PairServerOptions>,
): Promise<TestEnv> {
  const rootDir = mkdtempSync(path.join(os.tmpdir(), "pair-srv-v1-"));
  const server = createPairServer({
    port: 0,
    host: "127.0.0.1",
    stateDir: path.join(rootDir, "state"),
    configDir: path.join(rootDir, "config"),
    heartbeatMs: 0,
    ...extraOptions,
  });
  const bound = await server.listen();
  t.after(async () => {
    await server.close();
    rmSync(rootDir, { recursive: true, force: true });
  });
  return { rootDir, server, url: bound.url };
}

void test("auto-serves /__pair/overlay/*, /assets/overlay.js, and /__pair/vendor/* with CORS out of the box", async (t) => {
  const env = await startRealAssetServer(t);

  const overlayRes = await fetch(`${env.url}/__pair/overlay/overlay.js`);
  assert.equal(overlayRes.status, 200);
  assert.match(
    overlayRes.headers.get("content-type") ?? "",
    /application\/javascript/,
  );
  assert.equal(overlayRes.headers.get("access-control-allow-origin"), "*");
  assert.ok((await overlayRes.text()).length > 1000);

  const legacyOverlayRes = await fetch(`${env.url}/assets/overlay.js`);
  assert.equal(legacyOverlayRes.status, 200);
  assert.equal(
    legacyOverlayRes.headers.get("access-control-allow-origin"),
    "*",
  );

  const vendorKitJs = await fetch(`${env.url}/__pair/vendor/kit.js`);
  assert.equal(vendorKitJs.status, 200);
  assert.match(
    vendorKitJs.headers.get("content-type") ?? "",
    /application\/javascript/,
  );
  assert.equal(vendorKitJs.headers.get("access-control-allow-origin"), "*");

  const vendorKitCss = await fetch(`${env.url}/__pair/vendor/kit.css`);
  assert.equal(vendorKitCss.status, 200);
  assert.match(vendorKitCss.headers.get("content-type") ?? "", /text\/css/);

  const vendorReact = await fetch(`${env.url}/__pair/vendor/react.js`);
  assert.equal(vendorReact.status, 200);
});

void test("TSX compiler compiles & serves kind: tsx artifacts and module.js", async (t) => {
  const env = await startRealAssetServer(t);
  const tsxSource = `
    import { useState } from "react";
    import { Page, Section } from "@/ui";
    export default function Demo({ data }: { data: { label?: string } }) {
      const [count, setCount] = useState(0);
      return (
        <Page title="Demo">
          <Section title={data.label ?? "Counter"}>
            <button onClick={() => setCount((c) => c + 1)}>{count}</button>
          </Section>
        </Page>
      );
    }
  `;

  const createRes = await fetch(`${env.url}/api/artifacts`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      id: "tsx-demo",
      title: "TSX Demo v1",
      kind: "tsx",
      content: tsxSource,
      data: { label: "Live Metrics" },
    }),
  });
  assert.equal(createRes.status, 201);

  const htmlRes = await fetch(`${env.url}/a/tsx-demo`);
  assert.equal(htmlRes.status, 200);
  const html = await htmlRes.text();
  assert.match(html, /type="importmap"/);
  assert.match(html, /\/__pair\/vendor\/kit\.js/);
  assert.match(html, /id="__pair_user_theme__"/);
  assert.match(html, /data-theme-preset="catppuccin"/);
  assert.match(html, /id="pair-revision-data"/);
  assert.match(html, /id="__pair_config__"/);
  assert.match(html, /window\.__PAIR_OVERLAY_CONFIG__/);
  assert.match(html, /src="\/__pair\/overlay\/overlay\.js"/);

  const modRes = await fetch(`${env.url}/a/tsx-demo/module.js`);
  assert.equal(modRes.status, 200);
  assert.match(
    modRes.headers.get("content-type") ?? "",
    /application\/javascript/,
  );
  const modCode = await modRes.text();
  assert.match(modCode, /from "react"/);
  assert.match(modCode, /from "@\/ui"/);
});

void test("Shiki highlight, highlight-batch, highlight-diff, and ReplyFrame html/tsx endpoints work with CORS", async (t) => {
  const env = await startRealAssetServer(t);

  const hlRes = await fetch(`${env.url}/__pair/highlight`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      code: "const answer: number = 42;",
      language: "ts",
      theme: "dark",
    }),
  });
  assert.equal(hlRes.status, 200);
  assert.equal(hlRes.headers.get("access-control-allow-origin"), "*");
  const hlJson = z
    .object({
      lines: z.array(z.array(z.object({ content: z.string() }))),
      themeName: z.string(),
    })
    .parse(await hlRes.json());
  assert.equal(hlJson.lines.length, 1);
  assert.equal(hlJson.themeName, "catppuccin-mocha");

  const batchRes = await fetch(`${env.url}/__pair/api/highlight-batch`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      items: [{ code: "let x = 1;", language: "js", theme: "light" }],
    }),
  });
  assert.equal(batchRes.status, 200);
  const batchJson = z
    .object({ results: z.array(z.object({ themeName: z.string() })) })
    .parse(await batchRes.json());
  assert.equal(batchJson.results[0]?.themeName, "catppuccin-latte");

  const diffRes = await fetch(`${env.url}/__pair/highlight-diff`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      before: "const a = 1;",
      after: "const a = 2;",
      language: "ts",
      theme: "dark",
    }),
  });
  assert.equal(diffRes.status, 200);
  const diffJson = z
    .object({
      before: z.object({ lines: z.array(z.unknown()) }),
      after: z.object({ lines: z.array(z.unknown()) }),
      theme: z.literal("dark"),
    })
    .parse(await diffRes.json());
  assert.equal(diffJson.before.lines.length, 1);
  assert.equal(diffJson.after.lines.length, 1);

  // ReplyFrame HTML & TSX rendering
  const thread = env.server.store.createThread("reply-target", {
    revision: 1,
    anchor: { type: "page" },
    author: "reviewer",
    text: "Show a table and a chart",
  });
  const afterHtml = env.server.store.addThreadMessage(
    "reply-target",
    thread.id,
    {
      author: "agent",
      html: "<table><tr><th>Metric</th><td>99%</td></tr></table>",
    },
  );
  const htmlMsg = afterHtml?.messages.at(-1);
  assert.ok(htmlMsg);
  const htmlFrameRes = await fetch(
    `${env.url}/__pair/reply/reply-target/${thread.id}/${htmlMsg.id}?kind=html&theme=dark&frameId=f1`,
  );
  assert.equal(htmlFrameRes.status, 200);
  assert.equal(htmlFrameRes.headers.get("access-control-allow-origin"), "*");
  const htmlFrameBody = await htmlFrameRes.text();
  assert.match(htmlFrameBody, /data-theme="dark"/);
  assert.match(htmlFrameBody, /99%/);
  assert.doesNotMatch(htmlFrameBody, /var\(--pk-/);
  assert.match(htmlFrameBody, /--foreground:\s*#[0-9a-f]{6};/i);

  const htmlLightRes = await fetch(
    `${env.url}/__pair/reply/reply-target/${thread.id}/${htmlMsg.id}?kind=html&theme=light&frameId=f1l`,
  );
  assert.equal(htmlLightRes.status, 200);
  const htmlLightBody = await htmlLightRes.text();
  assert.doesNotMatch(htmlLightBody, /var\(--pk-/);
  assert.match(htmlLightBody, /--foreground:\s*#[0-9a-f]{6};/i);

  const afterTsx = env.server.store.addThreadMessage(
    "reply-target",
    thread.id,
    {
      author: "agent",
      tsx: `import { Badge } from "@/ui"; export default function R() { return <Badge>Ready</Badge>; }`,
    },
  );
  const tsxMsg = afterTsx?.messages.at(-1);
  assert.ok(tsxMsg);
  const tsxFrameRes = await fetch(
    `${env.url}/__pair/reply/reply-target/${thread.id}/${tsxMsg.id}?kind=tsx&theme=light&frameId=f2`,
  );
  assert.equal(tsxFrameRes.status, 200);
  const tsxFrameBody = await tsxFrameRes.text();
  assert.match(tsxFrameBody, /type="importmap"/);
  assert.match(tsxFrameBody, /\/module\.js/);
  assert.doesNotMatch(tsxFrameBody, /var\(--pk-/);
  assert.match(tsxFrameBody, /--foreground:\s*#[0-9a-f]{6};/i);

  const tsxDarkRes = await fetch(
    `${env.url}/__pair/reply/reply-target/${thread.id}/${tsxMsg.id}?kind=tsx&theme=dark&frameId=f2d`,
  );
  assert.equal(tsxDarkRes.status, 200);
  const tsxDarkBody = await tsxDarkRes.text();
  assert.doesNotMatch(tsxDarkBody, /var\(--pk-/);
  assert.match(tsxDarkBody, /--foreground:\s*#[0-9a-f]{6};/i);

  const tsxModRes = await fetch(
    `${env.url}/__pair/reply/reply-target/${thread.id}/${tsxMsg.id}/module.js`,
  );
  assert.equal(tsxModRes.status, 200);
  assert.match(await tsxModRes.text(), /from "@\/ui"/);
});

void test("overlay bridge API routes sync notes, threads, inputs, assets, submissions, and SSE with PairStore", async (t) => {
  const env = await startRealAssetServer(t);
  env.server.store.createArtifact({
    id: "ov-art",
    title: "Overlay Artifact",
    kind: "html",
    content: "<p>Hello</p>",
  });

  // SSE stream delivers initial snapshot and live feedback update
  const sseText = new Promise<string>((resolve, reject) => {
    const req = http.get(`${env.url}/__pair/api/ov-art/events`, (res) => {
      let buf = "";
      res.setEncoding("utf8");
      res.on("data", (chunk: string) => {
        buf += chunk;
        if (
          buf.includes('"type":"snapshot"') &&
          buf.includes('"type":"feedback"')
        ) {
          req.destroy();
          resolve(buf);
        }
      });
    });
    req.on("error", (err) => {
      if (!err.message.includes("socket hang up")) reject(err);
    });
  });

  await new Promise((r) => setTimeout(r, 30));

  // Create, patch, and submit a note + inputs + thread + asset
  const noteRes = await fetch(`${env.url}/__pair/api/artifacts/ov-art/notes`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      anchor: { kind: "page" },
      text: "Refine intro",
      draft: true,
      attachments: [],
    }),
  });
  assert.equal(noteRes.status, 201);
  const createdNote = z
    .object({ note: z.object({ id: z.string() }) })
    .parse(await noteRes.json());

  const patchNote = await fetch(
    `${env.url}/__pair/api/ov-art/notes/${createdNote.note.id}`,
    {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ text: "Refine intro paragraph", draft: false }),
    },
  );
  assert.equal(patchNote.status, 200);

  const inputsRes = await fetch(`${env.url}/__pair/api/ov-art/inputs`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      inputs: { choice_a: "option-1" },
      inputMeta: { choice_a: { label: "Choice A" } },
    }),
  });
  assert.equal(inputsRes.status, 200);

  const assetRes = await fetch(`${env.url}/__pair/api/ov-art/attachments`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      kind: "drawing",
      mimeType: "image/png",
      dataBase64: Buffer.from("fake-png").toString("base64"),
      width: 200,
      height: 100,
    }),
  });
  assert.equal(assetRes.status, 201);
  const uploaded = z
    .object({ id: z.string(), fileName: z.string() })
    .parse(await assetRes.json());

  const fetchedAsset = await fetch(
    `${env.url}/__pair/api/ov-art/attachments/${uploaded.id}`,
  );
  assert.equal(fetchedAsset.status, 200);
  assert.equal(await fetchedAsset.text(), "fake-png");

  const threadRes = await fetch(`${env.url}/__pair/api/ov-art/threads`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      anchor: { kind: "page" },
      markdown: "Question from overlay",
      attachments: [],
      includeInReview: true,
    }),
  });
  assert.equal(threadRes.status, 201);
  const createdThread = z
    .object({ thread: z.object({ id: z.string() }) })
    .parse(await threadRes.json());
  assert.equal(
    env.server.store.getThread("ov-art", createdThread.thread.id)?.state,
    "waiting",
  );

  const submitRes = await fetch(`${env.url}/__pair/api/ov-art/submit`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      summary: "Ready for round 2",
      intent: "keep-iterating",
    }),
  });
  assert.equal(submitRes.status, 201);
  assert.equal(env.server.store.listFeedback("ov-art").length, 1);

  const stateRes = await fetch(`${env.url}/__pair/api/ov-art/state`);
  assert.equal(stateRes.status, 200);
  const stateJson = z
    .object({
      meta: z.object({ artifactId: z.string() }),
      feedback: z.object({
        notes: z.array(z.unknown()),
        threads: z.array(z.unknown()),
        submissions: z.array(z.unknown()),
      }),
    })
    .parse(await stateRes.json());
  assert.equal(stateJson.meta.artifactId, "ov-art");
  assert.equal(stateJson.feedback.notes.length, 1);
  assert.equal(stateJson.feedback.threads.length, 1);
  assert.equal(stateJson.feedback.submissions.length, 1);

  const artifactsRes = await fetch(`${env.url}/__pair/api/artifacts`);
  assert.equal(artifactsRes.status, 200);
  const listJson = z
    .object({ artifacts: z.array(z.object({ artifactId: z.string() })) })
    .parse(await artifactsRes.json());
  assert.equal(listJson.artifacts[0]?.artifactId, "ov-art");

  const stream = await sseText;
  assert.match(stream, /"type":"snapshot"/);
  assert.match(stream, /"type":"feedback"/);
});

void test("Explorer A/B/C server fixes: revision-data order, viewport meta, system dark mode, historical title, FTS snippets, strict feedback, no self-notifs, eager validation", async (t) => {
  // Eager option validation & port=0 before listen()
  assert.throws(() => createPairServer({ port: -1 }), /Invalid port/);
  assert.throws(() => createPairServer({ host: "   " }), /must not be empty/);
  const rootDir = mkdtempSync(path.join(os.tmpdir(), "pair-srv-pre-"));
  t.after(() => rmSync(rootDir, { recursive: true, force: true }));
  const preServer = createPairServer({
    port: 0,
    stateDir: path.join(rootDir, "s"),
    configDir: path.join(rootDir, "c"),
    heartbeatMs: 0,
  });
  assert.equal(preServer.listening, false);
  assert.equal(preServer.port, 0);
  assert.equal(preServer.url, "");
  await preServer.close();

  const env = await startRealAssetServer(t);

  // GET / includes @media (prefers-color-scheme: dark) under default system mode
  const indexHtml = await (await fetch(`${env.url}/`)).text();
  assert.match(indexHtml, /@media \(prefers-color-scheme: dark\)/);

  // Raw HTML without viewport meta gets viewport meta AND #pair-revision-data BEFORE body <script>
  await fetch(`${env.url}/api/artifacts`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      id: "raw-doc",
      title: "Title Rev 1",
      kind: "html",
      content:
        "<!doctype html><html><head><title>Raw</title></head><body><script>window.readData = document.getElementById('pair-revision-data');</script></body></html>",
      data: { k: "v1" },
    }),
  });
  const rawHtml = await (await fetch(`${env.url}/a/raw-doc`)).text();
  assert.match(rawHtml, /name="viewport"/);
  const dataIdx = rawHtml.indexOf('id="pair-revision-data"');
  const scriptIdx = rawHtml.indexOf("window.readData");
  assert.ok(dataIdx > 0 && scriptIdx > dataIdx);

  // Historical revision <title> on fragment artifacts
  await fetch(`${env.url}/api/artifacts`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      id: "hist-doc",
      title: "Original Title",
      kind: "html",
      content: "<p>Nebula quantum search body text</p>",
    }),
  });
  await fetch(`${env.url}/api/artifacts/hist-doc/revisions`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      title: "Renamed Title v2",
      content: "<p>Updated nebula quantum body</p>",
    }),
  });
  const rev1Html = await (await fetch(`${env.url}/a/hist-doc/rev/1`)).text();
  const rev2Html = await (await fetch(`${env.url}/a/hist-doc`)).text();
  assert.match(rev1Html, /<title>Original Title<\/title>/);
  assert.match(rev2Html, /<title>Renamed Title v2<\/title>/);

  // FTS5 snippets include [...] highlight markers for @ryansaxe/pair-overlay parseSnippetHighlights
  const searchRes = await fetch(`${env.url}/api/search?q=Nebula`);
  const searchJson = z
    .object({ hits: z.array(z.object({ snippet: z.string() })) })
    .parse(await searchRes.json());
  assert.ok(searchJson.hits.length >= 1);
  assert.match(searchJson.hits[0]?.snippet ?? "", /\[nebula\]/i);

  // Strict feedback body rejects unknown top-level keys with 400
  const badFb = await fetch(`${env.url}/api/targets/hist-doc/feedback`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ comment: "wrong key name" }),
  });
  assert.equal(badFb.status, 400);

  // No self-notifications when reviewer creates a thread or submits feedback
  await fetch(`${env.url}/api/targets/hist-doc/threads`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      revision: 1,
      anchor: { type: "page" },
      author: "reviewer",
      text: "Reviewer question",
    }),
  });
  await fetch(`${env.url}/api/targets/hist-doc/feedback`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      revision: 1,
      summary: "Reviewer feedback",
      items: [],
    }),
  });
  const notifsRes = await fetch(
    `${env.url}/api/notifications?targetId=hist-doc`,
  );
  const notifsJson = z
    .object({ here: z.array(z.unknown()), unreadCount: z.number() })
    .parse(await notifsRes.json());
  assert.equal(notifsJson.here.length, 0);
  assert.equal(notifsJson.unreadCount, 0);
});

void test("Round 2 server fixes: eager TSX compile 400, TSX FTS5 extraction, and overlay bridge fallbacks", async (t) => {
  const env = await startRealAssetServer(t);

  // 1. Eager TSX compile validation rejects broken TSX on POST /api/artifacts without saving
  const badCreate = await fetch(`${env.url}/api/artifacts`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      id: "broken-tsx",
      title: "Broken TSX",
      kind: "tsx",
      content: "export default function Broken() { return <div><span>; }",
    }),
  });
  assert.equal(badCreate.status, 400);
  const badCreateBody = z
    .object({ error: z.string() })
    .parse(await badCreate.json());
  assert.match(badCreateBody.error, /TSX compile error/i);
  assert.equal(env.server.store.getArtifact("broken-tsx"), null);

  // 2. Valid TSX artifact indexes readable text (Decision props & JSX children) without boilerplate
  const tsxThemePage = `
    import { useState } from "react";
    import { Button, Decision, Page, Section } from "@/ui";
    export default function ThemeReview() {
      const [count, setCount] = useState<number>(0);
      return (
        <Page badge="Round 1" title="Theme Selection" subtitle="Pick the default palette">
          <Section title="Palettes" description="Compare light and dark contrast">
            <Decision
              id="theme"
              label="Color Theme"
              options={[
                {
                  value: "catppuccin",
                  label: "Catppuccin Latte and Mocha",
                  description: "Soothing pastel Catppuccin palette with clean hierarchy",
                },
                {
                  value: "tokyo-night",
                  label: "Tokyo Night",
                  description: "Cool indigo surfaces for late-night sessions",
                },
              ]}
            />
            <Button onClick={() => setCount((c) => c + 1)}>Increment {count}</Button>
            <p>All views inherit {"active"} tokens.</p>
          </Section>
        </Page>
      );
    }
  `;
  const extracted = extractIndexableText(tsxThemePage, "tsx");
  assert.match(extracted, /Theme Selection/);
  assert.match(extracted, /Soothing pastel Catppuccin palette/);
  assert.match(extracted, /All views inherit active tokens/);
  assert.doesNotMatch(extracted, /\bimport\b/);
  assert.doesNotMatch(extracted, /export default function/);
  assert.doesNotMatch(extracted, /<Decision/);

  const goodCreate = await fetch(`${env.url}/api/artifacts`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      id: "theme-tsx",
      title: "Theme Review",
      kind: "tsx",
      content: tsxThemePage,
    }),
  });
  assert.equal(goodCreate.status, 201);

  const tsxSearch = await fetch(`${env.url}/api/search?q=Catppuccin`);
  assert.equal(tsxSearch.status, 200);
  const tsxSearchJson = z
    .object({
      hits: z.array(
        z.object({
          document: z.object({ targetId: z.string(), body: z.string() }),
          snippet: z.string(),
        }),
      ),
    })
    .parse(await tsxSearch.json());
  assert.equal(tsxSearchJson.hits.length, 1);
  assert.equal(tsxSearchJson.hits[0]?.document.targetId, "theme-tsx");
  assert.match(tsxSearchJson.hits[0]?.snippet ?? "", /\[Catppuccin\]/);
  assert.doesNotMatch(tsxSearchJson.hits[0]?.snippet ?? "", /\bimport\b/);

  // 3. PUT /api/artifacts/:id rejects broken TSX with 400 and preserves rev 1
  const badPut = await fetch(`${env.url}/api/artifacts/theme-tsx`, {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      content: "export default function Oops() { return <Page>; }",
    }),
  });
  assert.equal(badPut.status, 400);
  assert.equal(env.server.store.getArtifact("theme-tsx")?.currentRevision, 1);

  // Valid PUT /api/artifacts/:id succeeds and bumps revision to 2
  const goodPut = await fetch(`${env.url}/api/artifacts/theme-tsx`, {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      content: `import { Page } from "@/ui"; export default function V2() { return <Page title="Theme v2"><p>Updated</p></Page>; }`,
    }),
  });
  assert.equal(goodPut.status, 201);
  assert.equal(env.server.store.getArtifact("theme-tsx")?.currentRevision, 2);

  // 4. Overlay bridge fallback: GET /__pair/api/:targetId/artifacts and short reply view
  const fallbackListRes = await fetch(
    `${env.url}/__pair/api/theme-tsx/artifacts`,
  );
  assert.equal(fallbackListRes.status, 200);
  const fallbackList = z
    .object({ artifacts: z.array(z.object({ artifactId: z.string() })) })
    .parse(await fallbackListRes.json());
  assert.equal(fallbackList.artifacts[0]?.artifactId, "theme-tsx");

  const thread = env.server.store.createThread("theme-tsx", {
    revision: 2,
    anchor: { type: "page" },
    author: "reviewer",
    text: "Show table",
  });
  const withReply = env.server.store.addThreadMessage("theme-tsx", thread.id, {
    author: "agent",
    html: "<p>Short reply view works</p>",
  });
  const replyMsg = withReply?.messages.at(-1);
  assert.ok(replyMsg);
  const shortReplyRes = await fetch(
    `${env.url}/__pair/api/theme-tsx/${thread.id}/${replyMsg.id}?kind=html&theme=dark`,
  );
  assert.equal(shortReplyRes.status, 200);
  assert.match(await shortReplyRes.text(), /Short reply view works/);
});

void test("UI_VALUE_EXPORTS matches packages/ui/src/index.ts runtime exports 1-to-1", async () => {
  const uiIndexPath = fileURLToPath(
    new URL("../../ui/src/index.ts", import.meta.url),
  );
  const res = await esbuild.build({
    entryPoints: [uiIndexPath],
    bundle: true,
    format: "esm",
    jsx: "automatic",
    write: false,
    metafile: true,
    packages: "external",
  });
  const outputMeta = Object.values(res.metafile.outputs)[0];
  assert.ok(outputMeta);
  assert.deepEqual(
    [...UI_VALUE_EXPORTS].toSorted(),
    outputMeta.exports.toSorted(),
  );
});

void test("TSX publish-time validation rejects invalid @/ui imports and missing entry exports with HTTP 400", async (t) => {
  const env = await startRealAssetServer(t);

  // Invalid @/ui named import fails POST /api/artifacts with HTTP 400 and lists valid exports
  const badStack = await fetch(`${env.url}/api/artifacts`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      id: "bad-ui-import",
      title: "Bad UI Import",
      kind: "tsx",
      content: `import { Page, Stack } from "@/ui"; export default function A() { return <Page title="T"><Stack>hi</Stack></Page>; }`,
    }),
  });
  assert.equal(badStack.status, 400);
  const badStackBody = z
    .object({ error: z.string() })
    .parse(await badStack.json());
  assert.match(badStackBody.error, /Invalid @\/ui import.*"Stack"/);
  assert.match(badStackBody.error, /Valid @\/ui exports:.*Badge.*Page.*Tabs/);
  assert.equal(env.server.store.getArtifact("bad-ui-import"), null);

  // Typo suggests closest valid export
  await assert.rejects(
    () =>
      compileTsxArtifact(
        `import { Metrics } from "@/ui"; export default function A() { return <Metrics label="x" value={1} />; }`,
      ),
    /did you mean "Metric"\?/,
  );

  // Default import from @/ui is rejected clearly
  await assert.rejects(
    () =>
      compileTsxArtifact(
        `import UI from "@/ui"; export default function A() { return <UI />; }`,
      ),
    /no default export/,
  );

  // Invalid @pair-mcp/sdk import is also rejected; valid one succeeds
  await assert.rejects(
    () =>
      compileTsxArtifact(
        `import { Bogus } from "@pair-mcp/sdk"; export default function A() { return <Bogus />; }`,
      ),
    /Invalid @\/ui import.*"Bogus"/,
  );
  await compileTsxArtifact(
    `import { Badge } from "@pair-mcp/sdk"; export default function A() { return <Badge>ok</Badge>; }`,
  );

  // Type-only import & code string containing fake import both succeed
  await compileTsxArtifact(`
    import { CodeView, Page, TabSpec } from "@/ui";
    const tab: TabSpec = { id: "a", label: "A", content: null };
    const snippet = \`import { Fake } from "@/ui";\`;
    export default function Ok() {
      return <Page title={tab.label}><CodeView code={snippet} language="tsx" /></Page>;
    }
  `);

  // Missing renderable entry export fails; Artifact/App succeed for artifacts, Reply only for replies
  await assert.rejects(
    () => compileTsxArtifact(`export const helper = 42;`),
    /must export a renderable React component \(default, Artifact, or App\)/,
  );
  for (const name of ["Artifact", "App"]) {
    await compileTsxArtifact(
      `export function ${name}() { return <div>ok</div>; }`,
    );
  }
  await assert.rejects(
    () =>
      compileTsxArtifact(`export function Reply() { return <div>ok</div>; }`),
    /must export a renderable React component \(default, Artifact, or App\)/,
  );
  await compileTsxArtifact(
    `export function Reply() { return <div>ok</div>; }`,
    { kind: "reply" },
  );

  // Bare "pair" and non-UI "@pair/*" imports are rejected even with CDN enabled
  await assert.rejects(
    () =>
      compileTsxArtifact(
        `import { Callout, Decision } from "pair"; export default function A() { return <Callout><Decision id="d" label="D" options={[]} /></Callout>; }`,
        { cdn: "esm.sh", cdnExplicit: true },
      ),
    /Invalid import "pair": import built-in UI components from "@\/ui"/,
  );
  await assert.rejects(
    () =>
      compileTsxArtifact(
        `import { createPairServer } from "@ryansaxe/pair-server"; export default function A() { return <div>{String(createPairServer)}</div>; }`,
        { cdn: "esm.sh", cdnExplicit: true },
      ),
    /Invalid import "@ryansaxe\/pair-server": import built-in UI components from "@\/ui"/,
  );

  // Unbound UI components fail publish-time POST /api/artifacts with HTTP 400 and crisp fix hint
  const unboundRes = await fetch(`${env.url}/api/artifacts`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      id: "unbound-decision",
      title: "Unbound Decision",
      kind: "tsx",
      content: `export default function A() { return <Decision id="d" label="Pick" options={[]} />; }`,
    }),
  });
  assert.equal(unboundRes.status, 400);
  const unboundBody = z
    .object({ error: z.string() })
    .parse(await unboundRes.json());
  assert.equal(
    unboundBody.error,
    'Unbound UI component <Decision>: add import { Decision } from "@/ui".',
  );
  assert.equal(env.server.store.getArtifact("unbound-decision"), null);

  await assert.rejects(
    () =>
      compileTsxArtifact(
        `import { Page } from "@/ui"; export default function A() { return <Page title="T"><Callout>hi</Callout><Decision id="d" label="D" options={[]} /></Page>; }`,
      ),
    /Unbound UI components <Callout>, <Decision>: add import \{ Callout, Decision \} from "@\/ui"\./,
  );

  // Locally declared components, namespace JSX, string literals, and TS generics are not flagged
  await compileTsxArtifact(`
    import { useState } from "react";
    import * as UI from "@/ui";
    function Card({ children }: { children: string }) { return <div>{children}</div>; }
    const components = { Callout: ({ children }: { children: string }) => <p>{children}</p> };
    const { Callout } = components;
    const rawSnippet = "<Decision id='x' />";
    export default function LocalOk() {
      const [picked] = useState<string | null>(null);
      return (
        <UI.Page title="Local">
          <Card>{rawSnippet}</Card>
          <Callout>{picked ?? "ok"}</Callout>
        </UI.Page>
      );
    }
  `);
});

void test("overlay SSE forwards collection:updated as updated event with revision and hasPrevious", async (t) => {
  const env = await startRealAssetServer(t);
  env.server.store.createCollection({
    id: "sess-live",
    title: "Live Session",
    round: 1,
    pages: [],
  });

  const eventsPromise = new Promise<string>((resolve, reject) => {
    const req = http.get(`${env.url}/__pair/api/sess-live/events`, (res) => {
      let buf = "";
      res.setEncoding("utf8");
      res.on("data", (chunk: string) => {
        buf += chunk;
        if (
          buf.includes('"revision":2') &&
          buf.includes('"revision":3') &&
          buf.includes("event: progress:updated") &&
          buf.includes("event: feedback:created")
        ) {
          req.destroy();
          resolve(buf);
        }
      });
    });
    req.on("error", (err) => {
      if (!err.message.includes("socket hang up")) reject(err);
    });
  });

  await new Promise((r) => setTimeout(r, 30));

  // Unrelated targets are ignored for both overlay messages and named host events
  env.server.sse.broadcast("collection:updated", {
    collectionId: "other-sess",
    round: 9,
  });
  env.server.sse.broadcast("progress:updated", {
    targetId: "other-sess",
    runs: {},
  });
  // Matching collectionId and nested collection.id emit overlay updated + named collection:updated
  env.server.sse.broadcast("collection:updated", {
    collectionId: "sess-live",
    round: 2,
    kind: "pages:seen",
    seenPages: ["overview"],
  });
  env.server.sse.broadcast("collection:updated", {
    collection: { id: "sess-live", round: 3 },
  });
  env.server.sse.broadcast("progress:updated", {
    targetId: "sess-live",
    runs: {},
  });
  env.server.sse.broadcast("feedback:created", {
    targetId: "sess-live",
  });

  const rawStream = await eventsPromise;
  assert.doesNotMatch(rawStream, /"revision":9/);
  assert.doesNotMatch(
    rawStream,
    /event: (?:collection|progress):updated\ndata: [^\n]*"other-sess"/,
  );
  assert.match(rawStream, /"type":"hubs_changed","targetId":"other-sess"/);
  assert.match(rawStream, /"type":"inbox_changed","targetId":"other-sess"/);
  assert.match(rawStream, /"type":"updated","revision":2,"hasPrevious":true/);
  assert.match(rawStream, /"type":"updated","revision":3,"hasPrevious":true/);
  assert.match(rawStream, /event: collection:updated\ndata: .*"pages:seen"/);
  assert.match(rawStream, /event: progress:updated\ndata: .*"sess-live"/);
  assert.match(rawStream, /event: feedback:created\ndata: .*"sess-live"/);
});

async function fetchEnrichedThreadStatus(
  baseUrl: string,
  threadId: string,
): Promise<unknown> {
  const payload: unknown = await (
    await fetch(`${baseUrl}/__pair/api/threads`)
  ).json();
  const list =
    typeof payload === "object" &&
    payload !== null &&
    "threads" in payload &&
    Array.isArray(payload.threads)
      ? payload.threads
      : [];
  const found = list.find(
    (entry: unknown) =>
      typeof entry === "object" &&
      entry !== null &&
      "id" in entry &&
      entry.id === threadId,
  );
  return typeof found === "object" &&
    found !== null &&
    "activeStatusText" in found
    ? found.activeStatusText
    : undefined;
}

void test("GET /__pair/api/threads enriches cross-hub threads with live activeStatusText", async (t) => {
  const env = await startRealAssetServer(t);
  const art = env.server.store.createArtifact({
    title: "Cross-Hub Target",
    kind: "html",
    content: "<p>Hi</p>",
    lease: {
      holderId: "agent-live",
      cli: "Claude Code",
      startedAt: new Date().toISOString(),
      expiresAt: new Date(Date.now() + 3600_000).toISOString(),
    },
  });
  const thread = env.server.store.createThread(art.id, {
    anchor: { type: "page" },
    text: "Check cross-hub working status",
  });

  const runRes = await fetch(`${env.url}/api/targets/${art.id}/status`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      threadId: thread.id,
      state: "running",
      text: "Auditing Inbox parity",
    }),
  });
  assert.equal(runRes.status, 200);
  assert.equal(
    await fetchEnrichedThreadStatus(env.url, thread.id),
    "Auditing Inbox parity",
  );

  env.server.store.addThreadMessage(art.id, thread.id, {
    author: "agent",
    text: "All verified.",
  });
  const doneRes = await fetch(`${env.url}/api/targets/${art.id}/status`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      threadId: thread.id,
      state: "done",
      text: "Finished",
    }),
  });
  assert.equal(doneRes.status, 200);
  assert.equal(await fetchEnrichedThreadStatus(env.url, thread.id), undefined);
});
