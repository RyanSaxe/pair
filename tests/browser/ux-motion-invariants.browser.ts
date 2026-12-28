import assert from "node:assert/strict";
import test from "node:test";
import type { BrowserType } from "playwright-core";
import { chromium, webkit } from "playwright-core";
import { updateTargetStatus } from "../../packages/server/src/index.ts";
import {
  CONSOLE,
  DESKTOP_CHROMIUM_OPTS,
  type HandoffMotionTrace,
  MOBILE_WEBKIT_OPTS,
  SHEET,
  dispatchSimulatedVV,
  gone,
  installVVShim,
  recordHandoffMotion,
  seedPairSession,
  settleFiniteOverlay,
  show,
} from "./motion-helpers.ts";
import { waitForFrames, waitForSurfaceSettled } from "./surface-settled.ts";
import {
  assertNoHorizontalOverflow,
  launchBrowserOrSkip,
  openOverlayPage,
  overlay,
  startTestHub,
} from "./test-hub.ts";

function assertCardHandoff(label: string, res: HandoffMotionTrace): void {
  assert.equal(
    res.sawSlideEdgeAttr,
    false,
    `${label}: must not set data-slide-edge`,
  );
  assert.ok(
    res.maxAbsTranslateX < 20,
    `${label}: must not horizontal-slide (maxX=${res.maxAbsTranslateX})`,
  );
  assert.equal(
    res.sawFadeOrScale,
    true,
    `${label}: should use fade/scale handoff`,
  );
}

const FOLDABLE_VIEWPORT = { width: 820, height: 840 } as const;
const SIMPLE_PAGE_HTML =
  '<h1>Motion QA</h1><p id="anchor-target">Target paragraph for thread anchor.</p>';

async function setupSimpleSession(
  t: test.TestContext,
  id: string,
  title: string,
) {
  const { hub } = await startTestHub({
    prefix: `pair-${id}-`,
    withPairPlugin: true,
    t,
  });
  const tools = await seedPairSession(hub, {
    id,
    title,
    pages: [
      {
        id: "overview",
        title: "Overview",
        kind: "html",
        content: SIMPLE_PAGE_HTML,
      },
    ],
  });
  t.after(() => tools.releaseLeases());
  return { hub, url: `${hub.url}/s/${id}/p/overview` };
}

async function verifyFoldableCardHandoff(
  t: test.TestContext,
  engine: BrowserType,
): Promise<void> {
  const { hub, url } = await setupSimpleSession(
    t,
    "foldable-handoff",
    "Foldable Handoff",
  );
  const thread = hub.store.createThread("foldable-handoff", {
    anchor: {
      type: "element",
      selector: "#anchor-target",
      route: "/s/foldable-handoff/p/overview",
      pageId: "overview",
    },
    text: "Check unfolded foldable card handoff",
  });
  hub.store.addThreadMessage("foldable-handoff", thread.id, {
    author: "agent",
    text: "Ready for centered card verification.",
  });
  hub.indexDb.rebuild();

  const opened = await openOverlayPage(t, {
    engine,
    url,
    contextOptions: {
      viewport: FOLDABLE_VIEWPORT,
      hasTouch: true,
      isMobile: true,
    },
  });
  if (!opened) return;
  const { page } = opened;

  const rootAttrs = await overlay(page, ".ov-root").evaluate((el) => ({
    coarse: el.getAttribute("data-vv-coarse"),
    narrow: el.getAttribute("data-vv-narrow"),
    surfaceMode: el.getAttribute("data-surface-mode"),
  }));
  assert.deepEqual(rootAttrs, {
    coarse: "true",
    narrow: "false",
    surfaceMode: "sheet",
  });

  // Open Inbox -> assert centered card surface, zero overflow, visible controls
  await overlay(page, '[data-act="bell"]').click();
  const sheet = overlay(page, SHEET);
  await waitForSurfaceSettled(sheet);
  const sheetBox = await sheet.boundingBox();
  assert.ok(sheetBox, `${engine.name()}: expected centered Inbox card box`);
  assert.ok(
    sheetBox.x >= 8 &&
      sheetBox.x + sheetBox.width <= FOLDABLE_VIEWPORT.width - 8,
    `${engine.name()}: Inbox card should stay centered inside viewport, got x=${sheetBox.x} w=${sheetBox.width}`,
  );
  await assertNoHorizontalOverflow(page, `${engine.name()} foldable inbox`);

  // Select thread in Inbox and hand off Inbox -> Thread Popover (centered fade/scale, no slide-edge)
  const row = overlay(
    page,
    `.cw-row[data-flip-key="thread:foldable-handoff:${thread.id}"]`,
  );
  await show(row);
  await row.click();
  const openBtn = overlay(page, ".cw-pane-open");
  await show(openBtn);
  const toDetail = await recordHandoffMotion(page, () => openBtn.click());
  const popover = overlay(page, ".popover");
  await waitForSurfaceSettled(popover);
  assertCardHandoff(`${engine.name()} foldable sheet->popover`, toDetail);
  const popBox = await popover.boundingBox();
  assert.ok(
    popBox &&
      popBox.x >= 8 &&
      popBox.x + popBox.width <= FOLDABLE_VIEWPORT.width - 8 &&
      popBox.y >= 0 &&
      popBox.y + popBox.height <= FOLDABLE_VIEWPORT.height,
    `${engine.name()}: thread card clipped on foldable (${JSON.stringify(popBox)})`,
  );
  await assertNoHorizontalOverflow(page, `${engine.name()} foldable detail`);

  // Back from Thread Popover -> Inbox (centered fade/scale, no slide-edge)
  const backBtn = overlay(page, ".pop-inbox-btn");
  await show(backBtn);
  const backToInbox = await recordHandoffMotion(page, () => backBtn.click());
  await waitForSurfaceSettled(sheet);
  assertCardHandoff(`${engine.name()} foldable popover->sheet`, backToInbox);
  await assertNoHorizontalOverflow(page, `${engine.name()} foldable back`);
}

