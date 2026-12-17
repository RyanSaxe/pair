import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import type { TestContext } from "node:test";
import { chromium, webkit } from "playwright-core";
import {
  PairSessionStore,
  createPairPlugin,
} from "../../packages/pair/src/index.ts";
import { createPairServer } from "../../packages/server/src/index.ts";

const FRAGMENT_HTML = `
<div id="tw-grid" class="bg-card grid grid-cols-2 gap-4 p-6">
  <div id="tw-cell-a" class="text-foreground dark:text-white">Cell A</div>
  <div id="tw-cell-b" class="text-muted-foreground">Cell B</div>
</div>
`;

const WIDE_TABLE_FRAGMENT_HTML = `
<main>
  <h1>Wide Metrics Table</h1>
  <table id="wide-bare-table">
    <thead>
      <tr>
        <th>Service</th>
        <th>Region</th>
        <th>Cluster</th>
        <th>Throughput</th>
        <th>p50 Latency</th>
        <th>p95 Latency</th>
        <th>p99 Latency</th>
      </tr>
    </thead>
    <tbody>
      <tr>
        <td>gateway-edge-primary</td>
        <td>us-east-1</td>
        <td>prod-blue-01</td>
        <td>48,200 req/s</td>
        <td>12.4 ms</td>
        <td>34.8 ms</td>
        <td>89.2 ms</td>
      </tr>
    </tbody>
  </table>
</main>
`;

const FULL_DOC_HTML = `<!doctype html>
<html lang="en" class="author-doc">
<head>
  <meta charset="utf-8" />
  <title>Zero Reset Full Doc</title>
  <style>
    h1 { font-size: 42px; }
  </style>
</head>
<body>
  <h1 id="custom-h1" class="p-6">Author Styled Heading</h1>
</body>
</html>`;

const TSX_RADIX_AND_TW = `
import { useState } from "react";
import {
  Button,
  Card,
  DataTable,
  Dialog,
  Input,
  Page,
  Section,
  Select,
  Switch,
} from "@/ui";

const ROWS = [
  { id: "r1", name: "Tailwind JIT", status: "Ready", ms: 2 },
  { id: "r2", name: "Radix Primitives", status: "Ready", ms: 4 },
];

export default function TailwindRadixDemo() {
  const [enabled, setEnabled] = useState(false);
  const [preset, setPreset] = useState("catppuccin");

  return (
    <Page title="Tailwind + Radix Demo">
      <Section title="Tailwind Override & Inputs">
        <Card className="p-8" title="Padded Card">
          <div id="demo-card-marker" className="grid grid-cols-2 gap-4">
            <Input id="demo-input" label="Search query" placeholder="Type here" />
            <Select
              label="Preset"
              value={preset}
              onValueChange={setPreset}
              options={[
                { value: "catppuccin", label: "Catppuccin" },
                { value: "tokyo-night", label: "Tokyo Night" },
              ]}
            />
          </div>
          <div className="mt-4 flex items-center gap-4">
            <Switch
              id="demo-switch"
              label="Auto-refresh"
              checked={enabled}
              onCheckedChange={setEnabled}
            />
            <span id="switch-state">{enabled ? "ON" : "OFF"}</span>
            <Dialog
              trigger={<Button variant="primary">Open Modal</Button>}
              title="Radix Dialog Title"
              description="Accessible modal from lazy-loaded radix.js"
            >
              <p id="dialog-body-text">Dialog body rendered cleanly.</p>
            </Dialog>
          </div>
        </Card>
      </Section>
      <Section title="DataTable">
        <DataTable
          searchable
          sortable
          rowKey="id"
          rows={ROWS}
          columns={[
            { key: "name", header: "Feature" },
            { key: "status", header: "Status" },
            { key: "ms", header: "Latency (ms)", align: "right" },
          ]}
        />
      </Section>
    </Page>
  );
}
`;

