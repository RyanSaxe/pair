import assert from "node:assert/strict";
import test from "node:test";
import type { Browser, Page } from "playwright-core";
import { chromium, webkit } from "playwright-core";
import { gotoOverlayPage, setupGeometryHub } from "./geometry-fixture.ts";
import { installVVShim, setSimulatedVV } from "./motion-helpers.ts";
import { waitForSurfaceSettled } from "./surface-settled.ts";
import {
  assertNoHorizontalOverflow,
  launchBrowserOrSkip,
  overlay,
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

void test("multi-geometry overlay surfaces, visualViewport keyboard bounds, and dock stability", async (t) => {
  const { hubUrl, sessionId } = await setupGeometryHub(t);
  const chrome = await launchBrowserOrSkip(t, chromium);
  const wk = await launchBrowserOrSkip(t, webkit);
  if (!chrome || !wk) return;
  const browsers = { chromium: chrome, webkit: wk };

  const overviewUrl = `${hubUrl}/s/${sessionId}/p/overview`;
  for (const geo of GEOMETRIES) {
    await verifyGeometry(browsers[geo.engine], geo, overviewUrl);
  }
});
