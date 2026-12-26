import assert from "node:assert/strict";
import test from "node:test";
import type { TestContext } from "node:test";
import type { Browser, BrowserContext, Page } from "playwright-core";
import { chromium, webkit } from "playwright-core";
import { createToolHandlers } from "../../packages/mcp/src/index.ts";
import { updateTargetStatus } from "../../packages/server/src/index.ts";
import { makeLiveLease } from "../helpers/hub.ts";
import { waitForSurfaceSettled } from "./surface-settled.ts";
import {
  assertNoHorizontalOverflow,
  launchBrowserOrSkip,
  overlay,
  startTestHub,
  waitOverlaySettled,
} from "./test-hub.ts";

interface GeometrySpec {
  readonly id: string;
  readonly engine: "chromium" | "webkit";
  readonly width: number;
  readonly height: number;
  readonly hasTouch: boolean;
  readonly isMobile: boolean;
  readonly kbHeight: number | null;
  readonly kbOffsetTop: number;
  readonly checkToolbarShift?: boolean;
}

interface SurfaceSpec {
  readonly name: string;
  readonly action: string;
  readonly fallback?: string;
  readonly afterOpenSel?: string;
  readonly surfaceSel: string;
  readonly primarySel: string;
}

const makeGeo = (
  id: string,
  engine: "chromium" | "webkit",
  dims: readonly [
    width: number,
    height: number,
    touch: boolean,
    kbHeight: number | null,
    kbOffsetTop: number,
    checkToolbarShift?: boolean,
  ],
): GeometrySpec => ({
  id,
  engine,
  width: dims[0],
  height: dims[1],
  hasTouch: dims[2],
  isMobile: dims[2],
  kbHeight: dims[3],
  kbOffsetTop: dims[4],
  checkToolbarShift: dims[5],
});

const GEOMETRIES: readonly GeometrySpec[] = [
  makeGeo("desktop-1280x800", "chromium", [1280, 800, false, null, 0]),
  makeGeo("phone-portrait-390x844", "webkit", [390, 844, true, 360, 48]),
  makeGeo("phone-landscape-844x390", "webkit", [844, 390, true, 175, 32]),
  makeGeo("foldable-720x540", "chromium", [720, 540, true, 220, 48, true]),
  makeGeo("foldable-820x600", "chromium", [820, 600, true, 220, 48, true]),
  makeGeo("ipad-landscape-1024x768", "webkit", [1024, 768, true, 360, 48]),
];

const OVERLAY_SURFACES: readonly SurfaceSpec[] = [
  {
    name: "CommandSheet",
    action: "Inbox, hubs & search",
    surfaceSel: ".sheet.cw",
    primarySel: ".sheet.cw input",
  },
  {
    name: "SettingsModal",
    action: "Settings",
    surfaceSel: ".settings-modal",
    primarySel: ".settings-modal button",
  },
  {
    name: "HubsTab",
    action: "Inbox, hubs & search",
    afterOpenSel: '.cw-tab[data-tab="hubs"]',
    surfaceSel: '.sheet.cw[data-hubs="true"]',
    primarySel: ".sheet.cw input",
  },
  {
    name: "SendPopover",
    action: "Send feedback",
    fallback: ".dock .dock-send",
    surfaceSel: ".send-popover",
    primarySel: ".send-popover .send-ft button",
  },
  {
    name: "Composer",
    action: "· G",
    surfaceSel: ".popover",
    primarySel: ".popover textarea",
  },
];

const OVERVIEW_HTML = `
<article>
  <h1>Multi-Geometry Surface Audit</h1>
  <p id="geo-para">
    Paragraph anchored by an element thread to verify pin visibility, modal isolation,
    and zero horizontal overflow across desktop, phone, foldable, and tablet viewports.
  </p>
  <section id="geo-region" style="padding: 16px; border: 1px solid rgba(128,128,128,0.25); border-radius: 10px;">
    <h2>Region Anchor Block</h2>
    <p>Wide desktop region mark stays clamped inside the viewport.</p>
  </section>
  <dialog id="geo-native-modal" style="padding: 20px; border-radius: 10px;">
    <h3>Host Native Modal</h3>
    <p>Background overlay pins must stay hidden while this modal is open.</p>
  </dialog>
</article>
`;

