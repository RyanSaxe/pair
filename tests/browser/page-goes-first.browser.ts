import assert from "node:assert/strict";
import test from "node:test";
import type { TestContext } from "node:test";
import type { Locator, Page } from "playwright-core";
import { chromium, webkit } from "playwright-core";
import { waitForFrames } from "./surface-settled.ts";
import { openOverlayPage, overlay, startTestHub } from "./test-hub.ts";

const INTERACTIVE_TSX = `
import { useRef, useState } from "react";
import { Button, Card, Dialog, Page, Section, Select } from "@/ui";

export default function PageGoesFirstHarness() {
  const [divClicks, setDivClicks] = useState(0);
  const [canvasCaptures, setCanvasCaptures] = useState(0);
  const [theme, setTheme] = useState("catppuccin");
  const [dialogOpen, setDialogOpen] = useState(false);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  return (
    <Page title="Page Goes First Harness">
      <Section title="Controls">
        <Card>
          <p id="static-prose">
            Static prose paragraph that ignores clicks so tapping it opens a comment cleanly.
          </p>
          <div
            id="fake-div-btn"
            className="mt-3 rounded-lg border border-border p-3"
            onClick={() => setDivClicks((n) => n + 1)}
          >
            Custom div clicks: <span id="div-count">{divClicks}</span>
          </div>
          <div className="mt-3">
            <canvas
              ref={canvasRef}
              id="drag-canvas"
              width={200}
              height={60}
              className="border border-border rounded"
              onPointerDown={(e) => {
                e.currentTarget.setPointerCapture(e.pointerId);
                setCanvasCaptures((n) => n + 1);
              }}
            />
            <span id="canvas-count">{canvasCaptures}</span>
          </div>
          <div className="mt-3 flex flex-wrap items-center gap-3">
            <Select
              label="Theme preset preview"
              value={theme}
              onValueChange={setTheme}
              options={[
                { value: "catppuccin", label: "Catppuccin" },
                { value: "tokyo-night", label: "Tokyo Night" },
                { value: "rose-pine", label: "Rose Pine" },
              ]}
            />
            <span id="theme-value">{theme}</span>
            <Button
              id="disabled-shadcn-btn"
              disabled
              className="disabled:pointer-events-none"
            >
              Disabled Action
            </Button>
            <Dialog
              open={dialogOpen}
              onOpenChange={setDialogOpen}
              trigger={<Button id="open-dialog-btn">Open Radix Dialog</Button>}
              title="Radix Focus Dialog"
              description="Tests composer focus and Escape isolation inside a modal dialog."
            >
              <p id="dialog-prose">
                Dialog content paragraph for testing composer focus and Escape.
              </p>
            </Dialog>
          </div>
        </Card>
      </Section>
    </Page>
  );
}
`;

async function setupHarness(t: TestContext): Promise<string> {
  const { hub } = await startTestHub({ prefix: "pair-pgf-browser-", t });
  hub.store.createArtifact({
    id: "pgf-harness",
    title: "Page Goes First Harness",
    kind: "tsx",
    content: INTERACTIVE_TSX,
  });
  return `${hub.url}/a/pgf-harness`;
}

const openPopover = (page: Page) =>
  overlay(page, '.popover:not([data-closing="true"])');

async function readPopoverHeader(page: Page): Promise<string> {
  return (
    (
      await overlay(page, ".popover .pop-whisper-quote").textContent()
    )?.trim() ?? ""
  );
}

async function dismissPopover(page: Page): Promise<void> {
  await page.keyboard.press("Escape");
  await overlay(page, ".popover").waitFor({ state: "detached" });
}

async function stableBoundingBox(
  page: Page,
  locator: Locator,
): Promise<{
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}> {
  let prev = await locator.boundingBox();
  for (let i = 0; i < 15; i += 1) {
    await waitForFrames(page, 2);
    const next = await locator.boundingBox();
    if (
      prev &&
      next &&
      Math.abs(prev.x - next.x) < 0.5 &&
      Math.abs(prev.y - next.y) < 0.5 &&
      Math.abs(prev.width - next.width) < 0.5 &&
      Math.abs(prev.height - next.height) < 0.5
    ) {
      return next;
    }
    prev = next;
  }
  assert.ok(prev, "Expected element to have a visible bounding box");
  return prev;
}

