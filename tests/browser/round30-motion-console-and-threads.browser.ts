import assert from "node:assert/strict";
import test from "node:test";
import type { TestContext } from "node:test";
import type { BrowserContextOptions, BrowserType, Page } from "playwright-core";
import { chromium, webkit } from "playwright-core";
import {
  updateTargetStatus,
  type PairServerHandle,
} from "../../packages/server/src/index.ts";
import { waitForFrames } from "./surface-settled.ts";
import { openOverlayPage, overlay, startTestHub } from "./test-hub.ts";
import {
  CONSOLE,
  DESKTOP_CHROMIUM_OPTS,
  MOBILE_WEBKIT_OPTS,
  SHEET,
  countHeightSteps,
  gone,
  seedPairSession,
  settleFiniteOverlay,
  show,
} from "./round30-motion-helpers.ts";

function seedActiveRuns(hub: PairServerHandle, targetId: string): void {
  const runs = [
    {
      runId: "run-alpha",
      label: "Verify overlay transitions",
      text: "Checking drawer exit continuity",
    },
    {
      runId: "run-beta",
      label: "Audit gesture thresholds",
      text: "Measuring inset edge bands",
    },
    {
      runId: "run-gamma",
      label: "Confirm mobile touch guards",
      text: "Verifying tap suppression",
    },
  ] as const;
  for (const run of runs) {
    updateTargetStatus(hub, targetId, {
      runId: run.runId,
      label: run.label,
      state: "running",
      text: run.text,
    });
  }
}

interface DrawerCloseTrace {
  readonly heights: readonly number[];
  readonly hadRealTransition: boolean;
  readonly origDisconnectedBeforeTransition: boolean;
  readonly sameNodeWhileMounted: boolean;
}

async function recordDrawerClose(
  page: Page,
  act: () => Promise<void>,
): Promise<DrawerCloseTrace> {
  const trace = page.evaluate(
    (ms) =>
      new Promise<DrawerCloseTrace>((resolve) => {
        const sr = document.getElementById("__pair_overlay_host__")?.shadowRoot;
        const origDrawer = sr?.querySelector(".tec-drawer") ?? null;
        const shelf = origDrawer?.closest(".tec-fold-shelf") ?? null;
        const heights: number[] = [];
        let hadRealTransition = false;
        let origDisconnectedBeforeTransition = false;
        let sameNodeWhileMounted = true;
        let done = false;

        const capture = (): void => {
          if (!shelf || !shelf.isConnected) return;
          const h = shelf.getBoundingClientRect().height;
          heights.push(h);
          const running = shelf
            .getAnimations()
            .some(
              (a) =>
                a.effect?.getTiming().iterations !== Number.POSITIVE_INFINITY,
            );
          if (running) hadRealTransition = true;
          const cur = sr?.querySelector(".tec-drawer") ?? null;
          if (cur !== origDrawer) sameNodeWhileMounted = false;
          if (origDrawer && !origDrawer.isConnected && h > 1) {
            origDisconnectedBeforeTransition = true;
          }
        };

        const onTransition = (ev: Event): void => {
          if (done) return;
          if (ev.target === shelf) {
            hadRealTransition = true;
            if (origDrawer && !origDrawer.isConnected) {
              origDisconnectedBeforeTransition = true;
            }
          }
          capture();
        };

        sr?.addEventListener("transitionrun", onTransition, true);
        sr?.addEventListener("transitionend", onTransition, true);
        capture();
        const tick = (): void => {
          if (done) return;
          capture();
          requestAnimationFrame(tick);
        };
        requestAnimationFrame(tick);
        setTimeout(() => {
          done = true;
          sr?.removeEventListener("transitionrun", onTransition, true);
          sr?.removeEventListener("transitionend", onTransition, true);
          resolve({
            heights,
            hadRealTransition,
            origDisconnectedBeforeTransition,
            sameNodeWhileMounted,
          });
        }, ms);
      }),
    650,
  );
  await act();
  return trace;
}