for (const engine of [chromium, webkit] as const) {
  void test(`${engine.name()} 820x840 unfolded foldable coarse: centered Inbox <-> Thread card handoff uses fade/scale without slide-edge push`, async (t) => {
    await verifyFoldableCardHandoff(t, engine);
  });
}

for (const engine of [chromium, webkit] as const) {
  void test(`${engine.name()} Hubs preview iframe starts opacity 0 before load, reveals cleanly, and renders pair rail settled without transition`, async (t) => {
    const { hub } = await startTestHub({
      prefix: "pair-hub-preview-flash-",
      withPairPlugin: true,
      t,
    });
    const toolsA = await seedPairSession(hub, {
      id: "active-session",
      title: "Active Session",
      pages: [
        {
          id: "overview",
          title: "Overview",
          kind: "html",
          content: "<h1>Active Session</h1><p>Current page.</p>",
        },
      ],
    });
    const toolsB = await seedPairSession(hub, {
      id: "preview-session",
      title: "Preview Target Session",
      pages: [],
    });
    t.after(() => {
      toolsA.releaseLeases();
      toolsB.releaseLeases();
    });
    hub.indexDb.rebuild();

    const opened = await openOverlayPage(t, {
      engine,
      url: `${hub.url}/s/active-session/p/overview`,
      contextOptions: DESKTOP_CHROMIUM_OPTS,
    });
    if (!opened) return;
    const { page } = opened;

    // Gate the preview iframe request so we observe the exact pre-load state deterministically
    const gate: { release: (() => void) | null } = { release: null };
    const previewRequested = new Promise<void>((resolve) => {
      void page.route(
        (url) => url.pathname.startsWith("/s/preview-session/"),
        async (route) => {
          resolve();
          await new Promise<void>((done) => {
            gate.release = done;
          });
          await route.continue();
        },
      );
    });

    await overlay(page, '[data-act="bell"]').click();
    await waitForSurfaceSettled(overlay(page, SHEET));
    await overlay(page, '.cw-tab[data-tab="hubs"]').click();
    const targetRow = overlay(
      page,
      '.cw-hub-row[data-hub-id="preview-session"]',
    );
    await show(targetRow);
    await targetRow.click();

    await previewRequested;
    const iframe = overlay(page, "iframe.cw-hub-preview-frame");
    await iframe.waitFor({ state: "attached" });
    const beforeLoad = await iframe.evaluate((el) => ({
      dataLoaded: el.getAttribute("data-loaded"),
      opacity: Number.parseFloat(getComputedStyle(el).opacity),
      src: el.getAttribute("src") ?? "",
    }));
    assert.equal(
      beforeLoad.dataLoaded,
      null,
      `${engine.name()}: iframe must not set data-loaded before load completes`,
    );
    assert.equal(
      beforeLoad.opacity,
      0,
      `${engine.name()}: iframe must start at opacity 0 to prevent white flash`,
    );

    // Release preview response and verify settled opacity: 1 + data-pair-preview="true" + 0s rail transition
    assert.ok(gate.release, "expected preview route gate callback");
    gate.release();
    await overlay(
      page,
      'iframe.cw-hub-preview-frame[data-loaded="true"]',
    ).waitFor({ state: "attached", timeout: 10_000 });
    await page.waitForFunction(() => {
      const sr = document.getElementById("__pair_overlay_host__")?.shadowRoot;
      const el = sr?.querySelector("iframe.cw-hub-preview-frame");
      return Boolean(
        el && Number.parseFloat(getComputedStyle(el).opacity) === 1,
      );
    });
    const afterOpacity = await iframe.evaluate((el) =>
      Number.parseFloat(getComputedStyle(el).opacity),
    );
    assert.equal(
      afterOpacity,
      1,
      `${engine.name()}: iframe should settle cleanly to opacity 1`,
    );

    const frame = page.frameLocator(
      "#__pair_overlay_host__ iframe.cw-hub-preview-frame",
    );
    const frameCheck = await frame.locator("html").evaluate((html) => {
      const rail = html.querySelector(".pair-rail");
      const railCs = rail ? getComputedStyle(rail) : null;
      return {
        previewAttr: html.getAttribute("data-pair-preview"),
        railTransitionDuration: railCs?.transitionDuration ?? null,
        railVisibility: railCs?.visibility ?? null,
      };
    });
    assert.deepEqual(frameCheck, {
      previewAttr: "true",
      railTransitionDuration: "0s",
      railVisibility: "hidden",
    });
  });
}

