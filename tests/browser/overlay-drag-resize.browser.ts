import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import {
  chromium,
  webkit,
  type BrowserContextOptions,
  type BrowserType,
  type Locator,
  type Page,
} from "playwright-core";
import {
  gone,
  installVVShim,
  seedPairSession,
  setSimulatedVV,
  settleFiniteOverlay,
  show,
} from "./motion-helpers.ts";
import { waitForFrames, waitForViewportSize } from "./surface-settled.ts";
import {
  type Box,
  assertNear,
  dragBetween,
  launchBrowserOrSkip,
  openOverlayPage,
  overlay,
  settledBox,
  startTestHub,
} from "./test-hub.ts";

const PAGE_HTML = `<!doctype html><html><body style="margin:0;padding:48px;font:16px/1.6 system-ui">
<h1>Drag & resize harness</h1>
<p id="prose-a" style="max-width:420px">First anchor paragraph for drag and resize testing.</p>
<p id="prose-b" style="max-width:420px;margin-top:24px">Second anchor paragraph for target switch reset.</p>
<div style="height:900px"></div>
</body></html>`;

const DESKTOP = { viewport: { width: 1440, height: 1000 } };

async function openHarness(
  t: TestContext,
  browserType: BrowserType,
  options: BrowserContextOptions,
): Promise<{ page: Page; feedback: () => Promise<string> } | null> {
  const { hub } = await startTestHub({ prefix: "pair-drag-resize-", t });
  const created = hub.store.createArtifact({
    title: "Drag & resize harness",
    kind: "html",
    content: PAGE_HTML,
    namespace: "artifact",
  });
  hub.store.addRevision(created.id, {
    content: PAGE_HTML.replace(
      "Drag & resize harness",
      "Drag & resize harness v2",
    ),
    summary: "Second revision",
  });
  const opened = await openOverlayPage(t, {
    engine: browserType,
    url: `${hub.url}/a/${created.id}`,
    contextOptions: options,
  });
  if (!opened) return null;
  await opened.page.locator(".dock").waitFor();
  return {
    page: opened.page,
    feedback: async () =>
      (
        await fetch(`${hub.url}/__pair/api/artifacts/${created.id}/feedback`)
      ).text(),
  };
}

