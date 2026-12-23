import assert from "node:assert/strict";
import test from "node:test";
import type { TestContext } from "node:test";
import { chromium, webkit } from "playwright-core";
import { waitForFrames } from "./surface-settled.ts";
import { startTestHub } from "./test-hub.ts";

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

async function setupHarness(t: TestContext): Promise<{ url: string }> {
  const { hub: server } = await startTestHub({
    prefix: "pair-pgf-browser-",
    t,
  });
  const res = await fetch(`${server.url}/api/artifacts`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      id: "pgf-harness",
      title: "Page Goes First Harness",
      kind: "tsx",
      content: INTERACTIVE_TSX,
    }),
  });
  assert.equal(res.status, 201);
  return { url: `${server.url}/a/pgf-harness` };
}

async function hasPopover(
  page: import("playwright-core").Page,
): Promise<boolean> {
  return page.evaluate(() =>
    Boolean(
      document
        .getElementById("__pair_overlay_host__")
        ?.shadowRoot?.querySelector('.popover:not([data-closing="true"])'),
    ),
  );
}

async function readPopoverHeader(
  page: import("playwright-core").Page,
): Promise<string> {
  return page.evaluate(
    () =>
      document
        .getElementById("__pair_overlay_host__")
        ?.shadowRoot?.querySelector(".popover .pop-whisper-quote")
        ?.textContent?.trim() ?? "",
  );
}