interface BoxRect {
  readonly top: number;
  readonly left: number;
  readonly right: number;
  readonly bottom: number;
}

interface VVState {
  readonly top: number;
  readonly height: number;
  readonly innerWidth: number;
}

interface SurfaceCheckResult {
  readonly rect: BoxRect | null;
  readonly primaryRect: BoxRect | null;
  readonly vv: VVState;
}

async function setupHub(t: TestContext) {
  const { hub } = await startTestHub({
    prefix: "pair-v1-multi-geo-",
    withPairPlugin: true,
    t,
  });
  const tools = createToolHandlers({ hub });
  const sessionId = "geo-audit";
  const lease = makeLiveLease("Claude Code", {
    holderId: "agent-geo",
    ttlMs: 3600_000,
  });

  await tools.create_artifact({
    id: "embedded-proto",
    title: "Embedded Prototype Frame",
    kind: "html",
    content:
      '<!doctype html><html><body><p id="inner-proto">Nested prototype</p></body></html>',
    namespace: "artifact",
  });
  const overviewWithIframe = `${OVERVIEW_HTML}\n<iframe id="geo-embedded-frame" src="/a/embedded-proto" style="width:100%;height:120px;border:0"></iframe>`;

  await tools.create_collection({
    id: sessionId,
    title: "Multi-Geometry Audit",
    providerId: "pair",
    namespace: "pair",
    lease,
    metadata: {
      phase: "iterate",
      proposals: [
        {
          id: "prop-viewport",
          title: "Unify visualViewport surface bounds",
          delivers: "Drive every modal, popover, and dock from one source.",
          state: "open",
        },
        {
          id: "prop-dock",
          title: "Publish dock clearance CSS variables",
          delivers:
            "Keep host cards clear of the floating dock at every width.",
          state: "here",
        },
      ],
    },
    pages: [
      {
        id: "overview",
        title: "Overview",
        kind: "html",
        content: overviewWithIframe,
      },
      {
        id: "details",
        title: "Details",
        kind: "html",
        content: "<article><h1>Details</h1><p>Second page.</p></article>",
      },
    ],
  });

  await tools.update_collection({
    collectionId: sessionId,
    round: 2,
    metadata: { allowNewRound: true },
    pages: [
      {
        id: "overview",
        title: "Overview",
        kind: "html",
        content: `${overviewWithIframe}\n<!-- round 2 -->`,
      },
      {
        id: "details",
        title: "Details",
        kind: "html",
        content:
          "<article><h1>Details v2</h1><p>Second page updated.</p></article>",
      },
    ],
  });

  hub.store.createThread(sessionId, {
    anchor: {
      type: "element",
      selector: "#geo-para",
      route: `/s/${sessionId}/p/overview`,
      pageId: "overview",
    },
    text: "Verify mark clamping and modal pin isolation.",
  });
  hub.store.createThread(sessionId, {
    anchor: {
      type: "region",
      selector: "#geo-region",
      rect: { x: 0.02, y: 0.1, width: 1.35, height: 4.5 },
      route: `/s/${sessionId}/p/overview`,
      pageId: "overview",
      label: "Wide desktop region",
    },
    text: "Oversized desktop region mark must not cause horizontal overflow.",
  });
  hub.store.createThread(sessionId, {
    anchor: {
      type: "element",
      selector: ".pair-work-head",
      route: `/s/${sessionId}/work`,
    },
    text: "Work header pin for menu-isolation check.",
  });

  await fetch(`${hub.url}/__pair/api/artifacts/${sessionId}/notes`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      anchor: {
        kind: "element",
        selector: "#geo-para",
        label: "Overview paragraph",
        route: `/s/${sessionId}/p/overview`,
        pageId: "overview",
      },
      text: "Draft note to populate SendPopover.",
    }),
  });
  hub.indexDb.rebuild();
  return { hub, hubUrl: hub.url, sessionId };
}