async function setupBrowserHub(t: TestContext): Promise<{
  readonly url: string;
}> {
  const dir = mkdtempSync(path.join(os.tmpdir(), "pair-tw-browser-"));
  const stateDir = path.join(dir, "state");
  const configDir = path.join(dir, "config");
  const sessions = new PairSessionStore({ stateDir });
  const plugin = createPairPlugin({ sessions, configDir });
  const hub = createPairServer({
    port: 0,
    host: "127.0.0.1",
    stateDir,
    configDir,
    heartbeatMs: 0,
    plugins: [plugin],
  });
  await hub.listen();
  t.after(async () => {
    await hub.close();
    rmSync(dir, { recursive: true, force: true });
  });

  const artifacts = [
    {
      id: "frag-tw",
      title: "Fragment TW",
      kind: "html",
      content: FRAGMENT_HTML,
    },
    {
      id: "full-tw",
      title: "Full Doc TW",
      kind: "html",
      content: FULL_DOC_HTML,
    },
    {
      id: "tsx-radix",
      title: "TSX Radix",
      kind: "tsx",
      content: TSX_RADIX_AND_TW,
    },
    {
      id: "wide-table-frag",
      title: "Wide Table Fragment",
      kind: "html",
      content: WIDE_TABLE_FRAGMENT_HTML,
    },
  ];
  for (const body of artifacts) {
    const res = await fetch(`${hub.url}/api/artifacts`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    });
    assert.equal(res.status, 201, `Failed creating artifact ${body.id}`);
  }

  sessions.createSession({
    id: "spa-tw",
    title: "SPA Tailwind",
    pages: [
      {
        id: "p1",
        title: "Page One",
        kind: "html",
        status: "published",
        content:
          '<div id="spa-box-1" style="height:3000px" class="p-6">One</div>',
      },
      {
        id: "p2",
        title: "Page Two",
        kind: "html",
        status: "published",
        content: '<div id="spa-box-2" class="p-10 bg-card">Two</div>',
      },
      {
        id: "p3",
        title: "Architecture",
        kind: "tsx",
        status: "published",
        content: `import {Diagram} from "@/ui";
        export default function Architecture(){
          return <div style={{height:3000}}>
            <Diagram source="flowchart LR; Browser --> Hub"/>
            <Diagram chart="flowchart LR; Invalid --> Prop"/>
          </div>
        }`,
      },
    ],
  });

  return { url: hub.url };
}