void test("Chrome for Testing: page-goes-first (<div onClick>, <p>, canvas, Radix Select Rose Pine, Option+Click, disabled button, Radix Dialog focus & Escape)", async (t) => {
  const url = await setupHarness(t);
  const opened = await openOverlayPage(t, {
    engine: chromium,
    url,
    contextOptions: { viewport: { width: 1280, height: 860 } },
    waitUntil: "domcontentloaded",
    waitForDock: false,
  });
  if (!opened) return;
  const { page, errors } = opened;
  await page.waitForSelector("#fake-div-btn", { timeout: 10_000 });
  await page.waitForSelector("#__pair_overlay_host__", { state: "attached" });

  // 1. Custom <div onClick> reacts on page first and does NOT open a composer
  await page.locator("#fake-div-btn").click();
  await page.waitForFunction(
    () => document.getElementById("div-count")?.textContent === "1",
  );
  await waitForFrames(page, 2);
  assert.equal(await page.locator("#div-count").textContent(), "1");
  assert.equal(await openPopover(page).count(), 0);

  // Hovering the reacted <div onClick> no longer shows a hover outline
  const divBox = await page.locator("#fake-div-btn").boundingBox();
  assert.ok(divBox);
  await page.mouse.move(divBox.x + 12, divBox.y + 12);
  // Exceed HOVER_DWELL_MS (95ms) to confirm no hover outline mounts on a reacted control.
  await page.waitForTimeout(130);
  assert.equal(await overlay(page, ".inspect-box").count(), 0);

  // 2. Canvas with setPointerCapture handles clicks without opening composer
  await page.locator("#drag-canvas").click();
  await page.waitForFunction(
    () => document.getElementById("canvas-count")?.textContent === "1",
  );
  await waitForFrames(page, 2);
  assert.equal(await page.locator("#canvas-count").textContent(), "1");
  assert.equal(await openPopover(page).count(), 0);

  // 3. Plain static <p> ignores the click -> comment composer opens cleanly
  await page.locator("#static-prose").click();
  await overlay(page, ".popover").waitFor({ timeout: 3_000 });
  await dismissPopover(page);

  // 4. Open Radix Select -> click dock Pick element -> Select stays open -> click Rose Pine
  await page.locator('[role="combobox"]').click();
  await page.waitForSelector('[role="option"]', { timeout: 3_000 });
  await overlay(page, '[data-act="comment"]').click();
  await waitForFrames(page, 2);
  const roseOption = page.locator('[role="option"]', { hasText: "Rose Pine" });
  assert.equal(await roseOption.isVisible(), true);
  const roseBox = await stableBoundingBox(page, roseOption);
  await page.mouse.click(
    roseBox.x + roseBox.width / 2,
    roseBox.y + roseBox.height / 2,
  );
  await overlay(page, ".popover").waitFor({ timeout: 3_000 });
  assert.match(await readPopoverHeader(page), /Rose Pine/);
  assert.equal(await page.locator("#theme-value").textContent(), "catppuccin");

  // Escape closes ONLY our composer while Radix Select remains open
  await dismissPopover(page);
  assert.equal(await roseOption.isVisible(), true);

  // 5. Desktop Option+Click directly on Rose Pine opens composer without selecting it
  const altRoseBox = await stableBoundingBox(page, roseOption);
  await page.keyboard.down("Alt");
  await page.mouse.click(
    altRoseBox.x + altRoseBox.width / 2,
    altRoseBox.y + altRoseBox.height / 2,
  );
  await page.keyboard.up("Alt");
  await overlay(page, ".popover").waitFor({ timeout: 3_000 });
  assert.match(await readPopoverHeader(page), /Rose Pine/);
  assert.equal(await page.locator("#theme-value").textContent(), "catppuccin");
  await dismissPopover(page);
  await page.keyboard.press("Escape");
  await page.locator('[role="option"]').first().waitFor({ state: "detached" });

  // 6. Disabled shadcn button (pointer-events-none) is targetable via Pick element
  await overlay(page, '[data-act="comment"]').click();
  const disabledBox = await page.locator("#disabled-shadcn-btn").boundingBox();
  assert.ok(disabledBox);
  await page.mouse.click(
    disabledBox.x + disabledBox.width / 2,
    disabledBox.y + disabledBox.height / 2,
  );
  await overlay(page, ".popover").waitFor({ timeout: 3_000 });
  assert.match(await readPopoverHeader(page), /Disabled Action/);
  await dismissPopover(page);

  // 7. Radix Dialog: tapping content opens composer, typing keeps focus, Escape closes only composer
  await page.locator("#open-dialog-btn").click();
  await page.waitForSelector("#dialog-prose", { timeout: 3_000 });
  await page.locator("#dialog-prose").click();
  const textarea = overlay(page, ".popover textarea");
  await textarea.waitFor({ timeout: 3_000 });
  await textarea.click();
  await page.keyboard.type("Focus stays inside composer");
  assert.equal(await textarea.inputValue(), "Focus stays inside composer");
  await dismissPopover(page);
  assert.equal(await page.locator("#dialog-prose").isVisible(), true);
  assert.deepEqual(errors, []);
});