function assertMonotonicCollapse(label: string, trace: DrawerCloseTrace): void {
  assert.equal(
    trace.origDisconnectedBeforeTransition,
    false,
    `${label}: RunDrawer disconnected before exit transition finished`,
  );
  assert.equal(
    trace.sameNodeWhileMounted,
    true,
    `${label}: RunDrawer node was replaced during exit`,
  );
  let steps = 0;
  for (let i = 1; i < trace.heights.length; i += 1) {
    const prev = trace.heights[i - 1] ?? 0;
    const cur = trace.heights[i] ?? 0;
    assert.ok(
      cur <= prev + 1,
      `${label}: height reversed during collapse at frame ${i}: ${trace.heights.map((n) => Math.round(n)).join(",")}`,
    );
    if (prev - cur > 0.25) steps += 1;
  }
  assert.ok(
    steps >= 2 || (steps >= 1 && trace.hadRealTransition),
    `${label}: expected smooth collapse (steps=${steps}, transition=${trace.hadRealTransition}, heights=${trace.heights.map((n) => Math.round(n)).join(",")})`,
  );
}

interface ConsoleMorphTrace {
  readonly heights: readonly number[];
  readonly minHeight: number;
  readonly hadRealTransition: boolean;
}

async function recordConsoleMorph(
  page: Page,
  act: () => Promise<void>,
): Promise<ConsoleMorphTrace> {
  const trace = page.evaluate(
    (ms) =>
      new Promise<ConsoleMorphTrace>((resolve) => {
        const sr = document.getElementById("__pair_overlay_host__")?.shadowRoot;
        const heights: number[] = [];
        let minHeight = Number.POSITIVE_INFINITY;
        let hadRealTransition = false;
        let done = false;

        const capture = (): void => {
          const el = sr?.querySelector(".tec");
          if (!el) return;
          const h = el.getBoundingClientRect().height;
          heights.push(h);
          if (h < minHeight) minHeight = h;
          const finiteAnim = el
            .getAnimations()
            .some(
              (a) =>
                a.effect?.getTiming().iterations !== Number.POSITIVE_INFINITY,
            );
          if (finiteAnim) hadRealTransition = true;
        };

        const onTransition = (ev: Event): void => {
          if (done) return;
          if (ev.target === sr?.querySelector(".tec")) hadRealTransition = true;
          capture();
        };

        sr?.addEventListener("transitionrun", onTransition, true);
        sr?.addEventListener("transitionend", onTransition, true);
        capture();
        const tick = (): void => {
          if (done) return;
          capture();
          requestAnimationFrame(tick);
        };
        requestAnimationFrame(tick);
        setTimeout(() => {
          done = true;
          sr?.removeEventListener("transitionrun", onTransition, true);
          sr?.removeEventListener("transitionend", onTransition, true);
          resolve({
            heights,
            minHeight: Number.isFinite(minHeight) ? minHeight : 0,
            hadRealTransition,
          });
        }, ms);
      }),
    1200,
  );
  await act();
  return trace;
}