void test("390x844 WebKit touch: stepped soft-keyboard tracks visualViewport 1:1 and sheet close locks height without bounce", async (t) => {
  const { hub, url } = await setupSimpleSession(
    t,
    "kb-sheet",
    "Mobile KB Lock",
  );
  hub.store.createThread("kb-sheet", {
    anchor: {
      type: "element",
      selector: "#anchor-target",
      route: "/s/kb-sheet/p/overview",
      pageId: "overview",
    },
    text: "Tap reply textarea and verify keyboard animation & close lock",
  });
  updateTargetStatus(hub, "kb-sheet", {
    runId: "kb-scroll-check",
    label: "Working",
    state: "running",
    text: "Must stay pinned during scroll overscroll",
  });
  hub.indexDb.rebuild();

  const browser = await launchBrowserOrSkip(t, webkit);
  if (!browser) return;
  const context = await browser.newContext(MOBILE_WEBKIT_OPTS);
  await installVVShim(context);
  const page = await context.newPage();
  await page.goto(url, { waitUntil: "load" });
  await show(overlay(page, ".dock"));
  await show(overlay(page, `${CONSOLE}[data-phase="open"]`));
  await settleFiniteOverlay(page);

  // Unfocused Chrome for iOS toolbar expand (134px delta) + bottom rubber-band overscroll (140px offsetTop)
  // must never falsely flip data-vv-kb="true" or shift .tec-stage off its fixed edge.
  const tecBefore = await overlay(page, CONSOLE).evaluate((el) => {
    const r = el.getBoundingClientRect();
    return { top: Math.round(r.top), bottom: Math.round(r.bottom) };
  });
  await dispatchSimulatedVV(page, { height: 710, offsetTop: 140 });
  await waitForFrames(page, 2);
  const overscrollState = await page.evaluate(() => {
    const sr = document.getElementById("__pair_overlay_host__")?.shadowRoot;
    const root = sr?.querySelector(".ov-root");
    const stage = sr?.querySelector(".tec-stage");
    const tec = sr?.querySelector(".tec");
    const r = tec?.getBoundingClientRect();
    return {
      kb: root?.getAttribute("data-vv-kb"),
      stageOpacity: stage ? Number(getComputedStyle(stage).opacity) : 0,
      top: r ? Math.round(r.top) : -1,
      bottom: r ? Math.round(r.bottom) : -1,
    };
  });
  assert.equal(
    overscrollState.kb,
    "false",
    "unfocused 134px toolbar delta + overscroll must not flip data-vv-kb true",
  );
  assert.equal(
    overscrollState.stageOpacity,
    1,
    "status console must stay opaque on unfocused toolbar/overscroll",
  );
  assert.deepEqual(
    { top: overscrollState.top, bottom: overscrollState.bottom },
    tecBefore,
    "status console must not jump when visualViewport.offsetTop bounces during overscroll",
  );
  await dispatchSimulatedVV(page, null);
  await waitForFrames(page, 2);

  await overlay(page, "button.mark-corner-trigger").first().click();
  const popover = overlay(page, 'dialog.popover[data-has-thread="true"]');
  await waitForSurfaceSettled(popover);

  const textarea = overlay(page, ".popover textarea");
  await textarea.tap();
  await page.waitForFunction(() => {
    const sr = document.getElementById("__pair_overlay_host__")?.shadowRoot;
    return sr?.activeElement?.tagName === "TEXTAREA";
  });

  // Simulate stepped iOS soft keyboard height reductions (844 -> 720 -> 600 -> 504)
  for (const height of [720, 600, 504]) {
    await dispatchSimulatedVV(page, { height, offsetTop: 0 });
    await waitForSurfaceSettled(popover);
    const geom = await page.evaluate(() => {
      const sr = document.getElementById("__pair_overlay_host__")?.shadowRoot;
      const pop = sr?.querySelector("dialog.popover");
      const wrap = sr?.querySelector("dialog.popover .composer-wrap");
      return {
        popBottom: pop ? Math.round(pop.getBoundingClientRect().bottom) : 0,
        wrapBottom: wrap ? Math.round(wrap.getBoundingClientRect().bottom) : 0,
      };
    });
    assert.equal(
      geom.popBottom,
      844,
      `popover backdrop must extend behind floating keyboard pills at vv=${height}px, got ${geom.popBottom}px`,
    );
    assert.equal(
      geom.wrapBottom,
      height,
      `composer bottom must settle at visualViewport height ${height}px, got ${geom.wrapBottom}px`,
    );
  }

  // Tight 300px keyboard-open viewport with multi-line text must never clip the Send button
  await textarea.fill(
    "Line 1\nLine 2\nLine 3\nLine 4\nLine 5\nLine 6\nLine 7\nLine 8",
  );
  await dispatchSimulatedVV(page, { height: 300, offsetTop: 0 });
  await waitForSurfaceSettled(popover);
  const tightSend = await page.evaluate(() => {
    const sr = document.getElementById("__pair_overlay_host__")?.shadowRoot;
    const enter = sr?.querySelector("dialog.popover button.enter");
    const r = enter?.getBoundingClientRect();
    return r
      ? {
          top: Math.round(r.top),
          bottom: Math.round(r.bottom),
          h: Math.round(r.height),
        }
      : null;
  });
  assert.ok(
    tightSend &&
      tightSend.top >= 0 &&
      tightSend.bottom <= 300 &&
      tightSend.h >= 36,
    `Send button clipped in 300px keyboard viewport: ${JSON.stringify(tightSend)}`,
  );
  await dispatchSimulatedVV(page, { height: 504, offsetTop: 0 });
  await waitForSurfaceSettled(popover);

  // Close sheet while keyboard collapses -> verify exit lock and monotonic exit without height bounce
  const closeTracePromise = page.evaluate(
    () =>
      new Promise<{
        readonly sawExitLocked: boolean;
        readonly lockedHeights: readonly number[];
        readonly tops: readonly number[];
      }>((resolve) => {
        const sr = document.getElementById("__pair_overlay_host__")?.shadowRoot;
        let sawExitLocked = false;
        const lockedHeights: number[] = [];
        const tops: number[] = [];
        let done = false;
        const tick = (): void => {
          if (done) return;
          const pop = sr?.querySelector<HTMLElement>("dialog.popover");
          if (pop) {
            if (pop.dataset.exitLocked === "true") {
              sawExitLocked = true;
              lockedHeights.push(
                Math.round(pop.getBoundingClientRect().height),
              );
            }
            if (pop.getAttribute("data-closing") === "true") {
              tops.push(Math.round(pop.getBoundingClientRect().top));
            }
          }
          requestAnimationFrame(tick);
        };
        requestAnimationFrame(tick);
        window.setTimeout(() => {
          done = true;
          resolve({ sawExitLocked, lockedHeights, tops });
        }, 420);
      }),
  );

  await overlay(page, '.popover button[aria-label="Close"]').click();
  await waitForFrames(page, 2);
  await dispatchSimulatedVV(page, null);
  const trace = await closeTracePromise;
  await gone(popover);

  assert.equal(
    trace.sawExitLocked,
    true,
    "expected closing sheet to lock exit geometry",
  );
  assert.ok(
    trace.lockedHeights.length >= 1,
    "expected height samples while exit-locked",
  );
  const minH = Math.min(...trace.lockedHeights);
  const maxH = Math.max(...trace.lockedHeights);
  assert.ok(
    maxH - minH <= 2,
    `closing sheet height bounced while keyboard collapsed: ${JSON.stringify(trace.lockedHeights)}`,
  );
  for (let i = 1; i < trace.tops.length; i += 1) {
    assert.ok(
      (trace.tops[i] ?? 0) <= (trace.tops[i - 1] ?? 0) + 2,
      `closing sheet top bounced downward during exit: ${JSON.stringify(trace.tops)}`,
    );
  }
});

