import assert from "node:assert/strict";
import test from "node:test";
import type { BrowserType, Page } from "playwright-core";
import { chromium, webkit } from "playwright-core";
import { createToolHandlers } from "../../packages/mcp/src/index.ts";
import {
  updateTargetStatus,
  type PairServerHandle,
} from "../../packages/server/src/index.ts";
import { startTestHub } from "./test-hub.ts";

const HOST = "#__pair_overlay_host__";
const SESSION_ID = "motion";
const SHEET = ".sheet.cw";
const CONSOLE = ".tec";

interface MotionFrame {
  readonly top: number;
  readonly width: number;
  readonly height: number;
  readonly opacity: number;
}

async function setupHub(): Promise<{
  hub: PairServerHandle;
  hubUrl: string;
  seedStackedReply: () => Promise<void>;
  close: () => Promise<void>;
}> {
  const { hub, close } = await startTestHub({
    prefix: "pair-v1-motion-",
    withPairPlugin: true,
  });
  const tools = createToolHandlers({ hub });
  try {
    await tools.create_collection({
      id: SESSION_ID,
      title: "Surface motion",
      providerId: "pair",
      namespace: "pair",
      lease: {
        holderId: "agent-motion",
        cli: "Claude Code",
        startedAt: new Date().toISOString(),
        expiresAt: new Date(Date.now() + 3600_000).toISOString(),
      },
      metadata: { phase: "iterate", proposals: [] },
      pages: [
        {
          id: "overview",
          title: "Overview",
          kind: "html",
          content: "<article><h1>Surface motion</h1><p>Body.</p></article>",
        },
      ],
    });
  } catch (err) {
    await close();
    throw err;
  }
  const seedStackedReply = async (): Promise<void> => {
    const thread = hub.store.createThread(SESSION_ID, {
      anchor: { type: "page" },
      text: "Check idle shelf stacking",
    });
    await tools.reply_thread({
      targetId: SESSION_ID,
      threadId: thread.id,
      text: "Stacked cleanly under idle status.",
    });
  };
  return { hub, hubUrl: hub.url, seedStackedReply, close };
}

const RECORD_MS = 1100;

/**
 * Records each element's box on every animation frame while `act` runs and
 * for long enough afterwards that any open or close transition has ended.
 */
async function recordMotion(
  page: Page,
  selectors: readonly string[],
  act: () => Promise<void>,
): Promise<Record<string, MotionFrame[]>> {
  const recording = page.evaluate(
    ({ sels, ms }) =>
      new Promise<Record<string, MotionFrame[]>>((resolve) => {
        const frames: Record<string, MotionFrame[]> = {};
        for (const sel of sels) frames[sel] = [];
        let done = false;
        const capture = (): void => {
          const root = document.getElementById(
            "__pair_overlay_host__",
          )?.shadowRoot;
          for (const sel of sels) {
            const el = root?.querySelector(sel);
            if (!el) continue;
            const rect = el.getBoundingClientRect();
            frames[sel]?.push({
              top: rect.top,
              width: rect.width,
              height: rect.height,
              opacity: Number(getComputedStyle(el).opacity),
            });
          }
        };
        const root = document.getElementById(
          "__pair_overlay_host__",
        )?.shadowRoot;
        // Sample on transitionend in capture phase so slow CI rAF ticks do not
        // miss the final resting frame right before exit unmount.
        const onTransitionEnd = (): void => {
          if (!done) capture();
        };
        root?.addEventListener("transitionend", onTransitionEnd, true);
        const sample = (): void => {
          if (done) return;
          capture();
          requestAnimationFrame(sample);
        };
        requestAnimationFrame(sample);
        setTimeout(() => {
          done = true;
          root?.removeEventListener("transitionend", onTransitionEnd, true);
          resolve(frames);
        }, ms);
      }),
    { sels: selectors, ms: RECORD_MS },
  );
  await act();
  return recording;
}

function assertSteadySize(label: string, frames: readonly MotionFrame[]): void {
  const first = frames[0];
  assert.ok(first, `${label}: element never rendered`);
  for (const frame of frames) {
    assert.ok(
      Math.abs(frame.width - first.width) < 0.5 &&
        Math.abs(frame.height - first.height) < 0.5,
      `${label}: size changed mid-motion from ${first.width}x${first.height} to ${frame.width}x${frame.height}`,
    );
  }
}

/** Asserts the values move through several steps in one direction only. */
function assertGlides(
  label: string,
  values: readonly number[],
  direction: 1 | -1,
): void {
  let steps = 0;
  for (let i = 1; i < values.length; i += 1) {
    const delta = ((values[i] ?? 0) - (values[i - 1] ?? 0)) * direction;
    assert.ok(
      delta > -0.5,
      `${label}: reversed at frame ${i}: ${values.join(",")}`,
    );
    if (delta > 0.01) steps += 1;
  }
  assert.ok(
    steps >= 1,
    `${label}: jumped in ${steps} steps: ${values.join(",")}`,
  );
}

