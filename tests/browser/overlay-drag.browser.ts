import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import test, { type TestContext } from "node:test";
import {
  chromium,
  webkit,
  type BrowserContextOptions,
  type BrowserType,
  type Locator,
  type Page,
} from "playwright-core";
import { createPairServer } from "../../packages/server/src/index.ts";

const PAGE_HTML = `<!doctype html><html><body style="margin:0;padding:48px;font:16px/1.6 system-ui">
<h1>Drag harness</h1>
<p id="prose-a" style="max-width:420px">First anchor paragraph for drag testing.</p>
<p id="prose-b" style="max-width:420px;margin-top:24px">Second anchor paragraph for target switch reset.</p>
<div style="height:900px"></div>
</body></html>`;

const PAGE_HTML_V2 = PAGE_HTML.replace("Drag harness", "Drag harness v2");

interface Box {
  x: number;
  y: number;
  width: number;
  height: number;
}

const DESKTOP = { viewport: { width: 1440, height: 1000 } };

async function openHarness(
  t: TestContext,
  browserType: BrowserType,
  options: BrowserContextOptions,
): Promise<{ page: Page }> {
  const dir = mkdtempSync(path.join(os.tmpdir(), "pair-drag-browser-"));
  const hub = createPairServer({
    port: 0,
    host: "127.0.0.1",
    stateDir: path.join(dir, "state"),
    configDir: path.join(dir, "config"),
    heartbeatMs: 0,
  });
  await hub.listen();
  const browser = await browserType.launch({ headless: true });
  t.after(async () => {
    await browser.close();
    await hub.close();
    rmSync(dir, { recursive: true, force: true });
  });
  const created = hub.store.createArtifact({
    title: "Drag harness",
    kind: "html",
    content: PAGE_HTML,
    namespace: "artifact",
  });
  hub.store.addRevision(created.id, {
    content: PAGE_HTML_V2,
    summary: "Second revision",
  });
  const context = await browser.newContext(options);
  const page = await context.newPage();
  await page.goto(`${hub.url}/a/${created.id}`, { waitUntil: "load" });
  await page.locator('[data-act="general"]').waitFor();
  return { page };
}

async function settledBox(surface: Locator): Promise<Box> {
  await surface.evaluate(async (el) => {
    await Promise.allSettled(el.getAnimations().map((a) => a.finished));
  });
  const box = await surface.boundingBox();
  assert.ok(box);
  return box;
}

async function dragFrom(
  handle: Locator,
  by: { x: number; y: number },
  offset?: { x: number; y: number },
): Promise<void> {
  const box = await handle.boundingBox();
  assert.ok(box);
  const { mouse } = handle.page();
  const startX = box.x + (offset ? offset.x : box.width / 2);
  const startY = box.y + (offset ? offset.y : box.height / 2);
  await mouse.move(startX, startY);
  await mouse.down();
  await mouse.move(startX + by.x / 2, startY + by.y / 2);
  await mouse.move(startX + by.x, startY + by.y);
  await mouse.up();
}

function assertNear(actual: number, expected: number, label: string): void {
  assert.ok(
    Math.abs(actual - expected) <= 2,
    `${label}: expected about ${expected}, got ${actual}`,
  );
}

function assertInsideViewport(
  box: Box,
  vp: { width: number; height: number },
  label: string,
): void {
  assert.ok(box.x >= 11, `${label}: left ${box.x} < 12`);
  assert.ok(box.y >= 11, `${label}: top ${box.y} < 12`);
  assert.ok(
    box.x + box.width <= vp.width - 11,
    `${label}: right ${box.x + box.width} > ${vp.width - 12}`,
  );
  assert.ok(
    box.y + box.height <= vp.height - 11,
    `${label}: bottom ${box.y + box.height} > ${vp.height - 12}`,
  );
}

