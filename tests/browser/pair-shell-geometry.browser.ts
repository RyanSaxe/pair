import assert from "node:assert/strict";
import test from "node:test";
import type { Browser, Page } from "playwright-core";
import { chromium, webkit } from "playwright-core";
import { updateTargetStatus } from "../../packages/server/src/index.ts";
import { gotoOverlayPage, setupGeometryHub } from "./geometry-fixture.ts";
import {
  launchBrowserOrSkip,
  overlay,
  waitOverlaySettled,
} from "./test-hub.ts";

async function verifyWorkDockNoPageShift(
  browser: Browser,
  spec: {
    readonly label: string;
    readonly width: number;
    readonly height: number;
    readonly workUrl: string;
  },
): Promise<void> {
  const ctx = await browser.newContext({
    viewport: { width: spec.width, height: spec.height },
    hasTouch: true,
    isMobile: true,
  });
  try {
    const page = await ctx.newPage();
    await gotoOverlayPage(page, spec.workUrl);
    const readDoc = () =>
      page.locator(".pair-doc").evaluate((doc) => {
        const r = doc.getBoundingClientRect();
        const cs = getComputedStyle(doc);
        return `${Math.round(r.width)}:${Math.round(r.left)}:${cs.paddingLeft}:${cs.paddingRight}:${cs.paddingBottom}`;
      });
    const before = await readDoc();
    await overlay(page, ".dock .grip").click();
    await overlay(page, ".dock.min:not(.folding)").waitFor();
    await waitOverlaySettled(page);
    assert.equal(await readDoc(), before, `${spec.label}: fold shifted doc`);
    await overlay(page, ".dock.min .grip").click();
    await overlay(page, ".dock:not(.min):not(.folding)").waitFor();
    await waitOverlaySettled(page);
    assert.equal(await readDoc(), before, `${spec.label}: unfold shifted doc`);
  } finally {
    await ctx.close();
  }
}

async function countVisiblePins(page: Page): Promise<number> {
  return overlay(page, ".ov-pin, .mark-corner-trigger").evaluateAll(
    (els) =>
      els.filter((el) => {
        const r = el.getBoundingClientRect();
        return r.width > 0 && r.height > 0;
      }).length,
  );
}

