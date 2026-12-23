import assert from "node:assert/strict";
import test from "node:test";
import type { Page } from "playwright-core";
import { chromium, webkit } from "playwright-core";
import { z } from "zod";
import { createToolHandlers } from "../../packages/mcp/src/index.ts";
import { waitForSurfaceSettled } from "./surface-settled.ts";
import { startTestHub } from "./test-hub.ts";

const HOST_SELECTOR = "#__pair_overlay_host__";

interface FontCheckResult {
  readonly count: number;
  readonly violations: Array<{
    readonly tag: string;
    readonly cls: string;
    readonly fontSize: number;
  }>;
}

async function assertAllVisibleInputsAtLeast16px(
  page: Page,
  contextLabel: string,
): Promise<number> {
  const result = await page.evaluate((): FontCheckResult => {
    const ignoredTypes = new Set(["hidden", "radio", "checkbox", "file"]);
    const isVisibleTextControl = (el: Element): el is HTMLElement => {
      if (!(el instanceof HTMLElement)) return false;
      if (
        el instanceof HTMLInputElement &&
        ignoredTypes.has(el.type.toLowerCase())
      ) {
        return false;
      }
      const rect = el.getBoundingClientRect();
      const cs = window.getComputedStyle(el);
      return (
        rect.width > 0 &&
        rect.height > 0 &&
        cs.display !== "none" &&
        cs.visibility !== "hidden"
      );
    };

    const sr = document.getElementById("__pair_overlay_host__")?.shadowRoot;
    const roots: Array<ParentNode> = sr ? [sr, document] : [document];
    const violations: Array<{ tag: string; cls: string; fontSize: number }> =
      [];
    let count = 0;

    for (const root of roots) {
      for (const el of root.querySelectorAll("input, textarea, select")) {
        if (!isVisibleTextControl(el)) continue;
        count += 1;
        const fontSize = Number.parseFloat(
          window.getComputedStyle(el).fontSize,
        );
        if (!Number.isFinite(fontSize) || fontSize < 16) {
          violations.push({
            tag: el.tagName.toLowerCase(),
            cls: el.className,
            fontSize,
          });
        }
      }
    }
    return { count, violations };
  });

  assert.ok(
    result.count > 0,
    `${contextLabel}: expected at least 1 visible input/textarea/select`,
  );
  assert.deepEqual(
    result.violations,
    [],
    `${contextLabel}: inputs < 16px found: ${JSON.stringify(result.violations)}`,
  );
  return result.count;
}

async function setupMobileAndNavHub(): Promise<{
  dir: string;
  hubUrl: string;
  sessionId: string;
  pageTwoThreadId: string;
  tools: ReturnType<typeof createToolHandlers>;
  close: () => Promise<void>;
}> {
  const { dir, hub, close } = await startTestHub({
    prefix: "pair-v1-ios-nav-",
    withPairPlugin: true,
  });

  const tools = createToolHandlers({ hub });
  const sessionId = "pair-nav";
  await tools.create_collection({
    id: sessionId,
    title: "Navigation & Mobile Audit",
    providerId: "pair",
    namespace: "pair",
    lease: {
      holderId: "agent-qa",
      cli: "Claude Code",
      startedAt: new Date().toISOString(),
      expiresAt: new Date(Date.now() + 3600_000).toISOString(),
    },
    metadata: { phase: "iterate" },
    pages: [
      {
        id: "page-two",
        title: "Interactive Cards",
        kind: "html",
        content:
          '<section style="padding-top:900px"><div id="target-card"><h2>Target Card</h2><p>Deep linked content.</p></div></section>',
      },
    ],
  });

  const threadRes = await fetch(
    `${hub.url}/__pair/api/artifacts/${sessionId}/threads`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json", Origin: hub.url },
      body: JSON.stringify({
        anchor: {
          kind: "element",
          selector: "#target-card",
          label: "Target Card",
          route: `/s/${sessionId}/p/page-two`,
        },
        markdown: "Confirm spacing on target card?",
      }),
    },
  );
  assert.equal(threadRes.status, 201);
  const createdThread = z
    .object({ thread: z.object({ id: z.string() }) })
    .parse(await threadRes.json());

  hub.store.createThread("ask-mobile", {
    revision: 1,
    anchor: {
      type: "external",
      source: "payments",
      label: "Webhook retry policy",
      href: `/s/${sessionId}/p/page-two`,
    },
    title: "Webhook ID retention",
    options: [
      {
        id: "opt-7d",
        label: "Keep IDs for 7 days",
        description: "Matches Stripe retry window with minimal storage",
      },
      { id: "opt-30d", label: "Keep IDs for 30 days" },
    ],
    author: "agent",
    text: "Keep claimed event IDs for 7 days?",
  });
  hub.indexDb.rebuild();

  return {
    dir,
    hubUrl: hub.url,
    sessionId,
    tools,
    pageTwoThreadId: createdThread.thread.id,
    close,
  };
}