async function verifyRetractAndExpand(
  page: Page,
  label: string,
): Promise<void> {
  const retractBtn = overlay(
    page,
    `${CONSOLE} button[aria-label="Retract status console"]`,
  );
  await show(retractBtn);
  const retractTrace = await recordConsoleMorph(page, () => retractBtn.click());
  await show(overlay(page, `${CONSOLE}.is-tucked`));
  assert.ok(
    retractTrace.minHeight >= 18,
    `${label} retract collapsed below 18px: minHeight=${retractTrace.minHeight}`,
  );
  const retractSteps = countHeightSteps(retractTrace.heights);
  assert.ok(
    retractTrace.hadRealTransition || retractSteps >= 2,
    `${label} retract did not morph smoothly (steps=${retractSteps}, transition=${retractTrace.hadRealTransition})`,
  );
  await settleFiniteOverlay(page);

  const expandBtn = overlay(page, `${CONSOLE} .tec-tuck-btn`);
  await show(expandBtn);
  const expandTrace = await recordConsoleMorph(page, () => expandBtn.click());
  await show(overlay(page, `${CONSOLE}:not(.is-tucked) .tec-row`));
  assert.ok(
    expandTrace.minHeight >= 18,
    `${label} expand collapsed below 18px: minHeight=${expandTrace.minHeight}`,
  );
  const expandSteps = countHeightSteps(expandTrace.heights);
  assert.ok(
    expandTrace.hadRealTransition || expandSteps >= 2,
    `${label} expand did not morph smoothly (steps=${expandSteps}, transition=${expandTrace.hadRealTransition})`,
  );
  await settleFiniteOverlay(page);
}

async function openAndSettleConsoleForBrowser(opts: {
  readonly t: TestContext;
  readonly engine: BrowserType;
  readonly url: string;
  readonly contextOptions: BrowserContextOptions;
}): Promise<Page | null> {
  const opened = await openOverlayPage(opts.t, {
    engine: opts.engine,
    url: opts.url,
    contextOptions: opts.contextOptions,
  });
  if (!opened) return null;
  await show(overlay(opened.page, `${CONSOLE}[data-busy="true"]`));
  await settleFiniteOverlay(opened.page);
  return opened.page;
}

void test("Test 1: Working Status Console smooth close, retract/expand morph, and mobile outside-click guard", async (t) => {
  const { hub } = await startTestHub({
    prefix: "pair-r30-console-",
    withPairPlugin: true,
    t,
  });
  const tools = await seedPairSession(hub, {
    id: "r30-console",
    title: "Console Motion",
    pages: [
      {
        id: "overview",
        title: "Overview",
        kind: "html",
        content: `<article><h1>Console Motion</h1><div style="height:360px"></div><p id="outside-body-target">Tap outside target paragraph below drawer.</p><div style="height:600px"></div></article>`,
      },
    ],
  });
  t.after(() => tools.releaseLeases());
  seedActiveRuns(hub, "r30-console");
  const pageUrl = `${hub.url}/s/r30-console/p/overview`;

  // Desktop Chromium 1280x800: RunDrawer smooth close + Retract/Expand morph
  const desktopPage = await openAndSettleConsoleForBrowser({
    t,
    engine: chromium,
    url: pageUrl,
    contextOptions: DESKTOP_CHROMIUM_OPTS,
  });
  if (!desktopPage) return;

  const desktopToggle = overlay(
    desktopPage,
    `${CONSOLE} button[aria-expanded]`,
  ).first();
  await desktopToggle.click();
  await show(overlay(desktopPage, ".tec-drawer"));
  await settleFiniteOverlay(desktopPage);

  const closeTrace = await recordDrawerClose(desktopPage, () =>
    desktopToggle.click(),
  );
  assertMonotonicCollapse("Desktop RunDrawer close", closeTrace);
  await gone(overlay(desktopPage, ".tec-drawer"));
  await settleFiniteOverlay(desktopPage);
  await verifyRetractAndExpand(desktopPage, "Desktop Chromium");

  // Mobile WebKit 390x844 touch: outside-click guard + Retract/Expand morph
  const mobilePage = await openAndSettleConsoleForBrowser({
    t,
    engine: webkit,
    url: pageUrl,
    contextOptions: MOBILE_WEBKIT_OPTS,
  });
  if (!mobilePage) return;

  const mobileToggle = overlay(
    mobilePage,
    `${CONSOLE} button[aria-expanded]`,
  ).first();
  await mobileToggle.click();
  await show(overlay(mobilePage, ".tec-drawer"));
  await settleFiniteOverlay(mobilePage);

  const outsideTarget = mobilePage.locator("#outside-body-target");
  await show(outsideTarget);
  const mobileCloseTrace = await recordDrawerClose(mobilePage, () =>
    outsideTarget.tap(),
  );
  assertMonotonicCollapse(
    "Mobile RunDrawer outside-tap close",
    mobileCloseTrace,
  );
  await gone(overlay(mobilePage, ".tec-drawer"));
  await waitForFrames(mobilePage, 8);
  assert.equal(
    await overlay(mobilePage, ".popover").count(),
    0,
    "Outside tap closing RunDrawer must not open a Note/Ask popover",
  );
  await verifyRetractAndExpand(mobilePage, "Mobile WebKit");
});