for (const engine of [chromium, webkit] as const) {
  void test(`${engine.name()} desktop: Dock & Top-Edge Console stagger return via data-chrome-returning and 1-digit .bell-cnt sits at (-6px, -8px)`, async (t) => {
    const { hub, url } = await setupSimpleSession(
      t,
      "chrome-return",
      "Chrome Return",
    );
    hub.store.saveNotification({
      id: "single-unread",
      providerId: "pair",
      namespace: "pair",
      targetId: "chrome-return",
      title: "Single unread update",
      summary: "Verifies 1-digit bell badge coordinates.",
      category: "reply",
      href: "/s/chrome-return/p/overview",
      fallbackHref: "/s/chrome-return/p/overview",
      unread: true,
      createdAt: new Date().toISOString(),
    });
    updateTargetStatus(hub, "chrome-return", {
      runId: "status-run",
      label: "Status check",
      state: "running",
      text: "Checking staggered return",
    });
    hub.indexDb.rebuild();

    const opened = await openOverlayPage(t, {
      engine,
      url,
      contextOptions: DESKTOP_CHROMIUM_OPTS,
    });
    if (!opened) return;
    const { page } = opened;

    // 1-digit .bell-cnt position invariant
    const badge = overlay(page, ".dock .pill .bell-cnt");
    await show(badge);
    const badgeInfo = await badge.evaluate((el) => {
      const cs = getComputedStyle(el);
      return {
        text: el.textContent?.trim(),
        wide: el.getAttribute("data-wide"),
        top: cs.top,
        right: cs.right,
      };
    });
    assert.deepEqual(badgeInfo, {
      text: "1",
      wide: null,
      top: "-6px",
      right: "-8px",
    });

    // Open Inbox so dock & console hide, then close and observe data-chrome-returning="true"
    await show(overlay(page, `${CONSOLE}[data-busy="true"]`));
    await settleFiniteOverlay(page);
    await overlay(page, '[data-act="bell"]').click();
    await waitForSurfaceSettled(overlay(page, SHEET));
    await overlay(page, '.dock[data-dock-hidden="true"]').waitFor({
      state: "attached",
    });

    await page.evaluate(() => {
      const sr = document.getElementById("__pair_overlay_host__")?.shadowRoot;
      const root = sr?.querySelector(".ov-root");
      const state = {
        sawChromeReturning: false,
        dockDelayMs: 0,
        tecDelayMs: 0,
      };
      const sample = (): void => {
        if (!root || !sr) return;
        if (root.getAttribute("data-chrome-returning") !== "true") return;
        state.sawChromeReturning = true;
        for (const [sel, kind] of [
          ['.dock:not([data-dock-hidden="true"])', "dock"],
          ['.tec[data-phase="open"]', "tec"],
        ] as const) {
          const el = sr.querySelector(sel);
          if (!el) continue;
          const raw = (
            getComputedStyle(el).transitionDelay.split(",")[0] ?? "0s"
          ).trim();
          const ms = raw.endsWith("ms")
            ? Number.parseFloat(raw)
            : Number.parseFloat(raw) * 1000;
          if (kind === "dock") {
            state.dockDelayMs = Math.max(state.dockDelayMs, ms);
          } else {
            state.tecDelayMs = Math.max(state.tecDelayMs, ms);
          }
        }
      };
      const observer = root ? new MutationObserver(sample) : null;
      if (root && observer) {
        observer.observe(root, {
          attributes: true,
          subtree: true,
          attributeFilter: [
            "data-chrome-returning",
            "data-dock-hidden",
            "data-phase",
          ],
        });
      }
      Reflect.set(window, "__finishChromeReturnProbe", () => {
        observer?.disconnect();
        return {
          ...state,
          settledCleared: root?.getAttribute("data-chrome-returning") === null,
        };
      });
    });

    await page.keyboard.press("Escape");
    await gone(overlay(page, SHEET));
    await page.waitForTimeout(550);
    const returnRes = await page.evaluate(() => {
      const finish: unknown = Reflect.get(window, "__finishChromeReturnProbe");
      if (typeof finish !== "function") {
        return {
          sawChromeReturning: false,
          dockDelayMs: 0,
          tecDelayMs: 0,
          settledCleared: false,
        };
      }
      const res: unknown = Reflect.apply(finish, undefined, []);
      if (!res || typeof res !== "object") {
        return {
          sawChromeReturning: false,
          dockDelayMs: 0,
          tecDelayMs: 0,
          settledCleared: false,
        };
      }
      return {
        sawChromeReturning: Reflect.get(res, "sawChromeReturning") === true,
        dockDelayMs: Number(Reflect.get(res, "dockDelayMs") ?? 0),
        tecDelayMs: Number(Reflect.get(res, "tecDelayMs") ?? 0),
        settledCleared: Reflect.get(res, "settledCleared") === true,
      };
    });

    assert.equal(
      returnRes.sawChromeReturning,
      true,
      `${engine.name()}: expected data-chrome-returning`,
    );
    assert.ok(
      returnRes.dockDelayMs >= 80,
      `${engine.name()}: dock stagger=${returnRes.dockDelayMs}ms`,
    );
    assert.ok(
      returnRes.tecDelayMs >= 80,
      `${engine.name()}: tec stagger=${returnRes.tecDelayMs}ms`,
    );
    assert.equal(
      returnRes.settledCleared,
      true,
      `${engine.name()}: data-chrome-returning did not clear`,
    );
    await show(overlay(page, ".dock"));
    await show(overlay(page, `${CONSOLE}[data-phase="open"]`));
  });
}