async function dragEdge(
  surface: Locator,
  edge: string,
  by: { x: number; y: number },
): Promise<void> {
  await settledBox(surface);
  await dragBetween(surface.locator(`.rz[data-edge="${edge}"]`), by);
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

async function assertDragAndDblclickReset(
  surface: Locator,
  handle: Locator,
  by: { x: number; y: number },
): Promise<void> {
  const initial = await settledBox(surface);
  await dragBetween(handle, by);
  const moved = await settledBox(surface);
  assertNear(moved.x, initial.x + by.x, "drag x");
  assertNear(moved.y, initial.y + by.y, "drag y");
  await handle.dblclick();
  const reset = await settledBox(surface);
  assertNear(reset.x, initial.x, "dblclick reset x");
  assertNear(reset.y, initial.y, "dblclick reset y");
}

const RESIZE_SURFACES = [
  { name: "page note", shortcut: "g", selector: ".popover" },
  { name: "Send", shortcut: "ControlOrMeta+Enter", selector: ".send-popover" },
  { name: "Inbox", shortcut: "b", selector: ".sheet.cw" },
  { name: "Settings", shortcut: ",", selector: ".settings-modal" },
] as const;

for (const browserType of [chromium, webkit]) {
  void test(`${browserType.name()}: Popover drags by header, respects threshold, clamps, resets on dblclick and target switch`, async (t) => {
    const fx = await openHarness(t, browserType, DESKTOP);
    if (!fx) return;
    const { page } = fx;
    await page.locator("#prose-a").click();
    const popover = page.locator(".popover");
    const header = popover.locator(".pop-whisper-hd");
    const quote = popover.locator(".pop-whisper-quote");
    const initial = await settledBox(popover);

    assert.equal(
      await header.evaluate((el) => window.getComputedStyle(el).cursor),
      "grab",
    );

    // Below 4px threshold: micro-jitter does not move the popover
    await dragBetween(quote, { x: 2, y: 1 });
    const afterJitter = await settledBox(popover);
    assertNear(afterJitter.x, initial.x, "jitter x");
    assertNear(afterJitter.y, initial.y, "jitter y");

    await dragBetween(quote, { x: 140, y: 80 });
    const moved = await settledBox(popover);
    assertNear(moved.x, initial.x + 140, "moved x");
    assertNear(moved.y, initial.y + 80, "moved y");

    await dragBetween(quote, { x: 5000, y: 5000 });
    assertInsideViewport(
      await settledBox(popover),
      DESKTOP.viewport,
      "popover bottom-right",
    );
    await dragBetween(quote, { x: -5000, y: -5000 });
    assertInsideViewport(
      await settledBox(popover),
      DESKTOP.viewport,
      "popover top-left",
    );

    await quote.dblclick();
    const reset = await settledBox(popover);
    assertNear(reset.x, initial.x, "dblclick reset x");
    assertNear(reset.y, initial.y, "dblclick reset y");

    // Switching popover target resets drag translate
    await dragBetween(quote, { x: 220, y: 120 });
    assertNear((await settledBox(popover)).x, initial.x + 220, "before switch");
    await page.locator('[data-act="general"]').click();
    await settledBox(popover);
    assert.equal(
      await popover.evaluate((el) => window.getComputedStyle(el).translate),
      "none",
      "target switch must reset drag translate",
    );

    await header.locator('button[aria-label="Close"]').click();
    await popover.waitFor({ state: "detached" });
  });

  void test(`${browserType.name()}: every surface resizes from its corner, remembers the size, and resets`, async (t) => {
    const fx = await openHarness(t, browserType, DESKTOP);
    if (!fx) return;
    const { page } = fx;
    for (const { name, shortcut, selector } of RESIZE_SURFACES) {
      const surface = page.locator(selector);
      const open = async (): Promise<Box> => {
        await page.keyboard.press(shortcut);
        return settledBox(surface);
      };
      const initial = await open();
      await dragEdge(surface, "nw", { x: -60, y: -40 });
      const resized = await settledBox(surface);
      assertNear(resized.width, initial.width + 60, `${name} width`);
      assertNear(resized.height, initial.height + 40, `${name} height`);
      assertNear(resized.x, initial.x - 60, `${name} left follows pointer`);
      assertNear(resized.y, initial.y - 40, `${name} top follows pointer`);

      await page.keyboard.press("Escape");
      await surface.waitFor({ state: "detached" });
      const reopened = await open();
      assertNear(reopened.width, resized.width, `${name} reopened width`);
      assertNear(reopened.height, resized.height, `${name} reopened height`);

      await surface.locator('.rz[data-edge="se"]').dblclick();
      const reset = await settledBox(surface);
      assertNear(reset.width, initial.width, `${name} reset width`);
      assertNear(reset.height, initial.height, `${name} reset height`);
      await page.keyboard.press("Escape");
      await surface.waitFor({ state: "detached" });
    }
  });
}

void test("SettingsModal, CommandSheet, SendPopover, and OutlinePopover drag, clamp on resize, keep header controls clickable, and reset", async (t) => {
  const fx = await openHarness(t, chromium, DESKTOP);
  if (!fx) return;
  const { page } = fx;

  // SettingsModal: drag, clamp on viewport resize, dblclick reset, close/reopen reset
  await page.keyboard.press(",");
  const settings = page.locator(".settings-modal");
  const settingsTitle = settings.locator(".settings-title");
  const settingsInitial = await settledBox(settings);
  await dragBetween(settingsTitle, { x: 160, y: 70 });
  const settingsMoved = await settledBox(settings);
  assertNear(settingsMoved.x, settingsInitial.x + 160, "settings x");
  assertNear(settingsMoved.y, settingsInitial.y + 70, "settings y");

  await dragBetween(settingsTitle, { x: 4000, y: 4000 });
  await page.setViewportSize({ width: 900, height: 600 });
  await waitForViewportSize(page, 900, 600);
  assertInsideViewport(
    await settledBox(settings),
    { width: 900, height: 600 },
    "settings resized viewport",
  );
  await page.setViewportSize(DESKTOP.viewport);
  await waitForViewportSize(
    page,
    DESKTOP.viewport.width,
    DESKTOP.viewport.height,
  );

  await settingsTitle.dblclick();
  const settingsReset = await settledBox(settings);
  assertNear(settingsReset.x, settingsInitial.x, "settings dblclick x");
  assertNear(settingsReset.y, settingsInitial.y, "settings dblclick y");

  await dragBetween(settingsTitle, { x: 120, y: 50 });
  await settings.locator('button[aria-label="Close settings"]').click();
  await settings.waitFor({ state: "detached" });

  await page.keyboard.press(",");
  const settingsReopened = await settledBox(settings);
  assertNear(settingsReopened.x, settingsInitial.x, "settings reopen x");
  assertNear(settingsReopened.y, settingsInitial.y, "settings reopen y");
  await page.keyboard.press("Escape");
  await settings.waitFor({ state: "detached" });

  // CommandSheet: drag by header chrome, search input & tabs stay interactive
  await page.keyboard.press("b");
  const sheet = page.locator(".sheet.cw");
  const sheetIcon = sheet.locator(".cw-hd-ic");
  const sheetInitial = await settledBox(sheet);
  await dragBetween(sheetIcon, { x: 120, y: 60 });
  const sheetMoved = await settledBox(sheet);
  assertNear(sheetMoved.x, sheetInitial.x + 120, "sheet x");
  assertNear(sheetMoved.y, sheetInitial.y + 60, "sheet y");

  const searchInput = sheet.locator(".cw-q input");
  await searchInput.click();
  await searchInput.fill("hello");
  assert.equal(await searchInput.inputValue(), "hello");
  const searchTab = sheet.getByRole("tab", { name: /^Search(?:\s+\(\d+\))?$/ });
  await searchTab.click();
  assert.equal(await searchTab.getAttribute("aria-selected"), "true");
  assertNear((await settledBox(sheet)).x, sheetMoved.x, "sheet after controls");

  await sheetIcon.dblclick();
  const sheetReset = await settledBox(sheet);
  assertNear(sheetReset.x, sheetInitial.x, "sheet reset x");
  assertNear(sheetReset.y, sheetInitial.y, "sheet reset y");
  await sheet.locator('.cw-hd button[aria-label="Close"]').click();
  await sheet.waitFor({ state: "detached" });

  // SendPopover and OutlinePopover: drag & dblclick reset
  await page.keyboard.press("ControlOrMeta+Enter");
  const send = page.locator(".send-popover");
  await assertDragAndDblclickReset(send, send.locator(".send-title"), {
    x: -160,
    y: -90,
  });
  await send.locator('button[aria-label="Close send popover"]').click();
  await send.waitFor({ state: "detached" });

  await page.locator('[data-act="outline"]').click();
  const outline = page.locator(".outline-popover");
  await assertDragAndDblclickReset(
    outline,
    outline.locator(".outline-title-text"),
    { x: -180, y: -70 },
  );
  await outline.locator('button[aria-label="Close outline"]').click();
  await outline.waitFor({ state: "detached" });
});

void test("drag and edge-resize compose cleanly in both orders and an anchored thread gives extra height to messages", async (t) => {
  const fx = await openHarness(t, chromium, DESKTOP);
  if (!fx) return;
  const { page, feedback } = fx;

  await page.keyboard.press("g");
  const popover = page.locator(".popover");
  const quote = popover.locator(".pop-whisper-quote");
  const initial = await settledBox(popover);

  await dragBetween(quote, { x: -120, y: -80 });
  const dragged = await settledBox(popover);
  assertNear(dragged.x, initial.x - 120, "order1 dragged x");
  assertNear(dragged.y, initial.y - 80, "order1 dragged y");

  await dragEdge(popover, "nw", { x: -50, y: -40 });
  const resized = await settledBox(popover);
  assertNear(resized.x, dragged.x - 50, "order1 nw x");
  assertNear(resized.y, dragged.y - 40, "order1 nw y");
  assertNear(resized.width, dragged.width + 50, "order1 width");
  assertNear(resized.height, dragged.height + 40, "order1 height");

  await dragBetween(quote, { x: 80, y: 50 });
  const after = await settledBox(popover);
  assertNear(after.x, resized.x + 80, "order2 drag x");
  assertNear(after.y, resized.y + 50, "order2 drag y");
  assertNear(after.width, resized.width, "order2 width preserved");
  await page.keyboard.press("Escape");
  await popover.waitFor({ state: "detached" });

  // Anchored thread stays onscreen on extreme resize and viewport shrink, giving extra height to .thread
  await page.locator("#prose-a").click();
  await popover.locator("textarea").fill("Is this anchored?");
  await page.keyboard.press("Shift+Tab");
  await page.keyboard.press("Enter");
  await overlay(page, '.popover[data-has-thread="true"] .thread')
    .filter({ hasText: "Is this anchored?" })
    .waitFor();
  assert.match(await feedback(), /Is this anchored\?/);
  const beforeThread = await popover.locator(".thread").boundingBox();
  assert.ok(beforeThread);

  await dragEdge(popover, "se", { x: 5000, y: 5000 });
  const box = await settledBox(popover);
  assert.ok(box.x >= 0 && box.x + box.width <= 1440);
  assert.ok(box.y >= 0 && box.y + box.height <= 1000);
  const afterThread = await popover.locator(".thread").boundingBox();
  assert.ok(afterThread && afterThread.height > beforeThread.height + 200);

  await page.setViewportSize({ width: 900, height: 600 });
  await waitForViewportSize(page, 900, 600);
  const shrunk = await settledBox(popover);
  assert.ok(shrunk.x >= 0 && shrunk.x + shrunk.width <= 900);
  assert.ok(shrunk.y >= 0 && shrunk.y + shrunk.height <= 600);
});

void test("WebKit 375x812 touch viewport disables drag and resize handles and ignores stored sizes", async (t) => {
  const fx = await openHarness(t, webkit, {
    viewport: { width: 375, height: 812 },
    hasTouch: true,
    isMobile: true,
  });
  if (!fx) return;
  const { page } = fx;
  await page.evaluate(() => {
    localStorage.setItem(
      "pair-overlay:size:popover",
      JSON.stringify({ width: 900, height: 700 }),
    );
  });
  await page.locator('[data-act="switcher"]').waitFor({ state: "visible" });
  const generalBtn = page.locator('[data-act="general"]');
  if (await generalBtn.isVisible()) {
    await generalBtn.tap();
  } else {
    await page.locator(".overflow-btn").tap();
    await generalBtn.waitFor({ state: "visible" });
    await generalBtn.tap();
  }
  const box = await settledBox(page.locator(".popover"));
  assert.ok(box.width <= 375 && box.height < 400);
  assert.equal(await page.locator(".rz").count(), 0);
  assert.equal(await page.locator("[data-drag-handle]").count(), 0);
});

void test("Desktop Chromium: east handle overlaps border, spotlight modal resizes past 96px top cap, and lostpointercapture commits resize", async (t) => {
  const fx = await openHarness(t, chromium, {
    viewport: { width: 1280, height: 800 },
  });
  if (!fx) return;
  const { page } = fx;

  // Open Command Workbench (spotlight placement)
  await page.keyboard.press("b");
  const sheet = page.locator(".sheet.cw");
  await sheet.waitFor({ state: "visible" });
  const sheetBox = await settledBox(sheet);
  const eastHandle = await sheet.locator('.rz[data-edge="e"]').boundingBox();
  assert.ok(eastHandle);
  // East handle extends inside the modal border (not strictly outside)
  assert.ok(
    eastHandle.x < sheetBox.x + sheetBox.width - 2,
    `Expected east handle (${eastHandle.x}) to overlap inside right border (${sheetBox.x + sheetBox.width})`,
  );

  // Drag north edge up near top of viewport and south edge down near bottom: height exceeds 800 - 108 = 692px
  await dragEdge(sheet, "n", { x: 0, y: -200 });
  await dragEdge(sheet, "s", { x: 0, y: 300 });
  const tallBox = await settledBox(sheet);
  assert.ok(
    tallBox.height > 710,
    `Expected spotlight modal height (${tallBox.height}) to exceed old 96px top-padding cap`,
  );

  // Simulate lostpointercapture mid-drag: resized width must commit rather than snap back
  const beforeLost = await settledBox(sheet);
  const eHandle = await sheet.locator('.rz[data-edge="e"]').boundingBox();
  assert.ok(eHandle);
  const startX = eHandle.x + eHandle.width / 2;
  const startY = eHandle.y + eHandle.height / 2;
  await page.mouse.move(startX, startY);
  await page.mouse.down();
  await page.mouse.move(startX + 80, startY, { steps: 4 });
  await sheet.locator('.rz[data-edge="e"]').evaluate((el) => {
    el.dispatchEvent(new PointerEvent("lostpointercapture", { bubbles: true }));
  });
  await page.mouse.up();
  const afterLost = await settledBox(sheet);
  assert.ok(
    afterLost.width >= beforeLost.width + 50,
    `Expected lostpointercapture to commit resize (before=${beforeLost.width}, after=${afterLost.width})`,
  );
  await page.keyboard.press("Escape");
  await sheet.waitFor({ state: "detached" });

  // Dock-anchored popover resizes vertically (north edge) and Escape restores focus
  // to the shadow-DOM dock button that opened it.
  const generalBtn = page.locator('[data-act="general"]');
  await generalBtn.focus();
  await generalBtn.click();
  const pop = page.locator(".popover");
  await pop.waitFor({ state: "visible" });
  const popBefore = await settledBox(pop);
  await dragEdge(pop, "n", { x: 0, y: -180 });
  const popAfter = await settledBox(pop);
  assert.ok(
    popAfter.height >= popBefore.height + 100,
    `Expected popover vertical resize to grow height (before=${popBefore.height}, after=${popAfter.height})`,
  );
  await page.keyboard.press("Escape");
  await pop.waitFor({ state: "detached" });
  const restoredAct = await page.evaluate(() => {
    const host = document.getElementById("__pair_overlay_host__");
    const inner = host?.shadowRoot?.activeElement;
    return inner instanceof HTMLElement ? inner.getAttribute("data-act") : null;
  });
  assert.equal(restoredAct, "general");

  // Element-anchored popover expands vertically past initial inline maxHeight
  await page.locator("#prose-a").click();
  await pop.waitFor({ state: "visible" });
  const anchoredBefore = await settledBox(pop);
  await dragEdge(pop, "s", { x: 0, y: 200 });
  const anchoredAfter = await settledBox(pop);
  assert.ok(
    anchoredAfter.height >= anchoredBefore.height + 120,
    `Expected anchored popover vertical resize to grow height (before=${anchoredBefore.height}, after=${anchoredAfter.height})`,
  );
  await page.keyboard.press("Escape");
  await pop.waitFor({ state: "detached" });
});

const TINY_PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+ip1sAAAAASUVORK5CYII=",
  "base64",
);

