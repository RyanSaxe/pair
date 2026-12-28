import assert from "node:assert/strict";
import test from "node:test";
import type { Page } from "playwright-core";
import { chromium, webkit } from "playwright-core";
import { openOverlayPage, overlay, startTestHub } from "./test-hub.ts";
import {
  DESKTOP_CHROMIUM_OPTS,
  MOBILE_WEBKIT_OPTS,
  seedPairSession,
  settleFiniteOverlay,
  show,
} from "./motion-helpers.ts";

void test("Pressing u on Agreed opens a root-anchored thread without redirect loop or doc flicker", async (t) => {
  const { hub } = await startTestHub({
    prefix: "pair-u-root-loop-",
    withPairPlugin: true,
    t,
  });
  const tools = await seedPairSession(hub, {
    id: "u-loop",
    title: "Loop Guard Session",
    pages: [
      {
        id: "overview",
        title: "Overview",
        kind: "html",
        content: "<main><h1>Overview</h1><p>Content</p></main>",
      },
    ],
  });
  // Anchor thread on session root `/s/u-loop` (without `/agreed` suffix)
  const thread = hub.store.createThread("u-loop", {
    author: "reviewer",
    anchor: { type: "page", route: "/s/u-loop" },
    text: "Root-anchored thread message",
  });
  await tools.reply_thread({
    targetId: "u-loop",
    threadId: thread.id,
    text: "Agent reply making this thread unread for u-key jump",
  });
  hub.indexDb.rebuild();

  const opened = await openOverlayPage(t, {
    engine: chromium,
    url: `${hub.url}/s/u-loop/agreed`,
    contextOptions: DESKTOP_CHROMIUM_OPTS,
  });
  if (!opened) return;
  const { page, errors } = opened;
  await page.locator("h1", { hasText: "Agreed" }).waitFor();
  await settleFiniteOverlay(page);

  let navEvents = 0;
  await page.evaluate(() => {
    const counts = { docAnims: 0, navEvents: 0 };
    Reflect.set(window, "__uLoopCounts", counts);
    window.addEventListener("pair-overlay:navigate", () => {
      counts.navEvents += 1;
    });
    const doc = document.querySelector(".pair-doc");
    if (doc instanceof HTMLElement) {
      const orig = doc.animate.bind(doc);
      doc.animate = (kf, opts) => {
        counts.docAnims += 1;
        return orig(kf, opts);
      };
    }
  });

  await page.keyboard.press("u");
  await show(overlay(page, ".popover"), 8_000);
  await page.waitForTimeout(450);

  const counts = await page.evaluate(() => {
    const raw: unknown = Reflect.get(window, "__uLoopCounts");
    return typeof raw === "object" && raw !== null ? raw : {};
  });
  navEvents = Number(Reflect.get(counts, "navEvents") ?? 0);
  assert.ok(
    navEvents <= 1,
    `u-key jump must not redirect in a loop (saw ${navEvents} navigate events)`,
  );
  assert.equal(
    Reflect.get(counts, "docAnims"),
    0,
    "u-key jump on same view must not re-animate .pair-doc",
  );
  const popText = await overlay(page, ".popover").textContent();
  assert.ok(
    popText?.includes("Agent reply making this thread unread"),
    "Popover must show the root-anchored thread",
  );
  assert.deepEqual(errors, []);
});

