import assert from "node:assert/strict";
import test from "node:test";
import type { TestContext } from "node:test";
import { chromium, webkit } from "playwright-core";
import {
  assertNoHorizontalOverflow,
  launchBrowserOrSkip,
  openOverlayPage,
  startTestHub,
} from "./test-hub.ts";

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
        <th>Service</th><th>Region</th><th>Cluster</th><th>Throughput</th>
        <th>p50 Latency</th><th>p95 Latency</th><th>p99 Latency</th>
      </tr>
    </thead>
    <tbody>
      <tr>
        <td>gateway-edge-primary</td><td>us-east-1</td><td>prod-blue-01</td>
        <td>48,200 req/s</td><td>12.4 ms</td><td>34.8 ms</td><td>89.2 ms</td>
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
  <style>h1 { font-size: 42px; }</style>
</head>
<body><h1 id="custom-h1" class="p-6">Author Styled Heading</h1></body>
</html>`;

const TSX_RADIX_AND_TW = `
import { useState } from "react";
import { Button, Card, DataTable, Dialog, Input, Page, Section, Select, Switch } from "@/ui";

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
            <Switch id="demo-switch" label="Auto-refresh" checked={enabled} onCheckedChange={setEnabled} />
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

async function setupBrowserHub(
  t: TestContext,
): Promise<{ readonly url: string }> {
  const { hub, sessions } = await startTestHub({
    prefix: "pair-tw-browser-",
    withPairPlugin: true,
    t,
  });
  assert.ok(sessions);

  for (const body of [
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
  ] as const) {
    hub.store.createArtifact(body);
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
        export default function Architecture({ data }: { data: { missing?: string } }){
          return <div style={{height:3000}}>
            <Diagram source="flowchart LR; Browser --> Hub"/>
            <Diagram source={data.missing ?? ""} />
          </div>
        }`,
      },
    ],
  });
  return { url: hub.url };
}

void test("Chrome for Testing: Tailwind v4 fragments (light/dark), full-doc zero reset, TSX Radix + Card override, touch input zoom, and pair SPA CSS swap", async (t) => {
  const { url } = await setupBrowserHub(t);
  const browser = await launchBrowserOrSkip(t, chromium);
  if (!browser) return;

  const withPage = async (
    opts: Parameters<typeof browser.newContext>[0],
    targetUrl: string,
    fn: (
      page: import("playwright-core").Page,
      errors: string[],
    ) => Promise<void>,
  ) => {
    const ctx = await browser.newContext(opts);
    try {
      const page = await ctx.newPage();
      const errors: string[] = [];
      page.on("pageerror", (err) => errors.push(err.message));
      page.on("console", (msg) => {
        if (msg.type() === "error") errors.push(msg.text());
      });
      await page.goto(targetUrl, { waitUntil: "load" });
      await fn(page, errors);
    } finally {
      await ctx.close();
    }
  };
  const desktop = { viewport: { width: 1280, height: 860 } };

  // 1. HTML fragment in light and dark mode
  await withPage(
    { ...desktop, colorScheme: "light" },
    `${url}/a/frag-tw`,
    async (page, errors) => {
      const m = await page.evaluate(() => {
        const grid = document.getElementById("tw-grid");
        const cellA = document.getElementById("tw-cell-a");
        if (!grid || !cellA) return null;
        const gs = getComputedStyle(grid);
        return {
          display: gs.display,
          cols: gs.gridTemplateColumns.split(" ").filter(Boolean).length,
          gap: gs.gap,
          padding: gs.padding,
          bg: gs.backgroundColor,
          color: getComputedStyle(cellA).color,
        };
      });
      assert.ok(m);
      assert.equal(m.display, "grid");
      assert.equal(m.cols, 2);
      assert.equal(m.gap, "16px");
      assert.equal(m.padding, "24px");
      assert.equal(m.bg, "rgb(248, 249, 251)");
      assert.notEqual(m.color, "rgb(255, 255, 255)");
      assert.deepEqual(errors, []);
    },
  );

  await withPage(
    { ...desktop, colorScheme: "dark" },
    `${url}/a/frag-tw`,
    async (page) => {
      const darkMetrics = await page.evaluate(() => {
        const grid = document.getElementById("tw-grid");
        const cellA = document.getElementById("tw-cell-a");
        return grid && cellA
          ? {
              bg: getComputedStyle(grid).backgroundColor,
              color: getComputedStyle(cellA).color,
            }
          : null;
      });
      assert.deepEqual(darkMetrics, {
        bg: "rgb(30, 30, 46)",
        color: "rgb(255, 255, 255)",
      });
    },
  );

  // 2. Full HTML doc preserves author h1 { font-size: 42px } AND applies Tailwind p-6
  await withPage(desktop, `${url}/a/full-tw`, async (page) => {
    const fullMetrics = await page.evaluate(() => {
      const h1 = document.getElementById("custom-h1");
      if (!h1) return null;
      const cs = getComputedStyle(h1);
      return {
        fontSize: cs.fontSize,
        padding: cs.padding,
        hasAuthorClass:
          document.documentElement.classList.contains("author-doc"),
        preset: document.documentElement.dataset.themePreset,
      };
    });
    assert.deepEqual(fullMetrics, {
      fontSize: "42px",
      padding: "24px",
      hasAuthorClass: true,
      preset: "catppuccin",
    });
  });

  // 3. TSX artifact with Radix Dialog/Select/Switch + DataTable + Input + Card p-8 override
  await withPage(
    { ...desktop, colorScheme: "light" },
    `${url}/a/tsx-radix`,
    async (page, errors) => {
      await page.waitForSelector("#demo-input");
      await page.waitForSelector("#demo-switch");
      assert.equal(
        await page
          .locator(".pk-card")
          .first()
          .evaluate((el) => getComputedStyle(el).padding),
        "32px",
      );
      assert.equal(await page.locator("#switch-state").textContent(), "OFF");
      await page.locator("#demo-switch").click();
      assert.equal(await page.locator("#switch-state").textContent(), "ON");
      assert.equal(
        await page.locator("#demo-switch").getAttribute("aria-checked"),
        "true",
      );

      await page.getByRole("button", { name: "Open Modal" }).click();
      await page.waitForSelector('[role="dialog"]');
      assert.equal(
        await page.locator("#dialog-body-text").textContent(),
        "Dialog body rendered cleanly.",
      );
      await page.keyboard.press("Escape");
      await page.waitForSelector('[role="dialog"]', { state: "detached" });

      const tableText = (await page.locator("table").textContent()) ?? "";
      assert.match(tableText, /Tailwind JIT/);
      assert.match(tableText, /Radix Primitives/);
      assert.deepEqual(errors, []);
    },
  );

  // 4. Touch/mobile viewport keeps Input & DataTable search >= 16px and wide bare <table> within 375px
  await withPage(
    { viewport: { width: 375, height: 812 }, hasTouch: true, isMobile: true },
    `${url}/a/tsx-radix`,
    async (page) => {
      await page.waitForSelector("#demo-input");
      await page.waitForSelector(".pk-table-search");
      const inputFontPx = await page
        .locator("#demo-input")
        .evaluate((el) => Number.parseFloat(getComputedStyle(el).fontSize));
      const tableSearchFontPx = await page
        .locator(".pk-table-search")
        .evaluate((el) => Number.parseFloat(getComputedStyle(el).fontSize));
      assert.ok(inputFontPx >= 16);
      assert.ok(tableSearchFontPx >= 16);

      await page.goto(`${url}/a/wide-table-frag`, { waitUntil: "load" });
      await assertNoHorizontalOverflow(page, "wide-table-frag 375px");
    },
  );

  // 5. pair session SPA navigation swaps #__pair_tw__ dynamically
  await withPage(desktop, `${url}/s/spa-tw/p/p1`, async (page) => {
    assert.equal(
      await page
        .locator("#spa-box-1")
        .evaluate((el) => getComputedStyle(el).padding),
      "24px",
    );
    await page.locator('.pair-nav-item[data-page-id="p2"]').click();
    await page.waitForSelector("#spa-box-2");
    assert.equal(
      await page
        .locator("#spa-box-2")
        .evaluate((el) => getComputedStyle(el).padding),
      "40px",
    );
  });
});

void test("Playwright WebKit (375px touch): TSX Radix + Tailwind Input >= 16px with zero errors", async (t) => {
  const { url } = await setupBrowserHub(t);
  const opened = await openOverlayPage(t, {
    engine: webkit,
    url: `${url}/a/tsx-radix`,
    contextOptions: {
      viewport: { width: 375, height: 812 },
      hasTouch: true,
      colorScheme: "dark",
    },
    waitForDock: false,
  });
  if (!opened) return;
  const { page, errors } = opened;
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
  const browser = await launchBrowserOrSkip(t, webkit);
  if (!browser) return;
  const page = await browser.newPage({
    viewport: { width: 390, height: 844 },
    hasTouch: true,
    isMobile: true,
  });
  page.setDefaultTimeout(5000);
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.goto(`${url}/s/spa-tw/p/p1`);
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
  await page.evaluate(() => window.scrollTo(0, 620));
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
  const readScrollY = () => page.evaluate(() => Math.round(window.scrollY));
  assert.equal(await readScrollY(), 0);
  await page.evaluate(() => window.scrollTo(0, 940));
  await page.locator('[data-act="action:pair-sidebar"]').tap();
  await goTo("p1");
  await page.locator("#spa-box-1").waitFor();
  await page.evaluate(() => window.scrollTo(0, 1280));
  await page.goBack();
  await page.locator("figure svg").first().waitFor();
  assert.equal(await readScrollY(), 940);
  await page.goBack();
  await page.locator("#spa-box-1").waitFor();
  assert.equal(await readScrollY(), 620);
  await page.goForward();
  await page.locator("figure svg").first().waitFor();
  assert.equal(await readScrollY(), 940);
  await page.goForward();
  await page.locator("#spa-box-1").waitFor();
  assert.equal(await readScrollY(), 1280);
  assert.deepEqual(errors, []);
});

void test("Diagram renders Mermaid as SVG and explains a missing source on an untyped TSX page", async (t) => {
  const { url } = await setupBrowserHub(t);
  const opened = await openOverlayPage(t, {
    engine: chromium,
    url: `${url}/s/spa-tw/p/p3`,
    waitForDock: false,
  });
  if (!opened) return;
  const { page } = opened;
  const figures = page.locator('figure[data-diagram="mermaid"]');
  await figures.first().locator("svg").first().waitFor();
  assert.match(await figures.first().innerText(), /Browser/);
  await figures.last().locator("pre").waitFor();
  assert.match(
    await figures.last().innerText(),
    /Diagram requires a non-empty source string/,
  );
});