void test("390x844 WebKit: tucked->expanded status console remounts .tec-fill.is-busy.is-sweep and sweeps full rail width", async (t) => {
  const { hub, url } = await setupSimpleSession(
    t,
    "sweep-mobile",
    "Sweep Continuity",
  );
  updateTargetStatus(hub, "sweep-mobile", {
    runId: "sweep-run",
    label: "Running sweep",
    state: "running",
    text: "Evaluating mobile hairline sweep",
  });
  hub.indexDb.rebuild();

  const opened = await openOverlayPage(t, {
    engine: webkit,
    url,
    contextOptions: MOBILE_WEBKIT_OPTS,
  });
  if (!opened) return;
  const { page } = opened;

  await show(overlay(page, `${CONSOLE}[data-busy="true"]`));
  await settleFiniteOverlay(page);

  // Tuck the console and capture the tucked sweep DOM node identity
  await overlay(
    page,
    `${CONSOLE} button[aria-label="Retract status console"]`,
  ).click();
  await show(overlay(page, `${CONSOLE}.is-tucked`));
  await settleFiniteOverlay(page);

  const tuckedRailWidth = await page.evaluate(() => {
    const sr = document.getElementById("__pair_overlay_host__")?.shadowRoot;
    const fill = sr?.querySelector(".tec-fill.is-busy.is-sweep");
    const rail = sr?.querySelector(".tec-rail");
    Reflect.set(window, "__tuckedSweepNode", fill);
    return rail ? Math.round(rail.getBoundingClientRect().width) : 0;
  });
  assert.ok(
    tuckedRailWidth > 0 && tuckedRailWidth < 260,
    `expected compact tucked rail, got ${tuckedRailWidth}px`,
  );

  // Expand the console and verify remounted sweep node sweeps across full ~390px rail width
  await overlay(page, `${CONSOLE} .tec-tuck-btn`).click();
  await show(overlay(page, `${CONSOLE}:not(.is-tucked) .tec-row`));
  await settleFiniteOverlay(page);

  const sweepStats = await page.evaluate(
    () =>
      new Promise<{
        readonly remounted: boolean;
        readonly railWidth: number;
        readonly fillWidth: number;
        readonly leftRangePx: number;
        readonly maxRightRel: number;
      }>((resolve) => {
        const sr = document.getElementById("__pair_overlay_host__")?.shadowRoot;
        const fill = sr?.querySelector(".tec-fill.is-busy.is-sweep");
        const rail = sr?.querySelector(".tec-rail");
        const prev = Reflect.get(window, "__tuckedSweepNode");
        if (!fill || !rail) {
          resolve({
            remounted: false,
            railWidth: 0,
            fillWidth: 0,
            leftRangePx: 0,
            maxRightRel: 0,
          });
          return;
        }
        const remounted = fill !== prev;
        const railRect = rail.getBoundingClientRect();
        let minLeft = Number.POSITIVE_INFINITY;
        let maxLeft = Number.NEGATIVE_INFINITY;
        let maxRightRel = 0;
        const start = performance.now();
        const sample = (): void => {
          const r = fill.getBoundingClientRect();
          const relLeft = r.left - railRect.left;
          const relRight = r.right - railRect.left;
          minLeft = Math.min(minLeft, relLeft);
          maxLeft = Math.max(maxLeft, relLeft);
          maxRightRel = Math.max(maxRightRel, relRight);
          if (performance.now() - start >= 900) {
            resolve({
              remounted,
              railWidth: Math.round(railRect.width),
              fillWidth: Math.round(r.width),
              leftRangePx: Math.round(maxLeft - minLeft),
              maxRightRel: Math.round(maxRightRel),
            });
            return;
          }
          requestAnimationFrame(sample);
        };
        requestAnimationFrame(sample);
      }),
  );

  assert.equal(
    sweepStats.remounted,
    true,
    "expanding .tec must remount sweep node",
  );
  assert.ok(
    sweepStats.railWidth >= 350,
    `expanded mobile rail width=${sweepStats.railWidth}px`,
  );
  assert.ok(
    sweepStats.fillWidth >= Math.round(sweepStats.railWidth * 0.35),
    `sweep width=${sweepStats.fillWidth}px`,
  );
  assert.ok(
    sweepStats.leftRangePx >= 120,
    `sweep travel range=${sweepStats.leftRangePx}px`,
  );
  assert.ok(
    sweepStats.maxRightRel >= Math.round(sweepStats.railWidth * 0.65),
    `sweep maxRight=${sweepStats.maxRightRel}px`,
  );
});