void test("Chrome for Testing: page-goes-first (<div onClick>, <p>, canvas, Radix Select Rose Pine, Option+Click, disabled button, Radix Dialog focus & Escape)", async (t) => {
  const { url } = await setupHarness(t);
  const browser = await chromium.launch({ headless: true });
  t.after(async () => {
    await browser.close();
  });
  const page = await browser.newPage({
    viewport: { width: 1280, height: 860 },
  });
  const pageErrors: string[] = [];
  page.on("pageerror", (err) => pageErrors.push(err.message));

  await page.goto(url, { waitUntil: "domcontentloaded" });
  await page.waitForSelector("#fake-div-btn", { timeout: 10_000 });
  await page.waitForSelector("#__pair_overlay_host__", { state: "attached" });

  // 1. Custom <div onClick> reacts on page first and does NOT open a composer
  await page.locator("#fake-div-btn").click();
  await page.waitForFunction(
    () => document.getElementById("div-count")?.textContent === "1",
  );
  await waitForFrames(page, 2);
  assert.equal(await page.locator("#div-count").textContent(), "1");
  assert.equal(await hasPopover(page), false);

  // Hovering the reacted <div onClick> no longer shows a hover outline
  const divBox = await page.locator("#fake-div-btn").boundingBox();
  assert.ok(divBox);
  await page.mouse.move(divBox.x + 12, divBox.y + 12);
  // Exceed HOVER_DWELL_MS (95ms) to confirm no hover outline mounts on a reacted control.
  await page.waitForTimeout(130);
  const hasReactedHover = await page.evaluate(() =>
    Boolean(
      document
        .getElementById("__pair_overlay_host__")
        ?.shadowRoot?.querySelector(".inspect-box"),
    ),
  );
  assert.equal(hasReactedHover, false);

  // 2. Canvas with setPointerCapture handles clicks without opening composer
  await page.locator("#drag-canvas").click();
  await page.waitForFunction(
    () => document.getElementById("canvas-count")?.textContent === "1",
  );
  await waitForFrames(page, 2);
  assert.equal(await page.locator("#canvas-count").textContent(), "1");
  assert.equal(await hasPopover(page), false);

  // 3. Plain static <p> ignores the click -> comment composer opens cleanly
  await page.locator("#static-prose").click();
  await page.waitForFunction(
    () =>
      Boolean(
        document
          .getElementById("__pair_overlay_host__")
          ?.shadowRoot?.querySelector(".popover"),
      ),
    undefined,
    { timeout: 3_000 },
  );
  await page.keyboard.press("Escape");
  await page
    .locator("#__pair_overlay_host__ .popover")
    .waitFor({ state: "detached" });
  assert.equal(await hasPopover(page), false);

  // 4. Open Radix Select -> click dock Pick element -> Select stays open -> click Rose Pine
  await page.locator('[role="combobox"]').click();
  await page.waitForSelector('[role="option"]', { timeout: 3_000 });
  await page
    .locator("#__pair_overlay_host__")
    .locator('[data-act="comment"]')
    .click();
  await waitForFrames(page, 2);
  assert.equal(
    await page.locator('[role="option"]', { hasText: "Rose Pine" }).isVisible(),
    true,
    "Dock Pick element click must keep open Radix Select open",
  );
  const roseBox = await page
    .locator('[role="option"]', { hasText: "Rose Pine" })
    .boundingBox();
  assert.ok(roseBox);
  await page.mouse.click(
    roseBox.x + roseBox.width / 2,
    roseBox.y + roseBox.height / 2,
  );
  await page.waitForFunction(
    () =>
      Boolean(
        document
          .getElementById("__pair_overlay_host__")
          ?.shadowRoot?.querySelector(".popover"),
      ),
    undefined,
    { timeout: 3_000 },
  );
  assert.match(await readPopoverHeader(page), /Rose Pine/);
  assert.equal(await page.locator("#theme-value").textContent(), "catppuccin");

  // Escape closes ONLY our composer while Radix Select remains open
  await page.keyboard.press("Escape");
  await page
    .locator("#__pair_overlay_host__ .popover")
    .waitFor({ state: "detached" });
  assert.equal(await hasPopover(page), false);
  assert.equal(
    await page.locator('[role="option"]', { hasText: "Rose Pine" }).isVisible(),
    true,
    "Escape should close composer without closing open Radix Select",
  );

  // 5. Desktop Option+Click directly on Rose Pine also opens composer without selecting it
  await page.keyboard.down("Alt");
  await page.mouse.click(
    roseBox.x + roseBox.width / 2,
    roseBox.y + roseBox.height / 2,
  );
  await page.keyboard.up("Alt");
  await page.waitForFunction(
    () =>
      Boolean(
        document
          .getElementById("__pair_overlay_host__")
          ?.shadowRoot?.querySelector(".popover"),
      ),
    undefined,
    { timeout: 3_000 },
  );
  assert.match(await readPopoverHeader(page), /Rose Pine/);
  assert.equal(await page.locator("#theme-value").textContent(), "catppuccin");
  await page.keyboard.press("Escape");
  await page
    .locator("#__pair_overlay_host__ .popover")
    .waitFor({ state: "detached" });
  // Second Escape (no overlay open) closes the Radix Select normally
  await page.keyboard.press("Escape");
  await page.locator('[role="option"]').first().waitFor({ state: "detached" });
  assert.equal(await page.locator('[role="option"]').count(), 0);

  // 6. Disabled shadcn button (pointer-events-none) is targetable via Pick element
  await page
    .locator("#__pair_overlay_host__")
    .locator('[data-act="comment"]')
    .click();
  const disabledBox = await page.locator("#disabled-shadcn-btn").boundingBox();
  assert.ok(disabledBox);
  await page.mouse.click(
    disabledBox.x + disabledBox.width / 2,
    disabledBox.y + disabledBox.height / 2,
  );
  await page.waitForFunction(
    () =>
      Boolean(
        document
          .getElementById("__pair_overlay_host__")
          ?.shadowRoot?.querySelector(".popover"),
      ),
    undefined,
    { timeout: 3_000 },
  );
  assert.match(await readPopoverHeader(page), /Disabled Action/);
  await page.keyboard.press("Escape");
  await page
    .locator("#__pair_overlay_host__ .popover")
    .waitFor({ state: "detached" });

  // 7. Radix Dialog: tapping content opens composer, typing keeps focus, Escape closes only composer
  await page.locator("#open-dialog-btn").click();
  await page.waitForSelector("#dialog-prose", { timeout: 3_000 });
  await page.locator("#dialog-prose").click();
  await page.waitForFunction(
    () =>
      Boolean(
        document
          .getElementById("__pair_overlay_host__")
          ?.shadowRoot?.querySelector(".popover textarea"),
      ),
    undefined,
    { timeout: 3_000 },
  );
  const textarea = page
    .locator("#__pair_overlay_host__")
    .locator(".popover textarea");
  await textarea.click();
  await page.keyboard.type("Focus stays inside composer");
  assert.equal(await textarea.inputValue(), "Focus stays inside composer");
  await page.keyboard.press("Escape");
  await page
    .locator("#__pair_overlay_host__ .popover")
    .waitFor({ state: "detached" });
  assert.equal(await hasPopover(page), false);
  assert.equal(
    await page.locator("#dialog-prose").isVisible(),
    true,
    "Escape closes only composer while keeping Radix Dialog open",
  );
  assert.deepEqual(pageErrors, []);
});

