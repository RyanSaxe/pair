import type {
  BrowserContext,
  BrowserContextOptions,
  Locator,
  Page,
} from "playwright-core";
import { createToolHandlers } from "../../packages/mcp/src/index.ts";
import type { PairServerHandle } from "../../packages/server/src/index.ts";
import { makeLiveLease } from "../helpers/hub.ts";
import { waitForFrames } from "./surface-settled.ts";
import { waitOverlaySettled } from "./test-hub.ts";

export const CONSOLE = ".tec";
export const SHEET = ".sheet.cw";
export const SEARCH_INPUT = ".cw-q input";
export const MOBILE_WEBKIT_OPTS: BrowserContextOptions = {
  viewport: { width: 390, height: 844 },
  hasTouch: true,
  isMobile: true,
};
export const DESKTOP_CHROMIUM_OPTS: BrowserContextOptions = {
  viewport: { width: 1280, height: 800 },
};

export const show = (loc: Locator, timeout = 10_000): Promise<void> =>
  loc.waitFor({ state: "visible", timeout });

export const gone = (loc: Locator, timeout = 5_000): Promise<void> =>
  loc.waitFor({ state: "detached", timeout });

export function countHeightSteps(heights: readonly number[]): number {
  let steps = 0;
  for (let i = 1; i < heights.length; i += 1) {
    if (Math.abs((heights[i] ?? 0) - (heights[i - 1] ?? 0)) > 0.25) steps += 1;
  }
  return steps;
}

export async function settleFiniteOverlay(page: Page): Promise<void> {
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

export async function seedPairSession(
  hub: PairServerHandle,
  opts: {
    readonly id: string;
    readonly title: string;
    readonly pages: readonly {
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
    pages: [...opts.pages],
  });
  return tools;
}

export async function installVVShim(context: BrowserContext): Promise<void> {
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

export async function dispatchSimulatedVV(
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
}

export async function setSimulatedVV(
  page: Page,
  vv: { readonly height: number; readonly offsetTop?: number } | null,
): Promise<void> {
  await dispatchSimulatedVV(page, vv);
  await waitOverlaySettled(page);
}

export interface HandoffMotionTrace {
  readonly sawSlideEdgeAttr: boolean;
  readonly maxAbsTranslateX: number;
  readonly sawFadeOrScale: boolean;
}

export async function recordHandoffMotion(
  page: Page,
  act: () => Promise<void>,
): Promise<HandoffMotionTrace> {
  const probe = page.evaluate(
    () =>
      new Promise<HandoffMotionTrace>((resolve) => {
        const sr = document.getElementById("__pair_overlay_host__")?.shadowRoot;
        let sawSlideEdgeAttr = false;
        let maxAbsTranslateX = 0;
        let sawFadeOrScale = false;
        let done = false;
        const recordFadeOrScaleAnim = (el: Element): void => {
          const matched = el
            .getAnimations()
            .some(
              (a) =>
                a.effect instanceof KeyframeEffect &&
                a.effect
                  .getKeyframes()
                  .some(
                    (kf) =>
                      (kf.opacity !== undefined && Number(kf.opacity) < 0.99) ||
                      (typeof kf.transform === "string" &&
                        /scale\(|translateY\(/i.test(kf.transform)),
                  ),
            );
          if (matched) sawFadeOrScale = true;
        };
        const inspect = (): void => {
          if (!sr) return;
          for (const el of sr.querySelectorAll(".ov-stage, .ov-surface")) {
            if (el.hasAttribute("data-slide-edge")) sawSlideEdgeAttr = true;
            if (!el.classList.contains("ov-surface")) continue;
            recordFadeOrScaleAnim(el);
            const cs = getComputedStyle(el);
            if (Number.parseFloat(cs.opacity) < 0.99) sawFadeOrScale = true;
            if (cs.transform === "none") continue;
            const m = new DOMMatrixReadOnly(cs.transform);
            maxAbsTranslateX = Math.max(maxAbsTranslateX, Math.abs(m.m41));
            if (Math.abs(m.a - 1) > 0.002 || Math.abs(m.m42) > 0.5) {
              sawFadeOrScale = true;
            }
          }
        };
        const observer = sr ? new MutationObserver(inspect) : null;
        if (sr && observer) {
          observer.observe(sr, {
            subtree: true,
            childList: true,
            attributes: true,
            attributeFilter: ["data-slide-edge", "data-phase", "data-closing"],
          });
        }
        const tick = (): void => {
          if (done) return;
          inspect();
          requestAnimationFrame(tick);
        };
        requestAnimationFrame(tick);
        window.setTimeout(() => {
          done = true;
          observer?.disconnect();
          resolve({ sawSlideEdgeAttr, maxAbsTranslateX, sawFadeOrScale });
        }, 420);
      }),
  );
  await act();
  return probe;
}
