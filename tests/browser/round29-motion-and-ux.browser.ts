import assert from "node:assert/strict";
import test from "node:test";
import type { BrowserContext, Locator, Page } from "playwright-core";
import { chromium, webkit } from "playwright-core";
import { createToolHandlers } from "../../packages/mcp/src/index.ts";
import type { PairServerHandle } from "../../packages/server/src/index.ts";
import { makeLiveLease } from "../helpers/hub.ts";
import { waitForFrames } from "./surface-settled.ts";
import {
  launchBrowserOrSkip,
  openOverlayPage,
  overlay,
  startTestHub,
} from "./test-hub.ts";

const HUMAN_UA =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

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

const show = (loc: Locator, timeout = 10_000): Promise<void> =>
  loc.waitFor({ state: "visible", timeout });

const gone = (loc: Locator, timeout = 5_000): Promise<void> =>
  loc.waitFor({ state: "detached", timeout });

async function settleFiniteOverlay(page: Page): Promise<void> {
  await waitForFrames(page, 3);
  await page.evaluate(async () => {
    const sr = document.getElementById("__pair_overlay_host__")?.shadowRoot;
    if (!sr) return;
    const finite = sr
      .getAnimations()
      .filter(
        (a) => a.effect?.getTiming().iterations !== Number.POSITIVE_INFINITY,
      );
    await Promise.allSettled(finite.map((a) => a.finished));
  });
}

async function installVVShim(context: BrowserContext): Promise<void> {
  await context.addInitScript(() => {
    const vv = window.visualViewport;
    if (!vv) return;
    let override: { height?: number; offsetTop?: number } | null = null;
    const fire = (): void => {
      vv.dispatchEvent(new Event("resize"));
      vv.dispatchEvent(new Event("scroll"));
    };
    Reflect.set(window, "pairSimVV", (height: number, offsetTop = 0) => {
      override = { height, offsetTop };
      fire();
    });
    Reflect.set(window, "pairClearVV", () => {
      override = null;
      fire();
    });
    const proto: unknown = Object.getPrototypeOf(vv);
    for (const prop of ["height", "offsetTop"] as const) {
      const desc =
        proto && typeof proto === "object"
          ? Object.getOwnPropertyDescriptor(proto, prop)
          : null;
      Object.defineProperty(vv, prop, {
        configurable: true,
        get: () =>
          override && override[prop] !== undefined
            ? override[prop]
            : (desc?.get?.call(vv) ?? 0),
      });
    }
  });
}

async function setSimVV(
  page: Page,
  vv: { readonly height: number; readonly offsetTop?: number } | null,
): Promise<void> {
  await page.evaluate((next) => {
    const fn: unknown = Reflect.get(window, next ? "pairSimVV" : "pairClearVV");
    if (typeof fn === "function") {
      if (next) fn(next.height, next.offsetTop ?? 0);
      else fn();
    }
  }, vv);
  await settleFiniteOverlay(page);
}