void test("Chrome for Testing: Tailwind v4 fragments (light/dark), full-doc zero reset, TSX Radix + Card override, touch input zoom, and pair SPA CSS swap", async (t) => {
  const { url } = await setupBrowserHub(t);
  const browser = await chromium.launch({ headless: true });
  t.after(async () => {
    await browser.close();
  });

  // 1. HTML fragment in light mode and dark mode
  const lightCtx = await browser.newContext({
    viewport: { width: 1280, height: 860 },
    colorScheme: "light",
  });
  const lightPage = await lightCtx.newPage();
  const lightErrors: string[] = [];
  lightPage.on("pageerror", (err) => lightErrors.push(err.message));
  lightPage.on("console", (msg) => {
    if (msg.type() === "error") lightErrors.push(msg.text());
  });

  await lightPage.goto(`${url}/a/frag-tw`, { waitUntil: "load" });
  const lightMetrics = await lightPage.evaluate(() => {
    const grid = document.getElementById("tw-grid");
    const cellA = document.getElementById("tw-cell-a");
    if (!grid || !cellA) return null;
    const gs = getComputedStyle(grid);
    const cs = getComputedStyle(cellA);
    return {
      display: gs.display,
      cols: gs.gridTemplateColumns.split(" ").filter(Boolean).length,
      gap: gs.gap,
      padding: gs.padding,
      bg: gs.backgroundColor,
      color: cs.color,
    };
  });
  assert.ok(lightMetrics);
  assert.equal(lightMetrics.display, "grid");
  assert.equal(lightMetrics.cols, 2);
  assert.equal(lightMetrics.gap, "16px");
  assert.equal(lightMetrics.padding, "24px");
  assert.equal(lightMetrics.bg, "rgb(248, 249, 251)");
  assert.notEqual(lightMetrics.color, "rgb(255, 255, 255)");
  assert.deepEqual(lightErrors, []);
  await lightCtx.close();

  const darkCtx = await browser.newContext({
    viewport: { width: 1280, height: 860 },
    colorScheme: "dark",
  });
  const darkPage = await darkCtx.newPage();
  await darkPage.goto(`${url}/a/frag-tw`, { waitUntil: "load" });
  const darkMetrics = await darkPage.evaluate(() => {
    const grid = document.getElementById("tw-grid");
    const cellA = document.getElementById("tw-cell-a");
    if (!grid || !cellA) return null;
    return {
      bg: getComputedStyle(grid).backgroundColor,
      color: getComputedStyle(cellA).color,
    };
  });
  assert.ok(darkMetrics);
  assert.equal(darkMetrics.bg, "rgb(30, 30, 46)");
  assert.equal(darkMetrics.color, "rgb(255, 255, 255)");
  await darkCtx.close();

  // 2. Full HTML doc preserves author h1 { font-size: 42px } AND applies Tailwind p-6
  const fullCtx = await browser.newContext({
    viewport: { width: 1280, height: 860 },
  });
  const fullPage = await fullCtx.newPage();
  await fullPage.goto(`${url}/a/full-tw`, { waitUntil: "load" });
  const fullMetrics = await fullPage.evaluate(() => {
    const h1 = document.getElementById("custom-h1");
    if (!h1) return null;
    const cs = getComputedStyle(h1);
    return {
      fontSize: cs.fontSize,
      padding: cs.padding,
      hasAuthorClass: document.documentElement.classList.contains("author-doc"),
      preset: document.documentElement.dataset.themePreset,
    };
  });
  assert.ok(fullMetrics);
  assert.equal(fullMetrics.fontSize, "42px");
  assert.equal(fullMetrics.padding, "24px");
  assert.equal(fullMetrics.hasAuthorClass, true);
  assert.equal(fullMetrics.preset, "catppuccin");
  await fullCtx.close();

  // 3. TSX artifact with Radix Dialog/Select/Switch + DataTable + Input + Card p-8 override
  const tsxCtx = await browser.newContext({
    viewport: { width: 1280, height: 860 },
    colorScheme: "light",
  });
  const tsxPage = await tsxCtx.newPage();
  const tsxErrors: string[] = [];
  tsxPage.on("pageerror", (err) => tsxErrors.push(err.message));
  tsxPage.on("console", (msg) => {
    if (msg.type() === "error") tsxErrors.push(msg.text());
  });

  await tsxPage.goto(`${url}/a/tsx-radix`, { waitUntil: "load" });
  await tsxPage.waitForSelector("#demo-input");
  await tsxPage.waitForSelector("#demo-switch");

  // Card with className="p-8" computes 32px padding over .pk-card default
  const cardPadding = await tsxPage.evaluate(() => {
    const card = document.querySelector(".pk-card");
    return card ? getComputedStyle(card).padding : null;
  });
  assert.equal(cardPadding, "32px");

  // Toggle Radix Switch
  assert.equal(await tsxPage.locator("#switch-state").textContent(), "OFF");
  await tsxPage.locator("#demo-switch").click();
  assert.equal(await tsxPage.locator("#switch-state").textContent(), "ON");
  assert.equal(
    await tsxPage.locator("#demo-switch").getAttribute("aria-checked"),
    "true",
  );

  // Open Radix Dialog on click
  await tsxPage.getByRole("button", { name: "Open Modal" }).click();
  await tsxPage.waitForSelector('[role="dialog"]');
  const dialogText = await tsxPage.locator("#dialog-body-text").textContent();
  assert.equal(dialogText, "Dialog body rendered cleanly.");
  await tsxPage.keyboard.press("Escape");
  await tsxPage.waitForSelector('[role="dialog"]', { state: "detached" });

  // DataTable rendered both rows
  const tableText = await tsxPage.locator("table").textContent();
  assert.match(tableText ?? "", /Tailwind JIT/);
  assert.match(tableText ?? "", /Radix Primitives/);
  assert.deepEqual(
    tsxErrors,
    [],
    `Console/page errors: ${tsxErrors.join("; ")}`,
  );
  await tsxCtx.close();

  // 4. Touch/mobile viewport keeps Input & DataTable search font-size >= 16px
  //    and prevents wide bare <table> HTML fragments from overflowing 375px
  const touchCtx = await browser.newContext({
    viewport: { width: 375, height: 812 },
    hasTouch: true,
    isMobile: true,
  });
  const touchPage = await touchCtx.newPage();
  await touchPage.goto(`${url}/a/tsx-radix`, { waitUntil: "load" });
  await touchPage.waitForSelector("#demo-input");
  await touchPage.waitForSelector(".pk-table-search");
  const touchFonts = await touchPage.evaluate(() => {
    const input = document.getElementById("demo-input");
    const search = document.querySelector(".pk-table-search");
    return {
      inputFontPx: input
        ? Number.parseFloat(getComputedStyle(input).fontSize)
        : 0,
      tableSearchFontPx: search
        ? Number.parseFloat(getComputedStyle(search).fontSize)
        : 0,
    };
  });
  assert.ok(
    touchFonts.inputFontPx >= 16,
    `Expected touch Input font-size >= 16px, got ${touchFonts.inputFontPx}px`,
  );
  assert.ok(
    touchFonts.tableSearchFontPx >= 16,
    `Expected DataTable search font-size >= 16px, got ${touchFonts.tableSearchFontPx}px`,
  );

  await touchPage.goto(`${url}/a/wide-table-frag`, { waitUntil: "load" });
  const wideTableMobile = await touchPage.evaluate(() => ({
    scrollWidth: document.documentElement.scrollWidth,
    innerWidth: window.innerWidth,
  }));
  assert.ok(
    wideTableMobile.scrollWidth <= wideTableMobile.innerWidth,
    `Expected wide bare table fragment not to overflow 375px (${wideTableMobile.scrollWidth} > ${wideTableMobile.innerWidth})`,
  );
  await touchCtx.close();

  // 5. pair session SPA navigation swaps #__pair_tw__ dynamically
  const spaCtx = await browser.newContext({
    viewport: { width: 1280, height: 860 },
  });
  const spaPage = await spaCtx.newPage();
  await spaPage.goto(`${url}/s/spa-tw/p/p1`, { waitUntil: "load" });
  const pad1 = await spaPage.evaluate(() => {
    const el = document.getElementById("spa-box-1");
    return el ? getComputedStyle(el).padding : null;
  });
  assert.equal(pad1, "24px");
  await spaPage.locator('.pair-nav-item[data-page-id="p2"]').click();
  await spaPage.waitForSelector("#spa-box-2");
  const pad2 = await spaPage.evaluate(() => {
    const el = document.getElementById("spa-box-2");
    return el ? getComputedStyle(el).padding : null;
  });
  assert.equal(pad2, "40px");
  await spaCtx.close();
});

