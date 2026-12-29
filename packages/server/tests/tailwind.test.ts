import assert from "node:assert/strict";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { ThemeConfigSchema } from "@ryansaxe/pair-protocol";
import esbuild from "esbuild";
import { createToolHandlers } from "../../mcp/src/index.ts";
import {
  RADIX_VALUE_EXPORTS,
  TsxCompiler,
  compileTailwindCss,
  renderArtifactHtml,
  validateHtmlContent,
} from "../src/index.ts";
import { startHub, startUpstreamServer } from "../../../tests/helpers/hub.ts";

function createTsxCompiler(): TsxCompiler {
  return new TsxCompiler({ cdn: "off", cdnExplicit: false });
}

void test("compileTailwindCss compiles offline with semantic theme tokens, dark mode, scoped button reset, empty isolation, and fast caching", async () => {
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

  // Scoped #__pair_tsx_root__ button reset in @layer base for TSX, never for full HTML docs
  const tsxBtnCss = await compileTailwindCss(
    `export default function Actions() { return <button className="px-4 py-2 rounded-md bg-primary text-primary-foreground">Save</button>; }`,
  );
  const baseIdx = tsxBtnCss.indexOf("@layer base{");
  const utilIdx = tsxBtnCss.indexOf("@layer utilities{");
  assert.ok(baseIdx >= 0 && utilIdx > baseIdx);
  assert.match(
    tsxBtnCss,
    /:where\(#__pair_tsx_root__,\s*#__pair_reply_root__\)\s*:where\(button/,
  );
  assert.match(tsxBtnCss, /appearance:none/);

  const bareBtnCss = await compileTailwindCss(
    `export default function Bare() { return <button type="button">Plain</button>; }`,
  );
  assert.match(
    bareBtnCss,
    /:where\(#__pair_tsx_root__,\s*#__pair_reply_root__\)\s*:where\(button/,
  );

  const fullDocBtnCss = await compileTailwindCss(
    `<!doctype html><html><body><button class="p-6">Host Button</button></body></html>`,
  );
  assert.match(fullDocBtnCss, /\.p-6\{/);
  assert.doesNotMatch(fullDocBtnCss, /@layer base|#__pair_tsx_root__/);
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
  const compiler = createTsxCompiler();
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

  await compiler.compile(
    `import { Dialog, Switch } from "@/ui/radix"; export default function A() { return <Dialog trigger="Open"><Switch label="On" /></Dialog>; }`,
  );

  await assert.rejects(
    () =>
      compiler.compile(
        `import { Dialogs } from "@/ui/radix"; export default function A() { return <Dialogs />; }`,
      ),
    /Invalid @\/ui\/radix import.*"Dialogs".*did you mean "Dialog"\?/,
  );

  await assert.rejects(
    () =>
      compiler.compile(
        `import Radix from "@/ui/radix"; export default function A() { return <Radix />; }`,
      ),
    /@\/ui\/radix has no default export/,
  );
});

void test("tsx craft guards reject data-pair-ignore, stacked <Badge> strips, and badges above headings", async () => {
  const compiler = createTsxCompiler();
  const disallowedCases = [
    {
      label: "JSX string attribute",
      source: `export default function A() { return <div data-pair-ignore="1">Hidden</div>; }`,
    },
    {
      label: "JSX boolean attribute",
      source: `export default function A() { return <section data-pair-ignore>Hidden</section>; }`,
    },
    {
      label: "JSX spread props",
      source: `export default function A() { const p = { "data-pair-ignore": "1" }; return <div {...p}>Hidden</div>; }`,
    },
    {
      label: "imperative setAttribute",
      source: `import { useEffect, useRef } from "react"; export default function A() { const r = useRef<HTMLDivElement>(null); useEffect(() => { r.current?.setAttribute("data-pair-ignore", "1"); }, []); return <div ref={r}>Hi</div>; }`,
    },
    {
      label: "imperative dataset.pairIgnore",
      source: `import { useEffect, useRef } from "react"; export default function A() { const r = useRef<HTMLDivElement>(null); useEffect(() => { if (r.current) r.current.dataset.pairIgnore = "1"; }, []); return <div ref={r}>Hi</div>; }`,
    },
  ];
  for (const tc of disallowedCases) {
    await assert.rejects(
      () => compiler.compile(tc.source),
      /Disallowed attribute "data-pair-ignore" in author TSX/,
      `Expected rejection for ${tc.label}`,
    );
  }

  const valid = await compiler.compile(`
    import { Callout, CodeView, Formula, Page } from "@/ui";
    export default function Clean() {
      return (
        <Page title="Review Guide">
          <Callout tone="default" title="Summary">Neutral callout</Callout>
          <p>Author pages must never set data-pair-ignore on content.</p>
          <CodeView language="ts" code="const x = 1;" />
          <Formula tex="a^2 + b^2 = c^2" />
        </Page>
      );
    }
  `);
  assert.equal(valid.warnings, undefined);

  await assert.rejects(
    () =>
      compiler.compile(`
        import { Badge } from "@/ui";
        export default function Stacked() {
          return (
            <div>
              <Badge>RFC</Badge>
              <Badge tone="accent">v2</Badge>
              <h1>Architecture</h1>
            </div>
          );
        }
      `),
    /consecutive <Badge>[\s\S]*directly above/,
  );

  await assert.rejects(
    () =>
      compiler.compile(`
        import { Badge as Pill } from "@/ui";
        export default function Wrapped() {
          return (
            <main>
              <div className="flex gap-2">
                <Pill tone="ok">Ready</Pill>
              </div>
              <h2>Summary</h2>
            </main>
          );
        }
      `),
    /directly above/,
  );

  const cleanBadges = await compiler.compile(`
    import { Badge, Card, Table } from "@/ui";
    export default function CleanBadges() {
      return (
        <Card title="Services">
          <h2>Status <Badge tone="ok">Healthy</Badge></h2>
          <p>Current state: <Badge>Live</Badge></p>
          <Table>
            <tbody>
              <tr><td>API</td><td><Badge tone="ok">Up</Badge></td></tr>
              <tr><td>DB</td><td><Badge tone="warn">Degraded</Badge></td></tr>
            </tbody>
          </Table>
        </Card>
      );
    }
  `);
  assert.equal(cleanBadges.warnings, undefined);
});

void test("server routes + MCP enforce HTML validation, emit TSX/HTML Tailwind CSS, serve radix.js, and leave attach_url untouched", async (t) => {
  const env = await startHub(t, { prefix: "pair-tw-test-" });
  const handlers = createToolHandlers({ hub: env.server, baseUrl: env.url });

  await assert.rejects(
    () =>
      handlers.create_artifact({
        id: "bad-html",
        title: "Bad HTML",
        kind: "html",
        content: "<h1>Broken</h1><script>console.log(1)",
      }),
    /unclosed <script>/i,
  );
  assert.equal(env.server.store.getArtifact("bad-html"), null);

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

  const htmlPage = await (await fetch(`${env.url}/a/${goodHtml.id}`)).text();
  assert.match(htmlPage, /<style id="__pair_tw__">/);
  assert.match(htmlPage, /\.bg-card\{background-color:var\(--card\)\}/);

  const exportedHtml = await (
    await fetch(`${env.url}/api/artifacts/${goodHtml.id}/export`)
  ).text();
  assert.match(exportedHtml, /<style id="__pair_tw__">/);
  assert.match(exportedHtml, /\.p-6\{/);

  await handlers.create_artifact({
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
  });
  const tsxHtml = await (await fetch(`${env.url}/a/tsx-tw`)).text();
  const kitIdx = tsxHtml.indexOf("kit.css");
  const themeIdx = tsxHtml.indexOf('id="__pair_user_theme__"');
  const twIdx = tsxHtml.indexOf('id="__pair_tw__"');
  assert.ok(kitIdx > 0 && themeIdx > kitIdx && twIdx > themeIdx);
  assert.match(tsxHtml, /\.p-8\{/);
  assert.match(
    tsxHtml,
    /"@\/ui\/radix":"\/__pair\/vendor\/radix\.js(?:\?v=[a-f0-9]+)?"/,
  );
  assert.match(
    tsxHtml,
    /"@ryansaxe\/pair-ui\/radix":"\/__pair\/vendor\/radix\.js(?:\?v=[a-f0-9]+)?"/,
  );

  const radixRes = await fetch(`${env.url}/__pair/vendor/radix.js`);
  assert.equal(radixRes.status, 200);
  assert.match(
    radixRes.headers.get("content-type") ?? "",
    /application\/javascript/,
  );

  const upstream = await startUpstreamServer(t, (_req, res) => {
    res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
    res.end(
      '<!doctype html><html><head><title>Up</title></head><body><div class="p-6 bg-card">Upstream</div></body></html>',
    );
  });
  const attached = await handlers.attach_url({
    id: "proxy-clean",
    title: "Proxy Clean",
    url: upstream.url,
  });
  const proxiedHtml = await (await fetch(attached.url)).text();
  assert.doesNotMatch(proxiedHtml, /id="__pair_tw__"/);
  assert.doesNotMatch(proxiedHtml, /:where\(:root\)/);
  assert.match(proxiedHtml, /Upstream/);
});

void test("TSX compiler surfaces non-blocking authoring footgun warnings across artifact and collection MCP tools", async (t) => {
  const env = await startHub(t, { prefix: "pair-tw-warn-" });
  const handlers = createToolHandlers({ hub: env.server, baseUrl: env.url });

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

  const warnedArt = await handlers.create_artifact({
    id: "warned-tokens",
    title: "Warned Tokens",
    kind: "tsx",
    content: `
      export default function Warned() {
        return (
          <div className="bg-white">
            <p className="text-muted">First</p>
            <p className={"text-muted bg-foreground"}>Second</p>
          </div>
        );
      }
    `,
  });
  assert.ok(warnedArt.warnings && warnedArt.warnings.length >= 3);
  assert.ok(
    warnedArt.warnings.some((w) => w.includes('Class "text-muted" (2x)')),
  );
  assert.ok(
    warnedArt.warnings.some((w) => w.includes('Class "bg-foreground"')),
  );
  assert.ok(warnedArt.warnings.some((w) => w.includes('Class "bg-white"')));

  await assert.rejects(
    () =>
      handlers.create_artifact({
        id: "unmapped-tokens",
        title: "Unmapped Tokens",
        kind: "tsx",
        content: `
          export default function Unmapped() {
            return <div className="bg-surface bg-wash border-line text-ok">Broken</div>;
          }
        `,
      }),
    /Class "bg-surface"[\s\S]*Class "bg-wash"[\s\S]*Class "border-line"[\s\S]*Class "text-ok"/,
  );
  assert.equal(env.server.store.getArtifact("unmapped-tokens"), null);

  const updatedArt = await handlers.update_artifact({
    id: "warned-tokens",
    content: `export default function Fixed() { return <p className="text-muted-foreground">Readable</p>; }`,
  });
  assert.equal(updatedArt.warnings, undefined);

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
        import { Table as UiTable, DataTable, Badge, Callout, Button, Card, Chart, Checklist, Decision, Formula, Slider, Select } from "@/ui";
        export default function BadProps() {
          return (
            <div>
              <UiTable columns={[]} rows={[]} />
              <DataTable columns={[{ key: "a", label: "A" }]} data={[]} />
              <Badge variant="info">Tag</Badge>
              <Callout type="warn" variant="info" tone="warning">Note</Callout>
              <Button variant="danger">Delete</Button>
              <Card class="p-4">Hi</Card>
              <Decision id="d1" title="Choose" options={[]} />
              <Checklist id="c1" title="Steps" items={[]} />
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
  assert.match(uiPropError, /<Badge> uses tone=/);
  assert.match(uiPropError, /<Callout>.*tone/);
  assert.match(uiPropError, /<Button>.*variant="destructive"/);
  assert.match(uiPropError, /<Card> ignores "class"/);
  assert.match(uiPropError, /<Decision> uses "label"/);
  assert.match(uiPropError, /<Checklist> uses "label"/);
  assert.match(uiPropError, /<Chart>.*option/);
  assert.match(uiPropError, /<Formula>.*inline/);
  assert.match(uiPropError, /<Formula>.*String\.raw/);
  assert.match(uiPropError, /<Slider>.*number array/);
  assert.match(uiPropError, /<Select>.*value=""/);

  const classWarned = await handlers.create_artifact({
    id: "warned-class-tokens",
    title: "Warned Class Tokens",
    kind: "tsx",
    content: `
      export default function WarnedClasses() {
        return <div className="bg-white dark:border-border text-gray-800">Check</div>;
      }
    `,
  });
  const cw = classWarned.warnings ?? [];
  assert.ok(cw.some((w) => w.includes('Class "bg-white"')));
  assert.ok(cw.some((w) => w.includes('Class "text-gray-800"')));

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

void test("TSX compiler validates Decision/Checklist/Formula contracts, Pele Mermaid syntax, TSX-as-HTML, and empty published pages before storing v1", async (t) => {
  const env = await startHub(t, { prefix: "pair-drifts-test-" });
  const handlers = createToolHandlers({ hub: env.server, baseUrl: env.url });

  // Decision: reject missing value/id and reject defaultValue
  await assert.rejects(
    () =>
      handlers.create_artifact({
        id: "bad-decision",
        title: "Bad Decision",
        kind: "tsx",
        content: `
          import { Decision } from "@/ui";
          export default function D() {
            return (
              <Decision
                id="retry"
                label="Retry policy"
                defaultValue="fast"
                options={[{ label: "Fast" }, { value: "   ", label: "Blank" }]}
              />
            );
          }
        `,
      }),
    /must not pass "defaultValue"[\s\S]*non-empty "value" \(or "id"\)[\s\S]*option "value" must be a non-empty string/,
  );
  assert.equal(env.server.store.getArtifact("bad-decision"), null);

  // Checklist: reject value used instead of id and missing/empty id
  await assert.rejects(
    () =>
      handlers.create_artifact({
        id: "bad-checklist",
        title: "Bad Checklist",
        kind: "tsx",
        content: `
          import { Checklist } from "@/ui";
          export default function C() {
            return (
              <Checklist
                id="rollout"
                label="Rollout"
                items={[{ value: "a", label: "Wrong key" }, { id: "", label: "Empty" }]}
              />
            );
          }
        `,
      }),
    /require "id" \(non-empty string\), not "value"[\s\S]*item "id" must be a non-empty string/,
  );

  // Formula: reject >6 parts, invalid part id regex, duplicate part id, unmatched \part{id}, and missing parts prop
  await assert.rejects(
    () =>
      handlers.create_artifact({
        id: "bad-formula-parts",
        title: "Bad Formula",
        kind: "tsx",
        content:
          String.raw`
          import { Formula } from "@/ui";
          export default function F() {
            return (
              <>
                <Formula
                  tex={String.raw` +
          "`\\part{a}{A} + \\part{ghost}{G}`" +
          String.raw`}
                  parts={[
                    { id: "a", symbol: "A", label: "A", text: "first" },
                    { id: "a", symbol: "A2", label: "Dup", text: "dup" },
                    { id: "bad id", symbol: "B", label: "Bad", text: "bad" },
                    { id: "p4", symbol: "C", label: "C", text: "c" },
                    { id: "p5", symbol: "D", label: "D", text: "d" },
                    { id: "p6", symbol: "E", label: "E", text: "e" },
                    { id: "p7", symbol: "F", label: "F", text: "f" },
                  ]}
                />
                <Formula tex="\part{orphan}{X}" />
              </>
            );
          }
        `,
      }),
    /at most 6 annotated parts[\s\S]*duplicate part id "a"[\s\S]*part id "bad id" is invalid[\s\S]*\\part\{ghost\}[\s\S]*\\part\{orphan\}[\s\S]*without a "parts" prop/,
  );

  // Valid Formula with matching \part{id} and valid Diagram compile cleanly
  const validVisuals = await handlers.create_artifact({
    id: "valid-visuals",
    title: "Valid Visuals",
    kind: "tsx",
    content: [
      'import { Callout, Checklist, Decision, Diagram, Formula } from "@/ui";',
      'const FLOW = `flowchart LR\n  A["Client"] --> B["Hub"]`;',
      "export default function Ok() {",
      "  return (",
      "    <div>",
      '      <Callout tone="default">Neutral note</Callout>',
      '      <Decision id="db" label="DB" options={[{ id: "sqlite", label: "SQLite" }]} />',
      '      <Checklist id="steps" label="Steps" items={[{ id: "s1", label: "Migrate" }]} />',
      '      <Formula tex={String.raw`\\part{load}{L} = \\part{rate}{\\lambda}`} parts={[{ id: "load", symbol: "L", label: "Load", text: "In flight" }, { id: "rate", symbol: String.raw`\\lambda`, label: "Rate", text: "RPS" }]} />',
      "      <Diagram source={FLOW} />",
      "    </div>",
      "  );",
      "}",
    ].join("\n"),
  });
  assert.equal(validVisuals.revision, 1);

  // Pele rejects invalid static Mermaid syntax (inline and const binding) before storing v1
  await assert.rejects(
    () =>
      handlers.create_artifact({
        id: "bad-mermaid-inline",
        title: "Bad Mermaid",
        kind: "tsx",
        content: [
          'import { Diagram } from "@/ui";',
          "export default function D() {",
          '  return <Diagram source={"flowchart LR\\n  A --> --> B"} />;',
          "}",
        ].join("\n"),
      }),
    /Invalid <Diagram> Mermaid syntax/i,
  );
  assert.equal(env.server.store.getArtifact("bad-mermaid-inline"), null);

  await assert.rejects(
    () =>
      handlers.create_artifact({
        id: "bad-mermaid-const",
        title: "Bad Mermaid Const",
        kind: "tsx",
        content: [
          'import { Diagram } from "@/ui";',
          'const BAD = "not a real mermaid header\\nfoo bar";',
          "export default function D() { return <Diagram source={BAD} />; }",
        ].join("\n"),
      }),
    /Invalid <Diagram> Mermaid syntax/i,
  );

  // TSX syntax passed with kind: "html" is rejected everywhere, while HTML code examples pass
  const tsxAsHtml =
    'import { Page } from "@/ui";\nexport default function Oops() { return <Page title="Hi" />; }';
  await assert.rejects(
    () =>
      handlers.create_artifact({
        id: "tsx-in-html",
        title: "TSX in HTML",
        kind: "html",
        content: tsxAsHtml,
      }),
    /Pass kind: "tsx" instead of kind: "html"/,
  );
  await assert.rejects(
    () =>
      handlers.create_collection({
        id: "tsx-in-col-html",
        title: "TSX in Collection HTML",
        pages: [{ id: "p1", title: "Page", kind: "html", content: tsxAsHtml }],
      }),
    /Pass kind: "tsx" instead of kind: "html"/,
  );
  validateHtmlContent(
    '<!doctype html><html><body><pre><code>import { Page } from "@/ui";\nexport default function Demo() {}</code></pre><script type="module">import { x } from "react";</script></body></html>',
  );

  // Empty published pages are rejected on create_collection / update_collection while pending/started pass
  await assert.rejects(
    () =>
      handlers.create_collection({
        id: "empty-pub-col",
        title: "Empty Published",
        pages: [
          { id: "p1", title: "Blank", status: "published", content: "  " },
        ],
      }),
    /status "published" with empty content/i,
  );
  const draftCol = await handlers.create_collection({
    id: "draft-ok-col",
    title: "Draft Allowed",
    pages: [{ id: "p1", title: "Pending", status: "pending", content: "" }],
  });
  await assert.rejects(
    () =>
      handlers.update_collection({
        collectionId: draftCol.id,
        pages: [{ id: "p1", title: "Blank", status: "published", content: "" }],
      }),
    /status "published" with empty content/i,
  );
});
