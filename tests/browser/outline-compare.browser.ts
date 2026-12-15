import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import type { Page } from "playwright-core";
import { chromium } from "playwright-core";
import { createToolHandlers } from "../../packages/mcp/src/index.ts";
import {
  PairSessionStore,
  createPairPlugin,
} from "../../packages/pair/src/index.ts";
import { createPairServer } from "../../packages/server/src/index.ts";

interface TestFixture {
  readonly dir: string;
  readonly hubUrl: string;
  readonly collectionId: string;
  readonly soloMultiRevId: string;
  readonly soloSingleRevId: string;
  readonly pairSessionId: string;
  readonly close: () => Promise<void>;
}

const OVERVIEW_V1 = `<article>
  <h1 data-b="h1">Rate Limiter RFC</h1>
  <p data-b="lead">Token bucket per tenant with 100 requests per second burst.</p>
  <p data-b="store">State lives in local memory with 60 second TTL.</p>
</article>`;

const OVERVIEW_V2 = `<article>
  <h1 data-b="h1">Rate Limiter RFC</h1>
  <p data-b="lead">Sliding window per tenant with 250 requests per second burst.</p>
  <p data-b="store">State lives in Redis cluster with 30 second TTL.</p>
  <p data-b="extra">Edge nodes sync counters every 500 milliseconds.</p>
</article>`;

const BENCHMARKS_V1 = `<article>
  <h1 data-b="bh">Benchmarks</h1>
  <p data-b="bp">One edge node checks 48,000 requests per second at 0.4ms median.</p>
</article>`;

async function createTestFixture(): Promise<TestFixture> {
  const dir = mkdtempSync(path.join(os.tmpdir(), "pair-v1-outline-compare-"));
  const stateDir = path.join(dir, "state");
  const configDir = path.join(dir, "config");
  const sessions = new PairSessionStore({ stateDir });
  const plugin = createPairPlugin({ sessions });

  const hub = createPairServer({
    port: 0,
    host: "127.0.0.1",
    stateDir,
    configDir,
    heartbeatMs: 0,
    plugins: [plugin],
    loadSettingsPlugins: false,
  });
  plugin.attachServer(hub);
  await hub.listen();

  const tools = createToolHandlers({ hub });

  await tools.create_collection({
    id: "rfc-col",
    title: "Rate Limiter Design",
    pages: [
      {
        id: "overview",
        title: "Overview",
        kind: "html",
        content: OVERVIEW_V1,
      },
      {
        id: "benchmarks",
        title: "Benchmarks",
        kind: "html",
        content: BENCHMARKS_V1,
      },
    ],
  });
  const col = hub.store.getCollection("rfc-col");
  const overviewArtId = col?.pages.find((p) => p.id === "overview")?.artifactId;
  assert.ok(overviewArtId, "overview backing artifact must exist");
  await tools.update_artifact({
    id: overviewArtId,
    title: "Overview",
    content: OVERVIEW_V2,
    summary: "Switch to sliding window and Redis",
  });

  await tools.create_artifact({
    id: "solo-multi",
    title: "API Spec",
    kind: "html",
    content: "<main><h1>API Spec</h1><p>Initial draft endpoints.</p></main>",
  });
  await tools.update_artifact({
    id: "solo-multi",
    title: "API Spec",
    content: "<main><h1>API Spec</h1><p>Finalized v2 endpoints.</p></main>",
    summary: "Finalize endpoints",
  });

  await tools.create_artifact({
    id: "solo-single",
    title: "Single Rev Note",
    kind: "html",
    content: "<main><h1>Single Rev</h1><p>Only one revision.</p></main>",
  });

  await tools.create_collection({
    id: "pair-hosted",
    title: "Hosted Pair Session",
    providerId: "pair",
    pages: [
      {
        id: "plan",
        title: "Plan",
        kind: "html",
        content: "<article><h1>Plan</h1><p>First revision plan.</p></article>",
      },
    ],
  });
  await tools.create_artifact({
    collectionId: "pair-hosted",
    pageId: "plan",
    title: "Plan",
    kind: "html",
    content: "<article><h1>Plan</h1><p>Second revision plan.</p></article>",
    summary: "Refine milestones",
  });

  return {
    dir,
    hubUrl: hub.url,
    collectionId: "rfc-col",
    soloMultiRevId: "solo-multi",
    soloSingleRevId: "solo-single",
    pairSessionId: "pair-hosted",
    close: async () => {
      await hub.close();
      rmSync(dir, { recursive: true, force: true });
    },
  };
}