void test("Playwright WebKit (375px touch): TSX Radix + Tailwind Input >= 16px with zero errors", async (t) => {
  const { url } = await setupBrowserHub(t);

  let browser;
  try {
    browser = await webkit.launch({ headless: true });
  } catch (err) {
    if (process.env.CI) throw err;
    t.skip("Playwright WebKit is not installed locally");
    return;
  }
  t.after(async () => {
    await browser.close();
  });

  const context = await browser.newContext({
    viewport: { width: 375, height: 812 },
    hasTouch: true,
    colorScheme: "dark",
  });
  const page = await context.newPage();
  const errors: string[] = [];
  page.on("pageerror", (err) => errors.push(err.message));

  await page.goto(`${url}/a/tsx-radix`, { waitUntil: "load" });
  await page.waitForSelector("#demo-input");
  await page.waitForSelector(".pk-table-search");
  const metrics = await page.evaluate(() => {
    const input = document.getElementById("demo-input");
    const search = document.querySelector(".pk-table-search");
    const card = document.querySelector(".pk-card");
    return {
      inputFontPx: input
        ? Number.parseFloat(getComputedStyle(input).fontSize)
        : 0,
      tableSearchFontPx: search
        ? Number.parseFloat(getComputedStyle(search).fontSize)
        : 0,
      cardPadding: card ? getComputedStyle(card).padding : null,
    };
  });
  assert.ok(metrics.inputFontPx >= 16);
  assert.ok(metrics.tableSearchFontPx >= 16);
  assert.equal(metrics.cardPadding, "32px");
  assert.deepEqual(errors, []);
});