void test("Pair shell geometry-driven dock clearance, short-landscape drawer, and modal-aware PinsLayer", async (t) => {
  const { hub, hubUrl, sessionId } = await setupGeometryHub(t);
  const chrome = await launchBrowserOrSkip(t, chromium);
  const wk = await launchBrowserOrSkip(t, webkit);
  if (!chrome || !wk) return;

  const workUrl = `${hubUrl}/s/${sessionId}/work`;
  const overviewUrl = `${hubUrl}/s/${sessionId}/p/overview`;

  await verifyWorkDockNoPageShift(chrome, {
    label: "foldable-720x540",
    width: 720,
    height: 540,
    workUrl,
  });
  await verifyWorkDockNoPageShift(wk, {
    label: "ipad-1024x768",
    width: 1024,
    height: 768,
    workUrl,
  });

  // Short landscape touch (844x390 WebKit) defaults sidebar rail to off-canvas drawer
  const landscapeCtx = await wk.newContext({
    viewport: { width: 844, height: 390 },
    hasTouch: true,
    isMobile: true,
  });
  const landscapePage = await landscapeCtx.newPage();
  await gotoOverlayPage(landscapePage, workUrl);
  const layout = await landscapePage.evaluate(() => {
    const railRect = document
      .querySelector(".pair-rail")
      ?.getBoundingClientRect();
    const docRect = document
      .querySelector(".pair-doc")
      ?.getBoundingClientRect();
    return {
      railHiddenOffCanvas: !railRect || railRect.right <= 2,
      docWidth: docRect?.width ?? 0,
      innerWidth: window.innerWidth,
    };
  });
  assert.equal(layout.railHiddenOffCanvas, true);
  assert.ok(layout.docWidth >= layout.innerWidth * 0.85);

  // Tap navigate -> reopen sidebar -> tap navigate again in short-landscape WebKit
  await overlay(landscapePage, '[data-act="action:pair-sidebar"]').tap();
  await landscapePage.waitForSelector('html[data-sidebar="open"]');
  await landscapePage
    .locator('#pairNav a.pair-nav-item[href$="/p/overview"]')
    .tap();
  await landscapePage.waitForURL(/\/p\/overview$/);
  await overlay(landscapePage, '[data-act="action:pair-sidebar"]').tap();
  await landscapePage.waitForSelector('html[data-sidebar="open"]');
  await landscapePage.locator('#pairNav a.pair-nav-item[href$="/work"]').tap();
  await landscapePage.waitForURL(/\/work$/);
  await landscapeCtx.close();

  // Short-landscape touch (Chromium CDP real touch): a tap with 2-3px finger
  // jitter inside a non-scrollable sidebar must NOT preventDefault touchmove
  // (which suppresses synthetic click), while a 24px drag still locks scroll.
  const touchCtx = await chrome.newContext({
    viewport: { width: 844, height: 390 },
    hasTouch: true,
    isMobile: true,
  });
  const touchPage = await touchCtx.newPage();
  const cdp = await touchCtx.newCDPSession(touchPage);
  await gotoOverlayPage(touchPage, workUrl);
  await overlay(touchPage, '[data-act="action:pair-sidebar"]').tap();
  await touchPage.waitForSelector('html[data-sidebar="open"]');
  await touchPage.waitForFunction(() => {
    const r = document
      .querySelector('#pairNav a.pair-nav-item[href$="/p/overview"]')
      ?.getBoundingClientRect();
    return Boolean(r && r.left >= 0 && r.width > 40);
  });
  await touchPage.waitForTimeout(400);
  const linkCenter = await touchPage
    .locator('#pairNav a.pair-nav-item[href$="/p/overview"]')
    .evaluate((el) => {
      const r = el.getBoundingClientRect();
      return {
        x: Math.round(r.left + r.width / 2),
        y: Math.round(r.top + r.height / 2),
      };
    });
  await touchPage.evaluate(() => {
    document.documentElement.dataset.movePrevented = "";
    window.addEventListener(
      "touchmove",
      (e) => {
        document.documentElement.dataset.movePrevented += e.defaultPrevented
          ? "1"
          : "0";
      },
      false,
    );
  });
  await cdp.send("Input.dispatchTouchEvent", {
    type: "touchStart",
    touchPoints: [{ x: linkCenter.x, y: linkCenter.y }],
  });
  await cdp.send("Input.dispatchTouchEvent", {
    type: "touchMove",
    touchPoints: [{ x: linkCenter.x + 2, y: linkCenter.y + 3 }],
  });
  await cdp.send("Input.dispatchTouchEvent", {
    type: "touchEnd",
    touchPoints: [],
  });
  await touchPage.waitForFunction(
    () => window.location.pathname.endsWith("/p/overview"),
    undefined,
    { timeout: 5000 },
  );
  const jitterFlags = await touchPage.evaluate(
    () => document.documentElement.dataset.movePrevented ?? "",
  );
  assert.equal(jitterFlags.includes("1"), false);

  // Reopen sidebar and tap .pair-scrim with 3px touch jitter: must NOT
  // preventDefault touchmove and must collapse the drawer cleanly.
  await overlay(touchPage, '[data-act="action:pair-sidebar"]').tap();
  await touchPage.waitForSelector('html[data-sidebar="open"]');
  await touchPage.waitForTimeout(400);
  await touchPage.evaluate(() => {
    document.documentElement.dataset.movePrevented = "";
  });
  await cdp.send("Input.dispatchTouchEvent", {
    type: "touchStart",
    touchPoints: [{ x: 760, y: 200 }],
  });
  await cdp.send("Input.dispatchTouchEvent", {
    type: "touchMove",
    touchPoints: [{ x: 763, y: 202 }],
  });
  await cdp.send("Input.dispatchTouchEvent", {
    type: "touchEnd",
    touchPoints: [],
  });
  await touchPage.waitForFunction(
    () => document.documentElement.dataset.sidebar !== "open",
    undefined,
    { timeout: 5000 },
  );
  const scrimJitterFlags = await touchPage.evaluate(
    () => document.documentElement.dataset.movePrevented ?? "",
  );
  assert.equal(scrimJitterFlags.includes("1"), false);
  await touchCtx.close();

  // Desktop: sidebar unseen badge, past-round Top-Edge Console, run drawer, ceiling retract, iframe & modal-aware PinsLayer
  const desktopCtx = await chrome.newContext({
    viewport: { width: 1280, height: 800 },
  });
  const page = await desktopCtx.newPage();

  await gotoOverlayPage(page, `${hubUrl}/s/${sessionId}/agreed`);
  assert.equal(
    (
      await overlay(
        page,
        '[data-act="action:pair-sidebar"] .bell-cnt',
      ).textContent()
    )?.trim(),
    "2",
  );

  await gotoOverlayPage(page, `${hubUrl}/s/${sessionId}/r/1/p/overview`);
  const readHeadingTop = () =>
    page
      .locator(".pair-doc h1")
      .evaluate((el) => el.getBoundingClientRect().top);
  assert.equal(await page.locator(".pair-past-round-banner").count(), 0);
  assert.equal(await overlay(page, ".status-pill").count(), 0);
  const consoleText = (await overlay(page, ".tec").textContent()) ?? "";
  assert.match(consoleText, /Round 1 · Read only/);
  assert.match(consoleText, /Round 2/);
  const baselineHeadingTop = await readHeadingTop();

  updateTargetStatus(hub, sessionId, {
    runId: "main",
    label: "Verification run",
    state: "running",
    text: "Checking a long status message that must wrap cleanly inside the Top-Edge Console without clipping past the border",
  });
  await overlay(page, 'button[aria-label="Toggle run list"]').click();
  await overlay(page, ".tec-drawer").waitFor({ state: "visible" });
  const drawerCheck = await page.evaluate(() => {
    const sr = document.getElementById("__pair_overlay_host__")?.shadowRoot;
    const drawer = sr?.querySelector(".tec-drawer");
    const tec = sr?.querySelector(".tec");
    const textEl = sr?.querySelector(".tec-tl-text");
    if (!sr || !drawer || !tec || !textEl) return null;
    return {
      timelineCount: sr.querySelectorAll(".tec-tl").length,
      scrollOverflow: drawer.scrollWidth - drawer.clientWidth,
      textClipsRight:
        textEl.getBoundingClientRect().right >
        tec.getBoundingClientRect().right + 1,
    };
  });
  assert.ok(drawerCheck);
  assert.equal(drawerCheck.timelineCount, 1);
  assert.ok(drawerCheck.scrollOverflow <= 1);
  assert.equal(drawerCheck.textClipsRight, false);
  assert.equal(await readHeadingTop(), baselineHeadingTop);

  updateTargetStatus(hub, sessionId, {
    runId: "main",
    state: "done",
    text: "Done",
  });
  await overlay(page, '.tec[data-idle="true"]').waitFor({
    state: "visible",
    timeout: 4_000,
  });
  assert.equal(await overlay(page, '.tec[data-tone="ok"]').count(), 0);
  assert.equal(await overlay(page, ".tec-rail.is-draining").count(), 0);
  assert.equal(await overlay(page, ".tec-run-row.is-done").count(), 1);

  await overlay(page, 'button[aria-label="Retract status console"]').click();
  await overlay(page, ".tec.is-tucked").waitFor({ state: "visible" });
  await waitOverlaySettled(page);
  assert.equal(await readHeadingTop(), baselineHeadingTop);
  await overlay(page, 'button[aria-label="Expand status console"]').click();
  await overlay(page, ".tec:not(.is-tucked)").waitFor({ state: "visible" });
  await waitOverlaySettled(page);
  assert.equal(await readHeadingTop(), baselineHeadingTop);

  await gotoOverlayPage(page, overviewUrl);
  assert.ok((await countVisiblePins(page)) >= 1);
  const frame = page.frameLocator("#geo-embedded-frame");
  await frame.locator("#inner-proto").waitFor({ state: "visible" });
  await waitOverlaySettled(page);
  assert.equal(await frame.locator("#__pair_overlay_host__").count(), 0);

  await page.evaluate(() => {
    const dlg = document.getElementById("geo-native-modal");
    if (dlg instanceof HTMLDialogElement) dlg.showModal();
  });
  await page.waitForFunction(
    () => {
      const sr = document.getElementById("__pair_overlay_host__")?.shadowRoot;
      const els = [
        ...(sr?.querySelectorAll(".ov-pin, .mark-corner-trigger") ?? []),
      ];
      return els.every((el) => {
        const r = el.getBoundingClientRect();
        return r.width <= 0 || r.height <= 0;
      });
    },
    undefined,
    { timeout: 1500 },
  );
  assert.equal(await countVisiblePins(page), 0);

  await page.evaluate(() => {
    const dlg = document.getElementById("geo-native-modal");
    if (dlg instanceof HTMLDialogElement) dlg.close();
  });
  await waitOverlaySettled(page);
  assert.ok((await countVisiblePins(page)) >= 1);

  await gotoOverlayPage(page, workUrl);
  await page.locator('[data-work-tab-btn="proposed"]').click();
  await waitOverlaySettled(page);
  assert.ok((await countVisiblePins(page)) >= 1);

  await page.click('[data-proposal-menu-toggle="1"]');
  await page.waitForFunction(
    () => {
      const sr = document.getElementById("__pair_overlay_host__")?.shadowRoot;
      const els = [
        ...(sr?.querySelectorAll(".ov-pin, .mark-corner-trigger") ?? []),
      ];
      return els.every((el) => {
        const r = el.getBoundingClientRect();
        return r.width <= 0 || r.height <= 0;
      });
    },
    undefined,
    { timeout: 1500 },
  );
  assert.equal(await countVisiblePins(page), 0);

  await page.keyboard.press("Escape");
  await waitOverlaySettled(page);
  assert.ok((await countVisiblePins(page)) >= 1);
  await desktopCtx.close();
});
