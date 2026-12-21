import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import type { Browser, BrowserContext, Page } from "playwright-core";
import { chromium, webkit } from "playwright-core";
import { createToolHandlers } from "../../packages/mcp/src/index.ts";
import {
  PairSessionStore,
  createPairPlugin,
} from "../../packages/pair/src/index.ts";
import { createPairServer } from "../../packages/server/src/index.ts";
import { waitForSurfaceSettled } from "./surface-settled.ts";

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

const GEOMETRIES: readonly GeometrySpec[] = [
  {
    id: "desktop-1280x800",
    engine: "chromium",
    width: 1280,
    height: 800,
    hasTouch: false,
    isMobile: false,
    kbHeight: null,
    kbOffsetTop: 0,
  },
  {
    id: "phone-portrait-390x844",
    engine: "webkit",
    width: 390,
    height: 844,
    hasTouch: true,
    isMobile: true,
    kbHeight: 360,
    kbOffsetTop: 48,
  },
  {
    id: "phone-landscape-844x390",
    engine: "webkit",
    width: 844,
    height: 390,
    hasTouch: true,
    isMobile: true,
    kbHeight: 175,
    kbOffsetTop: 32,
  },
  {
    id: "foldable-720x540",
    engine: "chromium",
    width: 720,
    height: 540,
    hasTouch: true,
    isMobile: true,
    kbHeight: 220,
    kbOffsetTop: 48,
    checkToolbarShift: true,
  },
  {
    id: "foldable-820x600",
    engine: "chromium",
    width: 820,
    height: 600,
    hasTouch: true,
    isMobile: true,
    kbHeight: 220,
    kbOffsetTop: 48,
    checkToolbarShift: true,
  },
  {
    id: "ipad-landscape-1024x768",
    engine: "webkit",
    width: 1024,
    height: 768,
    hasTouch: true,
    isMobile: true,
    kbHeight: 360,
    kbOffsetTop: 48,
  },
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
  readonly width: number;
  readonly height: number;
}

interface VVState {
  readonly top: number;
  readonly left: number;
  readonly width: number;
  readonly height: number;
  readonly innerWidth: number;
  readonly innerHeight: number;
}

interface SurfaceCheckResult {
  readonly rect: BoxRect | null;
  readonly primaryRect: BoxRect | null;
  readonly vv: VVState;
}