async function waitForOverlayDock(page: Page): Promise<void> {
  await page.locator("#__pair_overlay_host__ .dock").waitFor({
    state: "visible",
    timeout: 15_000,
  });
}

async function verifyCollectionOutline(
  page: Page,
  fx: TestFixture,
): Promise<void> {
  await page.goto(`${fx.hubUrl}/s/${fx.collectionId}`, {
    waitUntil: "networkidle",
  });
  assert.equal(
    new URL(page.url()).pathname,
    `/s/${fx.collectionId}/p/overview`,
    "/s/:id must redirect directly to its first page",
  );
  await waitForOverlayDock(page);

  const outlineBtn = page.locator(
    '#__pair_overlay_host__ button[data-act="outline"]',
  );
  await outlineBtn.waitFor({ state: "visible" });
  const btnText = (await outlineBtn.innerText()).trim();
  assert.equal(btnText, "", "Outline dock trigger must stay steady icon-only");
  assert.equal(await outlineBtn.locator("svg").count(), 1);

  await page.keyboard.press("o");
  const popover = page.locator("#__pair_overlay_host__ .outline-popover");
  await popover.waitFor({ state: "visible" });

  // Overview (v2) has version toggle button & expanded timeline; Benchmarks (v1-only) has NO version badge or chevron
  const overviewItem = popover
    .locator(".outline-page-item")
    .filter({ hasText: "Overview" });
  const benchmarksItem = popover
    .locator(".outline-page-item")
    .filter({ hasText: "Benchmarks" });

  assert.equal(await overviewItem.locator(".outline-row-ver").count(), 1);
  assert.match(
    await overviewItem.locator(".outline-row-ver").innerText(),
    /v2/,
  );
  assert.equal(
    await benchmarksItem.locator(".outline-row-ver").count(),
    0,
    "v1-only page must render NO v1 tag and NO chevron",
  );
  assert.equal(await benchmarksItem.locator("svg").count(), 0);
  assert.equal(
    (await benchmarksItem.innerText()).trim(),
    "Benchmarks",
    "v1-only page renders only its title",
  );

  // Expanded Overview timeline shows v2 (latest) and v1 with Compare button
  const verItems = overviewItem.locator(".outline-ver-item");
  assert.equal(await verItems.count(), 2);
  assert.match(await verItems.nth(0).innerText(), /v2/);
  assert.match(await verItems.nth(0).innerText(), /latest/i);
  assert.equal(await verItems.nth(0).locator(".outline-cmp-btn").count(), 0);
  assert.match(await verItems.nth(1).innerText(), /v1/);
  assert.equal(await verItems.nth(1).locator(".outline-cmp-btn").count(), 1);

  await page.keyboard.press("Escape");
  await popover.waitFor({ state: "hidden" });
}

