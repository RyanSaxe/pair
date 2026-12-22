import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import type { TestContext } from "node:test";
import { fileURLToPath } from "node:url";
import { ThemeConfigSchema } from "@ryansaxe/pair-protocol";
import esbuild from "esbuild";
import { z } from "zod";
import { createToolHandlers } from "../../mcp/src/index.ts";
import { PairSessionStore, createPairPlugin } from "../../pair/src/index.ts";
import {
  RADIX_VALUE_EXPORTS,
  compileTailwindCss,
  compileTsxArtifact,
  createPairServer,
  extractTailwindCandidates,
  renderArtifactHtml,
  validateHtmlContent,
} from "../src/index.ts";
import type { PairServerHandle, PairServerOptions } from "../src/index.ts";

interface TestEnv {
  readonly rootDir: string;
  readonly server: PairServerHandle;
  readonly url: string;
}

async function startServer(
  t: TestContext,
  extraOptions?: Partial<PairServerOptions>,
): Promise<TestEnv> {
  const rootDir = mkdtempSync(path.join(os.tmpdir(), "pair-tw-test-"));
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

void test("extractTailwindCandidates extracts variants, arbitrary values, and skips overly long tokens", () => {
  const longToken = `bg-[${"a".repeat(130)}]`;
  const source = `
    <div class="bg-card grid grid-cols-2 gap-4 p-6 dark:text-white ${longToken}">
      <Card className={cx("hover:bg-primary/90 sm:grid-cols-2", "bg-[#123]", "grid-cols-[1fr_2fr]", "!p-4", "data-[state=open]:bg-muted")} />
    </div>
  `;
  const candidates = extractTailwindCandidates(source);
  for (const expected of [
    "bg-card",
    "grid",
    "grid-cols-2",
    "gap-4",
    "p-6",
    "dark:text-white",
    "hover:bg-primary/90",
    "sm:grid-cols-2",
    "bg-[#123]",
    "grid-cols-[1fr_2fr]",
    "!p-4",
    "data-[state=open]:bg-muted",
  ]) {
    assert.ok(
      candidates.includes(expected),
      `Expected candidate "${expected}" to be extracted`,
    );
  }
  assert.equal(candidates.includes(longToken), false);
});

void test("compileTailwindCss compiles offline with semantic theme tokens, dark mode, empty isolation, and fast caching", async () => {
  const css = await compileTailwindCss(
    `<div class="bg-background text-foreground bg-card text-muted-foreground border-border bg-primary text-primary-foreground rounded-sm rounded-md rounded-lg rounded-xl rounded-2xl grid-cols-2 gap-4 p-6 hover:bg-primary/90 dark:bg-slate-900 dark:text-white bg-[#123] grid-cols-[1fr_2fr] !p-4"></div>`,
  );
  assert.match(css, /@layer utilities\{/);
  assert.match(css, /\.bg-background\{background-color:var\(--page\)\}/);
  assert.match(css, /\.text-foreground\{color:var\(--fg\)\}/);
  assert.match(css, /\.bg-card\{background-color:var\(--card\)\}/);
  assert.match(css, /\.text-muted-foreground\{color:var\(--fg-2\)\}/);
  assert.match(css, /\.border-border\{border-color:var\(--line\)\}/);
  assert.match(css, /\.bg-primary\{background-color:var\(--accent\)\}/);
  assert.match(css, /\.text-primary-foreground\{color:var\(--on-accent\)\}/);
  assert.match(
    css,
    /\.rounded-md\{border-radius:calc\(var\(--radius,\s*10px\)\s*-\s*2px\)\}/,
  );
  const roundedXlMatch = /\.rounded-xl\{border-radius:([^}]+)\}/.exec(css);
  const rounded2xlMatch = /\.rounded-2xl\{border-radius:([^}]+)\}/.exec(css);
  assert.ok(roundedXlMatch?.[1], "Expected .rounded-xl utility");
  assert.ok(rounded2xlMatch?.[1], "Expected .rounded-2xl utility");
  assert.notEqual(
    roundedXlMatch[1],
    rounded2xlMatch[1],
    "Expected rounded-xl and rounded-2xl to emit distinct values",
  );
  assert.match(css, /\.bg-\\\[\\#123\\\]\{background-color:#123\}/);
  assert.match(css, /\.grid-cols-\\\[1fr_2fr\\\]/);
  assert.match(
    css,
    /\.\\!p-4\{padding:calc\(var\(--spacing\)\s*\*\s*4\)!important\}/,
  );
  // Explicit [data-theme=dark] AND system dark mode with :not([data-theme=light])
  assert.match(css, /\[data-theme=dark\]/);
  assert.match(css, /@media\(prefers-color-scheme:dark\)/);
  assert.match(css, /:not\(\[data-theme=light\]/);

  // Non-utility input returns empty string and never leaks previous utilities
  const emptyCss = await compileTailwindCss(
    "<p>Plain prose with zero utility classes</p>",
  );
  assert.equal(emptyCss, "");

  // Cache hit returns identical CSS
  const cachedCss = await compileTailwindCss(
    `<div class="p-6 gap-4 grid-cols-2 bg-background text-foreground bg-card text-muted-foreground border-border bg-primary text-primary-foreground rounded-2xl rounded-xl rounded-lg rounded-md rounded-sm hover:bg-primary/90 dark:bg-slate-900 dark:text-white bg-[#123] grid-cols-[1fr_2fr] !p-4"></div>`,
  );
  assert.equal(cachedCss, css);
});

void test("renderArtifactHtml distinguishes HTML fragments (@layer base + tokens) from full HTML docs (zero reset + :where(:root))", async () => {
  const theme = ThemeConfigSchema.parse({});
  const fragmentSource = `<section class="bg-card p-6"><h1 class="text-foreground">Fragment</h1></section>`;
  const fragmentTw = await compileTailwindCss(fragmentSource);
  const fragmentHtml = renderArtifactHtml({
    content: fragmentSource,
    title: "Fragment",
    overlayScriptTag: "",
    hasData: false,
    theme,
    tailwindCss: fragmentTw,
  });
  assert.match(fragmentHtml, /@layer theme, base, components, utilities;/);
  assert.match(fragmentHtml, /@layer base \{/);
  assert.match(fragmentHtml, /--background:/);
  assert.match(fragmentHtml, /--muted-foreground:/);
  assert.match(fragmentHtml, /@media \(pointer: coarse\)/);
  assert.match(fragmentHtml, /<style id="__pair_tw__">/);
  assert.match(fragmentHtml, /\.bg-card\{background-color:var\(--card\)\}/);

  const fullDocSource = `<!doctype html>
<html lang="en" class="custom-app">
<head>
  <title>Custom Full Doc</title>
  <style>h1 { font-size: 42px; }</style>
</head>
<body>
  <h1 class="p-6">Custom Heading</h1>
</body>
</html>`;
  const fullDocTw = await compileTailwindCss(fullDocSource);
  const fullDocHtml = renderArtifactHtml({
    content: fullDocSource,
    title: "Ignored Title",
    overlayScriptTag: "",
    hasData: false,
    theme,
    tailwindCss: fullDocTw,
  });
  assert.match(
    fullDocHtml,
    /<html lang="en" class="custom-app" data-theme-preset="catppuccin" data-theme-mode="system">/,
  );
  assert.match(fullDocHtml, /:where\(:root\)/);
  assert.match(fullDocHtml, /<style id="__pair_tw__">/);
  assert.match(fullDocHtml, /\.p-6\{/);
  // Full HTML document must NOT inject @layer base or any CSS reset
  assert.doesNotMatch(fullDocHtml, /@layer base/);
  assert.doesNotMatch(fullDocHtml, /box-sizing:\s*border-box/);
});

void test("validateHtmlContent accepts valid HTML and rejects empty or unclosed script/style tags", () => {
  validateHtmlContent("<p>Valid fragment</p>");
  validateHtmlContent("<!-- <script> --><p>Commented script tag</p>");
  validateHtmlContent('<div data-tag="<script>">Attribute text</div>');
  validateHtmlContent(
    '<script>const snippet = "<script>"; console.log(snippet);</script>',
  );
  validateHtmlContent("<STYLE type='text/css'>body{margin:0}</STYLE>");

  assert.throws(() => validateHtmlContent(""), /must not be empty/i);
  assert.throws(() => validateHtmlContent("   \n\t "), /must not be empty/i);
  assert.throws(
    () => validateHtmlContent("<div><script>const x = 1;</div>"),
    /unclosed <script>/i,
  );
  assert.throws(
    () => validateHtmlContent("<style>.a { color: red; }"),
    /unclosed <style>/i,
  );
  assert.throws(
    () => validateHtmlContent("<SCRIPT src='app.js'"),
    /unclosed <script>/i,
  );
});

void test("RADIX_VALUE_EXPORTS matches packages/ui/src/radix.ts 1-to-1 and tsx-validate checks @/ui/radix imports", async () => {
  const radixIndexPath = fileURLToPath(
    new URL("../../ui/src/radix.ts", import.meta.url),
  );
  const res = await esbuild.build({
    entryPoints: [radixIndexPath],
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
    [...RADIX_VALUE_EXPORTS].toSorted(),
    outputMeta.exports.toSorted(),
  );

  // Valid @/ui/radix import succeeds
  await compileTsxArtifact(
    `import { Dialog, Switch } from "@/ui/radix"; export default function A() { return <Dialog trigger="Open"><Switch label="On" /></Dialog>; }`,
  );

  // Invalid @/ui/radix import fails with suggestion
  await assert.rejects(
    () =>
      compileTsxArtifact(
        `import { Dialogs } from "@/ui/radix"; export default function A() { return <Dialogs />; }`,
      ),
    /Invalid @\/ui\/radix import.*"Dialogs".*did you mean "Dialog"\?/,
  );

  // Default import from @/ui/radix fails clearly
  await assert.rejects(
    () =>
      compileTsxArtifact(
        `import Radix from "@/ui/radix"; export default function A() { return <Radix />; }`,
      ),
    /@\/ui\/radix has no default export/,
  );
});

void test("server routes + MCP enforce HTML validation, emit TSX/HTML Tailwind CSS, serve radix.js, and leave attach_url untouched", async (t) => {
  const env = await startServer(t);
  const handlers = createToolHandlers({ hub: env.server, baseUrl: env.url });

  // HTTP POST /api/artifacts rejects unclosed <script> with 400
  const badHtmlPost = await fetch(`${env.url}/api/artifacts`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      id: "bad-html",
      title: "Bad HTML",
      kind: "html",
      content: "<h1>Broken</h1><script>console.log(1)",
    }),
  });
  assert.equal(badHtmlPost.status, 400);
  assert.equal(env.server.store.getArtifact("bad-html"), null);

  // MCP create_artifact & update_artifact reject invalid HTML
  await assert.rejects(
    () =>
      handlers.create_artifact({
        id: "mcp-bad-html",
        title: "MCP Bad HTML",
        kind: "html",
        content: "<style>body { color: red;",
      }),
    /unclosed <style>/i,
  );
  const goodHtml = await handlers.create_artifact({
    id: "mcp-good-html",
    title: "MCP Good HTML",
    kind: "html",
    content: '<div class="p-6 bg-card text-foreground">Hello</div>',
  });
  await assert.rejects(
    () =>
      handlers.update_artifact({
        id: goodHtml.id,
        content: "   ",
      }),
    /must not be empty/i,
  );

  // HTML artifact and export both include compiled Tailwind CSS
  const htmlPage = await (await fetch(`${env.url}/a/${goodHtml.id}`)).text();
  assert.match(htmlPage, /<style id="__pair_tw__">/);
  assert.match(htmlPage, /\.bg-card\{background-color:var\(--card\)\}/);

  const exportedHtml = await (
    await fetch(`${env.url}/api/artifacts/${goodHtml.id}/export`)
  ).text();
  assert.match(exportedHtml, /<style id="__pair_tw__">/);
  assert.match(exportedHtml, /\.p-6\{/);

  // TSX artifact serves <style id="__pair_tw__"> after kit.css & __pair_user_theme__, plus radix.js in importmap
  const tsxCreate = await fetch(`${env.url}/api/artifacts`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      id: "tsx-tw",
      title: "TSX Tailwind + Radix",
      kind: "tsx",
      content: `
        import { Card, Page } from "@/ui";
        import { Switch } from "@/ui/radix";
        export default function App() {
          return <Page title="Demo"><Card className="p-8 bg-card"><Switch label="Enabled" /></Card></Page>;
        }
      `,
    }),
  });
  assert.equal(tsxCreate.status, 201);
  const tsxHtml = await (await fetch(`${env.url}/a/tsx-tw`)).text();
  const kitIdx = tsxHtml.indexOf("kit.css");
  const themeIdx = tsxHtml.indexOf('id="__pair_user_theme__"');
  const twIdx = tsxHtml.indexOf('id="__pair_tw__"');
  assert.ok(kitIdx > 0 && themeIdx > kitIdx && twIdx > themeIdx);
  assert.match(tsxHtml, /\.p-8\{/);
  assert.match(tsxHtml, /"@\/ui\/radix":"\/__pair\/vendor\/radix\.js"/);
  assert.match(
    tsxHtml,
    /"@ryansaxe\/pair-ui\/radix":"\/__pair\/vendor\/radix\.js"/,
  );

  const radixRes = await fetch(`${env.url}/__pair/vendor/radix.js`);
  assert.equal(radixRes.status, 200);
  assert.match(
    radixRes.headers.get("content-type") ?? "",
    /application\/javascript/,
  );

  // attach_url proxy never injects Tailwind or pair theme tokens
  const upstream = http.createServer((_req, res) => {
    res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
    res.end(
      '<!doctype html><html><head><title>Up</title></head><body><div class="p-6 bg-card">Upstream</div></body></html>',
    );
  });
  await new Promise<void>((resolve) =>
    upstream.listen(0, "127.0.0.1", resolve),
  );
  t.after(
    () => new Promise<void>((resolve) => upstream.close(() => resolve())),
  );
  const addr = upstream.address();
  assert.ok(addr && typeof addr === "object");
  const attached = await handlers.attach_url({
    id: "proxy-clean",
    title: "Proxy Clean",
    url: `http://127.0.0.1:${addr.port}`,
  });
  const proxiedHtml = await (await fetch(attached.url)).text();
  assert.doesNotMatch(proxiedHtml, /id="__pair_tw__"/);
  assert.doesNotMatch(proxiedHtml, /:where\(:root\)/);
  assert.match(proxiedHtml, /Upstream/);
});

void test("pair session pages compile Tailwind CSS on full shell, AJAX view fragment, and round export", async (t) => {
  const rootDir = mkdtempSync(path.join(os.tmpdir(), "pair-session-tw-"));
  const sessions = new PairSessionStore({
    stateDir: path.join(rootDir, "state"),
  });
  const plugin = createPairPlugin({
    sessions,
    configDir: path.join(rootDir, "config"),
  });
  const server = createPairServer({
    port: 0,
    host: "127.0.0.1",
    stateDir: path.join(rootDir, "state"),
    configDir: path.join(rootDir, "config"),
    heartbeatMs: 0,
    plugins: [plugin],
  });
  const bound = await server.listen();
  t.after(async () => {
    await server.close();
    rmSync(rootDir, { recursive: true, force: true });
  });

  sessions.createSession({
    id: "tw-session",
    title: "Tailwind Session",
    pages: [
      {
        id: "overview",
        title: "Overview",
        kind: "html",
        status: "published",
        content:
          '<div class="grid grid-cols-2 gap-4 p-6 bg-card"><h1 class="text-3xl">Overview</h1></div>',
      },
      {
        id: "interactive",
        title: "Interactive",
        kind: "tsx",
        status: "published",
        content: `import { Card } from "@/ui"; export default function P() { return <Card className="p-8 border-border">Hi</Card>; }`,
      },
    ],
  });

  // Full shell render for HTML page includes compiled Tailwind CSS
  const shellHtml = await (
    await fetch(`${bound.url}/s/tw-session/p/overview`)
  ).text();
  assert.match(shellHtml, /<style id="__pair_tw__">[^<]*\.grid-cols-2\{/);

  // AJAX view fragment for TSX page returns compiled Tailwind CSS
  const fragRes = await fetch(
    `${bound.url}/api/pair/sessions/tw-session/view?view=page&page=interactive`,
  );
  assert.equal(fragRes.status, 200);
  const frag = z
    .object({ tailwindCss: z.string(), tsxModuleUrl: z.string().nullable() })
    .parse(await fragRes.json());
  assert.match(frag.tailwindCss, /\.p-8\{/);
  assert.match(frag.tailwindCss, /\.border-border\{/);

  // Agreed view returns empty tailwindCss
  const agreedRes = await fetch(
    `${bound.url}/api/pair/sessions/tw-session/view?view=agreed`,
  );
  const agreedFrag = z
    .object({ tailwindCss: z.string() })
    .parse(await agreedRes.json());
  assert.equal(agreedFrag.tailwindCss, "");

  // Round export includes compiled Tailwind CSS from published pages
  const exportHtml = await (
    await fetch(`${bound.url}/api/pair/sessions/tw-session/export?round=1`)
  ).text();
  assert.match(exportHtml, /<style id="__pair_tw__">/);
  assert.match(exportHtml, /\.grid-cols-2\{/);
  assert.match(exportHtml, /\.p-8\{/);
});

void test("TSX compiler surfaces non-blocking authoring footgun warnings across artifact and collection MCP tools", async (t) => {
  const env = await startServer(t);
  const handlers = createToolHandlers({ hub: env.server, baseUrl: env.url });

  // Clean TSX using semantic tokens, paired dark: overrides, and prose mentioning text-muted emits no warnings
  const clean = await handlers.create_artifact({
    id: "clean-tokens",
    title: "Clean Tokens",
    kind: "tsx",
    content: `
      export default function Clean() {
        const doc = "Never use text-muted or bg-white in className";
        return (
          <div className="bg-card text-foreground">
            <p className="text-muted-foreground">{doc}</p>
            <div className="bg-white dark:bg-card text-black dark:text-foreground">Paired</div>
          </div>
        );
      }
    `,
  });
  assert.equal(clean.warnings, undefined);

  // Silent contrast and unmapped token traps surface warnings on create_artifact & update_artifact
  const warnedArt = await handlers.create_artifact({
    id: "warned-tokens",
    title: "Warned Tokens",
    kind: "tsx",
    content: `
      export default function Warned() {
        return (
          <div className="bg-surface bg-white">
            <p className="text-muted">First</p>
            <p className={"text-muted bg-foreground"}>Second</p>
          </div>
        );
      }
    `,
  });
  assert.ok(warnedArt.warnings && warnedArt.warnings.length >= 4);
  assert.ok(
    warnedArt.warnings.some((w) => w.includes('Class "text-muted" (2x)')),
  );
  assert.ok(
    warnedArt.warnings.some((w) => w.includes('Class "bg-foreground"')),
  );
  assert.ok(warnedArt.warnings.some((w) => w.includes('Class "bg-surface"')));
  assert.ok(warnedArt.warnings.some((w) => w.includes('Class "bg-white"')));

  const updatedArt = await handlers.update_artifact({
    id: "warned-tokens",
    content: `export default function Fixed() { return <p className="text-muted-foreground">Readable</p>; }`,
  });
  assert.equal(updatedArt.warnings, undefined);

  // Generic collections surface page-prefixed warnings on create_collection & update_collection
  const createdCol = await handlers.create_collection({
    id: "warned-col",
    title: "Warned Collection",
    pages: [
      {
        id: "overview",
        title: "Overview",
        kind: "tsx",
        status: "published",
        content: `export default function O() { return <p className="text-muted">Dim</p>; }`,
      },
    ],
  });
  assert.ok(
    createdCol.warnings?.some(
      (w) =>
        w.startsWith("[page:overview]") && w.includes("text-muted-foreground"),
    ),
  );

  const updatedCol = await handlers.update_collection({
    collectionId: "warned-col",
    pages: [
      {
        id: "overview",
        title: "Overview",
        kind: "tsx",
        status: "published",
        content: `export default function O() { return <p className="text-muted-foreground">Clear</p>; }`,
      },
    ],
  });
  assert.equal(updatedCol.warnings, undefined);

  // Structural @/ui prop mismatches are rejected as hard compile errors before writing to disk
  let uiPropError = "";
  try {
    await handlers.create_artifact({
      id: "rejected-ui-props",
      title: "Rejected UI Props",
      kind: "tsx",
      content: `
        import { Table as UiTable, DataTable, Callout, Button, Chart, Formula, Slider, Select } from "@/ui";
        export default function BadProps() {
          return (
            <div>
              <UiTable columns={[]} rows={[]} />
              <DataTable columns={[{ key: "a", label: "A" }]} data={[]} />
              <Callout variant="info" tone="warning">Note</Callout>
              <Button variant="danger">Delete</Button>
              <Chart options={{}} />
              <Formula inline parts={[]} tex={"\\frac{1}{2}"} />
              <Slider value={50} onChange={() => {}} />
              <Select options={[{ value: "", label: "All" }]} onChange={() => {}} />
            </div>
          );
        }
      `,
    });
    assert.fail("Expected structural @/ui prop mismatch to throw");
  } catch (err) {
    uiPropError = err instanceof Error ? err.message : String(err);
  }
  assert.equal(env.server.store.getArtifact("rejected-ui-props"), null);
  assert.match(uiPropError, /<Table>.*DataTable/);
  assert.match(uiPropError, /<DataTable>.*rows/);
  assert.match(uiPropError, /<DataTable>.*\{ key, header \}/);
  assert.match(uiPropError, /<Callout>.*tone/);
  assert.match(uiPropError, /<Button>.*variant="destructive"/);
  assert.match(uiPropError, /<Chart>.*option/);
  assert.match(uiPropError, /<Formula>.*inline/);
  assert.match(uiPropError, /<Formula>.*String\.raw/);
  assert.match(uiPropError, /<Slider>.*number array/);
  assert.match(uiPropError, /<Select>.*value=""/);

  // Stylistic Tailwind className contrast/unmapped token checks stay non-blocking warnings
  const classWarned = await handlers.create_artifact({
    id: "warned-class-tokens",
    title: "Warned Class Tokens",
    kind: "tsx",
    content: `
      export default function WarnedClasses() {
        return <div className="bg-white dark:border-border text-gray-800 bg-wash border-line text-ok">Check</div>;
      }
    `,
  });
  const cw = classWarned.warnings ?? [];
  assert.ok(cw.some((w) => w.includes('Class "bg-white"')));
  assert.ok(cw.some((w) => w.includes('Class "text-gray-800"')));
  assert.ok(cw.some((w) => w.includes('Class "bg-wash"')));
  assert.ok(cw.some((w) => w.includes('Class "border-line"')));
  assert.ok(cw.some((w) => w.includes('Class "text-ok"')));

  // Local custom components with matching names never trigger @/ui prop errors or warnings
  const localCustom = await handlers.create_artifact({
    id: "local-custom-table",
    title: "Local Custom Table",
    kind: "tsx",
    content: `
      function Table(_p: { columns: string[]; rows: string[] }) { return <div />; }
      function Callout(_p: { variant: string }) { return <div />; }
      export default function Custom() {
        return <><Table columns={[]} rows={[]} /><Callout variant="info" /></>;
      }
    `,
  });
  assert.equal(localCustom.warnings, undefined);
});