async function installVVShim(context: BrowserContext): Promise<void> {
  await context.addInitScript(() => {
    const vv = window.visualViewport;
    if (!vv) return;
    let override: { height?: number; offsetTop?: number } | null = null;
    Reflect.set(window, "pairSimVV", (height: number, offsetTop = 0) => {
      override = { height, offsetTop };
      vv.dispatchEvent(new Event("resize"));
      vv.dispatchEvent(new Event("scroll"));
    });
    Reflect.set(window, "pairClearVV", () => {
      override = null;
      vv.dispatchEvent(new Event("resize"));
      vv.dispatchEvent(new Event("scroll"));
    });
    const proto: unknown = Object.getPrototypeOf(vv);
    for (const prop of ["height", "offsetTop"] as const) {
      const desc =
        proto && typeof proto === "object"
          ? Object.getOwnPropertyDescriptor(proto, prop)
          : null;
      Object.defineProperty(vv, prop, {
        configurable: true,
        get() {
          if (override && override[prop] !== undefined) return override[prop];
          return desc?.get ? desc.get.call(this) : 0;
        },
      });
    }
  });
}

async function setSimulatedVV(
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
  await waitOverlaySettled(page);
}

async function gotoOverlayPage(page: Page, url: string): Promise<void> {
  await page.goto(url, { waitUntil: "load" });
  await overlay(page, ".dock").waitFor({ state: "visible", timeout: 10_000 });
  await waitOverlaySettled(page);
}

async function clickDockItem(
  page: Page,
  labelQuery: string,
  fallbackSelector?: string,
): Promise<void> {
  const clicked = await page.evaluate(
    ({ query, fallback }) => {
      const sr = document.getElementById("__pair_overlay_host__")?.shadowRoot;
      if (!sr) return false;
      const needle = query.toLowerCase();
      const match = (btn: HTMLElement) =>
        (btn.getAttribute("aria-label") ?? "").toLowerCase().includes(needle) ||
        (btn.textContent ?? "").toLowerCase().includes(needle);
      const direct =
        [...sr.querySelectorAll<HTMLElement>(".dock button")].find(match) ??
        (fallback ? sr.querySelector<HTMLElement>(fallback) : null);
      if (direct && direct.getBoundingClientRect().width > 0) {
        direct.click();
        return true;
      }
      sr.querySelector<HTMLElement>(
        '.dock button[aria-label="More dock actions"]',
      )?.click();
      return false;
    },
    { query: labelQuery, fallback: fallbackSelector ?? "" },
  );

  if (!clicked) {
    await overlay(page, ".dock-overflow-menu").waitFor({ state: "visible" });
    const overflowClicked = await page.evaluate((query) => {
      const sr = document.getElementById("__pair_overlay_host__")?.shadowRoot;
      const needle = query.toLowerCase();
      const item = [
        ...(sr?.querySelectorAll<HTMLElement>(".dock-overflow-menu button") ??
          []),
      ].find(
        (btn) =>
          (btn.getAttribute("aria-label") ?? "")
            .toLowerCase()
            .includes(needle) ||
          (btn.textContent ?? "").toLowerCase().includes(needle),
      );
      if (!item) return false;
      item.click();
      return true;
    }, labelQuery);
    assert.ok(overflowClicked, `Expected dock action "${labelQuery}"`);
  }
  await waitOverlaySettled(page);
}

async function measureBox(
  page: Page,
  selector: string,
): Promise<BoxRect | null> {
  const box = await overlay(page, selector).first().boundingBox();
  if (!box || box.width <= 0 || box.height <= 0) return null;
  return {
    top: box.y,
    left: box.x,
    right: box.x + box.width,
    bottom: box.y + box.height,
  };
}

async function measureSurfaceBox(
  page: Page,
  selector: string,
): Promise<BoxRect | null> {
  return overlay(page, selector)
    .first()
    .evaluate((el): BoxRect | null => {
      const r = el.getBoundingClientRect();
      if (r.width <= 0 || r.height <= 0) return null;
      const kbPad =
        el instanceof HTMLElement && el.dataset.trayTall === "true"
          ? parseFloat(getComputedStyle(el).paddingBottom) || 0
          : 0;
      return {
        top: r.top,
        left: r.left,
        right: r.right,
        bottom: r.bottom - kbPad,
      };
    });
}

