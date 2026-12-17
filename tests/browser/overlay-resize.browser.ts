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
<h1>Resize harness</h1>
<p id="prose" style="max-width:420px">Anchor paragraph for notes and questions.</p>
<div style="height:900px"></div>
</body></html>`;

interface Box {
  x: number;
  y: number;
  width: number;
  height: number;
}

async function openHarness(
  t: TestContext,
  browserType: BrowserType,
  options: BrowserContextOptions,
): Promise<{ page: Page; feedback: () => Promise<string> }> {
  const dir = mkdtempSync(path.join(os.tmpdir(), "pair-resize-browser-"));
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
  const res = await fetch(`${hub.url}/api/artifacts`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      title: "Resize harness",
      kind: "html",
      content: PAGE_HTML,
      namespace: "artifact",
    }),
  });
  assert.equal(res.status, 201);
  const id = /"id":"([^"]+)"/.exec(await res.text())?.[1];
  assert.ok(id);
  const context = await browser.newContext(options);
  const page = await context.newPage();
  await page.goto(`${hub.url}/a/${id}`, { waitUntil: "load" });
  await page.locator('[data-act="general"]').waitFor();
  return {
    page,
    feedback: async () =>
      (await fetch(`${hub.url}/__pair/api/artifacts/${id}/feedback`)).text(),
  };
}

async function settledBox(surface: Locator): Promise<Box> {
  await surface.evaluate(async (el) => {
    await Promise.allSettled(el.getAnimations().map((a) => a.finished));
  });
  const box = await surface.boundingBox();
  assert.ok(box);
  return box;
}

async function dragEdge(
  surface: Locator,
  edge: string,
  by: { x: number; y: number },
): Promise<void> {
  await settledBox(surface);
  const grip = await surface.locator(`.rz[data-edge="${edge}"]`).boundingBox();
  assert.ok(grip);
  const { mouse } = surface.page();
  const x = grip.x + grip.width / 2;
  const y = grip.y + grip.height / 2;
  await mouse.move(x, y);
  await mouse.down();
  await mouse.move(x + by.x / 2, y + by.y / 2);
  await mouse.move(x + by.x, y + by.y);
  await mouse.up();
}

function assertNear(actual: number, expected: number, label: string): void {
  assert.ok(
    Math.abs(actual - expected) <= 2,
    `${label}: expected about ${expected}, got ${actual}`,
  );
}

const SURFACES = [
  { name: "page note", shortcut: "g", selector: ".popover", gain: 1 },
  {
    name: "Send",
    shortcut: "ControlOrMeta+Enter",
    selector: ".send-popover",
    gain: 1,
  },
  { name: "Inbox", shortcut: "b", selector: ".sheet.cw", gain: 2 },
  {
    name: "Settings",
    shortcut: ",",
    selector: ".settings-modal",
    gain: 2,
  },
] as const;

const DESKTOP = { viewport: { width: 1440, height: 1000 } };

for (const browserType of [chromium, webkit]) {
  void test(`${browserType.name()}: every surface resizes from its corner, remembers the size, and resets`, async (t) => {
    const { page } = await openHarness(t, browserType, DESKTOP);
    for (const { name, shortcut, selector, gain } of SURFACES) {
      const surface = page.locator(selector);
      const open = async (): Promise<Box> => {
        await page.keyboard.press(shortcut);
        return settledBox(surface);
      };
      const initial = await open();
      await dragEdge(surface, "nw", { x: -60, y: -40 });
      const resized = await settledBox(surface);
      assertNear(resized.width, initial.width + 60 * gain, `${name} width`);
      assertNear(resized.height, initial.height + 40 * gain, `${name} height`);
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

void test("an anchored thread stays onscreen and gives extra height to its messages", async (t) => {
  const { page, feedback } = await openHarness(t, chromium, DESKTOP);
  await page.locator("#prose").click();
  const popover = page.locator(".popover");
  await popover.locator("textarea").fill("Is this anchored?");
  await page.keyboard.press("Shift+Tab");
  await page.keyboard.press("Enter");
  await page.locator('.popover[data-has-thread="true"]').waitFor();
  await page.waitForTimeout(200);
  assert.match(await feedback(), /Is this anchored\?/);
  const before = await popover.locator(".thread").boundingBox();
  assert.ok(before);

  await dragEdge(popover, "se", { x: 5000, y: 5000 });
  const box = await settledBox(popover);
  assert.ok(box.x >= 0 && box.x + box.width <= 1440);
  assert.ok(box.y >= 0 && box.y + box.height <= 1000);
  const after = await popover.locator(".thread").boundingBox();
  assert.ok(after && after.height > before.height + 200);

  await page.setViewportSize({ width: 900, height: 600 });
  await page.waitForTimeout(200);
  const shrunk = await settledBox(popover);
  assert.ok(shrunk.x >= 0 && shrunk.x + shrunk.width <= 900);
  assert.ok(shrunk.y >= 0 && shrunk.y + shrunk.height <= 600);
});

void test("WebKit touch viewport has no resize handles and ignores a stored size", async (t) => {
  const { page } = await openHarness(t, webkit, {
    viewport: { width: 375, height: 812 },
    hasTouch: true,
    isMobile: true,
  });
  await page.evaluate(() => {
    localStorage.setItem(
      "pair-overlay:size:popover",
      JSON.stringify({ width: 900, height: 700 }),
    );
  });
  await page.locator('[data-act="general"]').tap();
  const box = await settledBox(page.locator(".popover"));
  assert.ok(box.width <= 375 && box.height < 400);
  assert.equal(await page.locator(".rz").count(), 0);
});
