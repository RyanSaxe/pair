/**
 * Re-triggers layout measurements on window resize, external host DOM changes
 * (such as async TSX mounts or Wrap toggles), inner container scroll, and
 * optional page scroll or visualViewport resize (keyboard open/close).
 */
import { useEffect, useState } from "react";

export interface ViewportTickOptions {
  trackPageScroll?: boolean;
  trackInnerScroll?: boolean;
  trackVisualViewport?: boolean;
}

function isInnerScrollEvent(event: Event): boolean {
  const target = event.target;
  return (
    target instanceof Element &&
    target !== document.documentElement &&
    target !== document.body
  );
}

function attachVisualViewportListeners(
  host: HTMLElement | null,
  scheduleBump: () => void,
): () => void {
  const vv = window.visualViewport;
  const focusTimers: number[] = [];
  let lastOffsetTop = vv?.offsetTop ?? 0;
  const onVisualScroll = (): void => {
    if (!vv) return;
    const nextOffsetTop = vv.offsetTop;
    const offsetChanged = Math.abs(nextOffsetTop - lastOffsetTop) > 1;
    lastOffsetTop = nextOffsetTop;
    if (
      window.innerHeight - vv.height > 100 ||
      nextOffsetTop > 1 ||
      offsetChanged
    ) {
      scheduleBump();
    }
  };
  const onOverlayFocusChange = (event: Event): void => {
    const target = event.target;
    if (
      !(target instanceof HTMLTextAreaElement) &&
      !(target instanceof HTMLInputElement)
    ) {
      return;
    }
    scheduleBump();
    focusTimers.push(window.setTimeout(scheduleBump, 60));
    focusTimers.push(window.setTimeout(scheduleBump, 180));
    focusTimers.push(window.setTimeout(scheduleBump, 380));
  };
  vv?.addEventListener("resize", scheduleBump, { passive: true });
  vv?.addEventListener("scroll", onVisualScroll, { passive: true });
  const shadowRoot = host?.shadowRoot ?? null;
  shadowRoot?.addEventListener("focusin", onOverlayFocusChange);
  shadowRoot?.addEventListener("focusout", onOverlayFocusChange);
  return (): void => {
    for (const timer of focusTimers) window.clearTimeout(timer);
    vv?.removeEventListener("resize", scheduleBump);
    vv?.removeEventListener("scroll", onVisualScroll);
    shadowRoot?.removeEventListener("focusin", onOverlayFocusChange);
    shadowRoot?.removeEventListener("focusout", onOverlayFocusChange);
  };
}

function isSafeProbeNode(node: Node): boolean {
  return node instanceof Element && node.hasAttribute("data-pair-safe-probe");
}

function isExternalMutation(
  rec: MutationRecord,
  host: HTMLElement | null,
): boolean {
  if (host && host.contains(rec.target)) return false;
  if (isSafeProbeNode(rec.target)) return false;
  if (rec.type === "childList") {
    let sawNode = false;
    for (const node of rec.addedNodes) {
      sawNode = true;
      if (!isSafeProbeNode(node)) return true;
    }
    for (const node of rec.removedNodes) {
      sawNode = true;
      if (!isSafeProbeNode(node)) return true;
    }
    if (sawNode) return false;
  }
  return true;
}

export function useViewportTick(
  enabled: boolean,
  options?: ViewportTickOptions,
): number {
  const trackPageScroll = options?.trackPageScroll ?? false;
  const trackInnerScroll = options?.trackInnerScroll ?? true;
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
      if (trackPageScroll || (trackInnerScroll && isInnerScrollEvent(event))) {
        scheduleBump();
      }
    };
    const host = document.getElementById("__pair_overlay_host__");
    const observer = new MutationObserver((records) => {
      if (records.some((rec) => isExternalMutation(rec, host))) {
        scheduleBump();
      }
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
    window.addEventListener("scroll", onScroll, {
      passive: true,
      capture: true,
    });
    window.addEventListener("resize", scheduleBump, { passive: true });
    const detachVv = trackVisualViewport
      ? attachVisualViewportListeners(host, scheduleBump)
      : undefined;
    return (): void => {
      observer.disconnect();
      if (rafId !== null) window.cancelAnimationFrame(rafId);
      window.removeEventListener("scroll", onScroll, true);
      window.removeEventListener("resize", scheduleBump);
      detachVv?.();
    };
  }, [enabled, trackPageScroll, trackInnerScroll, trackVisualViewport]);

  return tick;
}