void test("Pair-to-Pair session switch runs in place via sidebar and Back/Forward with 0px dock jump", async (t) => {
  const { hub } = await startTestHub({
    prefix: "pair-cross-session-",
    withPairPlugin: true,
    t,
  });
  await seedPairSession(hub, {
    id: "alpha-session",
    title: "Alpha Plan",
    pages: [
      {
        id: "alpha-p1",
        title: "Alpha One",
        kind: "html",
        content: "<main><h1>Alpha Page One</h1></main>",
      },
    ],
  });
  await seedPairSession(hub, {
    id: "beta-session",
    title: "Beta Plan",
    pages: [
      {
        id: "beta-p1",
        title: "Beta One",
        kind: "tsx",
        content: `import { Page } from "@/ui";
export default function BetaOne() {
  return <Page title="Beta TSX Heading"><p>Switched cleanly</p></Page>;
}`,
      },
    ],
  });

  const opened = await openOverlayPage(t, {
    engine: chromium,
    url: `${hub.url}/s/alpha-session/p/alpha-p1`,
    contextOptions: DESKTOP_CHROMIUM_OPTS,
  });
  if (!opened) return;
  const { page, errors } = opened;
  await page.locator("h1", { hasText: "Alpha Page One" }).waitFor();
  await settleFiniteOverlay(page);

  await page.evaluate(() => {
    Reflect.set(window, "__sameDocToken", "alive-123");
  });
  const dockBefore = await overlay(page, ".dock").boundingBox();
  assert.ok(dockBefore, "Dock must be visible before session switch");

  // Switch via sidebar session dropdown
  await page.locator(".pair-ses-btn").click();
  await page.locator('#pairSessionPop a[href="/s/beta-session"]').click();
  await page.locator(".pair-ses-name", { hasText: "Beta Plan" }).waitFor();
  await page.waitForFunction(
    () =>
      document
        .getElementById("__pair_config__")
        ?.textContent?.includes('"artifactId":"beta-session"') === true,
    undefined,
    { timeout: 8_000 },
  );
  await settleFiniteOverlay(page);

  const tokenAfter = await page.evaluate(() =>
    Reflect.get(window, "__sameDocToken"),
  );
  assert.equal(
    tokenAfter,
    "alive-123",
    "Pair-to-Pair session switch must happen in place without full document reload",
  );
  const dockAfter = await overlay(page, ".dock").boundingBox();
  assert.ok(dockAfter, "Dock must remain mounted after session switch");
  assert.ok(
    Math.abs(dockAfter.x - dockBefore.x) <= 1 &&
      Math.abs(dockAfter.y - dockBefore.y) <= 1,
    `Dock jumped across session switch: (${dockBefore.x},${dockBefore.y}) -> (${dockAfter.x},${dockAfter.y})`,
  );

  // Navigate to Beta's TSX page, then Back to Beta Agreed, then Back to Alpha in place
  await page.locator('.pair-nav-item[data-page-id="beta-p1"]').click();
  await page.locator("h1", { hasText: "Beta TSX Heading" }).waitFor();
  await page.goBack();
  await page.locator("h1", { hasText: "Agreed" }).waitFor();
  await page.goBack();
  await page.locator("h1", { hasText: "Alpha Page One" }).waitFor();
  await page.locator(".pair-ses-name", { hasText: "Alpha Plan" }).waitFor();
  assert.equal(
    await page.evaluate(() => Reflect.get(window, "__sameDocToken")),
    "alive-123",
    "Browser Back across Pair sessions must stay in place",
  );
  assert.deepEqual(errors, []);
});

void test("NavProgressBar stays hidden under 150ms and completes calmly after slow navigation on 390px WebKit", async (t) => {
  const { hub } = await startTestHub({
    prefix: "pair-nav-bar-150-",
    withPairPlugin: true,
    t,
  });
  await seedPairSession(hub, {
    id: "nav-bar-test",
    title: "Progress Timing",
    pages: [
      {
        id: "fast",
        title: "Fast Page",
        kind: "html",
        content: "<main><h1>Fast Page Heading</h1></main>",
      },
      {
        id: "slow",
        title: "Slow Page",
        kind: "html",
        content: "<main><h1>Slow Page Heading</h1></main>",
      },
    ],
  });

  const opened = await openOverlayPage(t, {
    engine: webkit,
    url: `${hub.url}/s/nav-bar-test/p/fast`,
    contextOptions: MOBILE_WEBKIT_OPTS,
  });
  if (!opened) return;
  const { page, errors } = opened;
  await page.locator("h1", { hasText: "Fast Page Heading" }).waitFor();
  await settleFiniteOverlay(page);

  await page.route("**/view?*page=slow*", async (route) => {
    await new Promise((resolve) => setTimeout(resolve, 260));
    await route.continue();
  });

  await overlay(page, '[data-act="action:pair-sidebar"]').tap();
  await page.waitForFunction(() =>
    document.documentElement.hasAttribute("data-pair-sidebar-open"),
  );
  await settleFiniteOverlay(page);

  const tracePromise = page.evaluate(
    () =>
      new Promise<{
        readonly shownBefore120ms: boolean;
        readonly sawLoadingBar: boolean;
      }>((resolve) => {
        const sr = document.getElementById("__pair_overlay_host__")?.shadowRoot;
        let navStartAt: number | null = null;
        let shownBefore120ms = false;
        let sawLoadingBar = false;
        let done = false;
        const onPending = (ev: Event): void => {
          const detail: unknown = ev instanceof CustomEvent ? ev.detail : null;
          if (
            navStartAt === null &&
            typeof detail === "object" &&
            detail !== null &&
            Reflect.get(detail, "pending") === true
          ) {
            navStartAt = performance.now();
          }
        };
        window.addEventListener("pair-overlay:nav-pending", onPending);
        const finish = (): void => {
          if (done) return;
          done = true;
          window.removeEventListener("pair-overlay:nav-pending", onPending);
          resolve({ shownBefore120ms, sawLoadingBar });
        };
        const tick = (): void => {
          if (done) return;
          const bar = sr?.querySelector(".ov-nav-progress");
          if (bar) {
            sawLoadingBar = true;
            if (navStartAt !== null && performance.now() - navStartAt < 120) {
              shownBefore120ms = true;
            }
          } else if (sawLoadingBar) {
            finish();
            return;
          }
          requestAnimationFrame(tick);
        };
        requestAnimationFrame(tick);
        setTimeout(finish, 4_000);
      }),
  );

  await page.locator('.pair-nav-item[data-page-id="slow"]').tap();
  await page.locator("h1", { hasText: "Slow Page Heading" }).waitFor();
  const trace = await tracePromise;
  const barRemaining = await overlay(page, ".ov-nav-progress").count();

  assert.equal(
    trace.shownBefore120ms,
    false,
    "NavProgressBar must not appear before the 150ms threshold",
  );
  assert.equal(
    trace.sawLoadingBar,
    true,
    "NavProgressBar must appear during a 260ms navigation",
  );
  assert.equal(
    barRemaining,
    0,
    "NavProgressBar must finish and unmount cleanly",
  );
  assert.deepEqual(errors, []);
});