for (const browserType of [chromium, webkit]) {
  void test(`${browserType.name()}: Popover drags by header, respects threshold, clamps, resets on dblclick and target switch`, async (t) => {
    const { page } = await openHarness(t, browserType, DESKTOP);
    await page.locator("#prose-a").click();
    const popover = page.locator(".popover");
    const header = popover.locator(".pop-whisper-hd");
    const initial = await settledBox(popover);

    const cursor = await header.evaluate(
      (el) => window.getComputedStyle(el).cursor,
    );
    assert.equal(cursor, "grab");

    // Below 4px threshold: plain micro-jitter must not move the popover
    await dragFrom(popover.locator(".pop-whisper-quote"), { x: 2, y: 1 });
    const afterJitter = await settledBox(popover);
    assertNear(afterJitter.x, initial.x, "jitter x");
    assertNear(afterJitter.y, initial.y, "jitter y");

    // Drag cleanly to new offset
    await dragFrom(popover.locator(".pop-whisper-quote"), { x: 140, y: 80 });
    const moved = await settledBox(popover);
    assertNear(moved.x, initial.x + 140, "moved x");
    assertNear(moved.y, initial.y + 80, "moved y");

    // Drag far off-screen: clamps strictly within 12px viewport margin
    await dragFrom(popover.locator(".pop-whisper-quote"), { x: 5000, y: 5000 });
    const clampedBR = await settledBox(popover);
    assertInsideViewport(clampedBR, DESKTOP.viewport, "popover bottom-right");

    await dragFrom(popover.locator(".pop-whisper-quote"), {
      x: -5000,
      y: -5000,
    });
    const clampedTL = await settledBox(popover);
    assertInsideViewport(clampedTL, DESKTOP.viewport, "popover top-left");

    // Double-click header background resets back to default anchor
    await popover.locator(".pop-whisper-quote").dblclick();
    const reset = await settledBox(popover);
    assertNear(reset.x, initial.x, "dblclick reset x");
    assertNear(reset.y, initial.y, "dblclick reset y");

    // Switching popover target (idKey changes while Popover stays mounted) resets drag offset
    await dragFrom(popover.locator(".pop-whisper-quote"), { x: 220, y: 120 });
    const beforeSwitch = await settledBox(popover);
    assertNear(beforeSwitch.x, initial.x + 220, "before switch x");
    await page.locator('[data-act="general"]').click();
    await settledBox(popover);
    const switchedTranslate = await popover.evaluate(
      (el) => window.getComputedStyle(el).translate,
    );
    assert.equal(
      switchedTranslate,
      "none",
      "target switch must reset drag translate",
    );

    // Header Close button clicks cleanly without triggering drag
    await header.locator('button[aria-label="Close"]').click();
    await popover.waitFor({ state: "detached" });
  });
}

void test("SettingsModal, CommandSheet, SendPopover, and OutlinePopover drag, clamp on resize, keep header controls clickable, and reset", async (t) => {
  const { page } = await openHarness(t, chromium, DESKTOP);

  // SettingsModal: drag, clamp on window resize, reset on dblclick, close & reopen resets
  await page.keyboard.press(",");
  const settings = page.locator(".settings-modal");
  const settingsTitle = settings.locator(".settings-title");
  const settingsInitial = await settledBox(settings);

  await dragFrom(settingsTitle, { x: 160, y: 70 });
  const settingsMoved = await settledBox(settings);
  assertNear(settingsMoved.x, settingsInitial.x + 160, "settings x");
  assertNear(settingsMoved.y, settingsInitial.y + 70, "settings y");

  await dragFrom(settingsTitle, { x: 4000, y: 4000 });
  await page.setViewportSize({ width: 900, height: 600 });
  await page.waitForTimeout(150);
  const settingsShrunk = await settledBox(settings);
  assertInsideViewport(
    settingsShrunk,
    { width: 900, height: 600 },
    "settings resized viewport",
  );
  await page.setViewportSize(DESKTOP.viewport);
  await page.waitForTimeout(150);

  await settingsTitle.dblclick();
  const settingsReset = await settledBox(settings);
  assertNear(settingsReset.x, settingsInitial.x, "settings dblclick x");
  assertNear(settingsReset.y, settingsInitial.y, "settings dblclick y");

  await dragFrom(settingsTitle, { x: 120, y: 50 });
  await settings.locator('button[aria-label="Close settings"]').click();
  await settings.waitFor({ state: "detached" });

  await page.keyboard.press(",");
  const settingsReopened = await settledBox(settings);
  assertNear(settingsReopened.x, settingsInitial.x, "settings reopen x");
  assertNear(settingsReopened.y, settingsInitial.y, "settings reopen y");
  await page.keyboard.press("Escape");
  await settings.waitFor({ state: "detached" });

  // CommandSheet: drag by header chrome, search input & scope buttons remain interactive
  await page.keyboard.press("b");
  const sheet = page.locator(".sheet.cw");
  const sheetIcon = sheet.locator(".cw-hd-ic");
  const sheetInitial = await settledBox(sheet);

  await dragFrom(sheetIcon, { x: 120, y: 60 });
  const sheetMoved = await settledBox(sheet);
  assertNear(sheetMoved.x, sheetInitial.x + 120, "sheet x");
  assertNear(sheetMoved.y, sheetInitial.y + 60, "sheet y");

  // Interactive children inside .cw-hd still work without moving the modal
  const searchInput = sheet.locator(".cw-q input");
  await searchInput.click();
  await searchInput.fill("hello");
  assert.equal(await searchInput.inputValue(), "hello");
  const searchTab = sheet.getByRole("tab", { name: "Search", exact: true });
  await searchTab.click();
  assert.equal(await searchTab.getAttribute("aria-selected"), "true");
  const sheetAfterControls = await settledBox(sheet);
  assertNear(sheetAfterControls.x, sheetMoved.x, "sheet x after controls");

  await sheetIcon.dblclick();
  const sheetReset = await settledBox(sheet);
  assertNear(sheetReset.x, sheetInitial.x, "sheet reset x");
  assertNear(sheetReset.y, sheetInitial.y, "sheet reset y");
  await sheet.locator('.cw-hd button[aria-label="Close"]').click();
  await sheet.waitFor({ state: "detached" });

  // SendPopover: drag and dblclick reset
  await page.keyboard.press("ControlOrMeta+Enter");
  const send = page.locator(".send-popover");
  const sendTitle = send.locator(".send-title");
  const sendInitial = await settledBox(send);
  await dragFrom(sendTitle, { x: -160, y: -90 });
  const sendMoved = await settledBox(send);
  assertNear(sendMoved.x, sendInitial.x - 160, "send x");
  assertNear(sendMoved.y, sendInitial.y - 90, "send y");
  await sendTitle.dblclick();
  const sendReset = await settledBox(send);
  assertNear(sendReset.x, sendInitial.x, "send reset x");
  assertNear(sendReset.y, sendInitial.y, "send reset y");
  await send.locator('button[aria-label="Close send popover"]').click();
  await send.waitFor({ state: "detached" });

  // OutlinePopover (docked at mr with base translate 0 -50%): drags smoothly without jumping
  await page.locator('[data-act="outline"]').click();
  const outline = page.locator(".outline-popover");
  const outlineTitle = outline.locator(".outline-title");
  const outlineInitial = await settledBox(outline);
  await dragFrom(outlineTitle, { x: -180, y: 70 });
  const outlineMoved = await settledBox(outline);
  assertNear(outlineMoved.x, outlineInitial.x - 180, "outline x");
  assertNear(outlineMoved.y, outlineInitial.y + 70, "outline y");
  await outlineTitle.dblclick();
  const outlineReset = await settledBox(outline);
  assertNear(outlineReset.x, outlineInitial.x, "outline reset x");
  assertNear(outlineReset.y, outlineInitial.y, "outline reset y");
  await outline.locator('button[aria-label="Close outline"]').click();
  await outline.waitFor({ state: "detached" });
});