async function verifyViewportInputs(options: {
  readonly page: Page;
  readonly label: string;
  readonly viewport: { width: number; height: number };
  readonly url: string;
}): Promise<void> {
  const { page, label, viewport, url } = options;
  await page.setViewportSize(viewport);
  await page.goto(url, { waitUntil: "load" });
  await page.locator(`${HOST_SELECTOR} .dock`).waitFor({ state: "visible" });

  // Register a host settings section with a real <select> control so Settings modal has a <select>
  await page.evaluate(() => {
    window.dispatchEvent(
      new CustomEvent("pair-overlay:register-settings-section", {
        detail: {
          id: "qa-select-sec",
          label: "QA Select",
          eventName: "qa:setting-changed",
          fields: [
            {
              id: "density",
              kind: "select",
              label: "Density",
              value: "comfortable",
              options: [
                { value: "comfortable", label: "Comfortable" },
                { value: "compact", label: "Compact" },
              ],
            },
          ],
        },
      }),
    );
  });

  // 1. Split Command Workbench (search input + mirror sync + reply textarea + bounds)
  await page.evaluate(() => {
    const sr = document.getElementById("__pair_overlay_host__")?.shadowRoot;
    const btn = sr?.querySelector('[data-act="bell"]');
    if (btn instanceof HTMLElement) btn.click();
  });
  await page.waitForFunction(
    () =>
      Boolean(
        document
          .getElementById("__pair_overlay_host__")
          ?.shadowRoot?.querySelector(".sheet.cw"),
      ),
    undefined,
    { timeout: 5_000 },
  );

  // Verify Workbench modal fits 100% inside viewport after sheet slide-in settles
  await waitForSurfaceSettled(page.locator(`${HOST_SELECTOR} .sheet.cw`));
  const bounds = await page.evaluate(() => {
    const sr = document.getElementById("__pair_overlay_host__")?.shadowRoot;
    const dlg = sr?.querySelector(".sheet.cw");
    if (!(dlg instanceof HTMLElement)) return null;
    const r = dlg.getBoundingClientRect();
    return {
      top: Math.round(r.top),
      bottom: Math.round(r.bottom),
      left: Math.round(r.left),
      right: Math.round(r.right),
      vw: window.innerWidth,
      vh: window.innerHeight,
    };
  });
  assert.ok(bounds, `${label}: Workbench dialog must exist`);
  assert.ok(
    bounds.top >= 0 &&
      bounds.bottom <= bounds.vh + 1 &&
      bounds.left >= 0 &&
      bounds.right <= bounds.vw + 1,
    `${label}: Workbench overflows viewport: ${JSON.stringify(bounds)}`,
  );

  // Check search input & mirror font-size sync (visible on list view or wide landscape)
  const mirrorSync = await page.evaluate(() => {
    const sr = document.getElementById("__pair_overlay_host__")?.shadowRoot;
    const input = sr?.querySelector(".cw-q > input");
    const mirror = sr?.querySelector(".cw-q-mirror");
    if (!(input instanceof HTMLElement) || !(mirror instanceof HTMLElement)) {
      return null;
    }
    return {
      inputPx: Number.parseFloat(window.getComputedStyle(input).fontSize),
      mirrorPx: Number.parseFloat(window.getComputedStyle(mirror).fontSize),
    };
  });
  assert.ok(mirrorSync, `${label}: search input & mirror must exist`);
  assert.ok(
    mirrorSync.inputPx >= 16,
    `${label}: .cw-q > input fontSize=${mirrorSync.inputPx} (< 16)`,
  );
  assert.equal(
    mirrorSync.mirrorPx,
    mirrorSync.inputPx,
    `${label}: .cw-q-mirror (${mirrorSync.mirrorPx}) must match input (${mirrorSync.inputPx})`,
  );

  await assertAllVisibleInputsAtLeast16px(page, `${label} workbench list`);

  // Click a thread row so the reply textarea is visible (required on portrait phone)
  await page.waitForFunction(
    () =>
      (document
        .getElementById("__pair_overlay_host__")
        ?.shadowRoot?.querySelectorAll(".cw-row").length ?? 0) > 0,
    undefined,
    { timeout: 5_000 },
  );
  await page.evaluate(() => {
    const sr = document.getElementById("__pair_overlay_host__")?.shadowRoot;
    const row = sr?.querySelector(".cw-row");
    if (row instanceof HTMLElement) row.click();
  });
  await page.waitForFunction(
    () => {
      const sr = document.getElementById("__pair_overlay_host__")?.shadowRoot;
      const ta = sr?.querySelector(".cw-reply textarea");
      return ta instanceof HTMLElement && ta.getBoundingClientRect().height > 0;
    },
    undefined,
    { timeout: 5_000 },
  );
  await assertAllVisibleInputsAtLeast16px(page, `${label} workbench detail`);
  await page.keyboard.press("Escape");
  if (viewport.width <= 640) await page.keyboard.press("Escape");
  await page
    .locator(`${HOST_SELECTOR} .sheet.cw`)
    .waitFor({ state: "detached" });

  // 2. Note/Thread Popover (.composer textarea)
  await page.keyboard.press("g");
  await page.waitForFunction(
    () =>
      Boolean(
        document
          .getElementById("__pair_overlay_host__")
          ?.shadowRoot?.querySelector(".composer textarea"),
      ),
    undefined,
    { timeout: 5_000 },
  );
  await assertAllVisibleInputsAtLeast16px(page, `${label} popover`);
  await page.keyboard.press("Escape");
  await page
    .locator(`${HOST_SELECTOR} .popover`)
    .waitFor({ state: "detached" });

  // 3. Send Popover (.summary-field textarea — expand via "Add a message" toggle if collapsed)
  await page.evaluate(() => {
    const sr = document.getElementById("__pair_overlay_host__")?.shadowRoot;
    const btn = sr?.querySelector('[data-act="send"]');
    if (btn instanceof HTMLElement) btn.click();
  });
  await page.waitForFunction(
    () =>
      Boolean(
        document
          .getElementById("__pair_overlay_host__")
          ?.shadowRoot?.querySelector(".send-popover"),
      ),
    undefined,
    { timeout: 5_000 },
  );
  await page.evaluate(() => {
    const sr = document.getElementById("__pair_overlay_host__")?.shadowRoot;
    const toggle = sr?.querySelector(".send-msg-toggle");
    if (toggle instanceof HTMLElement) toggle.click();
  });
  await page.waitForFunction(
    () =>
      Boolean(
        document
          .getElementById("__pair_overlay_host__")
          ?.shadowRoot?.querySelector(".summary-field textarea"),
      ),
    undefined,
    { timeout: 5_000 },
  );
  await assertAllVisibleInputsAtLeast16px(page, `${label} send popover`);
  await page.keyboard.press("Escape");
  await page
    .locator(`${HOST_SELECTOR} .send-popover`)
    .waitFor({ state: "detached" });

  // 4. Settings Modal (<select class="settings-select">)
  await page.keyboard.press(",");
  await page.waitForFunction(
    () =>
      Boolean(
        document
          .getElementById("__pair_overlay_host__")
          ?.shadowRoot?.querySelector(".settings-modal"),
      ),
    undefined,
    { timeout: 5_000 },
  );
  await page.evaluate(() => {
    const sr = document.getElementById("__pair_overlay_host__")?.shadowRoot;
    const tabs = Array.from(sr?.querySelectorAll(".settings-tab") ?? []);
    const qaTab = tabs.find((el) => el.textContent?.includes("QA Select"));
    if (qaTab instanceof HTMLElement) qaTab.click();
  });
  await page.waitForFunction(
    () =>
      Boolean(
        document
          .getElementById("__pair_overlay_host__")
          ?.shadowRoot?.querySelector(".settings-select"),
      ),
    undefined,
    { timeout: 5_000 },
  );
  await assertAllVisibleInputsAtLeast16px(page, `${label} settings modal`);
  await page.keyboard.press("Escape");
}

