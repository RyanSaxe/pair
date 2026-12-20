/**
 * Re-triggers layout measurements on window resize, external host DOM changes
 * (such as async TSX mounts or Wrap toggles), inner container scroll, and
 * optional page scroll or visualViewport resize (keyboard open/close).
 */
import { useEffect, useState } from "react";

export interface ViewportTickOptions {
  trackPageScroll?: boolean;
  trackVisualViewport?: boolean;
}

export function useViewportTick(
  enabled: boolean,
  options?: ViewportTickOptions,
): number {
  const trackPageScroll = options?.trackPageScroll ?? false;
  const trackVisualViewport = options?.trackVisualViewport ?? false;
  const [tick, setTick] = useState(0);

  useEffect(() => {
    if (!enabled) return undefined;
    let rafId: number | null = null;
    const scheduleBump = (): void => {
      if (rafId !== null) return;
      rafId = window.requestAnimationFrame(() => {
        rafId = null;
        setTick((prev) => prev + 1);
      });
    };
    const onScroll = (event: Event): void => {
      if (trackPageScroll) {
        scheduleBump();
        return;
      }
      const target = event.target;
      if (
        target instanceof Element &&
        target !== document.documentElement &&
        target !== document.body
      ) {
        scheduleBump();
      }
    };
    const host = document.getElementById("__pair_overlay_host__");
    const observer = new MutationObserver((records) => {
      const hasExternal = records.some(
        (rec) => !host || !host.contains(rec.target),
      );
      if (hasExternal) scheduleBump();
    });
    if (document.body) {
      observer.observe(document.body, {
        childList: true,
        subtree: true,
        attributes: true,
        attributeFilter: [
          "data-wrap",
          "aria-selected",
          "open",
          "hidden",
          "style",
          "class",
          "aria-hidden",
        ],
      });
    }
    const vv = trackVisualViewport ? window.visualViewport : null;
    const onVisualScroll = (): void => {
      if (vv && window.innerHeight - vv.height > 100) {
        scheduleBump();
      }
    };
    window.addEventListener("scroll", onScroll, {
      passive: true,
      capture: true,
    });
    window.addEventListener("resize", scheduleBump, { passive: true });
    vv?.addEventListener("resize", scheduleBump, { passive: true });
    vv?.addEventListener("scroll", onVisualScroll, { passive: true });
    return (): void => {
      observer.disconnect();
      if (rafId !== null) window.cancelAnimationFrame(rafId);
      window.removeEventListener("scroll", onScroll, true);
      window.removeEventListener("resize", scheduleBump);
      vv?.removeEventListener("resize", scheduleBump);
      vv?.removeEventListener("scroll", onVisualScroll);
    };
  }, [enabled, trackPageScroll, trackVisualViewport]);

  return tick;
}