const LANDSCAPE_TOUCH_OPTS = {
  viewport: { width: 844, height: 390 },
  hasTouch: true,
  isMobile: true,
} as const;

void test("844x390 landscape sheet popover locks stage padding and fades opacity on close (WebKit & Chromium)", async (t) => {
  const { hub, url } = await setupSimpleSession(
    t,
    "landscape-sheet-close",
    "Landscape Sheet Close",
  );
  updateTargetStatus(hub, "landscape-sheet-close", {
    runId: "main",
    text: "Active work",
    state: "running",
  });
  await fetch(`${hub.url}/__pair/api/artifacts/landscape-sheet-close/threads`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      anchor: {
        kind: "element",
        selector: "#anchor-target",
        label: "Target paragraph",
      },
      text: "Landscape thread close check",
      pageId: "overview",
    }),
  });

  for (const [label, engine] of [
    ["WebKit", webkit],
    ["Chromium", chromium],
  ] as const) {
    const browser = await launchBrowserOrSkip(t, engine);
    if (!browser) return;
    t.after(async () => browser.close());
    const context = await browser.newContext(LANDSCAPE_TOUCH_OPTS);
    t.after(async () => context.close());
    await installVVShim(context);
    const page = await context.newPage();
    await page.goto(url, { waitUntil: "domcontentloaded" });
    await show(overlay(page, ".dock"));
    await settleFiniteOverlay(page);

    await overlay(page, 'button[aria-label^="Comments on this page"]').click();
    await show(overlay(page, ".comments-drawer"));
    await overlay(page, ".comments-drawer .cd-row").first().click();
    await show(overlay(page, ".popover"));
    await waitForSurfaceSettled(overlay(page, ".popover"));

    const transitionProp = await overlay(page, ".popover").evaluate(
      (el) => window.getComputedStyle(el).transitionProperty,
    );
    assert.ok(
      transitionProp.includes("opacity"),
      `${label}: non-narrow sheet .popover transitionProperty must include opacity, got ${transitionProp}`,
    );

    await overlay(page, ".popover textarea").focus();
    await dispatchSimulatedVV(page, { height: 180 });
    await waitForFrames(page, 4);

    const tracePromise = page.evaluate(
      () =>
        new Promise<{ maxJump: number; sawMidOpacity: boolean }>((resolve) => {
          const host = document.querySelector("#__pair_overlay_host__");
          const root = host?.shadowRoot;
          const samples: Array<{ top: number; opacity: number }> = [];
          const start = performance.now();
          const tick = (): void => {
            const pop = root?.querySelector<HTMLElement>(".popover");
            if (pop) {
              const r = pop.getBoundingClientRect();
              const op = Number.parseFloat(
                window.getComputedStyle(pop).opacity,
              );
              samples.push({ top: r.top, opacity: op });
            }
            if (!pop || performance.now() - start >= 450) {
              let maxJump = 0;
              for (let i = 1; i < samples.length; i += 1) {
                const cur = samples[i];
                const prev = samples[i - 1];
                if (cur && prev) {
                  maxJump = Math.max(maxJump, Math.abs(cur.top - prev.top));
                }
              }
              const sawMidOpacity = samples.some(
                (s) => s.opacity > 0.05 && s.opacity < 0.95,
              );
              resolve({ maxJump, sawMidOpacity });
              return;
            }
            requestAnimationFrame(tick);
          };
          requestAnimationFrame(tick);
        }),
    );

    await overlay(page, '.popover button[aria-label="Close"]').click();
    await waitForFrames(page, 2);
    await dispatchSimulatedVV(page, { height: 390 });
    const trace = await tracePromise;

    assert.ok(
      trace.maxJump < 12,
      `${label}: landscape sheet popover jumped ${trace.maxJump.toFixed(1)}px mid-close`,
    );
    assert.equal(
      trace.sawMidOpacity,
      true,
      `${label}: landscape sheet popover should fade opacity smoothly instead of snapping to 0`,
    );
    await context.close();
    await browser.close();
  }
});