void test("Playwright WebKit (portrait 390x844 & landscape 844x390, hasTouch): zero iOS input zoom (< 16px) and Workbench fits viewport", async (t) => {
  const env = await setupMobileAndNavHub();
  t.after(async () => {
    await env.close();
  });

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
    viewport: { width: 390, height: 844 },
    hasTouch: true,
    isMobile: true,
    colorScheme: "dark",
  });
  const page = await context.newPage();
  const pageUrl = `${env.hubUrl}/s/${env.sessionId}/p/page-two`;

  await verifyViewportInputs({
    page,
    label: "iPhone portrait 390x844",
    viewport: { width: 390, height: 844 },
    url: pageUrl,
  });
  await verifyViewportInputs({
    page,
    label: "iPhone landscape 844x390",
    viewport: { width: 844, height: 390 },
    url: pageUrl,
  });
});

void test("Chrome for Testing: unified Dock (no Search icon, no mute bell), Workbench sections/types, and end-to-end #thread navigation", async (t) => {
  const env = await setupMobileAndNavHub();
  t.after(async () => {
    await env.close();
  });

  const browser = await chromium.launch({ headless: true });
  t.after(async () => {
    await browser.close();
  });
  const context = await browser.newContext({
    viewport: { width: 1280, height: 860 },
  });
  const page = await context.newPage();

  // Start on /agreed (different route than the thread on /p/page-two)
  await page.goto(`${env.hubUrl}/s/${env.sessionId}/agreed`, {
    waitUntil: "load",
  });
  await page.locator(`${HOST_SELECTOR} .dock`).waitFor({ state: "visible" });

  // Verify Dock has NO separate Search icon ([data-act="review"]) and HAS unified Bell ("Inbox & search · ⌘K")
  const dockCheck = await page.evaluate(() => {
    const sr = document.getElementById("__pair_overlay_host__")?.shadowRoot;
    const bell = sr?.querySelector('[data-act="bell"]');
    const review = sr?.querySelector('[data-act="review"]');
    return {
      hasBell: Boolean(bell),
      bellTip: bell?.getAttribute("data-tip") ?? "",
      hasReview: Boolean(review),
    };
  });
  assert.equal(dockCheck.hasBell, true);
  assert.equal(dockCheck.bellTip, "Inbox, hubs & search · ⌘K");
  assert.equal(dockCheck.hasReview, false);

  // Press `/` to open Workbench on All view, verify NO mute bell button in header, verify typeLabel & sections
  await page.keyboard.press("/");
  await page.waitForFunction(
    () =>
      Boolean(
        document
          .getElementById("__pair_overlay_host__")
          ?.shadowRoot?.querySelector(".sheet.cw"),
      ),
    undefined,
    { timeout: 5_000 },
  );
  await page.waitForFunction(
    () => {
      const sr = document.getElementById("__pair_overlay_host__")?.shadowRoot;
      const text = sr?.querySelector(".cw-list")?.textContent ?? "";
      return (
        text.includes("Webhook ID retention") &&
        text.includes("Confirm spacing on target card?")
      );
    },
    undefined,
    { timeout: 5_000 },
  );

  const wbCheck = await page.evaluate(() => {
    const sr = document.getElementById("__pair_overlay_host__")?.shadowRoot;
    const hd = sr?.querySelector(".cw-hd");
    const muteBtn = hd?.querySelector('[aria-label*="mute"]');
    const listText = sr?.querySelector(".cw-list")?.textContent ?? "";
    return {
      hasMuteBtn: Boolean(muteBtn),
      hasAskSubline: listText.includes("Ask · payments"),
      hasThreadSubline: listText.includes("Thread · pair"),
    };
  });
  assert.equal(wbCheck.hasMuteBtn, false);
  assert.equal(wbCheck.hasAskSubline, true);
  assert.equal(wbCheck.hasThreadSubline, true);

  // Select the cross-route thread ("Confirm spacing on target card?") and click Open -> navigates to /p/page-two#thread=... and opens Popover!
  await page.evaluate(() => {
    const sr = document.getElementById("__pair_overlay_host__")?.shadowRoot;
    const rows = Array.from(sr?.querySelectorAll(".cw-row") ?? []);
    const row = rows.find((el) =>
      el.textContent?.includes("Confirm spacing on target card?"),
    );
    if (row instanceof HTMLElement) row.click();
  });
  await page.waitForFunction(
    () =>
      Boolean(
        document
          .getElementById("__pair_overlay_host__")
          ?.shadowRoot?.querySelector(
            ".cw-open .cw-open-solid, .cw-open .cw-split-main",
          ),
      ),
    undefined,
    { timeout: 5_000 },
  );

  await Promise.all([
    page.waitForURL(
      new RegExp(
        `/s/${env.sessionId}/p/page-two#thread=${env.pageTwoThreadId}`,
      ),
    ),
    page.evaluate(() => {
      const sr = document.getElementById("__pair_overlay_host__")?.shadowRoot;
      const openBtn = sr?.querySelector(
        ".cw-open .cw-open-solid, .cw-open .cw-split-main",
      );
      if (openBtn instanceof HTMLElement) openBtn.click();
    }),
  ]);

  // Verify the destination page automatically opened the thread Popover and scrolled to #target-card!
  await page.waitForFunction(
    () => {
      const sr = document.getElementById("__pair_overlay_host__")?.shadowRoot;
      const pop = sr?.querySelector(".popover");
      return Boolean(
        pop?.textContent?.includes("Confirm spacing on target card?"),
      );
    },
    undefined,
    { timeout: 5_000 },
  );

  // Closing the Popover must NOT immediately reopen it even though #thread=... is still in the URL
  await page.keyboard.press("Escape");
  await page
    .locator(`${HOST_SELECTOR} .popover`)
    .waitFor({ state: "detached" });
  await page.evaluate(
    () =>
      new Promise<void>((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
      ),
  );
  const stillClosed = await page.evaluate(() => {
    const sr = document.getElementById("__pair_overlay_host__")?.shadowRoot;
    return !sr?.querySelector(".popover");
  });
  assert.equal(stillClosed, true);
});

void test("Playwright WebKit (landscape 844x340, hasTouch): dock fits as bottom bar and Send popover scrolls with header + submit visible", async (t) => {
  const env = await setupMobileAndNavHub();
  t.after(async () => {
    await env.close();
  });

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
    viewport: { width: 844, height: 340 },
    hasTouch: true,
    isMobile: true,
  });
  const page = await context.newPage();
  const pageErrors: string[] = [];
  page.on("pageerror", (err) => pageErrors.push(err.message));

  await page.goto(`${env.hubUrl}/s/${env.sessionId}/p/page-two`, {
    waitUntil: "load",
  });
  await page.locator(`${HOST_SELECTOR} .dock`).waitFor({ state: "visible" });

  const dockGeom = await page.evaluate(() => {
    const sr = document.getElementById("__pair_overlay_host__")?.shadowRoot;
    const dock = sr?.querySelector(".dock");
    if (!(dock instanceof HTMLElement)) return null;
    const r = dock.getBoundingClientRect();
    return {
      isRail: dock.classList.contains("rail"),
      place: dock.getAttribute("data-place"),
      top: r.top,
      bottom: r.bottom,
      left: r.left,
      right: r.right,
      vw: window.innerWidth,
      vh: window.innerHeight,
    };
  });
  assert.ok(dockGeom, "dock should render");
  assert.equal(dockGeom.isRail, false, "short landscape touch uses bottom bar");
  assert.equal(dockGeom.place, "bc");
  assert.ok(dockGeom.top >= 0 && dockGeom.bottom <= dockGeom.vh);
  assert.ok(dockGeom.left >= 0 && dockGeom.right <= dockGeom.vw);

  // Open Send popover and verify BOTH header ("Send to agent") and submit button fit inside 844x340
  await page.evaluate(() => {
    const sr = document.getElementById("__pair_overlay_host__")?.shadowRoot;
    const sendBtn = sr?.querySelector('[data-act="send"]');
    if (sendBtn instanceof HTMLElement) sendBtn.click();
  });
  await page.waitForFunction(
    () =>
      Boolean(
        document
          .getElementById("__pair_overlay_host__")
          ?.shadowRoot?.querySelector(".send-popover"),
      ),
    undefined,
    { timeout: 5_000 },
  );

  await waitForSurfaceSettled(page.locator(`${HOST_SELECTOR} .send-popover`));
  const sendGeom = await page.evaluate(() => {
    const sr = document.getElementById("__pair_overlay_host__")?.shadowRoot;
    const pop = sr?.querySelector(".send-popover");
    const hd = sr?.querySelector(".send-hd");
    const ft = sr?.querySelector(".send-ft");
    const scroll = sr?.querySelector(".send-scroll");
    if (!pop || !hd || !ft || !scroll) return null;
    const pr = pop.getBoundingClientRect();
    const hr = hd.getBoundingClientRect();
    const fr = ft.getBoundingClientRect();
    return {
      vh: window.innerHeight,
      popTop: pr.top,
      popBottom: pr.bottom,
      hdTop: hr.top,
      hdBottom: hr.bottom,
      ftTop: fr.top,
      ftBottom: fr.bottom,
      scrollOverflowY: window.getComputedStyle(scroll).overflowY,
    };
  });
  assert.ok(sendGeom, "send popover structure should render");
  assert.ok(sendGeom.popTop >= 0 && sendGeom.popBottom <= sendGeom.vh);
  assert.ok(sendGeom.hdTop >= 0 && sendGeom.hdBottom <= sendGeom.vh);
  assert.ok(sendGeom.ftTop >= 0 && sendGeom.ftBottom <= sendGeom.vh);
  assert.equal(sendGeom.scrollOverflowY, "auto");
  assert.deepEqual(pageErrors, []);
});

