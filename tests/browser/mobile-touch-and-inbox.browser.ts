import assert from "node:assert/strict";
import test from "node:test";
import type { Page } from "playwright-core";
import { chromium, webkit } from "playwright-core";
import type { PairServerHandle } from "../../packages/server/src/index.ts";
import {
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
  launchBrowserOrSkip,
  openOverlayPage,
  overlay,
  startTestHub,
} from "./test-hub.ts";

const REPLY_FRAME_HTML = `<div style="display:flex;flex-direction:column;gap:10px">
  <video controls muted playsinline style="width:100%;height:120px;background:#111"></video>
  <video controls muted playsinline style="width:100%;height:120px;background:#222"></video>
  <details><summary>Inspect</summary><div style="height:220px">Body</div></details>
</div>`;

const TALL_SCROLL_HTML = `<article>
  <h1>Top Section</h1>
  <div style="height:420px"><p>Lead spacer above the fold.</p></div>
  <h2 id="scrolled-heading">Scrolled Heading</h2>
  <p id="reply-anchor">Anchor paragraph for rich thread verification.</p>
  <div style="height:1200px"><p>Trailing content to guarantee scroll room.</p></div>
</article>`;

const UI_MOTION_TSX = `import { Accordion, Page, Section, Sources } from "@/ui";
export default function UiMotionPage() {
  return (
    <Page title="UI Motion">
      <Section title="Disclosures">
        <Accordion collapsible items={[{ value: "perf", title: "Performance notes", content: <div style={{ minHeight: 160 }}>Smooth accordion reveal.</div> }]} />
        <Sources title="References" defaultOpen={false} items={[
          { title: "ReviewBlocks", path: "packages/ui/src/components/ReviewBlocks.tsx", excerpt: "Grid-row fold transition." },
          { title: "RadixPrimitives", path: "packages/ui/src/components/RadixPrimitives.tsx", excerpt: "Height keyframe transition." },
          { title: "Viewport", path: "packages/overlay/src/viewport.ts", excerpt: "Shared visualViewport store." },
        ]} />
      </Section>
    </Page>
  );
}`;

async function setSimVV(
  page: Page,
  vv: { readonly height: number; readonly offsetTop?: number } | null,
): Promise<void> {
  await dispatchSimulatedVV(page, vv);
  await settleFiniteOverlay(page);
}

function seedLongVideoThread(
  hub: PairServerHandle,
  targetId: string,
  opts: { readonly route: string; readonly title: string },
): string {
  const thread = hub.store.createThread(targetId, {
    anchor: {
      type: "element",
      selector: "#reply-anchor",
      route: opts.route,
      pageId: "overview",
      label: "Reply anchor",
    },
    text: opts.title,
  });
  for (let i = 2; i <= 19; i += 1) {
    hub.store.addThreadMessage(targetId, thread.id, {
      author: i % 2 === 0 ? "agent" : "reviewer",
      text: `Message ${i}: follow-up turn to ensure deep thread scroll.`,
    });
  }
  hub.store.addThreadMessage(targetId, thread.id, {
    author: "agent",
    text: "Message 20: inspect the embedded media and details below.",
    html: REPLY_FRAME_HTML,
  });
  hub.indexDb.rebuild();
  return thread.id;
}

async function sampleHostHeights(
  page: Page,
  selector: string,
  act: () => Promise<void>,
): Promise<number[]> {
  const rec = page.evaluate(
    ({ sel, ms }) =>
      new Promise<number[]>((resolve) => {
        const samples: number[] = [];
        let done = false;
        const tick = (): void => {
          if (done) return;
          const el = document.querySelector(sel);
          samples.push(el ? el.getBoundingClientRect().height : 0);
          requestAnimationFrame(tick);
        };
        requestAnimationFrame(tick);
        setTimeout(() => {
          done = true;
          resolve(samples);
        }, ms);
      }),
    { sel: selector, ms: 420 },
  );
  await act();
  return rec;
}