interface BodyTrackReport {
  readonly trackedBodies: number;
  readonly totalDyReversals: number;
  readonly maxHorizontalShift: number;
}

function analyzeOneBodySeries(
  samples: readonly { readonly x: number; readonly y: number }[],
): { readonly reversals: number; readonly dxSpan: number } {
  let minX = Number.POSITIVE_INFINITY;
  let maxX = Number.NEGATIVE_INFINITY;
  let reversals = 0;
  let prevSign = 0;
  for (let i = 0; i < samples.length; i += 1) {
    const pt = samples[i];
    if (!pt) continue;
    minX = Math.min(minX, pt.x);
    maxX = Math.max(maxX, pt.x);
    const prev = i > 0 ? samples[i - 1] : undefined;
    const dy = prev ? pt.y - prev.y : 0;
    if (Math.abs(dy) <= 0.5) continue;
    const sign = dy > 0 ? 1 : -1;
    if (prevSign !== 0 && sign !== prevSign) reversals += 1;
    prevSign = sign;
  }
  return { reversals, dxSpan: maxX - minX };
}

function analyzeBodySamples(
  seriesMap: Readonly<
    Record<string, readonly { readonly x: number; readonly y: number }[]>
  >,
): BodyTrackReport {
  let trackedBodies = 0;
  let totalDyReversals = 0;
  let maxHorizontalShift = 0;
  for (const samples of Object.values(seriesMap)) {
    if (samples.length < 2) continue;
    trackedBodies += 1;
    const one = analyzeOneBodySeries(samples);
    totalDyReversals += one.reversals;
    maxHorizontalShift = Math.max(maxHorizontalShift, one.dxSpan);
  }
  return { trackedBodies, totalDyReversals, maxHorizontalShift };
}

async function startPopoverBodyTracker(page: Page): Promise<void> {
  await page.evaluate(() => {
    const samples: Record<string, Array<{ x: number; y: number }>> = {};
    const idMap = new WeakMap<Element, string>();
    let nextId = 1;
    let running = true;
    const record = (): void => {
      if (!running) return;
      const sr = document.getElementById("__pair_overlay_host__")?.shadowRoot;
      const bodies = sr?.querySelectorAll(".popover .msg .body") ?? [];
      for (const body of bodies) {
        let id = idMap.get(body);
        if (!id) {
          id = `body-${nextId}`;
          nextId += 1;
          idMap.set(body, id);
          samples[id] = [];
        }
        const rect = body.getBoundingClientRect();
        if (rect.width > 0 && rect.height > 0) {
          samples[id]?.push({ x: rect.left, y: rect.top });
        }
      }
      requestAnimationFrame(record);
    };
    requestAnimationFrame(record);
    Reflect.set(window, "__r30StopBodyTrack", () => {
      running = false;
      return samples;
    });
  });
}