async function setupHub(): Promise<{
  hubUrl: string;
  sessionId: string;
  close: () => Promise<void>;
}> {
  const dir = mkdtempSync(path.join(os.tmpdir(), "pair-v1-multi-geo-"));
  const stateDir = path.join(dir, "state");
  const configDir = path.join(dir, "config");
  const sessions = new PairSessionStore({ stateDir });
  const plugin = createPairPlugin({ sessions });

  const hub = createPairServer({
    port: 0,
    host: "127.0.0.1",
    stateDir,
    configDir,
    heartbeatMs: 0,
    env: { PAIR_WAKE: "off" },
    plugins: [plugin],
    loadSettingsPlugins: false,
  });
  plugin.attachServer(hub);
  await hub.listen();

  const tools = createToolHandlers({ hub });
  const sessionId = "geo-audit";
  const lease = {
    holderId: "agent-geo",
    cli: "Claude Code",
    startedAt: new Date().toISOString(),
    expiresAt: new Date(Date.now() + 3600_000).toISOString(),
  };

  try {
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

    await fetch(`${hub.url}/__pair/api/${sessionId}/notes`, {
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
  } catch (err) {
    await hub.close();
    rmSync(dir, { recursive: true, force: true });
    throw err;
  }

  return {
    hubUrl: hub.url,
    sessionId,
    close: async () => {
      await hub.close();
      rmSync(dir, { recursive: true, force: true });
    },
  };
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
    const props: ReadonlyArray<"height" | "offsetTop"> = [
      "height",
      "offsetTop",
    ];
    for (const prop of props) {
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
  height: number,
  offsetTop = 0,
): Promise<void> {
  await page.evaluate(
    ({ h, top }) => {
      const fn: unknown = Reflect.get(window, "pairSimVV");
      if (typeof fn === "function") {
        fn(h, top);
      }
    },
    { h: height, top: offsetTop },
  );
  await waitSettle(page, 140);
}

async function clearSimulatedVV(page: Page): Promise<void> {
  await page.evaluate(() => {
    const fn: unknown = Reflect.get(window, "pairClearVV");
    if (typeof fn === "function") {
      fn();
    }
  });
  await waitSettle(page, 100);
}

async function waitSettle(page: Page, ms = 120): Promise<void> {
  await page.evaluate(
    () =>
      new Promise<void>((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
      ),
  );
  if (ms > 0) await page.waitForTimeout(ms);
}

async function gotoOverlayPage(page: Page, url: string): Promise<void> {
  await page.goto(url, { waitUntil: "load" });
  await page.waitForFunction(
    () =>
      Boolean(
        document
          .getElementById("__pair_overlay_host__")
          ?.shadowRoot?.querySelector(".dock"),
      ),
    { timeout: 10_000 },
  );
  await waitSettle(page, 180);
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
      const buttons = [...sr.querySelectorAll<HTMLElement>(".dock button")];
      const direct =
        buttons.find((btn) => {
          const aria = (btn.getAttribute("aria-label") ?? "").toLowerCase();
          const text = (btn.textContent ?? "").toLowerCase();
          return aria.includes(needle) || text.includes(needle);
        }) ?? (fallback ? sr.querySelector<HTMLElement>(fallback) : null);
      if (direct && direct.getBoundingClientRect().width > 0) {
        direct.click();
        return true;
      }
      const more = sr.querySelector<HTMLElement>(
        '.dock button[aria-label="More dock actions"]',
      );
      if (!more) return false;
      more.click();
      return false;
    },
    { query: labelQuery, fallback: fallbackSelector ?? "" },
  );

  if (!clicked) {
    await waitSettle(page, 80);
    const overflowClicked = await page.evaluate((query) => {
      const sr = document.getElementById("__pair_overlay_host__")?.shadowRoot;
      if (!sr) return false;
      const needle = query.toLowerCase();
      const items = [
        ...sr.querySelectorAll<HTMLElement>(".dock-overflow-menu button"),
      ];
      const item = items.find((btn) => {
        const aria = (btn.getAttribute("aria-label") ?? "").toLowerCase();
        const text = (btn.textContent ?? "").toLowerCase();
        return aria.includes(needle) || text.includes(needle);
      });
      if (!item) return false;
      item.click();
      return true;
    }, labelQuery);
    assert.ok(
      overflowClicked,
      `Expected dock action matching "${labelQuery}" in dock or overflow menu`,
    );
  }
  await waitSettle(page, 140);
}

async function measureBox(
  page: Page,
  selector: string,
): Promise<BoxRect | null> {
  return page.evaluate((sel) => {
    const sr = document.getElementById("__pair_overlay_host__")?.shadowRoot;
    const el = sr?.querySelector(sel);
    if (!el) return null;
    const r = el.getBoundingClientRect();
    if (r.width <= 0 || r.height <= 0) return null;
    return {
      top: r.top,
      left: r.left,
      right: r.right,
      bottom: r.bottom,
      width: r.width,
      height: r.height,
    };
  }, selector);
}

async function measureSurface(
  page: Page,
  surfaceSelector: string,
  primarySelector: string,
): Promise<SurfaceCheckResult> {
  await waitForSurfaceSettled(
    page.locator(`#__pair_overlay_host__ ${surfaceSelector}`).first(),
  );
  const [rect, primaryRect, vv] = await Promise.all([
    measureBox(page, surfaceSelector),
    measureBox(page, primarySelector),
    page.evaluate((): VVState => {
      const vp = window.visualViewport;
      return {
        top: vp ? Math.max(0, vp.offsetTop) : 0,
        left: vp ? Math.max(0, vp.offsetLeft) : 0,
        width: vp ? vp.width : window.innerWidth,
        height: vp ? vp.height : window.innerHeight,
        innerWidth: window.innerWidth,
        innerHeight: window.innerHeight,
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
    `${label}: top ${res.rect.top} above visualViewport top ${vvTop}`,
  );
  assert.ok(
    res.rect.bottom <= vvBottom + tol,
    `${label}: bottom ${res.rect.bottom} below visualViewport bottom ${vvBottom}`,
  );
  assert.ok(res.rect.left >= -tol, `${label}: left ${res.rect.left} < 0`);
  assert.ok(
    res.rect.right <= res.vv.innerWidth + tol,
    `${label}: right ${res.rect.right} > innerWidth ${res.vv.innerWidth}`,
  );
  if (res.primaryRect) {
    assert.ok(
      res.primaryRect.top >= vvTop - tol &&
        res.primaryRect.bottom <= vvBottom + tol,
      `${label}: primary control [${res.primaryRect.top}, ${res.primaryRect.bottom}] outside visualViewport [${vvTop}, ${vvBottom}]`,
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

    const overflow = await page.evaluate(() => ({
      scrollWidth: document.documentElement.scrollWidth,
      innerWidth: window.innerWidth,
    }));
    assert.ok(
      overflow.scrollWidth <= overflow.innerWidth + 1,
      `${geo.id}: horizontal overflow scrollWidth=${overflow.scrollWidth} > innerWidth=${overflow.innerWidth}`,
    );

    if (geo.checkToolbarShift) {
      const readSlots = () =>
        page.evaluate(() => {
          const sr = document.getElementById(
            "__pair_overlay_host__",
          )?.shadowRoot;
          return sr?.querySelectorAll(".dock .dock-items > button").length ?? 0;
        });
      const beforeSlots = await readSlots();
      await setSimulatedVV(page, geo.height - 95, 0);
      const afterSlots = await readSlots();
      await clearSimulatedVV(page);
      assert.equal(
        afterSlots,
        beforeSlots,
        `${geo.id}: dock slot count changed from ${beforeSlots} to ${afterSlots} on -95px toolbar shift`,
      );
    }

    // Drawer geometries (<= 820px or short coarse landscape): full-bleed canvas color & full-height drawer
    if (geo.width <= 820 || (geo.hasTouch && geo.height <= 500)) {
      const bgParity = await page.evaluate(() => {
        const app = document.querySelector(".pair-app");
        return {
          htmlBg: getComputedStyle(document.documentElement).backgroundColor,
          bodyBg: getComputedStyle(document.body).backgroundColor,
          appBg: app ? getComputedStyle(app).backgroundColor : "",
        };
      });
      assert.equal(
        bgParity.bodyBg,
        bgParity.appBg,
        `${geo.id}: body background (${bgParity.bodyBg}) must match .pair-app (${bgParity.appBg}) with zero bottom color seam`,
      );
      assert.equal(
        bgParity.htmlBg,
        bgParity.appBg,
        `${geo.id}: html background (${bgParity.htmlBg}) must match .pair-app (${bgParity.appBg}) with zero bottom color seam`,
      );

      await clickDockItem(page, "Toggle sidebar");
      await waitSettle(page, 180);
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
      assert.ok(
        drawer.railHeight >= drawer.innerHeight - 2,
        `${geo.id}: open sidebar drawer collapsed to ${drawer.railHeight}px (expected >= ${drawer.innerHeight - 2}px)`,
      );
      assert.ok(
        drawer.navHeight >= 120 && drawer.items >= 2,
        `${geo.id}: open sidebar nav collapsed (${JSON.stringify(drawer)})`,
      );
      await page.click(".pair-scrim", {
        position: { x: geo.width - 20, y: 20 },
      });
      await waitSettle(page, 200);
    }

    for (const s of OVERLAY_SURFACES) {
      await clickDockItem(page, s.action, s.fallback);
      if (s.afterOpenSel) {
        await page.locator(`#__pair_overlay_host__ ${s.afterOpenSel}`).click();
        await waitSettle(page, 120);
      }
      if (geo.kbHeight !== null) {
        await setSimulatedVV(page, geo.kbHeight, geo.kbOffsetTop);
      }
      const res = await measureSurface(page, s.surfaceSel, s.primarySel);
      assertInsideVisualViewport(`${geo.id}/${s.name}`, res);
      if (geo.kbHeight !== null) {
        await clearSimulatedVV(page);
      }
      await page.keyboard.press("Escape");
      await waitSettle(page, 100);
    }
  } finally {
    await context.close();
  }
}

interface WorkClearanceSpec {
  readonly label: string;
  readonly width: number;
  readonly height: number;
  readonly workUrl: string;
}

async function verifyWorkDockNoPageShift(
  browser: Browser,
  spec: WorkClearanceSpec,
): Promise<void> {
  const ctx = await browser.newContext({
    viewport: { width: spec.width, height: spec.height },
    hasTouch: true,
    isMobile: true,
  });
  try {
    const page = await ctx.newPage();
    await gotoOverlayPage(page, spec.workUrl);
    const readDoc = (): Promise<string> =>
      page.evaluate(() => {
        const doc = document.querySelector(".pair-doc");
        if (!doc) throw new Error("missing .pair-doc");
        const r = doc.getBoundingClientRect();
        const cs = getComputedStyle(doc);
        return `${Math.round(r.width)}:${Math.round(r.left)}:${cs.paddingLeft}:${cs.paddingRight}:${cs.paddingBottom}`;
      });
    const before = await readDoc();
    await page.evaluate(() => {
      document
        .getElementById("__pair_overlay_host__")
        ?.shadowRoot?.querySelector<HTMLButtonElement>(".dock .grip")
        ?.click();
    });
    await page.waitForTimeout(260);
    assert.equal(await readDoc(), before, `${spec.label}: fold shifted doc`);
    await page.evaluate(() => {
      document
        .getElementById("__pair_overlay_host__")
        ?.shadowRoot?.querySelector<HTMLElement>(".dock.min button, .dock.min")
        ?.click();
    });
    await page.waitForTimeout(260);
    assert.equal(await readDoc(), before, `${spec.label}: unfold shifted doc`);
  } finally {
    await ctx.close();
  }
}

async function countVisiblePins(page: Page): Promise<number> {
  return page.evaluate(() => {
    const sr = document.getElementById("__pair_overlay_host__")?.shadowRoot;
    if (!sr) return 0;
    return [...sr.querySelectorAll(".ov-pin, .mark-corner-trigger")].filter(
      (el) => {
        const r = el.getBoundingClientRect();
        return r.width > 0 && r.height > 0;
      },
    ).length;
  });
}

void test("multi-geometry overlay surfaces, visualViewport keyboard bounds, and dock stability", async () => {
  const { hubUrl, sessionId, close } = await setupHub();
  const browsers = {
    chromium: await chromium.launch(),
    webkit: await webkit.launch(),
  };

  try {
    const overviewUrl = `${hubUrl}/s/${sessionId}/p/overview`;
    for (const geo of GEOMETRIES) {
      await verifyGeometry(browsers[geo.engine], geo, overviewUrl);
    }
  } finally {
    await browsers.chromium.close();
    await browsers.webkit.close();
    await close();
  }
});

void test("Pair shell geometry-driven dock clearance, short-landscape drawer, and modal-aware PinsLayer", async () => {
  const { hubUrl, sessionId, close } = await setupHub();
  const browsers = {
    chromium: await chromium.launch(),
    webkit: await webkit.launch(),
  };

  try {
    const workUrl = `${hubUrl}/s/${sessionId}/work`;
    const overviewUrl = `${hubUrl}/s/${sessionId}/p/overview`;

    await verifyWorkDockNoPageShift(browsers.chromium, {
      label: "foldable-720x540",
      width: 720,
      height: 540,
      workUrl,
    });
    await verifyWorkDockNoPageShift(browsers.webkit, {
      label: "ipad-1024x768",
      width: 1024,
      height: 768,
      workUrl,
    });

    // Short landscape touch (844x390 WebKit) defaults sidebar rail to drawer mode
    const landscapeCtx = await browsers.webkit.newContext({
      viewport: { width: 844, height: 390 },
      hasTouch: true,
      isMobile: true,
    });
    try {
      const page = await landscapeCtx.newPage();
      await gotoOverlayPage(page, workUrl);
      const layout = await page.evaluate(() => {
        const rail = document.querySelector(".pair-rail");
        const doc = document.querySelector(".pair-doc");
        const railRect = rail?.getBoundingClientRect();
        const docRect = doc?.getBoundingClientRect();
        return {
          railHiddenOffCanvas: !railRect || railRect.right <= 2,
          docWidth: docRect?.width ?? 0,
          innerWidth: window.innerWidth,
        };
      });
      assert.equal(
        layout.railHiddenOffCanvas,
        true,
        `844x390 landscape should default rail to off-canvas drawer: ${JSON.stringify(layout)}`,
      );
      assert.ok(
        layout.docWidth >= layout.innerWidth * 0.85,
        `844x390 landscape doc should not be squeezed by rail: ${JSON.stringify(layout)}`,
      );
    } finally {
      await landscapeCtx.close();
    }

    // Modal-aware PinsLayer hides background pins behind <dialog:modal> and .pair-prop-menu
    const desktopCtx = await browsers.chromium.newContext({
      viewport: { width: 1280, height: 800 },
    });
    try {
      const page = await desktopCtx.newPage();
      // Sidebar unseen-page badge stays visible even when desktop sidebar is open,
      // and clears as each new page is visited
      await gotoOverlayPage(page, `${hubUrl}/s/${sessionId}/agreed`);
      const badgeBefore = await page.evaluate(() => {
        const sr = document.getElementById("__pair_overlay_host__")?.shadowRoot;
        const btn = sr?.querySelector('[data-act="action:pair-sidebar"]');
        return btn?.querySelector(".bell-cnt")?.textContent?.trim() ?? "";
      });
      assert.equal(
        badgeBefore,
        "2",
        `Expected sidebar dock badge "2" for two unseen pages, got "${badgeBefore}"`,
      );

      // Past-round view uses Unified Top-Edge Console with zero layout shift
      await gotoOverlayPage(page, `${hubUrl}/s/${sessionId}/r/1/p/overview`);
      const readHeadingTop = (): Promise<number> =>
        page.evaluate(
          () =>
            document.querySelector(".pair-doc h1")?.getBoundingClientRect()
              .top ?? -1,
        );
      const pastState = await page.evaluate(() => {
        const sr = document.getElementById("__pair_overlay_host__")?.shadowRoot;
        const tec = sr?.querySelector(".tec");
        return {
          hasBoxedBanner:
            document.querySelector(".pair-past-round-banner") !== null,
          hasLegacyPill: sr ? sr.querySelector(".status-pill") !== null : false,
          consoleText: tec ? (tec.textContent ?? "") : "",
        };
      });
      assert.equal(pastState.hasBoxedBanner, false);
      assert.equal(pastState.hasLegacyPill, false);
      assert.match(pastState.consoleText, /Round 1 · Read only/);
      assert.match(pastState.consoleText, /Round 2/);
      const baselineHeadingTop = await readHeadingTop();

      // Expanded single-run drawer renders one timeline, never clips, and never shifts page layout
      await fetch(`${hubUrl}/api/targets/${sessionId}/status`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          runId: "main",
          label: "Verification run",
          state: "running",
          text: "Checking a long status message that must wrap cleanly inside the Top-Edge Console without clipping past the border",
        }),
      });
      const toggleRunBtn = page.locator(
        '#__pair_overlay_host__ button[aria-label="Toggle run list"]',
      );
      await toggleRunBtn.waitFor({ state: "visible" });
      await toggleRunBtn.click();
      await page
        .locator("#__pair_overlay_host__ .tec-drawer")
        .waitFor({ state: "visible" });
      const drawerCheck = await page.evaluate(() => {
        const sr = document.getElementById("__pair_overlay_host__")?.shadowRoot;
        const drawer = sr?.querySelector(".tec-drawer");
        const tec = sr?.querySelector(".tec");
        const textEl = sr?.querySelector(".tec-tl-text");
        if (!sr || !drawer || !tec || !textEl) {
          return { timelineCount: 0, scrollOverflow: 99, textClipsRight: true };
        }
        return {
          timelineCount: sr.querySelectorAll(".tec-tl").length,
          scrollOverflow: drawer.scrollWidth - drawer.clientWidth,
          textClipsRight:
            textEl.getBoundingClientRect().right >
            tec.getBoundingClientRect().right + 1,
        };
      });
      assert.equal(drawerCheck.timelineCount, 1);
      assert.ok(drawerCheck.scrollOverflow <= 1);
      assert.equal(drawerCheck.textClipsRight, false);
      assert.equal(await readHeadingTop(), baselineHeadingTop);
      await fetch(`${hubUrl}/api/targets/${sessionId}/status`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ runId: "main", state: "done", text: "Done" }),
      });

      // Ceiling retract and expand never shift host page layout
      await page
        .locator(
          '#__pair_overlay_host__ button[aria-label="Retract status console"]',
        )
        .click();
      await waitSettle(page, 100);
      await page
        .locator("#__pair_overlay_host__ .tec.is-tucked")
        .waitFor({ state: "visible" });
      assert.equal(await readHeadingTop(), baselineHeadingTop);
      await page
        .locator(
          '#__pair_overlay_host__ button[aria-label="Expand status console"]',
        )
        .click();
      await waitSettle(page, 100);
      await page
        .locator("#__pair_overlay_host__ .tec:not(.is-tucked)")
        .waitFor({ state: "visible" });
      assert.equal(await readHeadingTop(), baselineHeadingTop);

      await gotoOverlayPage(page, overviewUrl);
      const initialPins = await countVisiblePins(page);
      assert.ok(
        initialPins >= 1,
        `Expected visible pins on overview, got ${initialPins}`,
      );

      // Nested Pair artifact iframe must not double-mount a second overlay host
      const frame = page.frameLocator("#geo-embedded-frame");
      await frame.locator("#inner-proto").waitFor({ state: "visible" });
      await waitSettle(page, 160);
      assert.equal(
        await frame.locator("#__pair_overlay_host__").count(),
        0,
        "Embedded Pair artifact iframe must not double-mount #__pair_overlay_host__",
      );

      await page.evaluate(() => {
        const dlg = document.getElementById("geo-native-modal");
        if (dlg instanceof HTMLDialogElement) dlg.showModal();
      });
      await waitSettle(page, 140);
      assert.equal(
        await countVisiblePins(page),
        0,
        "Background pins must be hidden while native showModal() dialog is open",
      );

      await page.evaluate(() => {
        const dlg = document.getElementById("geo-native-modal");
        if (dlg instanceof HTMLDialogElement) dlg.close();
      });
      await waitSettle(page, 140);
      assert.ok(
        (await countVisiblePins(page)) >= 1,
        "Pins must reappear after native dialog closes",
      );

      await gotoOverlayPage(page, workUrl);
      const proposedTab = page.locator('[data-work-tab-btn="proposed"]');
      await proposedTab.click();
      await waitSettle(page, 120);
      const workPins = await countVisiblePins(page);
      assert.ok(workPins >= 1, `Expected visible pin on Work, got ${workPins}`);

      await page.click('[data-proposal-menu-toggle="1"]');
      await waitSettle(page, 140);
      assert.equal(
        await countVisiblePins(page),
        0,
        "Background pins must be hidden while .pair-prop-menu is open",
      );

      await page.keyboard.press("Escape");
      await waitSettle(page, 140);
      assert.ok(
        (await countVisiblePins(page)) >= 1,
        "Pins must reappear after .pair-prop-menu closes",
      );
    } finally {
      await desktopCtx.close();
    }
  } finally {
    await browsers.chromium.close();
    await browsers.webkit.close();
    await close();
  }
});