for (const engine of [chromium, webkit] as const) {
  void test(`${engine.name()} iPad coarse (1024x768): single-tap reply focus, inline keyboard attachment strip with visible Send, and 44x44 corner grip resize + double-tap reset`, async (t) => {
    const { hub } = await startTestHub({
      prefix: `pair-ipad-composer-${engine.name()}-`,
      withPairPlugin: true,
      t,
    });
    await seedPairSession(hub, {
      id: "ipad-touch",
      title: "iPad Composer",
      pages: [
        {
          id: "overview",
          title: "Overview",
          kind: "html",
          content: "<article><h1>iPad Touch Check</h1><p>Body.</p></article>",
        },
      ],
    });
    const thread = hub.store.createThread("ipad-touch", {
      anchor: { type: "page", pageId: "overview" },
      text: "Check single-tap reply focus",
      pageId: "overview",
    });
    hub.store.addThreadMessage("ipad-touch", thread.id, {
      author: "agent",
      text: "Ready for reply.",
    });

    const browser = await launchBrowserOrSkip(t, engine);
    if (!browser) return;
    const context = await browser.newContext({
      viewport: { width: 1024, height: 768 },
      hasTouch: true,
      isMobile: true,
    });
    t.after(async () => context.close());
    await installVVShim(context);
    const page = await context.newPage();
    await page.goto(`${hub.url}/s/ipad-touch/p/overview`, {
      waitUntil: "load",
    });
    await show(overlay(page, ".dock"), 15_000);
    await settleFiniteOverlay(page);

    // 1) Inbox reply area focuses on a single click/tap in composer whitespace or with 12px touch drift
    await overlay(page, '.dock button[aria-label^="Inbox"]').click();
    await show(overlay(page, ".sheet.cw"));
    await overlay(page, ".sheet.cw .cw-row").first().click();
    const replyComposer = overlay(page, ".sheet.cw .cw-reply .composer");
    await show(replyComposer);

    const barBox = await overlay(
      page,
      ".sheet.cw .cw-reply .composer-bar",
    ).boundingBox();
    assert.ok(barBox);
    await page.mouse.click(
      barBox.x + barBox.width / 2,
      barBox.y + barBox.height / 2,
    );
    const focusedByClick = await page.evaluate(() => {
      const sr = document.getElementById("__pair_overlay_host__")?.shadowRoot;
      return Boolean(sr?.activeElement?.matches(".cw-reply textarea"));
    });
    assert.equal(
      focusedByClick,
      true,
      "First click in reply area must focus textarea",
    );

    await overlay(page, ".sheet.cw .cw-reply textarea").evaluate((el) => {
      if (el instanceof HTMLElement) el.blur();
    });
    await replyComposer.evaluate((el) => {
      const r = el.getBoundingClientRect();
      const x = r.left + r.width / 2;
      const y = r.top + 16;
      const fire = (type: "touchstart" | "touchend", dy: number): void => {
        const pt = { identifier: 9, target: el, clientX: x, clientY: y + dy };
        const list = type === "touchend" ? [] : [pt];
        const ev = new Event(type, {
          bubbles: true,
          composed: true,
          cancelable: true,
        });
        Object.defineProperty(ev, "touches", { value: list });
        Object.defineProperty(ev, "targetTouches", { value: list });
        Object.defineProperty(ev, "changedTouches", { value: [pt] });
        el.dispatchEvent(ev);
      };
      fire("touchstart", 0);
      fire("touchend", 12);
    });
    const focusedByDriftTap = await page.evaluate(() => {
      const sr = document.getElementById("__pair_overlay_host__")?.shadowRoot;
      return Boolean(sr?.activeElement?.matches(".cw-reply textarea"));
    });
    assert.equal(
      focusedByDriftTap,
      true,
      "Single touch tap with 12px drift must focus reply textarea",
    );

    await setSimulatedVV(page, { height: 360, offsetTop: 0 });
    await page.waitForTimeout(260);
    await setSimulatedVV(page, null);
    await page.waitForTimeout(260);
    const refocused = await overlay(
      page,
      ".sheet.cw .cw-reply textarea",
    ).evaluate((el) => {
      if (!(el instanceof HTMLTextAreaElement)) return false;
      let calls = 0;
      const orig = el.focus.bind(el);
      el.focus = (opts?: FocusOptions): void => {
        calls += 1;
        orig(opts);
      };
      try {
        const r = el.getBoundingClientRect();
        const pt = {
          identifier: 10,
          target: el,
          clientX: r.left + 20,
          clientY: r.top + 16,
        };
        for (const type of ["touchstart", "touchend"] as const) {
          const ev = new Event(type, {
            bubbles: true,
            composed: true,
            cancelable: true,
          });
          Object.defineProperty(ev, "touches", {
            value: type === "touchend" ? [] : [pt],
          });
          Object.defineProperty(ev, "targetTouches", {
            value: type === "touchend" ? [] : [pt],
          });
          Object.defineProperty(ev, "changedTouches", { value: [pt] });
          el.dispatchEvent(ev);
        }
      } finally {
        el.focus = orig;
      }
      return calls === 1;
    });
    assert.equal(
      refocused,
      true,
      "Single tap after settled keyboard dismissal must refocus textarea",
    );

    await overlay(page, '.sheet.cw .cw-hd button[aria-label="Close"]').click();
    await gone(overlay(page, ".sheet.cw"));
    await settleFiniteOverlay(page);

    // 2) Floating Ask/Note composer on iPad: wide auto-fit, inline 34px attachment strip when keyboard open, Send visible
    await overlay(page, '.dock button[data-act="general"]').click();
    const pop = overlay(page, ".popover");
    await show(pop);
    await settleFiniteOverlay(page);

    await overlay(page, ".popover textarea").click();
    await overlay(page, ".popover textarea").fill(
      "Line 1\nLine 2\nLine 3\nLine 4\nLine 5",
    );
    await overlay(page, '.popover .composer input[type="file"]').setInputFiles({
      name: "sketch.png",
      mimeType: "image/png",
      buffer: TINY_PNG,
    });
    await show(
      overlay(page, ".popover .composer-scroll .composer-atts-shelf .att img"),
    );

    await setSimulatedVV(page, { height: 360, offsetTop: 0 });
    await show(
      overlay(page, ".popover .composer-bar .composer-bar-atts .att img"),
    );
    const kbState = await page.evaluate(() => {
      const sr = document.getElementById("__pair_overlay_host__")?.shadowRoot;
      const q = (sel: string): HTMLElement => {
        const found = sr?.querySelector<HTMLElement>(sel);
        if (!found) throw new Error(`Missing ${sel}`);
        return found;
      };
      return {
        surfaceMode: q(".ov-root").dataset.surfaceMode,
        popW: Math.round(q(".popover").getBoundingClientRect().width),
        attW: Math.round(
          q(".popover .composer-bar-atts .att").getBoundingClientRect().width,
        ),
        sendBottom: Math.round(
          q(".popover .enter").getBoundingClientRect().bottom,
        ),
        rzCount: sr?.querySelectorAll(".popover .rz").length ?? 0,
        gripW: Math.round(
          q(".popover .rz-corner-grip").getBoundingClientRect().width,
        ),
        gripH: Math.round(
          q(".popover .rz-corner-grip").getBoundingClientRect().height,
        ),
        headerTouchAction: getComputedStyle(q(".popover .ov-hd")).touchAction,
      };
    });
    assert.equal(kbState.surfaceMode, "floating");
    assert.ok(
      kbState.popW >= 480 && kbState.popW <= 680,
      `width ${kbState.popW} out of [480,680]`,
    );
    assert.equal(kbState.attW, 34);
    assert.ok(
      kbState.sendBottom <= 360,
      `Send button clipped: ${kbState.sendBottom} > 360`,
    );
    assert.equal(kbState.rzCount, 1);
    assert.equal(kbState.gripW, 44);
    assert.equal(kbState.gripH, 44);
    assert.equal(kbState.headerTouchAction, "none");

    await setSimulatedVV(page, null);
    await show(
      overlay(page, ".popover .composer-scroll .composer-atts-shelf .att img"),
    );

    // 3) Header drag + 44x44 corner-grip resize + touch double-tap reset
    const before = await pop.boundingBox();
    assert.ok(before);
    const hdBox = await overlay(page, ".popover .ov-hd").boundingBox();
    assert.ok(hdBox);
    await page.mouse.move(
      hdBox.x + hdBox.width * 0.4,
      hdBox.y + hdBox.height / 2,
    );
    await page.mouse.down();
    await page.mouse.move(
      hdBox.x + hdBox.width * 0.4 - 100,
      Math.max(40, hdBox.y - 120),
      { steps: 6 },
    );
    await page.mouse.up();
    await waitForFrames(page, 2);
    const afterDrag = await pop.boundingBox();
    assert.ok(
      afterDrag &&
        (Math.abs(afterDrag.x - before.x) > 20 ||
          Math.abs(afterDrag.y - before.y) > 20),
    );

    const gripBox = await overlay(
      page,
      ".popover .rz-corner-grip",
    ).boundingBox();
    assert.ok(gripBox);
    await page.mouse.move(
      gripBox.x + gripBox.width / 2,
      gripBox.y + gripBox.height / 2,
    );
    await page.mouse.down();
    await page.mouse.move(
      gripBox.x + gripBox.width / 2 + 120,
      gripBox.y + gripBox.height / 2 + 120,
      { steps: 6 },
    );
    await page.mouse.up();
    await waitForFrames(page, 2);
    const afterResize = await pop.boundingBox();
    assert.ok(
      afterResize &&
        afterResize.width >= afterDrag.width + 80 &&
        afterResize.height >= afterDrag.height + 80,
    );

    await overlay(page, ".popover .rz-corner-grip").evaluate((grip) => {
      const r = grip.getBoundingClientRect();
      const x = r.left + r.width / 2;
      const y = r.top + r.height / 2;
      for (const type of [
        "pointerdown",
        "pointerup",
        "pointerdown",
        "pointerup",
      ] as const) {
        grip.dispatchEvent(
          new PointerEvent(type, {
            bubbles: true,
            composed: true,
            pointerId: 12,
            pointerType: "touch",
            isPrimary: true,
            button: 0,
            clientX: x,
            clientY: y,
          }),
        );
      }
    });
    await waitForFrames(page, 3);
    assert.equal(await pop.getAttribute("data-resized"), null);
  });
}