async function stopPopoverBodyTracker(page: Page): Promise<BodyTrackReport> {
  const raw = await page.evaluate(() => {
    const fn: unknown = Reflect.get(window, "__r30StopBodyTrack");
    if (typeof fn !== "function") return {};
    const out: unknown = fn();
    return out && typeof out === "object" ? out : {};
  });
  const parsed: Record<string, Array<{ x: number; y: number }>> = {};
  for (const [key, val] of Object.entries(raw)) {
    if (!Array.isArray(val)) continue;
    const pts: Array<{ x: number; y: number }> = [];
    for (const item of val) {
      if (
        item &&
        typeof item === "object" &&
        "x" in item &&
        "y" in item &&
        typeof item.x === "number" &&
        typeof item.y === "number"
      ) {
        pts.push({ x: item.x, y: item.y });
      }
    }
    parsed[key] = pts;
  }
  return analyzeBodySamples(parsed);
}

void test("Test 2: Sticky attention:review removal clears unread on Inbox click and thread popover has zero text shake", async (t) => {
  const { hub, sessions } = await startTestHub({
    prefix: "pair-r30-review-",
    withPairPlugin: true,
    t,
  });
  assert.ok(sessions);
  const tools = await seedPairSession(hub, {
    id: "r30-review",
    title: "Review & Thread Stability",
    pages: [
      {
        id: "overview",
        title: "Overview",
        kind: "html",
        content: `<article><h1>Stability</h1><p id="thread-anchor">Anchor paragraph for multi-message thread popover.</p><div style="height:900px"></div></article>`,
      },
    ],
  });
  t.after(() => tools.releaseLeases());

  sessions.createProposal("r30-review", {
    title: "Adopt pooled connections",
    delivers: "Cuts p99 reconnect overhead.",
    recommend: "here",
  });

  const route = "/s/r30-review/p/overview";
  const thread = hub.store.createThread("r30-review", {
    anchor: {
      type: "element",
      selector: "#thread-anchor",
      route,
      pageId: "overview",
      label: "Anchor paragraph",
    },
    text: "Initial question about thread scroll stability.",
  });
  for (let i = 2; i <= 7; i += 1) {
    hub.store.addThreadMessage("r30-review", thread.id, {
      author: i % 2 === 0 ? "agent" : "reviewer",
      text: `Turn ${i}: detailed message body to fill the thread viewport cleanly.`,
    });
  }
  hub.store.updateThreadState("r30-review", thread.id, "waiting");
  hub.indexDb.rebuild();

  const opened = await openOverlayPage(t, {
    engine: chromium,
    url: `${hub.url}${route}`,
    contextOptions: DESKTOP_CHROMIUM_OPTS,
  });
  if (!opened) return;
  const { page } = opened;
  await settleFiniteOverlay(page);

  // Bell badge shows unread proposal
  const bellBadge = overlay(page, '[data-act="bell"] .bell-cnt');
  await show(bellBadge);
  const initialBell = Number((await bellBadge.textContent())?.trim() ?? "0");
  assert.ok(initialBell >= 1, `Expected unread Bell >= 1, got ${initialBell}`);

  // Open Inbox and click the attention: "review" proposal notification
  await overlay(page, '[data-act="bell"]').click();
  await show(overlay(page, SHEET));
  await settleFiniteOverlay(page);

  const proposalRow = overlay(page, ".cw-row").filter({
    hasText: "Proposal: Adopt pooled connections",
  });
  await show(proposalRow);
  assert.equal(await proposalRow.getAttribute("data-unread"), "");

  await proposalRow.click();
  await page.waitForFunction(
    (expectedBefore) => {
      const sr = document.getElementById("__pair_overlay_host__")?.shadowRoot;
      const badge = sr?.querySelector('[data-act="bell"] .bell-cnt');
      const count = badge ? Number(badge.textContent?.trim() ?? "0") : 0;
      return count < expectedBefore;
    },
    initialBell,
    { timeout: 5_000 },
  );
  assert.equal(
    await proposalRow.getAttribute("data-unread"),
    null,
    "Clicking proposal row must clear unread immediately without Start/Decline",
  );

  // Close Inbox and open the multi-message thread popover
  await page.keyboard.press("Escape");
  await gone(overlay(page, SHEET));

  await page.goto(
    `${hub.url}${route}#thread=${encodeURIComponent(thread.id)}`,
    {
      waitUntil: "load",
    },
  );
  await show(overlay(page, ".popover"), 15_000);
  await show(overlay(page, ".popover .msg .body").first());
  await settleFiniteOverlay(page);

  const composer = overlay(page, ".popover textarea");
  await show(composer);
  await composer.click();
  await waitForFrames(page, 2);

  await startPopoverBodyTracker(page);
  await page.keyboard.type("Line one of multiline composer input");
  await page.keyboard.press("Shift+Enter");
  await page.keyboard.type("Line two expands composer smoothly");
  await page.keyboard.press("Shift+Enter");
  await page.keyboard.type("Line three keeps prior messages steady");
  await page.keyboard.press("Shift+Enter");
  await page.keyboard.type("Line four completes the multiline check");
  await waitForFrames(page, 4);

  await page.keyboard.press("Enter");
  await page.waitForFunction(
    () =>
      (
        document
          .getElementById("__pair_overlay_host__")
          ?.shadowRoot?.querySelector(".popover .thread")?.textContent ?? ""
      ).includes("Line four completes the multiline check"),
    undefined,
    { timeout: 10_000 },
  );

  await tools.reply_thread({
    targetId: "r30-review",
    threadId: thread.id,
    text: "Live agent reply confirming zero thread body shake.",
  });
  await page.waitForFunction(
    () =>
      (
        document
          .getElementById("__pair_overlay_host__")
          ?.shadowRoot?.querySelector(".popover .thread")?.textContent ?? ""
      ).includes("Live agent reply confirming zero thread body shake."),
    undefined,
    { timeout: 10_000 },
  );
  await waitForFrames(page, 8);

  const report = await stopPopoverBodyTracker(page);
  assert.ok(report.trackedBodies >= 2, "Expected tracked .msg .body elements");
  assert.equal(
    report.totalDyReversals,
    0,
    `Expected 0 vertical direction reversals on .msg .body, got ${report.totalDyReversals}`,
  );
  assert.ok(
    report.maxHorizontalShift <= 0.5,
    `Expected 0 horizontal shift on .msg .body, got ${report.maxHorizontalShift}px`,
  );
});

