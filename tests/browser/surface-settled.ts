import type { Locator, Page } from "playwright-core";

/**
 * Resolves once an overlay surface has finished opening and nothing on it is
 * still animating, so its box can be measured at rest.
 */
export async function waitForSurfaceSettled(surface: Locator): Promise<void> {
  await surface.evaluate(async (el) => {
    while (el.getAttribute("data-phase") !== "open") {
      await new Promise((resolve) => requestAnimationFrame(resolve));
    }
    await new Promise((resolve) => requestAnimationFrame(resolve));
    await Promise.allSettled(el.getAnimations().map((a) => a.finished));
  });
}

/** Resolves after `count` consecutive browser animation frames. */
export async function waitForFrames(page: Page, count = 2): Promise<void> {
  await page.evaluate(async (frames) => {
    for (let i = 0; i < frames; i += 1) {
      await new Promise((resolve) => requestAnimationFrame(resolve));
    }
  }, count);
}

/** Resolves once `window.innerWidth/innerHeight` reflect a viewport resize. */
export async function waitForViewportSize(
  page: Page,
  width: number,
  height: number,
): Promise<void> {
  await page.waitForFunction(
    (size) =>
      window.innerWidth === size.width && window.innerHeight === size.height,
    { width, height },
  );
  await waitForFrames(page, 2);
}
