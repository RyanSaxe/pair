import type { BrowserContextOptions, Locator, Page } from "playwright-core";
import { createToolHandlers } from "../../packages/mcp/src/index.ts";
import type { PairServerHandle } from "../../packages/server/src/index.ts";
import { makeLiveLease } from "../helpers/hub.ts";
import { waitForFrames } from "./surface-settled.ts";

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