interface MobileNavSyncTrace {
  readonly dockRevealedBeforeCommit: boolean;
  readonly sawViewTransitionPseudo: boolean;
  readonly sawEmptyDocAfterCommit: boolean;
  readonly committed: boolean;
  readonly dockVisibleAtEnd: boolean;
}

function recordMobileNavSync(
  page: Page,
  expectedHeading: string,
): Promise<MobileNavSyncTrace> {
  return page.evaluate(
    (heading) =>
      new Promise<MobileNavSyncTrace>((resolve) => {
        const sr = document.getElementById("__pair_overlay_host__")?.shadowRoot;
        const dock = sr?.querySelector<HTMLElement>(".dock") ?? null;
        const doc = document.querySelector(".pair-doc");
        const state = {
          dockRevealedBeforeCommit: false,
          sawViewTransitionPseudo: false,
          sawEmptyDocAfterCommit: false,
          committed: false,
          postCommitFrames: 0,
        };
        const finish = (): void => {
          resolve({
            dockRevealedBeforeCommit: state.dockRevealedBeforeCommit,
            sawViewTransitionPseudo: state.sawViewTransitionPseudo,
            sawEmptyDocAfterCommit: state.sawEmptyDocAfterCommit,
            committed: state.committed,
            dockVisibleAtEnd:
              dock !== null && dock.getAttribute("data-dock-hidden") !== "true",
          });
        };
        const checkViewTransition = (): void => {
          for (const anim of document.getAnimations()) {
            const eff = anim.effect;
            if (
              eff instanceof KeyframeEffect &&
              eff.pseudoElement &&
              eff.pseudoElement.startsWith("::view-transition")
            ) {
              state.sawViewTransitionPseudo = true;
            }
          }
        };
        const checkDock = (): void => {
          if (!dock || state.committed) return;
          const hidden = dock.getAttribute("data-dock-hidden") === "true";
          const opacity = Number.parseFloat(getComputedStyle(dock).opacity);
          if (!hidden || opacity > 0.05) {
            state.dockRevealedBeforeCommit = true;
          }
        };
        const checkDoc = (): void => {
          if (!doc) return;
          const h1 = doc.querySelector("h1");
          if (h1 && h1.textContent.trim() === heading) state.committed = true;
          if (state.committed && !doc.textContent.trim()) {
            state.sawEmptyDocAfterCommit = true;
          }
        };
        const tick = (): void => {
          checkDoc();
          checkDock();
          checkViewTransition();
          if (state.committed && ++state.postCommitFrames >= 25) finish();
          else requestAnimationFrame(tick);
        };
        requestAnimationFrame(tick);
        setTimeout(finish, 4_000);
      }),
    expectedHeading,
  );
}