async function measureSurface(
  page: Page,
  surfaceSelector: string,
  primarySelector: string,
): Promise<SurfaceCheckResult> {
  await waitForSurfaceSettled(overlay(page, surfaceSelector).first());
  const [rect, primaryRect, vv] = await Promise.all([
    measureSurfaceBox(page, surfaceSelector),
    measureBox(page, primarySelector),
    page.evaluate((): VVState => {
      const vp = window.visualViewport;
      return {
        top: vp ? Math.max(0, vp.offsetTop) : 0,
        height: vp ? vp.height : window.innerHeight,
        innerWidth: window.innerWidth,
      };
    }),
  ]);
  return { rect, primaryRect, vv };
}

function assertInsideVisualViewport(
  label: string,
  res: SurfaceCheckResult,
): void {
  assert.ok(res.rect, `${label}: surface not visible`);
  const tol = 2;
  const vvTop = res.vv.top;
  const vvBottom = res.vv.top + res.vv.height;
  assert.ok(
    res.rect.top >= vvTop - tol,
    `${label}: top ${res.rect.top} < ${vvTop}`,
  );
  assert.ok(
    res.rect.bottom <= vvBottom + tol,
    `${label}: bottom ${res.rect.bottom} > ${vvBottom}`,
  );
  assert.ok(res.rect.left >= -tol, `${label}: left ${res.rect.left} < 0`);
  assert.ok(
    res.rect.right <= res.vv.innerWidth + tol,
    `${label}: right ${res.rect.right} > ${res.vv.innerWidth}`,
  );
  if (res.primaryRect) {
    assert.ok(
      res.primaryRect.top >= vvTop - tol &&
        res.primaryRect.bottom <= vvBottom + tol,
      `${label}: primary control outside visualViewport [${vvTop}, ${vvBottom}]`,
    );
  }
}

async function verifyDrawerCanvasAndHeight(
  page: Page,
  geo: GeometrySpec,
): Promise<void> {
  const bgParity = await page.evaluate(() => {
    const app = document.querySelector(".pair-app");
    return {
      htmlBg: getComputedStyle(document.documentElement).backgroundColor,
      bodyBg: getComputedStyle(document.body).backgroundColor,
      appBg: app ? getComputedStyle(app).backgroundColor : "",
    };
  });
  assert.equal(bgParity.bodyBg, bgParity.appBg);
  assert.equal(bgParity.htmlBg, bgParity.appBg);

  await clickDockItem(page, "Toggle sidebar");
  const drawer = await page.evaluate(() => {
    const rail = document.querySelector(".pair-rail");
    const nav = document.querySelector(".pair-nav");
    const items = [...document.querySelectorAll(".pair-nav-item")].filter(
      (el) => el.getBoundingClientRect().height > 0,
    ).length;
    return {
      railHeight: rail?.getBoundingClientRect().height ?? 0,
      navHeight: nav?.getBoundingClientRect().height ?? 0,
      items,
      innerHeight: window.innerHeight,
    };
  });
  assert.ok(drawer.railHeight >= drawer.innerHeight - 2);
  assert.ok(drawer.navHeight >= 120 && drawer.items >= 2);
  await page.click(".pair-scrim", { position: { x: geo.width - 20, y: 20 } });
  await waitOverlaySettled(page);
}

async function assertNarrowTopSheet(opts: {
  readonly page: Page;
  readonly geo: GeometrySpec;
  readonly surface: SurfaceSpec;
  readonly res: SurfaceCheckResult;
}): Promise<void> {
  const { page, geo, surface, res } = opts;
  if (geo.width > 640 || !res.rect) return;
  const label = `${geo.id}/${surface.name}`;
  assert.ok(
    Math.abs(res.rect.top - res.vv.top) <= 2,
    `${label}: top-anchored sheet top ${res.rect.top} !== vv.top ${res.vv.top}`,
  );
  assert.equal(
    await overlay(page, "[data-sheet-handle]").count(),
    0,
    `${label}: mobile sheet drag handle must not exist`,
  );
  if (surface.name === "CommandSheet" || surface.name === "SettingsModal") {
    const vvBottom = res.vv.top + res.vv.height;
    assert.ok(
      Math.abs(res.rect.bottom - vvBottom) <= 2,
      `${label}: full-body sheet bottom ${res.rect.bottom} !== vvBottom ${vvBottom}`,
    );
  }
}