void test("Chrome for Testing: QA regressions (Bell===Inbox, option description, reading pane actions, Pick mode C -> G cancel, U cycling)", async (t) => {
  const env = await setupMobileAndNavHub();
  t.after(async () => {
    await env.close();
  });

  const browser = await chromium.launch({ headless: true });
  t.after(async () => {
    await browser.close();
  });
  const context = await browser.newContext({
    viewport: { width: 1280, height: 860 },
  });
  const page = await context.newPage();

  await page.goto(`${env.hubUrl}/s/${env.sessionId}/p/page-two`, {
    waitUntil: "load",
  });
  await page.waitForSelector("#__pair_overlay_host__", { state: "attached" });
  await page.waitForFunction(
    () =>
      Boolean(
        document
          .getElementById("__pair_overlay_host__")
          ?.shadowRoot?.querySelector('[data-act="bell"] .bell-cnt'),
      ),
    undefined,
    { timeout: 5_000 },
  );

  // 1. Bell badge count equals Workbench Inbox count, and Ask option description renders
  const bellCountText = await page.evaluate(() => {
    const sr = document.getElementById("__pair_overlay_host__")?.shadowRoot;
    return sr?.querySelector('[data-act="bell"] .bell-cnt')?.textContent ?? "";
  });
  await page.evaluate(() => {
    const sr = document.getElementById("__pair_overlay_host__")?.shadowRoot;
    const bell = sr?.querySelector('[data-act="bell"]');
    if (bell instanceof HTMLElement) bell.click();
  });
  await page.waitForFunction(
    () =>
      Boolean(
        document
          .getElementById("__pair_overlay_host__")
          ?.shadowRoot?.querySelector(".sheet.cw .cw-pick-desc"),
      ),
    undefined,
    { timeout: 5_000 },
  );

  const sheetInfo = await page.evaluate(() => {
    const sr = document.getElementById("__pair_overlay_host__")?.shadowRoot;
    if (!sr) return { ariaLabel: "", inboxTabText: "", desc: "" };
    const sheet = sr.querySelector(".sheet.cw");
    const inboxTab = sr.querySelector('.cw-tab[data-tab="inbox"]');
    const descEl = sr.querySelector(".cw-pick-desc");
    return {
      ariaLabel: sheet?.getAttribute("aria-label") ?? "",
      inboxTabText: inboxTab?.textContent?.trim() ?? "",
      desc: descEl?.textContent ?? "",
    };
  });
  assert.equal(bellCountText, "1");
  assert.equal(sheetInfo.ariaLabel, "Inbox, hubs and search");
  assert.equal(sheetInfo.inboxTabText.replaceAll(/\s+/g, ""), "Inbox(1)");
  assert.equal(
    sheetInfo.desc,
    "Matches Stripe retry window with minimal storage",
  );

  page.setDefaultTimeout(5000);
  const pane = page.getByLabel("Reading pane", { exact: true });
  const header = pane.locator(".cw-pane-bar");
  await header.getByRole("button", { name: "Pin", exact: true }).waitFor();
  assert.equal(
    await header.getByRole("button", { name: "More actions" }).count(),
    0,
  );
  await header.getByRole("button", { name: "Resolve" }).waitFor();
  const trigger = pane.getByRole("button", { name: "Add reaction" });
  const search = pane.getByPlaceholder("Search emoji...");
  assert.equal(await search.count(), 0);
  await trigger.click();
  await search.focus();
  await page.keyboard.press("Escape");
  await search.waitFor({ state: "hidden" });
  await trigger.click();
  await search.fill("rocket");
  assert.equal(await pane.getByRole("button", { name: "🐛" }).count(), 0);
  await pane.getByRole("button", { name: "🚀" }).click();
  const chip = pane.getByRole("button", { name: "Remove 🚀 reaction" });
  await chip.waitFor();
  const saved = await page.evaluate(() =>
    localStorage.getItem("pair-overlay:recent-emojis"),
  );
  assert.equal(JSON.parse(saved ?? "[]")[0], "🚀");
  await trigger.click();
  const recent = pane.getByLabel("Recent");
  assert.equal(await recent.getByRole("button").first().textContent(), "🚀");
  await recent.getByRole("button", { name: "🚀" }).click();
  await chip.waitFor({ state: "hidden" });
  await trigger.waitFor();
  await page.getByRole("tab", { name: "Search", exact: true }).click();
  await page
    .locator(".cw-row")
    .filter({ hasText: "Confirm spacing on target card" })
    .click();
  await header.getByRole("button", { name: "Open" }).waitFor();
  assert.equal(await header.locator('[aria-haspopup="menu"]').count(), 0);
  await header.getByRole("button", { name: "Resolve" }).click();
  await header.getByRole("button", { name: "Reopen" }).waitFor();
  assert.equal(await pane.locator("textarea").count(), 0);
  await header.getByRole("button", { name: "Reopen" }).click();
  await pane.locator("textarea").waitFor();

  // 2c. Filter dropdowns dismiss on empty filter-bar click and Escape without closing the modal
  await page.evaluate(() => {
    const sr = document.getElementById("__pair_overlay_host__")?.shadowRoot;
    const btn = sr?.querySelector('[data-filter-menu="scope"]');
    if (btn instanceof HTMLElement) btn.click();
  });
  await page
    .locator(`${HOST_SELECTOR} .cw-fmenu`)
    .waitFor({ state: "visible" });
  const filterBarRect = await page.evaluate(() => {
    const bar = document
      .getElementById("__pair_overlay_host__")
      ?.shadowRoot?.querySelector(".cw-filters");
    if (!(bar instanceof HTMLElement)) return null;
    const r = bar.getBoundingClientRect();
    return { right: r.right, top: r.top, height: r.height };
  });
  assert.ok(filterBarRect);
  await page.mouse.click(
    filterBarRect.right - 16,
    filterBarRect.top + filterBarRect.height / 2,
  );
  await page
    .locator(`${HOST_SELECTOR} .cw-fmenu`)
    .waitFor({ state: "detached" });
  const afterFilterBarClick = await page.evaluate(() => {
    const sr = document.getElementById("__pair_overlay_host__")?.shadowRoot;
    return {
      filterMenuOpen: Boolean(sr?.querySelector(".cw-fmenu")),
      sheetOpen: Boolean(sr?.querySelector(".sheet.cw")),
    };
  });
  assert.deepEqual(afterFilterBarClick, {
    filterMenuOpen: false,
    sheetOpen: true,
  });

  await page.evaluate(() => {
    const sr = document.getElementById("__pair_overlay_host__")?.shadowRoot;
    const btn = sr?.querySelector('[data-filter-menu="kind"]');
    if (btn instanceof HTMLElement) btn.click();
  });
  await page
    .locator(`${HOST_SELECTOR} .cw-fmenu`)
    .waitFor({ state: "visible" });
  await page.keyboard.press("Escape");
  await page
    .locator(`${HOST_SELECTOR} .cw-fmenu`)
    .waitFor({ state: "detached" });
  const afterFilterEsc = await page.evaluate(() => {
    const sr = document.getElementById("__pair_overlay_host__")?.shadowRoot;
    return {
      filterMenuOpen: Boolean(sr?.querySelector(".cw-fmenu")),
      sheetOpen: Boolean(sr?.querySelector(".sheet.cw")),
    };
  });
  assert.deepEqual(afterFilterEsc, { filterMenuOpen: false, sheetOpen: true });

  // 2d. Ctrl+J / Ctrl+K navigate without closing modal or teleporting rows, and Enter opens selected item
  await page.evaluate(() => {
    const input = document
      .getElementById("__pair_overlay_host__")
      ?.shadowRoot?.querySelector(".cw-q input");
    if (input instanceof HTMLElement) input.focus();
  });
  const readSelectedRowTitle = (): Promise<string> =>
    page.evaluate(
      () =>
        document
          .getElementById("__pair_overlay_host__")
          ?.shadowRoot?.querySelector('.cw-row[aria-selected="true"] .cw-row-t')
          ?.textContent ?? "",
    );
  const beforeCtrlJ = await readSelectedRowTitle();
  await page.keyboard.press("Control+j");
  await page.waitForFunction(
    (prev) =>
      (document
        .getElementById("__pair_overlay_host__")
        ?.shadowRoot?.querySelector('.cw-row[aria-selected="true"] .cw-row-t')
        ?.textContent ?? "") !== prev,
    beforeCtrlJ,
    { timeout: 5_000 },
  );
  const afterCtrlJ = await readSelectedRowTitle();
  await page.keyboard.press("Control+k");
  await page.waitForFunction(
    (expected) =>
      (document
        .getElementById("__pair_overlay_host__")
        ?.shadowRoot?.querySelector('.cw-row[aria-selected="true"] .cw-row-t')
        ?.textContent ?? "") === expected,
    beforeCtrlJ,
    { timeout: 5_000 },
  );
  const afterCtrlK = await readSelectedRowTitle();
  assert.notEqual(afterCtrlJ, beforeCtrlJ);
  assert.equal(afterCtrlK, beforeCtrlJ);

  // Close Workbench via Escape
  await page.keyboard.press("Escape");
  await page
    .locator(`${HOST_SELECTOR} .sheet.cw`)
    .waitFor({ state: "detached" });

  // 3. Enter one-shot Pick mode (`C`) and press `G` -> Pick mode cancels cleanly and General composer opens
  await page.keyboard.press("c");
  await page.locator('[data-act="comment"][aria-pressed="true"]').waitFor();
  await page.keyboard.press("g");
  await page.locator(".popover").waitFor();
  await page.locator('[data-act="comment"][aria-pressed="false"]').waitFor();
  await page.keyboard.press("Escape");
  await page
    .locator(`${HOST_SELECTOR} .popover`)
    .waitFor({ state: "detached" });

  // 4. Agent replies on local thread -> Press `Shift+U` -> Current-target thread popover opens WITHOUT trapping focus in textarea
  await env.tools.reply_thread({
    targetId: env.sessionId,
    threadId: env.pageTwoThreadId,
    text: "Spacing looks clean.",
  });
  await page.locator('[data-act="bell"] .bell-cnt').waitFor();
  await page.keyboard.press("Shift+U");
  await page.locator(".popover").waitFor();
  const activeTagAfterU = await page.evaluate(() => {
    const sr = document.getElementById("__pair_overlay_host__")?.shadowRoot;
    return sr?.activeElement?.tagName.toLowerCase() ?? "";
  });
  assert.notEqual(activeTagAfterU, "textarea");
});