void test("Playwright WebKit (375px touch): <div onClick>, <p>, and open Radix Select Rose Pine via dock Pick element", async (t) => {
  const { url } = await setupHarness(t);
  const browser = await webkit.launch({ headless: true });
  t.after(async () => {
    await browser.close();
  });
  const context = await browser.newContext({
    viewport: { width: 375, height: 812 },
    hasTouch: true,
    isMobile: true,
  });
  const page = await context.newPage();
  const pageErrors: string[] = [];
  page.on("pageerror", (err) => pageErrors.push(err.message));

  await page.goto(url, { waitUntil: "domcontentloaded" });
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
  assert.equal(await hasPopover(page), false);

  // 2. Tapping static <p> opens composer on touch
  await page.locator("#static-prose").tap();
  await page.waitForFunction(
    () =>
      Boolean(
        document
          .getElementById("__pair_overlay_host__")
          ?.shadowRoot?.querySelector(".popover"),
      ),
    undefined,
    { timeout: 3_000 },
  );
  await page
    .locator("#__pair_overlay_host__")
    .locator('.popover [aria-label="Close"]')
    .tap();
  await page
    .locator("#__pair_overlay_host__ .popover")
    .waitFor({ state: "detached" });
  assert.equal(await hasPopover(page), false);

  // 3. Open Radix Select -> open dock overflow -> tap Pick element -> menu stays open -> tap Rose Pine
  await page.locator('[role="combobox"]').tap();
  await page.waitForSelector('[role="option"]', { timeout: 3_000 });
  const directCommentBtn = page
    .locator("#__pair_overlay_host__")
    .locator('[data-act="comment"]');
  if ((await directCommentBtn.count()) === 0) {
    await page
      .locator("#__pair_overlay_host__")
      .locator('[data-act="more"]')
      .tap();
    await directCommentBtn.waitFor({ state: "visible" });
  }
  await directCommentBtn.tap();
  await waitForFrames(page, 2);
  assert.equal(
    await page.locator('[role="option"]', { hasText: "Rose Pine" }).isVisible(),
    true,
    "WebKit touch: tapping dock Pick element keeps Radix Select open",
  );
  const roseBox = await page
    .locator('[role="option"]', { hasText: "Rose Pine" })
    .boundingBox();
  assert.ok(roseBox);
  await page.touchscreen.tap(
    roseBox.x + roseBox.width / 2,
    roseBox.y + roseBox.height / 2,
  );
  await page.waitForFunction(
    () =>
      Boolean(
        document
          .getElementById("__pair_overlay_host__")
          ?.shadowRoot?.querySelector(".popover"),
      ),
    undefined,
    { timeout: 3_000 },
  );
  assert.match(await readPopoverHeader(page), /Rose Pine/);
  assert.equal(await page.locator("#theme-value").textContent(), "catppuccin");
  assert.deepEqual(pageErrors, []);
});