void test("WebKit phone keeps the previous page during rapid switches and restores both scroll positions", async (t) => {
  const { url } = await setupBrowserHub(t);
  const browser = await webkit.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({
    viewport: { width: 390, height: 844 },
    hasTouch: true,
    isMobile: true,
  });
  page.setDefaultTimeout(5000);
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.goto(url + "/s/spa-tw/p/p1");
  const pane = page.locator(".pair-scroll");
  const goTo = (id: string) =>
    page.locator(`.pair-nav-item[data-page-id="${id}"]`).tap();
  const slow = Promise.withResolvers<void>();
  const imports = Promise.withResolvers<void>();
  await page.route("**/view?*page=p2*", async (route) => {
    await slow.promise;
    await route.continue();
  });
  await page.route("**/p/p3/module.js*", async (route) => {
    await imports.promise;
    await route.continue();
  });
  await pane.evaluate((el) => {
    el.scrollTop = 620;
  });
  await page.locator('[data-act="action:pair-sidebar"]').tap();
  const fetching = page.waitForRequest("**/view?*page=p2*");
  await goTo("p2");
  await fetching;
  const importing = page.waitForRequest("**/p/p3/module.js*");
  await goTo("p3");
  await importing;
  slow.resolve();
  assert.ok(await page.locator("#spa-box-1").isVisible());
  imports.resolve();
  await page.locator("figure svg").first().waitFor();
  assert.equal(await pane.evaluate((el) => el.scrollTop), 0);
  await pane.evaluate((el) => {
    el.scrollTop = 940;
  });
  await page.locator('[data-act="action:pair-sidebar"]').tap();
  await goTo("p1");
  await page.locator("#spa-box-1").waitFor();
  await pane.evaluate((el) => {
    el.scrollTop = 1280;
  });
  await page.goBack();
  await page.locator("figure svg").first().waitFor();
  assert.equal(await pane.evaluate((el) => el.scrollTop), 940);
  await page.goBack();
  await page.locator("#spa-box-1").waitFor();
  assert.equal(await pane.evaluate((el) => el.scrollTop), 620);
  await page.goForward();
  await page.locator("figure svg").first().waitFor();
  assert.equal(await pane.evaluate((el) => el.scrollTop), 940);
  await page.goForward();
  await page.locator("#spa-box-1").waitFor();
  assert.equal(await pane.evaluate((el) => el.scrollTop), 1280);
  assert.deepEqual(errors, []);
});

void test("Diagram renders Mermaid as SVG and explains a missing source on an untyped TSX page", async (t) => {
  const { url } = await setupBrowserHub(t);
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage();
  await page.goto(url + "/s/spa-tw/p/p3");
  const figures = page.locator('figure[data-diagram="mermaid"]');
  await figures.first().locator("svg").first().waitFor();
  assert.match(await figures.first().innerText(), /Browser/);
  await figures.last().locator("pre").waitFor();
  assert.match(
    await figures.last().innerText(),
    /Diagram requires a non-empty source string/,
  );
});
