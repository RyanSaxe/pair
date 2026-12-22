/**
 * Re-triggers layout measurements on window resize, external host DOM changes
 * (such as async TSX mounts or Wrap toggles), optional inner/page scroll, and
 * active host CSS/WAAPI layout animations so anchored marks track moving
 * elements smoothly at 60fps across arbitrary HTML with zero CPU at rest.
 * visualViewport tracking is owned centrally by `viewport.ts`.
 */
import { useEffect, useState } from "react";
import { prefersReducedMotion } from "./usePresencePhase.ts";

export interface ViewportTickOptions {
  trackPageScroll?: boolean;
  trackInnerScroll?: boolean;
  trackMotion?: boolean;
}

const MOTION_BURST_MS = 320;
const MOTION_EXTEND_MS = 180;
const MAX_MOTION_SPAN_MS = 1500;

function isInnerScrollEvent(event: Event): boolean {
  const target = event.target;
  return (
    target instanceof Element &&
    target !== document.documentElement &&
    target !== document.body
  );
}

function isSafeProbeNode(node: Node): boolean {
  return node instanceof Element && node.hasAttribute("data-pair-safe-probe");
}

function isHostOverlayEvent(event: Event, host: HTMLElement | null): boolean {
  if (!host) return false;
  const target = event.target;
  return target instanceof Node && host.contains(target);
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

function createMotionTicker(onTick: () => void): {
  readonly bumpOnce: () => void;
  readonly pulseMotion: (durationMs?: number, resetSpan?: boolean) => void;
  readonly stop: () => void;
} {
  let rafId: number | null = null;
  let trackUntilMs = 0;
  let spanStartMs = 0;
  let lastBodyHeight = 0;

  const step = (now: number): void => {
    rafId = null;
    onTick();
    const bodyHeight = document.body?.scrollHeight ?? 0;
    if (lastBodyHeight > 0 && bodyHeight !== lastBodyHeight) {
      trackUntilMs = Math.max(trackUntilMs, now + MOTION_EXTEND_MS);
    }
    lastBodyHeight = bodyHeight;
    if (now < trackUntilMs && now - spanStartMs < MAX_MOTION_SPAN_MS) {
      rafId = window.requestAnimationFrame(step);
    } else {
      trackUntilMs = 0;
      spanStartMs = 0;
      lastBodyHeight = 0;
    }
  };

  const ensureScheduled = (): void => {
    if (rafId !== null) return;
    rafId = window.requestAnimationFrame(step);
  };

  const bumpOnce = (): void => {
    ensureScheduled();
  };

  const pulseMotion = (
    durationMs = MOTION_BURST_MS,
    resetSpan = true,
  ): void => {
    if (prefersReducedMotion()) {
      ensureScheduled();
      return;
    }
    const now = performance.now();
    if (resetSpan || spanStartMs === 0 || now >= trackUntilMs) {
      spanStartMs = now;
      lastBodyHeight = document.body?.scrollHeight ?? 0;
    }
    trackUntilMs = Math.max(trackUntilMs, now + durationMs);
    ensureScheduled();
  };

  const stop = (): void => {
    trackUntilMs = 0;
    spanStartMs = 0;
    lastBodyHeight = 0;
    if (rafId !== null) {
      window.cancelAnimationFrame(rafId);
      rafId = null;
    }
  };

  return { bumpOnce, pulseMotion, stop };
}

function attachMotionWatchers(
  host: HTMLElement | null,
  ticker: ReturnType<typeof createMotionTicker>,
): () => void {
  const onHostInteraction = (event: Event): void => {
    if (isHostOverlayEvent(event, host)) return;
    ticker.pulseMotion(MOTION_BURST_MS, true);
  };
  const onTransitionFinish = (event: Event): void => {
    if (isHostOverlayEvent(event, host)) return;
    ticker.bumpOnce();
  };

  document.addEventListener("click", onHostInteraction, true);
  document.addEventListener("transitionrun", onHostInteraction, true);
  document.addEventListener("animationstart", onHostInteraction, true);
  document.addEventListener("transitionend", onTransitionFinish, true);
  document.addEventListener("animationend", onTransitionFinish, true);
  return (): void => {
    document.removeEventListener("click", onHostInteraction, true);
    document.removeEventListener("transitionrun", onHostInteraction, true);
    document.removeEventListener("animationstart", onHostInteraction, true);
    document.removeEventListener("transitionend", onTransitionFinish, true);
    document.removeEventListener("animationend", onTransitionFinish, true);
  };
}

function attachRootLayoutWatchers(
  ticker: ReturnType<typeof createMotionTicker>,
): () => void {
  const rootObserver =
    typeof MutationObserver === "undefined"
      ? null
      : new MutationObserver(() => ticker.bumpOnce());
  rootObserver?.observe(document.documentElement, {
    attributes: true,
    attributeFilter: ["style", "data-page-full", "data-edge-drag"],
  });
  const resizeObserver =
    typeof ResizeObserver === "undefined"
      ? null
      : new ResizeObserver(() => ticker.bumpOnce());
  if (resizeObserver && document.body) {
    // Observe direct host layout containers (such as .pair-app) rather than
    // document.body itself so deeper Shadow DOM ResizeObservers never trigger
    // WebKit's depth-check loop error when body height shifts.
    for (const child of document.body.children) {
      if (
        child instanceof HTMLElement &&
        child.id !== "__pair_overlay_host__"
      ) {
        resizeObserver.observe(child);
      }
    }
  }
  return (): void => {
    rootObserver?.disconnect();
    resizeObserver?.disconnect();
  };
}

export function useViewportTick(
  enabled: boolean,
  options?: ViewportTickOptions,
): number {
  const trackPageScroll = options?.trackPageScroll ?? false;
  const trackInnerScroll = options?.trackInnerScroll ?? true;
  const trackMotion = options?.trackMotion ?? false;
  const [tick, setTick] = useState(0);

  useEffect(() => {
    if (!enabled) return undefined;
    const ticker = createMotionTicker(() => setTick((prev) => prev + 1));
    const onScroll = (event: Event): void => {
      if (trackPageScroll || (trackInnerScroll && isInnerScrollEvent(event))) {
        ticker.bumpOnce();
      }
    };
    const host = document.getElementById("__pair_overlay_host__");
    const observer = new MutationObserver((records) => {
      if (!records.some((rec) => isExternalMutation(rec, host))) return;
      if (trackMotion) ticker.pulseMotion(MOTION_BURST_MS, true);
      else ticker.bumpOnce();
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
    const detachRootLayout = attachRootLayoutWatchers(ticker);
    const detachMotion = trackMotion
      ? attachMotionWatchers(host, ticker)
      : null;
    window.addEventListener("scroll", onScroll, {
      passive: true,
      capture: true,
    });
    window.addEventListener("resize", ticker.bumpOnce, { passive: true });
    return (): void => {
      detachRootLayout();
      detachMotion?.();
      observer.disconnect();
      ticker.stop();
      window.removeEventListener("scroll", onScroll, true);
      window.removeEventListener("resize", ticker.bumpOnce);
    };
  }, [enabled, trackPageScroll, trackInnerScroll, trackMotion]);

  return tick;
}