void test("Playwright WebKit (375px touch): <div onClick>, <p>, and open Radix Select Rose Pine via dock Pick element", async (t) => {
  const url = await setupHarness(t);
  const opened = await openOverlayPage(t, {
    engine: webkit,
    url,
    contextOptions: {
      viewport: { width: 375, height: 812 },
      hasTouch: true,
      isMobile: true,
    },
    waitUntil: "domcontentloaded",
    waitForDock: false,
  });
  if (!opened) return;
  const { page, errors } = opened;
  await page.waitForSelector("#fake-div-btn", { timeout: 10_000 });
  await page.waitForSelector("#__pair_overlay_host__", { state: "attached" });

  // 1. Custom <div onClick> reacts without opening composer on touch
  await page.locator("#fake-div-btn").tap();
  await page.waitForFunction(
    () => document.getElementById("div-count")?.textContent === "1",
  );
  // Exceed WEBKIT_CLICK_FALLBACK_MS (45ms) to confirm touch tap does not open a composer.
  await page.waitForTimeout(80);
  assert.equal(await page.locator("#div-count").textContent(), "1");
  assert.equal(await openPopover(page).count(), 0);

  // 2. Tapping static <p> opens composer on touch
  await page.locator("#static-prose").tap();
  await overlay(page, ".popover").waitFor({ timeout: 3_000 });
  await overlay(page, '.popover [aria-label="Close"]').tap();
  await overlay(page, ".popover").waitFor({ state: "detached" });

  // 3. Open Radix Select -> tap Pick element -> menu stays open -> tap Rose Pine
  await page.locator('[role="combobox"]').tap();
  await page.waitForSelector('[role="option"]', { timeout: 3_000 });
  const directCommentBtn = overlay(page, '[data-act="comment"]');
  if ((await directCommentBtn.count()) === 0) {
    await overlay(page, '[data-act="more"]').tap();
    await directCommentBtn.waitFor({ state: "visible" });
  }
  await directCommentBtn.tap();
  await waitForFrames(page, 2);
  const roseOption = page.locator('[role="option"]', { hasText: "Rose Pine" });
  assert.equal(await roseOption.isVisible(), true);
  const roseBox = await stableBoundingBox(page, roseOption);
  await page.touchscreen.tap(
    roseBox.x + roseBox.width / 2,
    roseBox.y + roseBox.height / 2,
  );
  await overlay(page, ".popover").waitFor({ timeout: 3_000 });
  assert.match(await readPopoverHeader(page), /Rose Pine/);
  assert.equal(await page.locator("#theme-value").textContent(), "catppuccin");
  assert.deepEqual(errors, []);
});