void test("Test 3: Mobile 390x844 WebKit keeps dock hidden until TSX page commits and never uses Top-Layer view transitions", async (t) => {
  const { hub } = await startTestHub({
    prefix: "pair-r30-nav-sync-",
    withPairPlugin: true,
    t,
  });
  await seedPairSession(hub, {
    id: "r30-nav-sync",
    title: "Mobile Nav Sync",
    pages: [
      {
        id: "first",
        title: "First Page",
        kind: "tsx",
        content: `import { Page, Section } from "@/ui";
export default function FirstPage() {
  return <Page title="First Page Heading"><Section title="Alpha"><p>First page body</p></Section></Page>;
}`,
      },
      {
        id: "second",
        title: "Second Page",
        kind: "tsx",
        content: `import { Page, Section } from "@/ui";
export default function SecondPage() {
  return <Page title="Second Page Heading"><Section title="Beta"><p>Second page body</p></Section></Page>;
}`,
      },
    ],
  });

  const opened = await openOverlayPage(t, {
    engine: webkit,
    url: `${hub.url}/s/r30-nav-sync/p/first`,
    contextOptions: MOBILE_WEBKIT_OPTS,
  });
  if (!opened) return;
  const { page } = opened;
  await page.locator("h1", { hasText: "First Page Heading" }).waitFor();
  await settleFiniteOverlay(page);

  // Delay the incoming TSX module so any premature rail/dock reveal before
  // TSX commit is deterministically captured across multiple rAF frames.
  await page.route("**/p/second/module.js*", async (route) => {
    await new Promise((resolve) => setTimeout(resolve, 140));
    await route.continue();
  });

  await overlay(page, '[data-act="action:pair-sidebar"]').tap();
  await page.waitForFunction(
    () => document.documentElement.hasAttribute("data-pair-sidebar-open"),
    undefined,
    { timeout: 5_000 },
  );
  await settleFiniteOverlay(page);

  const tracePromise = recordMobileNavSync(page, "Second Page Heading");
  await page.locator('.pair-nav-item[data-page-id="second"]').tap();
  const trace = await tracePromise;

  assert.equal(trace.committed, true, "Incoming TSX page must commit to DOM");
  assert.equal(
    trace.dockRevealedBeforeCommit,
    false,
    "Mobile dock must stay hidden until the incoming TSX page commits",
  );
  assert.equal(
    trace.sawViewTransitionPseudo,
    false,
    "Page swap must not trigger Top-Layer ::view-transition animations",
  );
  assert.equal(
    trace.sawEmptyDocAfterCommit,
    false,
    "TSX page swap must not flash an empty .pair-doc frame",
  );
  assert.equal(
    trace.dockVisibleAtEnd,
    true,
    "Mobile dock must reveal after the incoming TSX page commits",
  );
});
