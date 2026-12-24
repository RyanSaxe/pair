import assert from "node:assert/strict";
import test from "node:test";
import type { TestContext } from "node:test";
import type { Page } from "playwright-core";
import { chromium } from "playwright-core";
import { createToolHandlers } from "../../packages/mcp/src/index.ts";
import { launchBrowserOrSkip, overlay, startTestHub } from "./test-hub.ts";

interface TestFixture {
  readonly hubUrl: string;
  readonly collectionId: string;
  readonly soloMultiRevId: string;
  readonly soloSingleRevId: string;
  readonly pairSessionId: string;
  readonly addSoloRevision: () => Promise<void>;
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

async function createTestFixture(t: TestContext): Promise<TestFixture> {
  const { hub } = await startTestHub({
    prefix: "pair-v1-outline-compare-",
    withPairPlugin: true,
    t,
  });
  const tools = createToolHandlers({ hub });

  await tools.create_collection({
    id: "rfc-col",
    title: "Rate Limiter Design",
    pages: [
      { id: "overview", title: "Overview", kind: "html", content: OVERVIEW_V1 },
      {
        id: "benchmarks",
        title: "Benchmarks",
        kind: "html",
        content: BENCHMARKS_V1,
      },
    ],
  });
  const overviewArtId = hub.store
    .getCollection("rfc-col")
    ?.pages.find((p) => p.id === "overview")?.artifactId;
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
    hubUrl: hub.url,
    collectionId: "rfc-col",
    soloMultiRevId: "solo-multi",
    soloSingleRevId: "solo-single",
    pairSessionId: "pair-hosted",
    addSoloRevision: async () => {
      await tools.update_artifact({
        id: "solo-single",
        content:
          "<article><h1>Quick Note</h1><p>Updated v2 body.</p></article>",
        summary: "Second draft",
      });
    },
  };
}

async function gotoDock(page: Page, url: string): Promise<void> {
  await page.goto(url, { waitUntil: "networkidle" });
  await overlay(page, ".dock").waitFor({ state: "visible", timeout: 15_000 });
}

async function verifyCollectionOutline(
  page: Page,
  fx: TestFixture,
): Promise<void> {
  await gotoDock(page, `${fx.hubUrl}/s/${fx.collectionId}`);
  assert.equal(
    new URL(page.url()).pathname,
    `/s/${fx.collectionId}/p/overview`,
    "/s/:id must redirect directly to its first page",
  );

  const outlineBtn = overlay(page, 'button[data-act="outline"]');
  await outlineBtn.waitFor({ state: "visible" });
  assert.equal((await outlineBtn.innerText()).trim(), "1");
  assert.equal(await outlineBtn.locator("svg").count(), 1);

  await page.keyboard.press("o");
  const popover = overlay(page, ".outline-popover");
  await popover.waitFor({ state: "visible" });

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
  assert.equal(await benchmarksItem.locator(".outline-row-ver").count(), 0);
  assert.equal(await benchmarksItem.locator("svg").count(), 0);
  assert.match(
    (await benchmarksItem.innerText()).trim(),
    /^Benchmarks(\s+new)?$/,
  );

  const verItems = overviewItem.locator(".outline-ver-item");
  assert.equal(await verItems.count(), 2);
  const firstVerText = await verItems.nth(0).innerText();
  assert.match(firstVerText, /v2/);
  assert.match(firstVerText, /Switch to sliding window/);
  assert.doesNotMatch(firstVerText, /\bCurrent\b/);
  assert.equal(await verItems.nth(0).locator(".outline-cmp-btn").count(), 0);
  assert.match(await verItems.nth(1).innerText(), /v1/);
  assert.equal(await verItems.nth(1).locator(".outline-cmp-btn").count(), 0);

  await verItems.nth(1).locator(".outline-ver-link").click();
  await page.waitForURL(
    (u) =>
      u.pathname === `/s/${fx.collectionId}/p/overview` &&
      u.searchParams.get("rev") === "1",
  );
}