void test("drag and edge-resize compose cleanly in both orders without jumping", async (t) => {
  const { page } = await openHarness(t, chromium, DESKTOP);
  await page.keyboard.press("g");
  const popover = page.locator(".popover");
  const quote = popover.locator(".pop-whisper-quote");
  const initial = await settledBox(popover);

  // Order 1: Drag first, then resize nw corner
  await dragFrom(quote, { x: -120, y: -80 });
  const dragged = await settledBox(popover);
  assertNear(dragged.x, initial.x - 120, "order1 dragged x");
  assertNear(dragged.y, initial.y - 80, "order1 dragged y");

  await dragFrom(popover.locator('.rz[data-edge="nw"]'), { x: -50, y: -40 });
  const resizedAfterDrag = await settledBox(popover);
  assertNear(resizedAfterDrag.x, dragged.x - 50, "order1 nw x");
  assertNear(resizedAfterDrag.y, dragged.y - 40, "order1 nw y");
  assertNear(resizedAfterDrag.width, dragged.width + 50, "order1 width");
  assertNear(resizedAfterDrag.height, dragged.height + 40, "order1 height");

  // Order 2: Drag again after resize -> moves smoothly from resized position
  await dragFrom(quote, { x: 80, y: 50 });
  const draggedAfterResize = await settledBox(popover);
  assertNear(draggedAfterResize.x, resizedAfterDrag.x + 80, "order2 drag x");
  assertNear(draggedAfterResize.y, resizedAfterDrag.y + 50, "order2 drag y");
  assertNear(
    draggedAfterResize.width,
    resizedAfterDrag.width,
    "order2 width preserved",
  );
});

void test("mobile touch viewport disables desktop header drag handles", async (t) => {
  const { page } = await openHarness(t, webkit, {
    viewport: { width: 375, height: 812 },
    hasTouch: true,
    isMobile: true,
  });
  await page.locator('[data-act="general"]').tap();
  const popover = page.locator(".popover");
  await settledBox(popover);
  assert.equal(await page.locator("[data-drag-handle]").count(), 0);
});