void test("DrawingStage re-editing a manually resized region preserves custom canvas size", async (t) => {
  const { url } = await setupSimpleSession(
    t,
    "drawing-reedit-resize",
    "Drawing Re-Edit Resize",
  );
  const browser = await launchBrowserOrSkip(t, chromium);
  if (!browser) return;
  t.after(async () => browser.close());
  const context = await browser.newContext(DESKTOP_CHROMIUM_OPTS);
  t.after(async () => context.close());
  const page = await context.newPage();
  await page.goto(url, { waitUntil: "domcontentloaded" });
  await show(overlay(page, ".dock"));
  await settleFiniteOverlay(page);

  await overlay(page, 'button[aria-label="Pick element to comment"]').click();
  const targetBox = await page.locator("#anchor-target").boundingBox();
  assert.ok(targetBox, "anchor target box must exist");
  await page.mouse.click(
    targetBox.x + targetBox.width / 2,
    targetBox.y + targetBox.height / 2,
  );
  await show(overlay(page, ".popover"));
  await overlay(page, '.popover button[aria-label="Draw"]').click();
  await show(overlay(page, "dialog.stage-wrap"));

  const readCanvasSize = async () =>
    overlay(page, "dialog.stage-wrap svg.stage-svg").evaluate((el) => {
      const vb = (el.getAttribute("viewBox") ?? "").split(/\s+/).map(Number);
      return { width: vb[2] ?? 0, height: vb[3] ?? 0 };
    });

  const before = await readCanvasSize();
  const se = overlay(page, 'dialog.stage-wrap [data-h="se"]');
  const box = await se.boundingBox();
  assert.ok(box, "SE resize handle must be visible");
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
  await page.mouse.move(
    box.x + box.width / 2 + 70,
    box.y + box.height / 2 + 50,
    {
      steps: 4,
    },
  );
  await page.mouse.up();
  await waitForFrames(page, 2);

  const resized = await readCanvasSize();
  assert.ok(
    resized.width >= before.width + 50 && resized.height >= before.height + 30,
    `expected expanded canvas, got ${JSON.stringify({ before, resized })}`,
  );

  await overlay(page, "dialog.stage-wrap .stage-commit button.primary").click();
  await gone(overlay(page, "dialog.stage-wrap"));
  await show(overlay(page, '.popover button[aria-label="Edit drawing"]'));

  await overlay(page, '.popover button[aria-label="Edit drawing"]')
    .first()
    .click();
  await show(overlay(page, "dialog.stage-wrap"));
  const reopened1 = await readCanvasSize();
  assert.equal(reopened1.width, resized.width);
  assert.equal(reopened1.height, resized.height);

  await overlay(page, "dialog.stage-wrap .stage-commit button.primary").click();
  await gone(overlay(page, "dialog.stage-wrap"));
  await overlay(page, '.popover button[aria-label="Edit drawing"]')
    .first()
    .click();
  await show(overlay(page, "dialog.stage-wrap"));
  const reopened2 = await readCanvasSize();
  assert.equal(
    reopened2.width,
    resized.width,
    `re-edit must preserve width (${reopened2.width} vs ${resized.width})`,
  );
  assert.equal(
    reopened2.height,
    resized.height,
    `re-edit must preserve height (${reopened2.height} vs ${resized.height})`,
  );
});