void test("Search and inline reactions keep the reply editable, and deleting a note offers Undo", async (t) => {
  const env = await setupMobileAndNavHub();
  t.after(env.close);
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage();
  page.setDefaultTimeout(5000);
  const base = env.hubUrl + "/__pair/api/artifacts/" + env.sessionId;
  const note = await fetch(base + "/notes", {
    method: "POST",
    headers: { "Content-Type": "application/json", Origin: env.hubUrl },
    body: JSON.stringify({
      anchor: { kind: "page" },
      text: "Check baseline grid",
    }),
  });
  assert.equal(note.status, 201);
  await env.tools.reply_thread({
    targetId: env.sessionId,
    threadId: env.pageTwoThreadId,
    text: "Spacing looks clean.",
  });
  await page.goto(env.hubUrl + "/s/" + env.sessionId + "/p/page-two");
  await page.locator('[data-act="bell"]').click();
  await page.getByRole("tab", { name: "Search", exact: true }).click();
  const row = page
    .locator(".cw-row")
    .filter({ hasText: "Check baseline grid" });
  await row.click();
  const pane = page.locator(".cw-pane");
  await pane.getByRole("button", { name: "Delete", exact: true }).click();
  await row.waitFor({ state: "hidden" });
  await pane.getByRole("button", { name: "Undo" }).click();
  await row.waitFor();
  await page
    .locator(".cw-row")
    .filter({ hasText: "Confirm spacing on target card" })
    .click();
  assert.equal(await pane.locator(".cw-msg.is-you .msg-reactions").count(), 0);
  await pane.locator("textarea").fill("draft");
  await pane.getByRole("button", { name: "React with 👍" }).click();
  await pane.getByLabel("Remove 👍 reaction").waitFor();
  await pane.getByRole("button", { name: "Add reaction" }).click();
  await pane.getByLabel("Recent").getByText("👀").click();
  await pane.getByLabel("Remove 👀 reaction").waitFor();
  assert.equal(await pane.locator("textarea").inputValue(), "draft");
  await pane.getByRole("button", { name: "Open" }).click();
  const inline = page.locator(".thread");
  const thumbsUp = inline.getByRole("button", { name: "Remove 👍 reaction" });
  await thumbsUp.click();
  await thumbsUp.waitFor({ state: "hidden" });
  await inline.getByRole("button", { name: "Remove 👀 reaction" }).waitFor();
  await inline.getByRole("button", { name: "Add reaction" }).click();
  await inline.getByLabel("Recent").getByText("👍").click();
  await thumbsUp.waitFor();
  assert.ok(await page.locator(".popover textarea").isEditable());
  await page
    .locator(".popover")
    .getByRole("button", { name: "Close", exact: true })
    .click();
  await page.locator('[data-act="send"]').click();
  const submission = page.waitForResponse(
    (response) =>
      response.url().endsWith("/submissions") && response.status() === 201,
  );
  await page.locator(".send-submit-btn").click();
  await submission;
  const feedback = await env.tools.read_feedback({ targetId: env.sessionId });
  const thread = feedback.batches[0]?.threads?.[0];
  assert.equal(thread?.id, env.pageTwoThreadId);
  assert.deepEqual(thread.messages[0]?.reactions, ["👀", "👍"]);
});