async function verifyGeometry(
  browser: Browser,
  geo: GeometrySpec,
  overviewUrl: string,
): Promise<void> {
  const context = await browser.newContext({
    viewport: { width: geo.width, height: geo.height },
    hasTouch: geo.hasTouch,
    isMobile: geo.isMobile,
  });
  try {
    await installVVShim(context);
    const page = await context.newPage();
    await gotoOverlayPage(page, overviewUrl);
    await assertNoHorizontalOverflow(page, geo.id);

    if (geo.checkToolbarShift) {
      const readSlots = () =>
        overlay(page, ".dock .dock-items > button").count();
      const beforeSlots = await readSlots();
      await setSimulatedVV(page, { height: geo.height - 95, offsetTop: 0 });
      const afterSlots = await readSlots();
      await setSimulatedVV(page, null);
      assert.equal(afterSlots, beforeSlots, `${geo.id}: dock slot shift`);
    }

    if (geo.width <= 820 || (geo.hasTouch && geo.height <= 500)) {
      await verifyDrawerCanvasAndHeight(page, geo);
    }

    for (const s of OVERLAY_SURFACES) {
      await clickDockItem(page, s.action, s.fallback);
      if (s.afterOpenSel) {
        await overlay(page, s.afterOpenSel).click();
        await waitOverlaySettled(page);
      }
      if (geo.kbHeight !== null) {
        await setSimulatedVV(page, {
          height: geo.kbHeight,
          offsetTop: geo.kbOffsetTop,
        });
      }
      const res = await measureSurface(page, s.surfaceSel, s.primarySel);
      assertInsideVisualViewport(`${geo.id}/${s.name}`, res);
      await assertNarrowTopSheet({ page, geo, surface: s, res });
      if (geo.kbHeight !== null) await setSimulatedVV(page, null);
      await page.keyboard.press("Escape");
      await overlay(page, s.surfaceSel).waitFor({ state: "detached" });
      await waitOverlaySettled(page);
    }
  } finally {
    await context.close();
  }
}

async function verifyWorkDockNoPageShift(
  browser: Browser,
  spec: {
    readonly label: string;
    readonly width: number;
    readonly height: number;
    readonly workUrl: string;
  },
): Promise<void> {
  const ctx = await browser.newContext({
    viewport: { width: spec.width, height: spec.height },
    hasTouch: true,
    isMobile: true,
  });
  try {
    const page = await ctx.newPage();
    await gotoOverlayPage(page, spec.workUrl);
    const readDoc = () =>
      page.locator(".pair-doc").evaluate((doc) => {
        const r = doc.getBoundingClientRect();
        const cs = getComputedStyle(doc);
        return `${Math.round(r.width)}:${Math.round(r.left)}:${cs.paddingLeft}:${cs.paddingRight}:${cs.paddingBottom}`;
      });
    const before = await readDoc();
    await overlay(page, ".dock .grip").click();
    await overlay(page, ".dock.min:not(.folding)").waitFor();
    await waitOverlaySettled(page);
    assert.equal(await readDoc(), before, `${spec.label}: fold shifted doc`);
    await overlay(page, ".dock.min .grip").click();
    await overlay(page, ".dock:not(.min):not(.folding)").waitFor();
    await waitOverlaySettled(page);
    assert.equal(await readDoc(), before, `${spec.label}: unfold shifted doc`);
  } finally {
    await ctx.close();
  }
}

async function countVisiblePins(page: Page): Promise<number> {
  return overlay(page, ".ov-pin, .mark-corner-trigger").evaluateAll(
    (els) =>
      els.filter((el) => {
        const r = el.getBoundingClientRect();
        return r.width > 0 && r.height > 0;
      }).length,
  );
}