async function verifyInlineCompareZeroDomMutation(
  page: Page,
  fx: TestFixture,
): Promise<void> {
  const htmlBefore = await page.evaluate(() => document.body.innerHTML);

  await page
    .locator('#__pair_overlay_host__ button[data-act="outline"]')
    .click();
  const popover = page.locator("#__pair_overlay_host__ .outline-popover");
  await popover.waitFor({ state: "visible" });
  await popover.getByRole("button", { name: "Compare v1 with latest" }).click();
  await popover.waitFor({ state: "hidden" });

  const pill = page.locator("#__pair_overlay_host__ .status-pill");
  await pill.waitFor({ state: "visible" });
  await page.waitForFunction(() => {
    const host = document.getElementById("__pair_overlay_host__");
    const txt =
      host?.shadowRoot?.querySelector(".status-pill")?.textContent ?? "";
    return /\d+ changes? since v1/.test(txt);
  });

  const pillText = (await pill.innerText()).trim();
  assert.match(pillText, /3 changes since v1/);

  // Zero page DOM mutation check
  const htmlDuring = await page.evaluate(() => document.body.innerHTML);
  assert.equal(
    htmlDuring,
    htmlBefore,
    "Inline compare must NOT mutate page DOM",
  );

  // CSS Custom Highlights must be painted
  const hlStats = await page.evaluate(() => ({
    hasIns: CSS.highlights.has("pair-cmp-ins"),
    hasFocus: CSS.highlights.has("pair-cmp-focus"),
    insSize: CSS.highlights.get("pair-cmp-ins")?.size ?? 0,
    focusSize: CSS.highlights.get("pair-cmp-focus")?.size ?? 0,
  }));
  assert.equal(hlStats.hasIns, true);
  assert.equal(hlStats.hasFocus, true);
  assert.ok(hlStats.insSize > 0);
  assert.ok(hlStats.focusSize > 0);

  // Floating "In v1" card inside Shadow DOM shows previous deleted text
  const wasCard = page.locator("#__pair_overlay_host__ .cmp-was-card");
  await wasCard.waitFor({ state: "visible" });
  assert.match(await wasCard.locator(".cmp-was-hd").innerText(), /In v1/);
  assert.ok((await wasCard.locator("del").count()) > 0);

  // Step changes with › button and n/p hotkeys
  const nextBtn = pill.getByRole("button", { name: "Next change" });
  const prevBtn = pill.getByRole("button", { name: "Previous change" });
  await nextBtn.click();
  assert.match(await wasCard.innerText(), /local memory|60/);
  await prevBtn.click();
  assert.match(await wasCard.innerText(), /Token bucket|100/);
  await page.keyboard.press("n");
  assert.match(await wasCard.innerText(), /local memory|60/);
  await page.keyboard.press("p");
  assert.match(await wasCard.innerText(), /Token bucket|100/);

  // Exit via Escape clears highlights and keeps DOM untouched
  await page.keyboard.press("Escape");
  await wasCard.waitFor({ state: "hidden" });
  const hlAfter = await page.evaluate(() => ({
    hasIns: CSS.highlights.has("pair-cmp-ins"),
    hasFocus: CSS.highlights.has("pair-cmp-focus"),
    bodyHtml: document.body.innerHTML,
  }));
  assert.equal(hlAfter.hasIns, false);
  assert.equal(hlAfter.hasFocus, false);
  assert.equal(hlAfter.bodyHtml, htmlBefore);

  // Decoupled window CustomEvent("pair:compare") works identically
  await page.evaluate((href) => {
    window.dispatchEvent(
      new CustomEvent("pair:compare", {
        detail: { baseHref: href, baseLabel: "v1" },
      }),
    );
  }, `/s/${fx.collectionId}/p/overview?rev=1`);
  await wasCard.waitFor({ state: "visible" });
  await pill.getByRole("button", { name: "Done" }).click();
  await wasCard.waitFor({ state: "hidden" });
}

async function verifyPastRevisionPillAndNav(
  page: Page,
  fx: TestFixture,
): Promise<void> {
  await page.goto(`${fx.hubUrl}/s/${fx.collectionId}/p/overview?rev=1`, {
    waitUntil: "networkidle",
  });
  await waitForOverlayDock(page);

  const pill = page.locator("#__pair_overlay_host__ .status-pill");
  await pill.waitFor({ state: "visible" });
  assert.match(await pill.innerText(), /v1 of 2 · Read only/);

  const compareBtn = pill.getByRole("button", { name: "Compare" });
  const latestBtn = pill.getByRole("button", { name: "Latest" });
  await compareBtn.waitFor({ state: "visible" });
  await latestBtn.waitFor({ state: "visible" });

  // Clicking Compare navigates to latest with ?compare=1 and opens inline compare
  await compareBtn.click();
  await page.waitForURL(
    (u) =>
      u.pathname === `/s/${fx.collectionId}/p/overview` &&
      u.searchParams.get("compare") === "1",
  );
  await page.waitForFunction(() => {
    const host = document.getElementById("__pair_overlay_host__");
    const txt =
      host?.shadowRoot?.querySelector(".status-pill")?.textContent ?? "";
    return /3 changes since v1/.test(txt);
  });
  await pill.getByRole("button", { name: "Done" }).click();
  assert.equal(
    new URL(page.url()).searchParams.has("compare"),
    false,
    "Exiting compare should strip ?compare from URL",
  );

  // Navigate back to rev=1 and click Latest
  await page.goto(`${fx.hubUrl}/s/${fx.collectionId}/p/overview?rev=1`, {
    waitUntil: "networkidle",
  });
  await pill.getByRole("button", { name: "Latest" }).click();
  await page.waitForURL(
    (u) =>
      u.pathname === `/s/${fx.collectionId}/p/overview` &&
      !u.searchParams.has("rev"),
  );
}

