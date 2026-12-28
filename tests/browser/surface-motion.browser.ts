import assert from "node:assert/strict";
import test from "node:test";
import type { TestContext } from "node:test";
import type { BrowserContextOptions, BrowserType, Page } from "playwright-core";
import { chromium, webkit } from "playwright-core";
import { createToolHandlers } from "../../packages/mcp/src/index.ts";
import {
  updateTargetStatus,
  type PairServerHandle,
} from "../../packages/server/src/index.ts";
import { makeLiveLease } from "../helpers/hub.ts";
import {
  OVERLAY_HOST,
  openOverlayPage,
  overlay,
  startTestHub,
} from "./test-hub.ts";

const SESSION_ID = "motion";
const SHEET = ".sheet.cw";
const CONSOLE = ".tec";
const RECORD_MS = 1100;

interface MotionFrame {
  readonly top: number;
  readonly width: number;
  readonly height: number;
  readonly opacity: number;
  readonly animated: boolean;
}

async function setupHub(t: TestContext): Promise<{
  hub: PairServerHandle;
  hubUrl: string;
  pageUrl: string;
  seedStackedReply: () => Promise<void>;
}> {
  const { hub } = await startTestHub({
    prefix: "pair-v1-motion-",
    withPairPlugin: true,
    t,
  });
  const tools = createToolHandlers({ hub });
  await tools.create_collection({
    id: SESSION_ID,
    title: "Surface motion",
    providerId: "pair",
    namespace: "pair",
    lease: makeLiveLease("Claude Code", {
      holderId: "agent-motion",
      ttlMs: 3600_000,
    }),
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
  return {
    hub,
    hubUrl: hub.url,
    pageUrl: `${hub.url}/s/${SESSION_ID}/p/overview`,
    seedStackedReply,
  };
}

async function recordMotion(
  page: Page,
  selectors: readonly string[],
  act: () => Promise<void>,
): Promise<Record<string, MotionFrame[]>> {
  const recording = page.evaluate(
    ({ sels, ms }) =>
      new Promise<Record<string, MotionFrame[]>>((resolve) => {
        const frames: Record<string, MotionFrame[]> = {};
        const transitioned: Record<string, boolean> = {};
        for (const sel of sels) {
          frames[sel] = [];
          transitioned[sel] = false;
        }
        let done = false;
        const root = document.getElementById(
          "__pair_overlay_host__",
        )?.shadowRoot;
        const capture = (): void => {
          for (const sel of sels) {
            const el = root?.querySelector(sel);
            if (!el) continue;
            const rect = el.getBoundingClientRect();
            const runningTransition = el.getAnimations().length > 0;
            if (runningTransition) transitioned[sel] = true;
            frames[sel]?.push({
              top: rect.top,
              width: rect.width,
              height: rect.height,
              opacity: Number(getComputedStyle(el).opacity),
              animated: Boolean(transitioned[sel]),
            });
          }
        };
        const onTransition = (event: Event): void => {
          if (done) return;
          const target = event.target;
          if (target instanceof Element) {
            for (const sel of sels) {
              if (root?.querySelector(sel) === target) {
                transitioned[sel] = true;
              }
            }
          }
          capture();
        };
        root?.addEventListener("transitionrun", onTransition, true);
        root?.addEventListener("transitionend", onTransition, true);
        const sample = (): void => {
          if (done) return;
          capture();
          requestAnimationFrame(sample);
        };
        // Capture pre-action resting frame synchronously so fast transitions on
        // loaded CI runners always include their starting coordinate.
        capture();
        requestAnimationFrame(sample);
        setTimeout(() => {
          done = true;
          root?.removeEventListener("transitionrun", onTransition, true);
          root?.removeEventListener("transitionend", onTransition, true);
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

function assertGlides(
  label: string,
  frames: readonly MotionFrame[],
  spec: { readonly axis: "top" | "opacity"; readonly direction: 1 | -1 },
): void {
  const values = frames.map((f) => f[spec.axis]);
  const hadRealTransition = frames.some((f) => f.animated);
  let steps = 0;
  for (let i = 1; i < values.length; i += 1) {
    const delta = ((values[i] ?? 0) - (values[i - 1] ?? 0)) * spec.direction;
    assert.ok(
      delta > -1.0,
      `${label}: reversed at frame ${i}: ${values.join(",")}`,
    );
    if (delta > 0.01) steps += 1;
  }
  assert.ok(
    steps >= 2 || (steps >= 1 && hadRealTransition),
    `${label}: jumped in ${steps} step(s) (transition=${hadRealTransition}): ${values.join(",")}`,
  );
}

const openInbox = (page: Page): Promise<void> =>
  overlay(page, '.dock button[aria-label^="Inbox"]').click();

function assertTopSheetFrames(
  label: string,
  frames: readonly MotionFrame[],
  direction: 1 | -1,
): void {
  assertSteadySize(label, frames);
  assertGlides(label, frames, { axis: "top", direction });
  const edgeFrame = direction === 1 ? frames[0] : frames.at(-1);
  assert.ok(edgeFrame, `${label}: missing boundary frame`);
  assert.ok(
    edgeFrame.top + edgeFrame.height <= 1,
    `${label}: expected sheet off top edge (top=${edgeFrame.top}, height=${edgeFrame.height})`,
  );
  if (direction === 1) {
    const settled = frames.at(-1);
    assert.ok(
      settled && Math.abs(settled.top) <= 2,
      `${label}: sheet settles flush at the top of the viewport`,
    );
  }
}

void test("a phone sheet slides down from the top and back up at one size and unmounts only after it has left", async (t) => {
  const { pageUrl } = await setupHub(t);
  const opened = await openOverlayPage(t, {
    engine: webkit,
    url: pageUrl,
    contextOptions: {
      viewport: { width: 390, height: 844 },
      hasTouch: true,
      isMobile: true,
    },
  });
  if (!opened) return;
  const { page } = opened;

  const { [SHEET]: opening = [] } = await recordMotion(page, [SHEET], () =>
    openInbox(page),
  );
  assertTopSheetFrames("sheet open", opening, 1);

  await page.waitForFunction(
    (sel) => {
      const root = document.getElementById("__pair_overlay_host__")?.shadowRoot;
      const el = root?.querySelector(sel);
      return (
        el?.getAttribute("data-phase") === "open" &&
        el.getAnimations().length === 0
      );
    },
    SHEET,
    { timeout: 3000 },
  );

  const { [SHEET]: closing = [] } = await recordMotion(page, [SHEET], () =>
    page.keyboard.press("Escape"),
  );
  assertTopSheetFrames("sheet close", closing, -1);
  assert.equal(await overlay(page, SHEET).count(), 0);
});

async function verifyOverflowingConsoleExpand(
  page: Page,
  hub: PairServerHandle,
): Promise<void> {
  for (let i = 1; i <= 12; i += 1) {
    updateTargetStatus(hub, SESSION_ID, {
      runId: `overflow-${i}`,
      label: `Long running verification task ${i} with enough words to wrap on width shift`,
      state: "running",
      text: `Checking layout stability for overflowing working status drawer row ${i}`,
    });
  }
  await overlay(page, `${CONSOLE}[data-busy="true"] button[aria-expanded]`)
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
        const root = document.querySelector(hostSel)?.shadowRoot;
        const sample = (): void => {
          if (done) return;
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
        root
          ?.querySelector<HTMLButtonElement>(
            `${consoleSel} button[aria-expanded]`,
          )
          ?.click();
        setTimeout(() => {
          done = true;
          resolve(samples);
        }, ms);
      }),
    { hostSel: OVERLAY_HOST, consoleSel: CONSOLE, ms: RECORD_MS },
  );
  assert.ok(expandFrames.length > 0, "console drawer expanded with rows");
  const lastFrame = expandFrames.at(-1);
  assert.ok(lastFrame && lastFrame.scrollH > lastFrame.clientH);
  const first = expandFrames[0];
  assert.ok(first);
  for (const frame of expandFrames) {
    assert.equal(frame.overflowY, "auto");
    assert.ok(Math.abs(frame.clientW - first.clientW) < 0.5);
    assert.ok(Math.abs(frame.rowW - first.rowW) < 0.5);
    assert.ok(Math.abs(frame.rowH - first.rowH) < 0.5);
  }
}

void test("a desktop modal fades in and out without changing size, and the console slides away and back with it", async (t) => {
  const { hub, hubUrl, pageUrl } = await setupHub(t);
  await fetch(`${hubUrl}/api/config`, {
    method: "PATCH",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      overlay: { desktop: { statusVisibility: "active" } },
    }),
  });
  const opened = await openOverlayPage(t, {
    engine: chromium,
    url: pageUrl,
    contextOptions: { viewport: { width: 1280, height: 800 } },
  });
  if (!opened) return;
  const { page } = opened;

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
  assertGlides("console in", consoleIn, { axis: "top", direction: 1 });

  const { [SHEET]: opening = [], [CONSOLE]: consoleOut = [] } =
    await recordMotion(page, [SHEET, CONSOLE], () => openInbox(page));
  assertSteadySize("modal open", opening);
  assertGlides("modal open", opening, { axis: "opacity", direction: 1 });
  assertSteadySize("console out", consoleOut);
  assertGlides("console out", consoleOut, { axis: "top", direction: -1 });
  const hiddenConsole = await overlay(page, CONSOLE).evaluate((el) => {
    const r = el.getBoundingClientRect();
    return {
      inert: el.closest("[inert]") !== null,
      bottom: r.bottom,
    };
  });
  assert.equal(hiddenConsole.inert, true);
  assert.ok(
    hiddenConsole.bottom <= 2,
    `expected console slid off top edge, got bottom=${hiddenConsole.bottom}`,
  );

  const { [SHEET]: closing = [] } = await recordMotion(page, [SHEET], () =>
    page.keyboard.press("Escape"),
  );
  assertSteadySize("modal close", closing);
  assertGlides("modal close", closing, { axis: "opacity", direction: -1 });
  assert.equal(await overlay(page, SHEET).count(), 0);

  await verifyOverflowingConsoleExpand(page, hub);
});

async function verifyStackedConsoleForBrowser(
  t: TestContext,
  engine: BrowserType,
  contextOptions: BrowserContextOptions,
): Promise<void> {
  const { pageUrl, seedStackedReply } = await setupHub(t);
  await seedStackedReply();
  const opened = await openOverlayPage(t, {
    engine,
    url: pageUrl,
    contextOptions,
  });
  if (!opened) return;
  const { page } = opened;

  await overlay(page, CONSOLE).waitFor({ state: "visible" });
  await overlay(page, `${CONSOLE} .tec-fold-shelf`)
    .first()
    .waitFor({ state: "visible" });
  const elapsedMs = await page.evaluate(
    () =>
      new Promise<number>((resolve) => {
        const started = performance.now();
        let ticks = 0;
        const step = (): void => {
          ticks += 1;
          if (ticks >= 6) resolve(performance.now() - started);
          else requestAnimationFrame(step);
        };
        requestAnimationFrame(step);
      }),
  );
  assert.ok(
    elapsedMs < 1500,
    `main thread stalled with stacked idle console (${Math.round(elapsedMs)}ms for 6 frames)`,
  );
  await openInbox(page);
  await overlay(page, SHEET).waitFor({ state: "visible" });
  await page.keyboard.press("Escape");
  await overlay(page, SHEET).waitFor({ state: "hidden" });
}

void test("idle console with stacked unread reply renders without freezing Chromium or 390px WebKit", async (t) => {
  await verifyStackedConsoleForBrowser(t, chromium, {
    viewport: { width: 1280, height: 800 },
  });
  await verifyStackedConsoleForBrowser(t, webkit, {
    viewport: { width: 390, height: 844 },
    hasTouch: true,
    isMobile: true,
  });
});

function seedLongScrollThread(hub: PairServerHandle): string {
  const thread = hub.store.createThread(SESSION_ID, {
    anchor: { type: "page" },
    text: "Opening long scrollback check",
  });
  for (let i = 1; i <= 54; i += 1) {
    hub.store.addThreadMessage(SESSION_ID, thread.id, {
      author: i % 2 === 0 ? "reviewer" : "agent",
      text: `Scrollback turn ${i}\n\n${"Steady paragraph content for layout height. ".repeat(6)}`,
    });
  }
  return thread.id;
}

void test("long thread wheel scrollback in Inbox loads all history without blocking wheel input or teleporting the viewport", async (t) => {
  const { hub, pageUrl } = await setupHub(t);
  const threadId = seedLongScrollThread(hub);
  const opened = await openOverlayPage(t, {
    engine: chromium,
    url: pageUrl,
    contextOptions: { viewport: { width: 1280, height: 800 } },
  });
  if (!opened) return;
  const { page } = opened;

  await openInbox(page);
  await overlay(page, SHEET).waitFor({ state: "visible" });
  const row = overlay(
    page,
    `.cw-row[data-flip-key="thread:${SESSION_ID}:${threadId}"]`,
  );
  await row.waitFor({ state: "visible" });
  await row.click();

  const scroller = overlay(page, ".cw-scroll.is-thread");
  await scroller.waitFor({ state: "visible" });
  await page.waitForFunction(() => {
    const root = document.getElementById("__pair_overlay_host__")?.shadowRoot;
    const el = root?.querySelector<HTMLElement>(".cw-scroll.is-thread");
    return Boolean(el && el.scrollTop > 100);
  });
  await page.waitForTimeout(300);

  const box = await scroller.boundingBox();
  assert.ok(box, "expected Inbox thread scroll container box");
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);

  const audit = page.evaluate(
    () =>
      new Promise<{
        readonly wheelBlocked: number;
        readonly maxPrependJump: number;
        readonly prepends: number;
        readonly count: number;
        readonly scrollTop: number;
      }>((resolve) => {
        const root = document.getElementById(
          "__pair_overlay_host__",
        )?.shadowRoot;
        const el = root?.querySelector<HTMLElement>(".cw-scroll.is-thread");
        if (!el) {
          resolve({
            wheelBlocked: -1,
            maxPrependJump: -1,
            prepends: 0,
            count: 0,
            scrollTop: -1,
          });
          return;
        }
        let wheelBlocked = 0;
        let maxPrependJump = 0;
        let prepends = 0;
        let done = false;
        const onWheel = (ev: WheelEvent): void => {
          if (ev.defaultPrevented && el.scrollTop > 1) wheelBlocked += 1;
        };
        el.addEventListener("wheel", onWheel);
        const readVis = () => {
          const sr = el.getBoundingClientRect();
          return Array.from(el.querySelectorAll<HTMLElement>("[data-msg-id]"))
            .map((n) => ({
              id: n.getAttribute("data-msg-id") ?? "",
              top: n.getBoundingClientRect().top - sr.top,
            }))
            .filter((m) => m.top >= -80 && m.top <= sr.height + 80);
        };
        let prev = { sh: el.scrollHeight, vis: readVis() };
        const sample = (): void => {
          if (done) return;
          const cur = { sh: el.scrollHeight, vis: readVis() };
          if (cur.sh - prev.sh > 200) {
            prepends += 1;
            const shared = cur.vis.find((m) =>
              prev.vis.some((p) => p.id === m.id),
            );
            const prevM = shared
              ? prev.vis.find((p) => p.id === shared.id)
              : undefined;
            const shift =
              shared && prevM ? Math.abs(shared.top - prevM.top) : 9999;
            maxPrependJump = Math.max(maxPrependJump, shift);
          }
          prev = cur;
          requestAnimationFrame(sample);
        };
        requestAnimationFrame(sample);
        window.setTimeout(() => {
          done = true;
          el.removeEventListener("wheel", onWheel);
          resolve({
            wheelBlocked,
            maxPrependJump,
            prepends,
            count: el.querySelectorAll("[data-msg-id]").length,
            scrollTop: el.scrollTop,
          });
        }, 2100);
      }),
  );

  for (let i = 0; i < 65; i += 1) {
    await page.mouse.wheel(0, -180);
    await page.waitForTimeout(20);
  }

  const summary = await audit;

  assert.equal(summary.wheelBlocked, 0, "wheel events must not be blocked");
  assert.ok(
    summary.count >= 50,
    `expected full thread loaded, got ${summary.count}`,
  );
  assert.ok(summary.prepends >= 1, "expected at least one paginated prepend");
  assert.ok(
    summary.maxPrependJump <= 240,
    `expected no prepend viewport teleport, saw ${summary.maxPrependJump}px`,
  );
});

void test("phone delivery stage stays on the same row from Sending to Waiting for agent and suppresses stale flash during post-wake resync", async (t) => {
  const { hub, pageUrl } = await setupHub(t);
  const thread = hub.store.createThread(SESSION_ID, {
    anchor: { type: "page" },
    text: "Check delivery stage alignment",
  });
  hub.store.addThreadMessage(SESSION_ID, thread.id, {
    author: "agent",
    text: "Ready for your follow-up.",
  });

  const opened = await openOverlayPage(t, {
    engine: webkit,
    url: pageUrl,
    contextOptions: {
      viewport: { width: 390, height: 844 },
      hasTouch: true,
      isMobile: true,
    },
  });
  if (!opened) return;
  const { page } = opened;

  await page.route(
    (url) => url.pathname.includes("/threads/"),
    async (r) => {
      if (r.request().method() === "POST") {
        await new Promise((res) => setTimeout(res, 350));
      }
      await r.continue();
    },
  );

  await openInbox(page);
  await overlay(page, SHEET).waitFor({ state: "visible" });
  const row = overlay(
    page,
    `.cw-row[data-flip-key="thread:${SESSION_ID}:${thread.id}"]`,
  );
  await row.click();
  await overlay(page, ".cw-reply textarea").fill("Testing row stability");
  await overlay(page, '.cw-reply button[aria-label="Send reply"]').click();

  const sendingRow = overlay(
    page,
    '.msg-stage[data-phase="waking"] .msg-stage-row',
  );
  await sendingRow.waitFor({ state: "visible" });
  const sendingBox = await sendingRow.boundingBox();
  assert.ok(sendingBox, "expected Sending stage row box");

  const waitingRow = overlay(
    page,
    '.msg-stage[data-phase="sent"] .msg-stage-row',
  );
  await waitingRow.waitFor({ state: "visible" });
  const waitingBox = await waitingRow.boundingBox();
  assert.ok(waitingBox, "expected Waiting for agent stage row box");
  assert.ok(
    Math.abs(waitingBox.y - sendingBox.y) <= 1.5,
    `delivery stage hopped vertically: ${sendingBox.y} -> ${waitingBox.y}`,
  );

  // Keep an active running run on the thread so Popover/Workbench/Console all
  // observe the waiting thread before simulating a hostile 10-minute wake.
  updateTargetStatus(hub, SESSION_ID, {
    runId: `thread:${thread.id}`,
    label: "Agent",
    state: "running",
    text: "Waiting for agent…",
  });

  // Hostile wake: abort attempt 1 and fail attempt 2 for BOTH /feedback and
  // /__pair/api/threads, then deliver the completed agent-replied state on
  // attempt 3. Across every animation frame and DOM mutation during wake, zero
  // Ping, Wake-Retry, or stalled-warning elements may appear anywhere in the
  // entire Shadow DOM root.
  let feedbackWakeAttempts = 0;
  let threadsWakeAttempts = 0;
  let repliedOnServer = false;
  const completeAgentReply = (): void => {
    if (repliedOnServer) return;
    repliedOnServer = true;
    hub.store.addThreadMessage(SESSION_ID, thread.id, {
      author: "agent",
      text: "Completed while asleep.",
    });
    updateTargetStatus(hub, SESSION_ID, {
      runId: `thread:${thread.id}`,
      label: "Agent",
      state: "done",
      text: "Done",
    });
  };

  await page.route(
    (url) => url.pathname.endsWith("/feedback"),
    async (r) => {
      feedbackWakeAttempts += 1;
      if (feedbackWakeAttempts === 1) {
        await r.abort("failed");
        return;
      }
      if (feedbackWakeAttempts === 2) {
        await r.fulfill({ status: 503, body: "Temporarily unavailable" });
        return;
      }
      completeAgentReply();
      await r.continue();
    },
  );
  await page.route(
    (url) => url.pathname.endsWith("/__pair/api/threads"),
    async (r) => {
      threadsWakeAttempts += 1;
      if (threadsWakeAttempts === 1) {
        await r.abort("failed");
        return;
      }
      if (threadsWakeAttempts === 2) {
        await r.fulfill({ status: 503, body: "Temporarily unavailable" });
        return;
      }
      completeAgentReply();
      await r.continue();
    },
  );

  const wakeAudit = await page.evaluate(
    () =>
      new Promise<{
        readonly violations: readonly string[];
        readonly sawReply: boolean;
        readonly framesChecked: number;
      }>((resolve) => {
        const realNow = Date.now.bind(Date);
        let offsetMs = 0;
        Date.now = () => realNow() + offsetMs;
        let hidden = false;
        Object.defineProperty(document, "visibilityState", {
          configurable: true,
          get: () => (hidden ? "hidden" : "visible"),
        });
        Object.defineProperty(document, "hidden", {
          configurable: true,
          get: () => hidden,
        });

        const sr = document.getElementById("__pair_overlay_host__")?.shadowRoot;
        const violations: string[] = [];
        let framesChecked = 0;
        let sawReply = false;
        let postReplyFrames = 0;
        let finished = false;

        const FORBIDDEN_SELECTORS = [
          ".msg-stage-ping",
          ".tec-ping-bar",
          ".tec-ping-btn",
          ".msg-stalled-bar",
          ".cw-row-warn",
          ".msg-delivery-warn",
        ];

        const checkButton = (btn: HTMLButtonElement): void => {
          const label =
            `${btn.textContent ?? ""} ${btn.getAttribute("aria-label") ?? ""}`.trim();
          if (/\bping(?:ing|ed)?\b/i.test(label)) {
            violations.push(`button-ping:${label}`);
          }
          if (/\bretry(?:ing)?\b/i.test(label)) {
            violations.push(`button-retry:${label}`);
          }
        };

        const scanShadow = (): void => {
          if (!sr) return;
          for (const sel of FORBIDDEN_SELECTORS) {
            if (sr.querySelector(sel)) violations.push(`selector:${sel}`);
          }
          for (const btn of sr.querySelectorAll("button")) checkButton(btn);
          if (sr.textContent?.includes("Completed while asleep.")) {
            sawReply = true;
          }
        };

        const observer = new MutationObserver(scanShadow);
        if (sr) {
          observer.observe(sr, {
            childList: true,
            subtree: true,
            attributes: true,
            characterData: true,
          });
        }

        const finish = (): void => {
          if (finished) return;
          finished = true;
          observer.disconnect();
          Date.now = realNow;
          resolve({
            violations: Array.from(new Set(violations)),
            sawReply,
            framesChecked,
          });
        };

        const timeout = window.setTimeout(finish, 6000);
        const tick = (): void => {
          if (finished) return;
          framesChecked += 1;
          scanShadow();
          if (sawReply) {
            postReplyFrames += 1;
            if (postReplyFrames >= 4) {
              window.clearTimeout(timeout);
              finish();
              return;
            }
          }
          window.requestAnimationFrame(tick);
        };

        hidden = true;
        document.dispatchEvent(new Event("visibilitychange"));
        offsetMs = 10 * 60_000;
        hidden = false;
        document.dispatchEvent(new Event("visibilitychange"));
        scanShadow();
        window.requestAnimationFrame(tick);
      }),
  );

  assert.ok(
    feedbackWakeAttempts >= 3,
    `expected at least 3 /feedback wake attempts, saw ${feedbackWakeAttempts}`,
  );
  assert.ok(
    threadsWakeAttempts >= 3,
    `expected at least 3 /__pair/api/threads wake attempts, saw ${threadsWakeAttempts}`,
  );
  assert.equal(
    wakeAudit.sawReply,
    true,
    "expected completed agent reply to render after 3rd wake sync attempt",
  );
  assert.ok(
    wakeAudit.framesChecked >= 4,
    `expected animation-frame audit during wake, saw ${wakeAudit.framesChecked} frames`,
  );
  assert.deepEqual(
    wakeAudit.violations,
    [],
    `forbidden Ping/Retry/stalled elements appeared during hostile wake: ${wakeAudit.violations.join(", ")}`,
  );
});