void test("multi-geometry overlay surfaces, visualViewport keyboard bounds, and dock stability", async (t) => {
  const { hubUrl, sessionId } = await setupHub(t);
  const chrome = await launchBrowserOrSkip(t, chromium);
  const wk = await launchBrowserOrSkip(t, webkit);
  if (!chrome || !wk) return;
  const browsers = { chromium: chrome, webkit: wk };

  const overviewUrl = `${hubUrl}/s/${sessionId}/p/overview`;
  for (const geo of GEOMETRIES) {
    await verifyGeometry(browsers[geo.engine], geo, overviewUrl);
  }
});

void test("Pair shell geometry-driven dock clearance, short-landscape drawer, and modal-aware PinsLayer", async (t) => {
  const { hub, hubUrl, sessionId } = await setupHub(t);
  const chrome = await launchBrowserOrSkip(t, chromium);
  const wk = await launchBrowserOrSkip(t, webkit);
  if (!chrome || !wk) return;

  const workUrl = `${hubUrl}/s/${sessionId}/work`;
  const overviewUrl = `${hubUrl}/s/${sessionId}/p/overview`;

  await verifyWorkDockNoPageShift(chrome, {
    label: "foldable-720x540",
    width: 720,
    height: 540,
    workUrl,
  });
  await verifyWorkDockNoPageShift(wk, {
    label: "ipad-1024x768",
    width: 1024,
    height: 768,
    workUrl,
  });

  // Short landscape touch (844x390 WebKit) defaults sidebar rail to off-canvas drawer
  const landscapeCtx = await wk.newContext({
    viewport: { width: 844, height: 390 },
    hasTouch: true,
    isMobile: true,
  });
  const landscapePage = await landscapeCtx.newPage();
  await gotoOverlayPage(landscapePage, workUrl);
  const layout = await landscapePage.evaluate(() => {
    const railRect = document
      .querySelector(".pair-rail")
      ?.getBoundingClientRect();
    const docRect = document
      .querySelector(".pair-doc")
      ?.getBoundingClientRect();
    return {
      railHiddenOffCanvas: !railRect || railRect.right <= 2,
      docWidth: docRect?.width ?? 0,
      innerWidth: window.innerWidth,
    };
  });
  assert.equal(layout.railHiddenOffCanvas, true);
  assert.ok(layout.docWidth >= layout.innerWidth * 0.85);
  await landscapeCtx.close();

  // Desktop: sidebar unseen badge, past-round Top-Edge Console, run drawer, ceiling retract, iframe & modal-aware PinsLayer
  const desktopCtx = await chrome.newContext({
    viewport: { width: 1280, height: 800 },
  });
  const page = await desktopCtx.newPage();

  await gotoOverlayPage(page, `${hubUrl}/s/${sessionId}/agreed`);
  assert.equal(
    (
      await overlay(
        page,
        '[data-act="action:pair-sidebar"] .bell-cnt',
      ).textContent()
    )?.trim(),
    "2",
  );

  await gotoOverlayPage(page, `${hubUrl}/s/${sessionId}/r/1/p/overview`);
  const readHeadingTop = () =>
    page
      .locator(".pair-doc h1")
      .evaluate((el) => el.getBoundingClientRect().top);
  assert.equal(await page.locator(".pair-past-round-banner").count(), 0);
  assert.equal(await overlay(page, ".status-pill").count(), 0);
  const consoleText = (await overlay(page, ".tec").textContent()) ?? "";
  assert.match(consoleText, /Round 1 · Read only/);
  assert.match(consoleText, /Round 2/);
  const baselineHeadingTop = await readHeadingTop();

  // Expanded single-run drawer renders one timeline without clipping or layout shift
  updateTargetStatus(hub, sessionId, {
    runId: "main",
    label: "Verification run",
    state: "running",
    text: "Checking a long status message that must wrap cleanly inside the Top-Edge Console without clipping past the border",
  });
  await overlay(page, 'button[aria-label="Toggle run list"]').click();
  await overlay(page, ".tec-drawer").waitFor({ state: "visible" });
  const drawerCheck = await page.evaluate(() => {
    const sr = document.getElementById("__pair_overlay_host__")?.shadowRoot;
    const drawer = sr?.querySelector(".tec-drawer");
    const tec = sr?.querySelector(".tec");
    const textEl = sr?.querySelector(".tec-tl-text");
    if (!sr || !drawer || !tec || !textEl) return null;
    return {
      timelineCount: sr.querySelectorAll(".tec-tl").length,
      scrollOverflow: drawer.scrollWidth - drawer.clientWidth,
      textClipsRight:
        textEl.getBoundingClientRect().right >
        tec.getBoundingClientRect().right + 1,
    };
  });
  assert.ok(drawerCheck);
  assert.equal(drawerCheck.timelineCount, 1);
  assert.ok(drawerCheck.scrollOverflow <= 1);
  assert.equal(drawerCheck.textClipsRight, false);
  assert.equal(await readHeadingTop(), baselineHeadingTop);

  updateTargetStatus(hub, sessionId, {
    runId: "main",
    state: "done",
    text: "Done",
  });
  await overlay(page, '.tec[data-idle="true"]').waitFor({ state: "visible" });

  // Ceiling retract and expand never shift host page layout
  await overlay(page, 'button[aria-label="Retract status console"]').click();
  await overlay(page, ".tec.is-tucked").waitFor({ state: "visible" });
  await waitOverlaySettled(page);
  assert.equal(await readHeadingTop(), baselineHeadingTop);
  await overlay(page, 'button[aria-label="Expand status console"]').click();
  await overlay(page, ".tec:not(.is-tucked)").waitFor({ state: "visible" });
  await waitOverlaySettled(page);
  assert.equal(await readHeadingTop(), baselineHeadingTop);

  // Embedded iframe never double-mounts overlay; showModal() & .pair-prop-menu hide background pins
  await gotoOverlayPage(page, overviewUrl);
  assert.ok((await countVisiblePins(page)) >= 1);
  const frame = page.frameLocator("#geo-embedded-frame");
  await frame.locator("#inner-proto").waitFor({ state: "visible" });
  await waitOverlaySettled(page);
  assert.equal(await frame.locator("#__pair_overlay_host__").count(), 0);

  await page.evaluate(() => {
    const dlg = document.getElementById("geo-native-modal");
    if (dlg instanceof HTMLDialogElement) dlg.showModal();
  });
  await page.waitForFunction(
    () => {
      const sr = document.getElementById("__pair_overlay_host__")?.shadowRoot;
      const els = [
        ...(sr?.querySelectorAll(".ov-pin, .mark-corner-trigger") ?? []),
      ];
      return els.every((el) => {
        const r = el.getBoundingClientRect();
        return r.width <= 0 || r.height <= 0;
      });
    },
    undefined,
    { timeout: 1500 },
  );
  assert.equal(await countVisiblePins(page), 0);

  await page.evaluate(() => {
    const dlg = document.getElementById("geo-native-modal");
    if (dlg instanceof HTMLDialogElement) dlg.close();
  });
  await waitOverlaySettled(page);
  assert.ok((await countVisiblePins(page)) >= 1);

  await gotoOverlayPage(page, workUrl);
  await page.locator('[data-work-tab-btn="proposed"]').click();
  await waitOverlaySettled(page);
  assert.ok((await countVisiblePins(page)) >= 1);

  await page.click('[data-proposal-menu-toggle="1"]');
  await page.waitForFunction(
    () => {
      const sr = document.getElementById("__pair_overlay_host__")?.shadowRoot;
      const els = [
        ...(sr?.querySelectorAll(".ov-pin, .mark-corner-trigger") ?? []),
      ];
      return els.every((el) => {
        const r = el.getBoundingClientRect();
        return r.width <= 0 || r.height <= 0;
      });
    },
    undefined,
    { timeout: 1500 },
  );
  assert.equal(await countVisiblePins(page), 0);

  await page.keyboard.press("Escape");
  await waitOverlaySettled(page);
  assert.ok((await countVisiblePins(page)) >= 1);
  await desktopCtx.close();
});