async function verifyPastRevisionPillAndNav(
  page: Page,
  fx: TestFixture,
): Promise<void> {
  await gotoDock(page, `${fx.hubUrl}/s/${fx.collectionId}/p/overview?rev=1`);
  const consoleEl = overlay(page, ".tec");
  await consoleEl.waitFor({ state: "visible" });
  assert.match(await consoleEl.innerText(), /v1 of 2[\s\S]*Read only/);
  assert.equal(
    await consoleEl.getByRole("button", { name: "Compare" }).count(),
    0,
  );

  const latestBtn = consoleEl.getByRole("button", { name: "Open latest v2" });
  await latestBtn.click();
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
  await gotoDock(page, `${fx.hubUrl}/a/${fx.soloSingleRevId}`);
  const readDockSlots = () =>
    overlay(page, ".dock button[data-act]").evaluateAll((btns) =>
      btns.map((b) => b.getAttribute("data-act") ?? ""),
    );
  const slotsBefore = await readDockSlots();
  assert.ok(slotsBefore.includes("outline"));

  await fx.addSoloRevision();
  await overlay(page, 'button[data-act="outline"]').click();
  await overlay(page, ".outline-popover .outline-ver-item")
    .nth(1)
    .waitFor({ state: "visible" });
  await page.keyboard.press("Escape");
  await overlay(page, ".outline-popover").waitFor({ state: "detached" });
  assert.deepEqual(await readDockSlots(), slotsBefore);

  await gotoDock(page, `${fx.hubUrl}/a/${fx.soloMultiRevId}`);
  const outlineBtn = overlay(page, 'button[data-act="outline"]');
  await outlineBtn.click();
  const popover = overlay(page, ".outline-popover");
  await popover.waitFor({ state: "visible" });
  assert.match(
    await popover.locator(".outline-title-text").innerText(),
    /API Spec/,
  );
  assert.equal(await popover.locator(".outline-ver-item").count(), 2);
  await page.keyboard.press("Escape");

  // Phone viewport (390px): bottom sheet + scrim + >= 44px tap targets
  await page.setViewportSize({ width: 390, height: 844 });
  await gotoDock(page, `${fx.hubUrl}/s/${fx.collectionId}/p/overview`);
  await outlineBtn.click();
  await popover.waitFor({ state: "visible" });
  const scrim = overlay(page, ".outline-scrim");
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
  await gotoDock(page, `${fx.hubUrl}/s/${fx.pairSessionId}/p/plan`);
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
  assert.equal(await overlay(page, 'button[data-act="outline"]').count(), 0);
  assert.equal(
    await overlay(page, 'button[data-act="action:pair-sidebar"]').count(),
    1,
  );

  // Settings modal height stays locked (0px jump) across tabs
  await page.keyboard.press(",");
  const modal = overlay(page, ".settings-modal");
  await modal.waitFor({ state: "visible" });
  const measureHeight = () =>
    modal.evaluate((el) => (el instanceof HTMLElement ? el.offsetHeight : 0));
  const tabs = modal.locator(".settings-tab");
  const tabCount = await tabs.count();
  assert.ok(tabCount >= 2, "Settings modal must show at least two tabs");
  const appearanceHeight = await measureHeight();
  for (let i = 1; i < tabCount; i += 1) {
    await tabs.nth(i).click();
    assert.equal(await measureHeight(), appearanceHeight);
  }
  await page.keyboard.press("Escape");
  await modal.waitFor({ state: "hidden" });
}

void test("Chrome for Testing: Outline popover, direct-page redirect, past-revision pill, hostOwnsNavigation, and fixed-height Settings modal", async (t) => {
  const fx = await createTestFixture(t);
  const browser = await launchBrowserOrSkip(t, chromium);
  if (!browser) return;
  const page = await (
    await browser.newContext({ viewport: { width: 1280, height: 800 } })
  ).newPage();

  await verifyCollectionOutline(page, fx);
  await verifyPastRevisionPillAndNav(page, fx);
  await verifySoloArtifactsAndPhoneSheet(page, fx);
  await verifyHostOwnsNavigation(page, fx);
});