async function seedPairSession(
  hub: PairServerHandle,
  opts: {
    readonly id: string;
    readonly title: string;
    readonly pages: {
      readonly id: string;
      readonly title: string;
      readonly kind: "html" | "tsx";
      readonly content: string;
    }[];
  },
) {
  const tools = createToolHandlers({ hub, allowDefaultAgentsFallback: false });
  await tools.create_collection({
    id: opts.id,
    title: opts.title,
    providerId: "pair",
    namespace: "pair",
    lease: makeLiveLease("Claude Code", {
      holderId: `holder-${opts.id}`,
      ttlMs: 3600_000,
    }),
    metadata: { phase: "iterate", proposals: [] },
    pages: opts.pages,
  });
  return tools;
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

void test("390x844 WebKit touch: mobile rail dock slide + heading stability (Audit 2) and mobile keyboard sheet + dock survival (Audit 3)", async (t) => {
  const { hub } = await startTestHub({
    prefix: "pair-r29-mobile-",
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

  // Audit 3: CommandSheet (Inbox) + single-jump keyboard open/close -> data-vv-kb resets and dock survives
  await overlay(page, '.dock button[aria-label^="Inbox"]').click();
  await show(overlay(page, ".sheet.cw"));
  await overlay(page, '.cw-tab[data-tab="inbox"]').click();
  await settleFiniteOverlay(page);

  await setSimVV(page, { height: 500, offsetTop: 0 });
  assert.equal(
    await overlay(page, ".ov-root").getAttribute("data-vv-kb"),
    "true",
  );

  await setSimVV(page, null);
  await page.waitForTimeout(260);
  await overlay(page, '.sheet.cw .cw-hd button[aria-label="Close"]').click();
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

void test("Foldable WebKit touch (860x540 & 377x534): Inbox reply over 20-message multi-video ReplyFrame (gaia-09)", async (t) => {
  const { hub } = await startTestHub({
    prefix: "pair-r29-fold-",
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
    await show(
      overlay(page, 'iframe.reply-frame[data-revealed="true"]'),
      15_000,
    );
    await settleFiniteOverlay(page);
    await tapWithJitterAndSubmit(page, {
      label: `${c.width}x${c.height}`,
      replyText: c.replyText,
    });
  }
});

void test("Desktop Chromium (1280x800): ReplyFrame details scroll hold + Escape forwarding, Cmd+K no-remount, and @/ui Accordion/Sources glide", async (t) => {
  const { hub } = await startTestHub({
    prefix: "pair-r29-desktop-",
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

  // Audit 4: Thread Popover ReplyFrame <details> scroll hold + Escape forwarding
  await show(overlay(page, ".popover"), 15_000);
  await show(
    overlay(page, '.popover iframe.reply-frame[data-revealed="true"]'),
    15_000,
  );
  await settleFiniteOverlay(page);

  const summary = page
    .frameLocator(
      '#__pair_overlay_host__ .popover iframe.reply-frame[data-revealed="true"]',
    )
    .locator("details summary", { hasText: "Inspect" });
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

void test("Desktop Chromium (1280x800): Workstreams 2 & 3 (Action-Only Bell, Round Ready, Proposal dwell, Scratch/Attached/Bulk Archive + Undo)", async (t) => {
  const { hub, sessions } = await startTestHub({
    prefix: "pair-r29-ws23-",
    withPairPlugin: true,
    t,
  });
  assert.ok(sessions);
  const tools = await seedPairSession(hub, {
    id: "ws-parent",
    title: "Parent Session",
    pages: [
      {
        id: "overview",
        title: "Overview",
        kind: "html",
        content: "<h1>R1</h1>",
      },
    ],
  });
  t.after(() => tools.releaseLeases());

  sessions.createProposal("ws-parent", {
    title: "Keep proposal undecided",
    delivers: "Stays in Waiting on you after dwell.",
    recommend: "here",
  });
  const qThread = hub.store.createThread("ws-parent", {
    anchor: { type: "page", route: "/s/ws-parent/agreed" },
    text: "Should we enable caching?",
  });
  await tools.reply_thread({
    targetId: "ws-parent",
    threadId: qThread.id,
    text: "Yes, enable caching by default.",
  });
  await tools.update_collection({
    collectionId: "ws-parent",
    round: 2,
    metadata: { allowNewRound: true },
    pages: [
      {
        id: "overview",
        title: "Overview",
        kind: "html",
        content: "<h1>Round 2 Ready</h1>",
      },
    ],
  });

  await tools.create_artifact({
    id: "ws-child",
    title: "Attached Child Probe",
    kind: "html",
    content: "<p>Child</p>",
    parentTargetId: "ws-parent",
  });
  await tools.create_artifact({
    id: "ws-scratch",
    title: "Scratchpad Probe",
    kind: "html",
    content: "<p>Scratch</p>",
    scratch: true,
  });
  for (const art of [
    { id: "ws-offline-clean", title: "Offline Clean Doc", archived: false },
    { id: "ws-offline-unread", title: "Offline Unread Doc", archived: false },
    { id: "ws-archived-old", title: "Archived Old Doc", archived: true },
  ]) {
    hub.store.createArtifact({
      id: art.id,
      title: art.title,
      kind: "html",
      content: `<p>${art.title}</p>`,
      archived: art.archived,
    });
  }
  const offThread = hub.store.createThread("ws-offline-unread", {
    anchor: { type: "page" },
    text: "Offline question",
  });
  hub.store.addThreadMessage("ws-offline-unread", offThread.id, {
    author: "agent",
    text: "Unread reply on offline hub",
  });
  hub.indexDb.rebuild();

  const browser = await launchBrowserOrSkip(t, chromium);
  if (!browser) return;
  const context = await browser.newContext({
    viewport: { width: 1280, height: 800 },
    userAgent: HUMAN_UA,
  });
  await context.addInitScript(() => {
    Object.defineProperty(navigator, "webdriver", { get: () => false });
  });
  const page = await context.newPage();
  await page.goto(`${hub.url}/s/ws-parent/agreed`, { waitUntil: "load" });
  await show(overlay(page, ".dock"), 15_000);
  await settleFiniteOverlay(page);

  const bellBadge = overlay(page, '[data-act="bell"] .bell-cnt');
  await show(bellBadge);
  const initialBell = Number(await bellBadge.textContent());
  assert.ok(initialBell >= 3, `Expected bell >= 3, got ${initialBell}`);

  const waitBellBelow = (prev: number) =>
    page.waitForFunction(
      (n) =>
        Number(
          document
            .getElementById("__pair_overlay_host__")
            ?.shadowRoot?.querySelector('[data-act="bell"] .bell-cnt')
            ?.textContent ?? "0",
        ) < n,
      prev,
      { timeout: 10_000 },
    );

  await overlay(page, '[data-act="bell"]').click();
  await show(overlay(page, ".sheet.cw"));
  await settleFiniteOverlay(page);
  await show(overlay(page, ".cw-row").filter({ hasText: "Round 2 is ready" }));

  // Answered question clears after reading
  await overlay(page, ".cw-row")
    .filter({ hasText: "Should we enable caching?" })
    .click();
  await page.waitForTimeout(1050);
  await waitBellBelow(initialBell);

  // Undecided proposal stays in "Waiting on you" after 1s dwell
  const waitingSec = overlay(page, ".cw-sec").filter({
    hasText: "Waiting on you",
  });
  await show(waitingSec, 5_000);
  const proposalRow = overlay(page, ".cw-row").filter({
    hasText: "Proposal: Keep proposal undecided",
  });
  await proposalRow.click();
  await page.waitForTimeout(1150);
  assert.equal(await proposalRow.isVisible(), true);
  assert.equal(await waitingSec.isVisible(), true);

  // Viewing Round 2 clears "Round 2 is ready"
  const beforeRoundView = Number(await bellBadge.textContent());
  await overlay(page, ".cw-row")
    .filter({ hasText: "Round 2 is ready" })
    .dblclick();
  await page.waitForURL(/\/s\/ws-parent\/p\/overview/, { timeout: 10_000 });
  await waitBellBelow(beforeRoundView);

  // Workstream 3: Hubs tab
  await overlay(page, '[data-act="bell"]').click();
  await show(overlay(page, ".sheet.cw"));
  await overlay(page, '.cw-tab[data-tab="hubs"]').click();
  await show(overlay(page, '.sheet.cw[data-hubs="true"]'));
  await settleFiniteOverlay(page);

  for (const sec of ["scratch", "archived"]) {
    assert.equal(
      await overlay(
        page,
        `.cw-hub-sec[data-section="${sec}"] button[aria-expanded]`,
      ).getAttribute("aria-expanded"),
      "false",
    );
  }
  for (const hiddenId of ["ws-scratch", "ws-archived-old", "ws-child"]) {
    assert.equal(await overlay(page, `[data-hub-id="${hiddenId}"]`).count(), 0);
  }

  await overlay(page, '[data-hub-id="ws-parent"]').click();
  const attached = overlay(page, 'section[aria-label="Attached"]');
  await show(attached, 5_000);
  assert.ok((await attached.textContent())?.includes("Attached Child Probe"));

  const archiveBtn = overlay(
    page,
    '.cw-hub-sec[data-section="offline"] .cw-hub-sec-act',
  );
  assert.equal((await archiveBtn.textContent())?.trim(), "Archive 1");
  await archiveBtn.click();
  await gone(overlay(page, '[data-hub-id="ws-offline-clean"]'));
  assert.equal(
    await overlay(page, '[data-hub-id="ws-offline-unread"]').count(),
    1,
  );

  const undoBtn = overlay(page, ".cw-hub-toast button");
  await show(undoBtn, 5_000);
  await undoBtn.click();
  await show(overlay(page, '[data-hub-id="ws-offline-clean"]'), 5_000);
});