void test("Mobile 390x844 Inbox detail slides smoothly open and back on an unread multi-message thread", async (t) => {
  const { hub } = await startTestHub({
    prefix: "pair-mobile-inbox-slide-",
    withPairPlugin: true,
    t,
  });
  const tools = await seedPairSession(hub, {
    id: "mobile-slide",
    title: "Mobile Slide Session",
    pages: [
      {
        id: "overview",
        title: "Overview",
        kind: "html",
        content: "<main><h1>Overview</h1><p>Mobile slide test page.</p></main>",
      },
    ],
  });
  const thread = hub.store.createThread("mobile-slide", {
    author: "reviewer",
    anchor: { type: "page", route: "/s/mobile-slide/p/overview" },
    text: "Long unread thread checking mobile slide staging",
  });
  for (let i = 1; i <= 5; i++) {
    await tools.reply_thread({
      targetId: "mobile-slide",
      threadId: thread.id,
      text: `Detailed reply ${i} with markdown **formatting**, \`inline code\`, and enough lines to make the thread scrollable on a phone viewport.\n\n- Point A for message ${i}\n- Point B for message ${i}`,
    });
  }
  hub.indexDb.rebuild();

  const opened = await openOverlayPage(t, {
    engine: chromium,
    url: `${hub.url}/s/mobile-slide/p/overview`,
    contextOptions: MOBILE_WEBKIT_OPTS,
  });
  if (!opened) return;
  const { page, errors } = opened;

  await overlay(page, '[data-act="bell"]').click();
  await show(overlay(page, ".sheet.cw"));
  await settleFiniteOverlay(page);
  await show(overlay(page, ".cw-row[data-unread]"));

  const result = await page.evaluate(async () => {
    const host = Array.from(document.querySelectorAll("*")).find((el) =>
      el.shadowRoot?.querySelector(".ov-root"),
    );
    const sr = host?.shadowRoot;
    const sheet = sr?.querySelector<HTMLElement>(".sheet.cw");
    const pane = sr?.querySelector<HTMLElement>(".cw-pane");
    const row = sr?.querySelector<HTMLElement>(".cw-row[data-unread]");
    if (!sheet || !pane || !row) throw new Error("Missing mobile Inbox DOM");

    const sampleUntil = (
      doneCheck: (left: number, view: string | undefined) => boolean,
    ): Promise<readonly number[]> =>
      new Promise((resolve) => {
        const lefts: number[] = [];
        const start = performance.now();
        const tick = (): void => {
          const left = Math.round(pane.getBoundingClientRect().left);
          lefts.push(left);
          if (
            doneCheck(left, sheet.dataset.view) ||
            performance.now() - start > 1_500
          ) {
            resolve(lefts);
            return;
          }
          requestAnimationFrame(tick);
        };
        requestAnimationFrame(tick);
      });

    row.click();
    const openLefts = await sampleUntil(
      (left, view) => view === "detail" && left <= 1,
    );
    const openView = sheet.dataset.view;

    sr?.querySelector<HTMLElement>(".cw-back")?.click();
    const closeLefts = await sampleUntil(
      (left, view) => view === "list" && left >= 389,
    );
    const closeView = sheet.dataset.view;

    return {
      openView,
      closeView,
      openMid: openLefts.filter((x) => x > 15 && x < 375),
      closeMid: closeLefts.filter((x) => x > 15 && x < 375),
    };
  });

  assert.equal(result.openView, "detail");
  assert.equal(result.closeView, "list");
  assert.ok(
    result.openMid.length >= 3,
    `Expected smooth open slide across >=3 mid-flight frames, got [${result.openMid.join(", ")}]`,
  );
  assert.ok(
    result.closeMid.length >= 3,
    `Expected smooth close slide across >=3 mid-flight frames, got [${result.closeMid.join(", ")}]`,
  );
  assert.deepEqual(errors, []);
});

