import type { Locator } from "playwright-core";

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