async function verifySoloArtifactsAndPhoneSheet(
  page: Page,
  fx: TestFixture,
): Promise<void> {
  // Single-revision standalone artifact hides Outline trigger
  await page.goto(`${fx.hubUrl}/a/${fx.soloSingleRevId}`, {
    waitUntil: "networkidle",
  });
  await waitForOverlayDock(page);
  assert.equal(
    await page
      .locator('#__pair_overlay_host__ button[data-act="outline"]')
      .count(),
    0,
  );

  // Multi-revision standalone artifact shows Outline trigger + revision list
  await page.goto(`${fx.hubUrl}/a/${fx.soloMultiRevId}`, {
    waitUntil: "networkidle",
  });
  await waitForOverlayDock(page);
  const outlineBtn = page.locator(
    '#__pair_overlay_host__ button[data-act="outline"]',
  );
  await outlineBtn.click();
  const popover = page.locator("#__pair_overlay_host__ .outline-popover");
  await popover.waitFor({ state: "visible" });
  assert.match(await popover.locator(".outline-hd").innerText(), /API Spec/);
  assert.equal(await popover.locator(".outline-ver-item").count(), 2);
  await page.keyboard.press("Escape");

  // Phone viewport (390px): bottom sheet + scrim + >= 44px tap targets
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(`${fx.hubUrl}/s/${fx.collectionId}/p/overview`, {
    waitUntil: "networkidle",
  });
  await waitForOverlayDock(page);
  await outlineBtn.click();
  await popover.waitFor({ state: "visible" });
  const scrim = page.locator("#__pair_overlay_host__ .outline-scrim");
  await scrim.waitFor({ state: "visible" });
  const tapHeight = await popover
    .locator(".outline-row-title")
    .first()
    .evaluate((el) => el.getBoundingClientRect().height);
  assert.ok(
    tapHeight >= 44,
    `Phone Outline tap target must be >= 44px, got ${tapHeight}`,
  );
  await scrim.click({ position: { x: 20, y: 20 } });
  await popover.waitFor({ state: "hidden" });
  await page.setViewportSize({ width: 1280, height: 800 });
}

async function verifyHostOwnsNavigation(
  page: Page,
  fx: TestFixture,
): Promise<void> {
  await page.goto(`${fx.hubUrl}/s/${fx.pairSessionId}/p/plan`, {
    waitUntil: "networkidle",
  });
  await waitForOverlayDock(page);

  const hasHostOwnsFlag = await page.evaluate(() => {
    const raw = document.getElementById("__pair_config__")?.textContent ?? "{}";
    const parsed: unknown = JSON.parse(raw);
    return (
      typeof parsed === "object" &&
      parsed !== null &&
      Reflect.get(parsed, "hostOwnsNavigation") === true
    );
  });
  assert.equal(hasHostOwnsFlag, true);

  assert.equal(
    await page
      .locator('#__pair_overlay_host__ button[data-act="outline"]')
      .count(),
    0,
    "hostOwnsNavigation: true must hide the Outline button",
  );
  assert.equal(
    await page
      .locator('#__pair_overlay_host__ button[data-act="action:pair-sidebar"]')
      .count(),
    1,
    "Host sidebar dock action must still render",
  );
}

void test("Chrome for Testing: Concept A Outline popover, direct-page redirect, past-revision pill, zero-DOM-mutation inline Compare, and hostOwnsNavigation", async (t) => {
  const fx = await createTestFixture();
  const browser = await chromium.launch({ headless: true });
  t.after(async () => {
    await browser.close();
    await fx.close();
  });

  const context = await browser.newContext({
    viewport: { width: 1280, height: 800 },
  });
  const page = await context.newPage();

  await verifyCollectionOutline(page, fx);
  await verifyInlineCompareZeroDomMutation(page, fx);
  await verifyPastRevisionPillAndNav(page, fx);
  await verifySoloArtifactsAndPhoneSheet(page, fx);
  await verifyHostOwnsNavigation(page, fx);
});