function assertMultiFrameExpand(
  label: string,
  heights: readonly number[],
): void {
  const finalH = heights.at(-1) ?? 0;
  assert.ok(finalH >= 80, `${label}: expected height >= 80, got ${finalH}`);
  const mid = new Set(
    heights.filter((h) => h > 2 && h < finalH - 2).map((h) => Math.round(h)),
  );
  assert.ok(
    mid.size >= 2,
    `${label}: expected multi-frame glide, got [${heights.map((h) => Math.round(h)).join(",")}]`,
  );
}

void test("390x844 WebKit touch: mobile rail dock slide, heading stability, and keyboard sheet dock survival", async (t) => {
  const { hub } = await startTestHub({
    prefix: "pair-mobile-inbox-",
    withPairPlugin: true,
    t,
  });
  await seedPairSession(hub, {
    id: "mobile-audit",
    title: "Mobile Audits",
    pages: [
      {
        id: "overview",
        title: "Overview",
        kind: "html",
        content: TALL_SCROLL_HTML,
      },
    ],
  });
  const kbThread = hub.store.createThread("mobile-audit", {
    anchor: {
      type: "element",
      selector: "#scrolled-heading",
      pageId: "overview",
    },
    text: "Keyboard refocus thread",
    pageId: "overview",
  });
  hub.store.addThreadMessage("mobile-audit", kbThread.id, {
    author: "agent",
    text: "Ready for keyboard refocus test.",
  });

  const browser = await launchBrowserOrSkip(t, webkit);
  if (!browser) return;
  const context = await browser.newContext({
    viewport: { width: 390, height: 844 },
    hasTouch: true,
    isMobile: true,
  });
  await installVVShim(context);
  const page = await context.newPage();
  await page.goto(`${hub.url}/s/mobile-audit/p/overview`, {
    waitUntil: "load",
  });
  await show(overlay(page, ".dock"), 15_000);
  await settleFiniteOverlay(page);

  await page.evaluate(() => window.scrollTo(0, 360));
  await waitForFrames(page, 3);
  const baseY = await page
    .locator("#scrolled-heading")
    .evaluate((el) => el.getBoundingClientRect().top);

  const trackRail = async (act: () => Promise<void>) => {
    const rec = page.evaluate(
      () =>
        new Promise<{ ys: number[]; dock: { top: number; opacity: number }[] }>(
          (resolve) => {
            const ys: number[] = [];
            const dock: { top: number; opacity: number }[] = [];
            let done = false;
            const sample = (): void => {
              const h = document.getElementById("scrolled-heading");
              if (h) ys.push(h.getBoundingClientRect().top);
              const d = document
                .getElementById("__pair_overlay_host__")
                ?.shadowRoot?.querySelector(".dock");
              if (d) {
                dock.push({
                  top: d.getBoundingClientRect().top,
                  opacity: Number(getComputedStyle(d).opacity),
                });
              }
            };
            const tick = (): void => {
              if (done) return;
              sample();
              requestAnimationFrame(tick);
            };
            window.addEventListener(
              "pair-test:stop-rail-track",
              () => {
                done = true;
                sample();
                resolve({ ys, dock });
              },
              { once: true },
            );
            requestAnimationFrame(tick);
          },
        ),
    );
    await act();
    await settleFiniteOverlay(page);
    await waitForFrames(page, 3);
    await page.evaluate(() => {
      window.dispatchEvent(new Event("pair-test:stop-rail-track"));
    });
    return rec;
  };

  const openRec = await trackRail(() =>
    overlay(page, '.dock button[aria-label="Toggle sidebar"]').click(),
  );
  assert.equal(
    await page.evaluate(() => document.documentElement.dataset.sidebar),
    "open",
  );
  for (const y of openRec.ys) {
    assert.ok(
      Math.abs(y - baseY) <= 2,
      `Rail open shifted heading: ${baseY} -> ${y}`,
    );
  }

  const closeRec = await trackRail(() =>
    page.locator(".pair-scrim").click({ position: { x: 350, y: 200 } }),
  );
  for (const y of closeRec.ys) {
    assert.ok(
      Math.abs(y - baseY) <= 2,
      `Rail close shifted heading: ${baseY} -> ${y}`,
    );
  }
  const visibleDock = closeRec.dock.filter((f) => f.top < 844);
  assert.ok(visibleDock.length > 0, "Dock must slide back into viewport");
  const settledDock = visibleDock.at(-1);
  assert.ok(
    settledDock && settledDock.opacity >= 0.99,
    `Dock did not settle opaque after slide-in: opacity=${settledDock?.opacity}`,
  );

  // Audit 3: CommandSheet (Inbox) + single-jump keyboard open/close -> refocus after dismiss without blur + dock survives
  await overlay(page, '.dock button[aria-label^="Inbox"]').click();
  await show(overlay(page, ".sheet.cw"));
  await overlay(page, '.cw-tab[data-tab="inbox"]').click();
  await settleFiniteOverlay(page);
  await overlay(page, ".sheet.cw .cw-row").first().tap();
  const replyTextarea = overlay(page, ".sheet.cw .cw-reply textarea");
  await show(replyTextarea, 10_000);

  const tapReplyAndMeasure = () =>
    replyTextarea.evaluate((el) => {
      const ta = el;
      if (!(ta instanceof HTMLTextAreaElement)) {
        throw new Error("Expected reply textarea");
      }
      const focusCalls: Array<boolean | undefined> = [];
      let blurCalls = 0;
      const origFocus = ta.focus.bind(ta);
      const origBlur = ta.blur.bind(ta);
      ta.focus = (opts?: FocusOptions): void => {
        focusCalls.push(opts?.preventScroll);
        origFocus(opts);
      };
      ta.blur = (): void => {
        blurCalls += 1;
        origBlur();
      };
      let endPrevented = false;
      try {
        const r = ta.getBoundingClientRect();
        const pt = {
          identifier: 7,
          target: ta,
          clientX: r.left + r.width / 2,
          clientY: r.top + r.height / 2,
        };
        const fire = (type: "touchstart" | "touchend"): Event => {
          const list = type === "touchend" ? [] : [pt];
          const ev = new Event(type, {
            bubbles: true,
            composed: true,
            cancelable: true,
          });
          Object.defineProperty(ev, "touches", { value: list });
          Object.defineProperty(ev, "targetTouches", { value: list });
          Object.defineProperty(ev, "changedTouches", { value: [pt] });
          ta.dispatchEvent(ev);
          return ev;
        };
        fire("touchstart");
        endPrevented = fire("touchend").defaultPrevented;
      } finally {
        ta.focus = origFocus;
        ta.blur = origBlur;
      }
      const active =
        document.getElementById("__pair_overlay_host__")?.shadowRoot
          ?.activeElement ?? null;
      return {
        endPrevented,
        focusCalls,
        blurCalls,
        focused: active === ta,
      };
    });

  // Initial unfocused tap calls focus({ preventScroll: true })
  const firstTap = await tapReplyAndMeasure();
  assert.deepEqual(firstTap, {
    endPrevented: true,
    focusCalls: [true],
    blurCalls: 0,
    focused: true,
  });

  await setSimVV(page, { height: 500, offsetTop: 0 });
  assert.equal(
    await overlay(page, ".ov-root").getAttribute("data-vv-kb"),
    "true",
  );

  // While keyboard is open, tapping the focused textarea leaves native caret placement untouched
  const whileOpenTap = await tapReplyAndMeasure();
  assert.deepEqual(whileOpenTap, {
    endPrevented: false,
    focusCalls: [],
    blurCalls: 0,
    focused: true,
  });

  // After iOS keyboard dismissal while textarea keeps focus, next tap calls focus({ preventScroll: true }) without blur()
  await setSimVV(page, null);
  const afterDismissTap = await tapReplyAndMeasure();
  assert.deepEqual(afterDismissTap, {
    endPrevented: true,
    focusCalls: [true],
    blurCalls: 0,
    focused: true,
  });

  await setSimVV(page, { height: 500, offsetTop: 0 });
  await setSimVV(page, null);
  await page.waitForTimeout(260);
  await overlay(page, '.sheet.cw .cw-pane button[aria-label="Close"]').click();
  await gone(overlay(page, ".sheet.cw"));
  await settleFiniteOverlay(page);

  assert.equal(
    await overlay(page, ".ov-root").getAttribute("data-vv-kb"),
    "false",
  );
  const dockAfter = await overlay(page, ".dock").evaluate((el) => {
    const cs = getComputedStyle(el);
    const r = el.getBoundingClientRect();
    return {
      opacity: Number(cs.opacity),
      pe: cs.pointerEvents,
      top: r.top,
      bottom: r.bottom,
    };
  });
  assert.ok(dockAfter.opacity >= 0.9 && dockAfter.pe !== "none");
  assert.ok(dockAfter.top >= 0 && dockAfter.bottom <= 845);

  await overlay(page, '.dock button[aria-label^="Inbox"]').click();
  await show(overlay(page, ".sheet.cw"), 5_000);
});