void test("Inbox mounts initial 40-row window on Bell open, expands seamlessly on scroll, and reveals deep rows on ArrowUp wrap", async (t) => {
  const { hub } = await startTestHub({
    prefix: "pair-inbox-window-",
    withPairPlugin: true,
    t,
  });
  await seedPairSession(hub, {
    id: "bulk-inbox",
    title: "Bulk Inbox",
    pages: [
      {
        id: "overview",
        title: "Overview",
        kind: "html",
        content: "<article><h1>Bulk Inbox</h1></article>",
      },
    ],
  });
  for (let i = 1; i <= 85; i += 1) {
    const th = hub.store.createThread("bulk-inbox", {
      anchor: { type: "page" },
      text: `Bulk thread #${String(i).padStart(3, "0")}`,
    });
    hub.store.addThreadMessage("bulk-inbox", th.id, {
      author: "agent",
      text: `Reply for #${i}`,
    });
  }

  const opened = await openOverlayPage(t, {
    engine: chromium,
    url: `${hub.url}/s/bulk-inbox/p/overview`,
    contextOptions: DESKTOP_CHROMIUM_OPTS,
  });
  if (!opened) return;
  const { page } = opened;
  // Wait for initial mount fetch (200 + ETag) to settle so opening Bell revalidates with 304.
  await page.waitForLoadState("networkidle");

  const bellThreadsPromise = page.waitForResponse(
    (res) => new URL(res.url()).pathname === "/__pair/api/threads",
  );
  await overlay(page, '.dock button[data-act="bell"]').click();
  await overlay(page, ".sheet.cw").waitFor({ state: "visible" });
  const bellThreadsRes = await bellThreadsPromise;
  assert.equal(
    bellThreadsRes.status(),
    304,
    `expected 304 Not Modified on /__pair/api/threads Bell open, got ${bellThreadsRes.status()}`,
  );
  await page.waitForFunction(() => {
    const sr = document.getElementById("__pair_overlay_host__")?.shadowRoot;
    return (sr?.querySelectorAll(".cw-row").length ?? 0) >= 40;
  });

  const initialCount = await page.evaluate(() => {
    const sr = document.getElementById("__pair_overlay_host__")?.shadowRoot;
    return sr?.querySelectorAll(".cw-row").length ?? 0;
  });
  assert.equal(
    initialCount,
    40,
    `expected initial Bell open to cap DOM at 40 rows, got ${initialCount}`,
  );

  // Scroll near bottom of list -> should seamlessly append the next chunk
  await page.evaluate(() => {
    const sr = document.getElementById("__pair_overlay_host__")?.shadowRoot;
    const nav = sr?.querySelector<HTMLElement>(".cw-list");
    if (nav) nav.scrollTop = nav.scrollHeight;
  });
  await page.waitForFunction(() => {
    const sr = document.getElementById("__pair_overlay_host__")?.shadowRoot;
    return (sr?.querySelectorAll(".cw-row").length ?? 0) >= 80;
  });

  // Reopen Bell (resets to 40) and press ArrowUp to wrap to the 85th item
  await page.keyboard.press("Escape");
  await overlay(page, ".sheet.cw").waitFor({ state: "hidden" });
  await overlay(page, '.dock button[data-act="bell"]').click();
  await overlay(page, ".sheet.cw").waitFor({ state: "visible" });
  await page.keyboard.press("ArrowUp");
  await page.waitForFunction(() => {
    const sr = document.getElementById("__pair_overlay_host__")?.shadowRoot;
    return (sr?.querySelectorAll(".cw-row").length ?? 0) >= 85;
  });
  const wrapInfo = await page.evaluate(() => {
    const sr = document.getElementById("__pair_overlay_host__")?.shadowRoot;
    const rows = Array.from(sr?.querySelectorAll(".cw-row") ?? []);
    const selectedIdx = rows.findIndex(
      (el) => el.getAttribute("aria-selected") === "true",
    );
    return {
      total: rows.length,
      selectedIdx,
      selectedText: rows[selectedIdx]?.textContent ?? "",
    };
  });
  assert.equal(wrapInfo.total, 85);
  assert.equal(
    wrapInfo.selectedIdx,
    84,
    `expected ArrowUp wrap to select the last row (index 84), got index ${wrapInfo.selectedIdx}`,
  );
  assert.match(wrapInfo.selectedText, /Bulk thread #\d{3}/);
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

void test("Mobile 390x844 WebKit keeps dock hidden until TSX page commits and never uses Top-Layer view transitions", async (t) => {
  const { hub } = await startTestHub({
    prefix: "pair-nav-sync-",
    withPairPlugin: true,
    t,
  });
  await seedPairSession(hub, {
    id: "nav-sync",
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
    url: `${hub.url}/s/nav-sync/p/first`,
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