async function openPage(
  browserType: BrowserType,
  contextOptions: Parameters<
    Awaited<ReturnType<BrowserType["launch"]>>["newContext"]
  >[0],
  hubUrl: string,
): Promise<{ page: Page; close: () => Promise<void> }> {
  const browser = await browserType.launch();
  const context = await browser.newContext(contextOptions);
  const page = await context.newPage();
  await page.goto(`${hubUrl}/s/${SESSION_ID}/p/overview`);
  await page.locator(`${HOST} .dock`).waitFor({ state: "visible" });
  return { page, close: () => browser.close() };
}

const openInbox = (page: Page): Promise<void> =>
  page.locator(`${HOST} .dock button[aria-label^="Inbox"]`).click();

void test("a phone sheet slides up and back down at one size and unmounts only after it has left", async () => {
  const { hubUrl, close } = await setupHub();
  const session = await openPage(
    webkit,
    { viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true },
    hubUrl,
  );
  try {
    const { page } = session;
    const { [SHEET]: opening = [] } = await recordMotion(page, [SHEET], () =>
      openInbox(page),
    );
    assertSteadySize("sheet open", opening);
    assertGlides(
      "sheet open",
      opening.map((frame) => frame.top),
      -1,
    );
    assert.ok((opening[0]?.top ?? 0) >= 844, "sheet starts below the screen");

    const { [SHEET]: closing = [] } = await recordMotion(page, [SHEET], () =>
      page.keyboard.press("Escape"),
    );
    assertSteadySize("sheet close", closing);
    assertGlides(
      "sheet close",
      closing.map((frame) => frame.top),
      1,
    );
    assert.ok((closing.at(-1)?.top ?? 0) >= 843, "sheet leaves the screen");
    assert.equal(await page.locator(`${HOST} ${SHEET}`).count(), 0);
  } finally {
    await session.close();
    await close();
  }
});

async function verifyOverflowingConsoleExpand(
  page: Page,
  hub: PairServerHandle,
): Promise<void> {
  // Seed enough runs to overflow the 340px drawer so any scrollbar toggle on morph settle would shift row width and line-wrap height.
  for (let i = 1; i <= 12; i += 1) {
    updateTargetStatus(hub, SESSION_ID, {
      runId: `overflow-${i}`,
      label: `Long running verification task ${i} with enough words to wrap on width shift`,
      state: "running",
      text: `Checking layout stability for overflowing working status drawer row ${i}`,
    });
  }
  await page
    .locator(`${HOST} ${CONSOLE}[data-busy="true"] button[aria-expanded]`)
    .first()
    .waitFor({ state: "visible" });
  const expandFrames = await page.evaluate(
    ({ hostSel, consoleSel, ms }) =>
      new Promise<
        Array<{
          overflowY: string;
          clientW: number;
          scrollH: number;
          clientH: number;
          rowW: number;
          rowH: number;
        }>
      >((resolve) => {
        const samples: Array<{
          overflowY: string;
          clientW: number;
          scrollH: number;
          clientH: number;
          rowW: number;
          rowH: number;
        }> = [];
        let done = false;
        const sample = (): void => {
          if (done) return;
          const root = document.querySelector(hostSel)?.shadowRoot;
          const drawer = root?.querySelector(".tec-drawer");
          const row = root?.querySelector(".tec-run-row");
          if (drawer && row) {
            const rect = row.getBoundingClientRect();
            samples.push({
              overflowY: getComputedStyle(drawer).overflowY,
              clientW: drawer.clientWidth,
              scrollH: drawer.scrollHeight,
              clientH: drawer.clientHeight,
              rowW: rect.width,
              rowH: rect.height,
            });
          }
          requestAnimationFrame(sample);
        };
        requestAnimationFrame(sample);
        const root = document.querySelector(hostSel)?.shadowRoot;
        const toggle = root?.querySelector<HTMLButtonElement>(
          `${consoleSel} button[aria-expanded]`,
        );
        toggle?.click();
        setTimeout(() => {
          done = true;
          resolve(samples);
        }, ms);
      }),
    { hostSel: HOST, consoleSel: CONSOLE, ms: RECORD_MS },
  );
  assert.ok(expandFrames.length > 0, "console drawer expanded with rows");
  const lastFrame = expandFrames.at(-1);
  assert.ok(
    lastFrame && lastFrame.scrollH > lastFrame.clientH,
    "seeded runs must overflow .tec-drawer to exercise scrollbar gutter stability",
  );
  const baseClientW = expandFrames[0]?.clientW ?? 0;
  const baseW = expandFrames[0]?.rowW ?? 0;
  const baseH = expandFrames[0]?.rowH ?? 0;
  for (const frame of expandFrames) {
    assert.equal(
      frame.overflowY,
      "auto",
      "drawer keeps overflow-y: auto throughout morph so no scrollbar pops in at settle",
    );
    assert.ok(
      Math.abs(frame.clientW - baseClientW) < 0.5,
      `console drawer clientWidth shifted during expand: ${baseClientW} -> ${frame.clientW}`,
    );
    assert.ok(
      Math.abs(frame.rowW - baseW) < 0.5,
      `console row width shifted during expand: ${baseW} -> ${frame.rowW}`,
    );
    assert.ok(
      Math.abs(frame.rowH - baseH) < 0.5,
      `console row height reflowed during expand: ${baseH} -> ${frame.rowH}`,
    );
  }
}