async function tapWithJitterAndSubmit(
  page: Page,
  opts: { readonly label: string; readonly replyText: string },
): Promise<void> {
  const textarea = overlay(page, ".cw-reply textarea");
  await show(textarea);
  await textarea.evaluate((el) => {
    const r = el.getBoundingClientRect();
    const cx = r.left + r.width / 2;
    const cy = r.top + r.height / 2;
    const touchEvt = (type: string, y: number): void => {
      const pt = { identifier: 1, target: el, clientX: cx, clientY: y };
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
    const ptrEvt = (type: string, y: number): void => {
      el.dispatchEvent(
        new PointerEvent(type, {
          bubbles: true,
          composed: true,
          cancelable: true,
          pointerType: "touch",
          pointerId: 1,
          isPrimary: true,
          clientX: cx,
          clientY: y,
        }),
      );
    };
    ptrEvt("pointerdown", cy);
    touchEvt("touchstart", cy);
    ptrEvt("pointermove", cy + 3);
    touchEvt("touchmove", cy + 3);
    ptrEvt("pointerup", cy + 3);
    touchEvt("touchend", cy + 3);
  });
  await waitForFrames(page, 2);

  const focused = await page.evaluate(() => {
    const active = document.getElementById("__pair_overlay_host__")?.shadowRoot
      ?.activeElement;
    return (
      active instanceof HTMLTextAreaElement &&
      active.closest(".cw-reply") !== null
    );
  });
  assert.equal(
    focused,
    true,
    `${opts.label}: textarea lost focus on 3px jitter`,
  );

  await page.keyboard.type(opts.replyText);
  assert.equal(await textarea.inputValue(), opts.replyText);
  await overlay(page, ".cw-reply button.enter").tap();
  await page.waitForFunction(
    (expected) =>
      (
        document
          .getElementById("__pair_overlay_host__")
          ?.shadowRoot?.querySelector(".cw-scroll")?.textContent ?? ""
      ).includes(expected),
    opts.replyText,
    { timeout: 10_000 },
  );
}

void test("Foldable WebKit touch (860x540 & 377x534): Inbox reply over 20-message multi-video ReplyFrame", async (t) => {
  const { hub } = await startTestHub({
    prefix: "pair-foldable-inbox-",
    withPairPlugin: true,
    t,
  });
  await seedPairSession(hub, {
    id: "fold-reply",
    title: "Foldable Reply",
    pages: [
      {
        id: "overview",
        title: "Overview",
        kind: "html",
        content: TALL_SCROLL_HTML,
      },
    ],
  });
  const route = "/s/fold-reply/p/overview";
  const cases = [
    {
      width: 860,
      height: 540,
      title: "Thread 860 video frame",
      replyText: "Foldable 860 reply ok",
    },
    {
      width: 377,
      height: 534,
      title: "Thread 377 video frame",
      replyText: "Foldable 377 reply ok",
    },
  ] as const;
  for (const c of cases) {
    seedLongVideoThread(hub, "fold-reply", { route, title: c.title });
  }

  for (const c of cases) {
    const opened = await openOverlayPage(t, {
      engine: webkit,
      url: `${hub.url}${route}`,
      contextOptions: {
        viewport: { width: c.width, height: c.height },
        hasTouch: true,
        isMobile: true,
      },
    });
    if (!opened) return;
    const { page } = opened;
    await settleFiniteOverlay(page);
    await overlay(page, '.dock button[aria-label^="Inbox"]').click();
    await show(overlay(page, ".sheet.cw"));
    await settleFiniteOverlay(page);
    await overlay(page, ".cw-row").filter({ hasText: c.title }).tap();
    await show(overlay(page, ".cw .reply-inline"), 15_000);
    await settleFiniteOverlay(page);
    await tapWithJitterAndSubmit(page, {
      label: `${c.width}x${c.height}`,
      replyText: c.replyText,
    });
  }
});

void test("Desktop Chromium (1280x800): ReplyFrame details scroll hold + Escape forwarding, Cmd+K no-remount, and @/ui Accordion/Sources glide", async (t) => {
  const { hub } = await startTestHub({
    prefix: "pair-desktop-inbox-",
    withPairPlugin: true,
    t,
  });
  await seedPairSession(hub, {
    id: "desktop-motion",
    title: "Desktop Motion",
    pages: [
      {
        id: "overview",
        title: "Overview",
        kind: "html",
        content: TALL_SCROLL_HTML,
      },
      {
        id: "ui-motion",
        title: "UI Motion",
        kind: "tsx",
        content: UI_MOTION_TSX,
      },
    ],
  });
  const threadId = seedLongVideoThread(hub, "desktop-motion", {
    route: "/s/desktop-motion/p/overview",
    title: "Desktop video thread",
  });

  const opened = await openOverlayPage(t, {
    engine: chromium,
    url: `${hub.url}/s/desktop-motion/p/overview#thread=${encodeURIComponent(threadId)}`,
    contextOptions: { viewport: { width: 1280, height: 800 } },
  });
  if (!opened) return;
  const { page } = opened;

  // Audit 4: Thread Popover inline HTML <details> scroll hold + Escape close
  await show(overlay(page, ".popover"), 15_000);
  await show(overlay(page, ".popover .reply-inline"), 15_000);
  await settleFiniteOverlay(page);

  const summary = overlay(
    page,
    ".popover .reply-inline details summary",
  ).filter({
    hasText: "Inspect",
  });
  await show(summary);
  await summary.scrollIntoViewIfNeeded();
  await waitForFrames(page, 3);
  const beforeSummaryY = (await summary.boundingBox())?.y ?? 0;

  await summary.click();
  await page.waitForTimeout(300);
  const afterSummaryY = (await summary.boundingBox())?.y ?? 0;
  assert.ok(
    Math.abs(afterSummaryY - beforeSummaryY) < 120,
    `Summary jumped on details open: ${beforeSummaryY} -> ${afterSummaryY}`,
  );
  await page.keyboard.press("Escape");
  await gone(overlay(page, ".popover"));

  // Audit 5: Inbox -> Meta+k Search keeps exact same dialog DOM node with no opacity flash
  await page.keyboard.press("b");
  await show(overlay(page, ".sheet.cw"));
  await settleFiniteOverlay(page);
  assert.equal(
    await overlay(page, '.cw-tab[data-tab="inbox"]').getAttribute(
      "aria-selected",
    ),
    "true",
  );
  await page.evaluate(() => {
    const sr = document.getElementById("__pair_overlay_host__")?.shadowRoot;
    Reflect.set(window, "__r29Sheet", sr?.querySelector("dialog.sheet.cw"));
  });
  const switchCheck = page.evaluate(
    () =>
      new Promise<{ minOpacity: number; sameNode: boolean }>((resolve) => {
        let minOpacity = 1;
        let sameNode = true;
        let done = false;
        const ref: unknown = Reflect.get(window, "__r29Sheet");
        const tick = (): void => {
          if (done) return;
          const cur = document
            .getElementById("__pair_overlay_host__")
            ?.shadowRoot?.querySelector("dialog.sheet.cw");
          if (!cur || cur !== ref) sameNode = false;
          if (cur) {
            minOpacity = Math.min(
              minOpacity,
              Number(getComputedStyle(cur).opacity),
            );
          }
          requestAnimationFrame(tick);
        };
        requestAnimationFrame(tick);
        setTimeout(() => {
          done = true;
          resolve({ minOpacity, sameNode });
        }, 320);
      }),
  );
  await page.keyboard.press("Meta+k");
  const switchRes = await switchCheck;
  assert.equal(switchRes.sameNode, true, "Meta+k must not remount dialog");
  assert.ok(
    switchRes.minOpacity >= 0.9,
    `Opacity flash: ${switchRes.minOpacity}`,
  );
  assert.equal(
    await overlay(page, '.cw-tab[data-tab="search"]').getAttribute(
      "aria-selected",
    ),
    "true",
  );
  await page.keyboard.press("Escape");
  await gone(overlay(page, ".sheet.cw"));

  // Audit 6: @/ui Accordion and Sources smooth multi-frame transitions
  await page.goto(`${hub.url}/s/desktop-motion/p/ui-motion`, {
    waitUntil: "load",
  });
  const accTrigger = page.locator(".pk-accordion-trigger", {
    hasText: "Performance notes",
  });
  await show(accTrigger, 15_000);
  await page.waitForFunction(
    () => {
      const btn = document.querySelector(".pk-accordion-trigger");
      return btn instanceof HTMLButtonElement && !btn.disabled;
    },
    undefined,
    { timeout: 15_000 },
  );
  assertMultiFrameExpand(
    "Accordion",
    await sampleHostHeights(page, ".pk-accordion-content", () =>
      accTrigger.click(),
    ),
  );

  const srcTrigger = page.locator(".pk-fold-summary", {
    hasText: "References",
  });
  await show(srcTrigger);
  assertMultiFrameExpand(
    "Sources",
    await sampleHostHeights(page, ".pk-fold-panel", () => srcTrigger.click()),
  );
});

void test("390x844 WebKit: Work idle card padding, Popover->Inbox horizontal slide, and Inbox keyboard close/reopen", async (t) => {
  const { hub } = await startTestHub({
    prefix: "pair-mobile-regressions-",
    withPairPlugin: true,
    t,
  });
  await seedPairSession(hub, {
    id: "mobile-regressions",
    title: "Mobile Regressions",
    pages: [
      {
        id: "overview",
        title: "Overview",
        kind: "html",
        content:
          '<h1>Mobile QA</h1><p id="anchor-target">Target paragraph for thread anchor.</p>',
      },
    ],
  });
  const created = hub.store.createThread("mobile-regressions", {
    anchor: {
      type: "element",
      selector: "#anchor-target",
      pageId: "overview",
    },
    text: "Initial thread message",
    pageId: "overview",
  });
  hub.store.addThreadMessage("mobile-regressions", created.id, {
    author: "agent",
    text: "Agent reply so thread appears in Inbox.",
  });

  const opened = await openOverlayPage(t, {
    engine: webkit,
    url: `${hub.url}/s/mobile-regressions/work`,
    contextOptions: MOBILE_WEBKIT_OPTS,
  });
  if (!opened) return;
  const { page, context } = opened;
  await installVVShim(context);

  const idleCardPad = await page
    .locator(".pair-card.pair-round-progress")
    .first()
    .evaluate((el) => getComputedStyle(el).padding);
  assert.equal(
    idleCardPad,
    "0px",
    `Work idle card must have 0px outer padding, got ${idleCardPad}`,
  );

  await page.goto(`${hub.url}/s/mobile-regressions/p/overview`, {
    waitUntil: "domcontentloaded",
  });
  await show(overlay(page, ".dock"));
  await settleFiniteOverlay(page);

  await overlay(page, 'button[aria-label^="Comments on this page"]').click();
  await show(overlay(page, ".comments-drawer"));
  await overlay(page, ".comments-drawer .cd-row").first().click();
  await show(overlay(page, ".popover"));
  await waitForSurfaceSettled(overlay(page, ".popover"));

  const handoff = await recordHandoffMotion(page, async () => {
    await overlay(page, ".popover button.pop-inbox-btn").click();
    await show(overlay(page, SHEET));
    await gone(overlay(page, ".popover"));
  });
  assert.equal(
    handoff.sawSlideEdgeAttr,
    true,
    "Popover -> Inbox on 390px phone must set horizontal data-slide-edge",
  );
  assert.ok(
    handoff.maxAbsTranslateX >= 40,
    `Popover -> Inbox must slide horizontally, maxAbsTranslateX=${handoff.maxAbsTranslateX}`,
  );

  await overlay(page, `${SHEET} .cw-row`).first().click();
  await show(overlay(page, `${SHEET} .cw-reply textarea`));
  await overlay(page, `${SHEET} .cw-reply textarea`).focus();
  await dispatchSimulatedVV(page, { height: 504, offsetTop: 120 });
  await waitForFrames(page, 2);

  const kbOpen = await page.evaluate(() => {
    const sr = document.getElementById("__pair_overlay_host__")?.shadowRoot;
    const stage = sr?.querySelector<HTMLElement>(".ov-stage");
    const reply = sr?.querySelector<HTMLElement>(".cw-reply");
    return {
      stageTop: stage ? Math.round(stage.getBoundingClientRect().top) : -1,
      stageTrans: stage ? getComputedStyle(stage).transitionProperty : "",
      replyPadB: reply ? getComputedStyle(reply).paddingBottom : "",
    };
  });
  assert.equal(
    kbOpen.stageTop,
    120,
    ".ov-stage must track offsetTop immediately",
  );
  assert.equal(kbOpen.stageTrans.includes("top"), false);
  assert.equal(kbOpen.replyPadB, "10px");

  await dispatchSimulatedVV(page, { height: 700, offsetTop: 0 });
  await waitForFrames(page, 2);
  const midCloseInset = await overlay(page, ".ov-root").evaluate((el) =>
    Number.parseInt(getComputedStyle(el).getPropertyValue("--vv-kb-inset"), 10),
  );
  assert.ok(
    midCloseInset <= 160,
    `closing mid-open must not freeze inset at 340px, got ${midCloseInset}px`,
  );

  await dispatchSimulatedVV(page, { height: 844, offsetTop: 0 });
  await page.waitForTimeout(320);
  await dispatchSimulatedVV(page, { height: 504, offsetTop: 0 });
  await page.waitForTimeout(320);
  const settledInset = await overlay(page, ".ov-root").evaluate((el) =>
    Number.parseInt(getComputedStyle(el).getPropertyValue("--vv-kb-inset"), 10),
  );
  assert.equal(settledInset, 340);
});

void test("closeThreadOnSend setting closes anchored thread popover on send while keeping Inbox open", async (t) => {
  const { hub } = await startTestHub({
    prefix: "pair-close-on-send-",
    withPairPlugin: true,
    t,
  });
  await seedPairSession(hub, {
    id: "close-on-send",
    title: "Close On Send",
    pages: [
      {
        id: "overview",
        title: "Overview",
        kind: "html",
        content:
          '<h1>Close On Send</h1><p id="anchor-target">Target paragraph.</p>',
      },
    ],
  });
  const created = hub.store.createThread("close-on-send", {
    anchor: {
      type: "element",
      selector: "#anchor-target",
      pageId: "overview",
    },
    text: "Initial thread",
    pageId: "overview",
  });
  hub.store.addThreadMessage("close-on-send", created.id, {
    author: "agent",
    text: "Agent reply.",
  });

  const opened = await openOverlayPage(t, {
    engine: chromium,
    url: `${hub.url}/s/close-on-send/p/overview`,
    contextOptions: { viewport: { width: 1280, height: 800 } },
  });
  if (!opened) return;
  const { page } = opened;
  await show(overlay(page, ".dock"));
  await settleFiniteOverlay(page);

  // Enable Close thread modal on send in Settings
  await overlay(page, 'button[aria-label="Settings"]').click();
  const toggle = overlay(page, '[data-close-thread-on-send-toggle="true"]');
  await show(toggle);
  assert.equal(await toggle.getAttribute("aria-checked"), "false");
  await toggle.click();
  assert.equal(await toggle.getAttribute("aria-checked"), "true");
  await page.keyboard.press("Escape");
  await gone(overlay(page, ".settings-modal"));

  // Anchored thread popover closes immediately on Send
  await overlay(page, 'button[aria-label^="Comments on this page"]').click();
  await show(overlay(page, ".comments-drawer"));
  await overlay(page, ".comments-drawer .cd-row").first().click();
  await show(overlay(page, ".popover textarea"));
  await overlay(page, ".popover textarea").fill("Reply from modal");
  await overlay(page, ".popover button.enter").click();
  await gone(overlay(page, ".popover"));

  // Inbox reading pane stays open on Send
  await overlay(page, 'button[aria-label*="Inbox"]').click();
  await show(overlay(page, `${SHEET} .cw-row`).first());
  await overlay(page, `${SHEET} .cw-row`).first().click();
  await show(overlay(page, `${SHEET} .cw-reply textarea`));
  await overlay(page, `${SHEET} .cw-reply textarea`).fill("Reply from inbox");
  await overlay(page, `${SHEET} .cw-reply button.enter`).click();
  await page.waitForTimeout(300);
  await show(overlay(page, SHEET));
});

void test("floating<->sheet resize preserves open Popover, Spotlight Tab/Shift+Tab is symmetric, and reactions sit below agent body", async (t) => {
  const { hub } = await startTestHub({
    prefix: "pair-browser-sim-reg-",
    withPairPlugin: true,
    t,
  });
  await seedPairSession(hub, {
    id: "sim-reg",
    title: "Sim Regressions",
    pages: [
      {
        id: "overview",
        title: "Overview",
        kind: "html",
        content: `<article><h2 id="anchor-target">Section</h2><p>Body copy.</p></article>`,
      },
    ],
  });
  const created = hub.store.createThread("sim-reg", {
    anchor: { type: "element", selector: "#anchor-target", pageId: "overview" },
    text: "Check reactions and resize",
    pageId: "overview",
  });
  hub.store.addThreadMessage("sim-reg", created.id, {
    author: "agent",
    text: "Agent reply body text.",
  });

  const opened = await openOverlayPage(t, {
    engine: chromium,
    url: `${hub.url}/s/sim-reg/p/overview`,
    contextOptions: { viewport: { width: 1280, height: 800 } },
  });
  if (!opened) return;
  const { page } = opened;
  await show(overlay(page, ".dock"));
  await settleFiniteOverlay(page);

  // Open thread popover and verify reactions sit below the agent body
  await overlay(page, 'button[aria-label^="Comments on this page"]').click();
  await show(overlay(page, ".comments-drawer"));
  await overlay(page, ".comments-drawer .cd-row").first().click();
  const pop = overlay(page, ".popover");
  await show(pop);
  const reactionOrder = await pop.evaluate((el) => {
    const body = el.querySelector(".msg.agent .body")?.getBoundingClientRect();
    const rx = el
      .querySelector(".msg.agent .msg-reactions")
      ?.getBoundingClientRect();
    return {
      bodyBottom: body?.bottom ?? 0,
      rxTop: rx?.top ?? 0,
    };
  });
  assert.ok(
    reactionOrder.rxTop >= reactionOrder.bodyBottom - 2,
    `expected reactions below agent body: ${JSON.stringify(reactionOrder)}`,
  );

  // Cross floating <-> sheet boundary and verify Popover stays open and visible
  await page.setViewportSize({ width: 600, height: 800 });
  await settleFiniteOverlay(page);
  const atSheet = await pop.evaluate((el) => ({
    phase: el.getAttribute("data-phase"),
    op: Number.parseFloat(getComputedStyle(el).opacity),
  }));
  assert.equal(atSheet.phase, "open");
  assert.equal(atSheet.op, 1);

  await page.setViewportSize({ width: 1280, height: 800 });
  await settleFiniteOverlay(page);
  const backDesktop = await pop.evaluate((el) => ({
    phase: el.getAttribute("data-phase"),
    op: Number.parseFloat(getComputedStyle(el).opacity),
  }));
  assert.equal(backDesktop.phase, "open");
  assert.equal(backDesktop.op, 1);
  await page.keyboard.press("Escape");
  await gone(pop);

  // Spotlight Tab -> Shift+Tab symmetry returns focus to search input
  await page.keyboard.press("ControlOrMeta+k");
  await show(overlay(page, `${SHEET} .cw-q input`));
  await page.keyboard.press("Tab");
  const enteredPane = await page.evaluate(() => {
    const sr = document.getElementById("__pair_overlay_host__")?.shadowRoot;
    return Boolean(sr?.activeElement?.closest(".cw-pane"));
  });
  assert.equal(enteredPane, true);
  await page.keyboard.press("Shift+Tab");
  const returnedSearch = await page.evaluate(() => {
    const sr = document.getElementById("__pair_overlay_host__")?.shadowRoot;
    return Boolean(sr?.activeElement?.matches(".cw-q input"));
  });
  assert.equal(returnedSearch, true);
});