void test("a desktop modal fades in and out without changing size, and the console slides away and back with it", async () => {
  const { hub, hubUrl, close } = await setupHub();
  // Start with active-only desktop status so `.tec` is guaranteed absent until
  // status update arrives, avoiding a race with the initial idle console slide-in.
  await fetch(`${hubUrl}/api/config`, {
    method: "PATCH",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      overlay: { desktop: { statusVisibility: "active" } },
    }),
  });
  const session = await openPage(
    chromium,
    { viewport: { width: 1280, height: 800 } },
    hubUrl,
  );
  try {
    const { page } = session;
    const { [CONSOLE]: consoleIn = [] } = await recordMotion(
      page,
      [CONSOLE],
      () => {
        updateTargetStatus(hub, SESSION_ID, {
          runId: "main",
          label: "Motion run",
          state: "running",
          text: "Working",
        });
        return Promise.resolve();
      },
    );
    assertSteadySize("console in", consoleIn);
    assertGlides(
      "console in",
      consoleIn.map((frame) => frame.top),
      1,
    );

    const { [SHEET]: opening = [], [CONSOLE]: consoleOut = [] } =
      await recordMotion(page, [SHEET, CONSOLE], () => openInbox(page));
    assertSteadySize("modal open", opening);
    assertGlides(
      "modal open",
      opening.map((frame) => frame.opacity),
      1,
    );
    assertSteadySize("console out", consoleOut);
    assertGlides(
      "console out",
      consoleOut.map((frame) => frame.top),
      -1,
    );
    assert.equal(await page.locator(`${HOST} ${CONSOLE}`).count(), 0);

    const { [SHEET]: closing = [] } = await recordMotion(page, [SHEET], () =>
      page.keyboard.press("Escape"),
    );
    assertSteadySize("modal close", closing);
    assertGlides(
      "modal close",
      closing.map((frame) => frame.opacity),
      -1,
    );
    assert.equal(await page.locator(`${HOST} ${SHEET}`).count(), 0);

    await verifyOverflowingConsoleExpand(page, hub);
  } finally {
    await session.close();
    await close();
  }
});

async function assertResponsiveStackedConsole(page: Page): Promise<void> {
  await page.locator(`${HOST} ${CONSOLE}`).waitFor({ state: "visible" });
  await page
    .locator(`${HOST} ${CONSOLE} .tec-fold-shelf`)
    .first()
    .waitFor({ state: "visible" });
  const elapsedMs = await page.evaluate(
    () =>
      new Promise<number>((resolve) => {
        const started = performance.now();
        let ticks = 0;
        const step = (): void => {
          ticks += 1;
          if (ticks >= 6) {
            resolve(performance.now() - started);
            return;
          }
          requestAnimationFrame(step);
        };
        requestAnimationFrame(step);
      }),
  );
  assert.ok(
    elapsedMs < 1500,
    `main thread stalled with stacked idle console (${Math.round(elapsedMs)}ms for 6 frames)`,
  );
  await openInbox(page);
  await page.locator(`${HOST} ${SHEET}`).waitFor({ state: "visible" });
  await page.keyboard.press("Escape");
  await page.locator(`${HOST} ${SHEET}`).waitFor({ state: "hidden" });
}

async function verifyStackedConsoleForBrowser(
  browserType: BrowserType,
  contextOptions: Parameters<
    Awaited<ReturnType<BrowserType["launch"]>>["newContext"]
  >[0],
): Promise<void> {
  const { hubUrl, seedStackedReply, close } = await setupHub();
  await seedStackedReply();
  const session = await openPage(browserType, contextOptions, hubUrl);
  try {
    await assertResponsiveStackedConsole(session.page);
  } finally {
    await session.close();
    await close();
  }
}

void test("idle console with stacked unread reply renders without freezing Chromium or 390px WebKit", async () => {
  await verifyStackedConsoleForBrowser(chromium, {
    viewport: { width: 1280, height: 800 },
  });
  await verifyStackedConsoleForBrowser(webkit, {
    viewport: { width: 390, height: 844 },
    hasTouch: true,
    isMobile: true,
  });
});
