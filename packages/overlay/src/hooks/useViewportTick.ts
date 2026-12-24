/**
 * Re-triggers layout measurements on window resize, external host DOM changes,
 * optional inner/page scroll, and active host CSS/WAAPI layout animations so
 * anchored marks track moving elements smoothly with zero CPU at rest.
 */
import { useEffect, useState } from "react";
import { OVERLAY_HOST_ID } from "../lib/dom.ts";
import { prefersReducedMotion } from "./surfaceMotion.ts";

function isSafeProbe(node: Node): boolean {
  return node instanceof Element && node.hasAttribute("data-pair-safe-probe");
}

function isExternalMutation(
  rec: MutationRecord,
  host: HTMLElement | null,
): boolean {
  if ((host && host.contains(rec.target)) || isSafeProbe(rec.target)) {
    return false;
  }
  if (rec.type !== "childList") return true;
  const nodes = [...rec.addedNodes, ...rec.removedNodes];
  return nodes.length === 0 || nodes.some((n) => !isSafeProbe(n));
}

function createMotionTicker(onTick: () => void) {
  let rafId: number | null = null;
  let trackUntil = 0;
  let spanStart = 0;
  let lastH = 0;
  const step = (now: number): void => {
    rafId = null;
    onTick();
    const bodyH = document.body?.scrollHeight ?? 0;
    if (lastH > 0 && bodyH !== lastH) {
      trackUntil = Math.max(trackUntil, now + 180);
    }
    lastH = bodyH;
    if (now < trackUntil && now - spanStart < 1500) {
      rafId = window.requestAnimationFrame(step);
    } else {
      trackUntil = 0;
      spanStart = 0;
      lastH = 0;
    }
  };
  const bumpOnce = (): void => {
    if (rafId === null) rafId = window.requestAnimationFrame(step);
  };
  const pulseMotion = (durationMs = 320): void => {
    if (prefersReducedMotion()) {
      bumpOnce();
      return;
    }
    const now = performance.now();
    if (spanStart === 0 || now >= trackUntil) {
      spanStart = now;
      lastH = document.body?.scrollHeight ?? 0;
    }
    trackUntil = Math.max(trackUntil, now + durationMs);
    bumpOnce();
  };
  const stop = (): void => {
    trackUntil = 0;
    spanStart = 0;
    lastH = 0;
    if (rafId !== null) {
      window.cancelAnimationFrame(rafId);
      rafId = null;
    }
  };
  return { bumpOnce, pulseMotion, stop };
}

function attachMotionListeners(
  host: HTMLElement | null,
  ticker: ReturnType<typeof createMotionTicker>,
): () => void {
  const fromHost = (ev: Event): boolean =>
    host !== null && ev.target instanceof Node && host.contains(ev.target);
  const onInteract = (ev: Event): void => {
    if (!fromHost(ev)) ticker.pulseMotion();
  };
  const onFinish = (ev: Event): void => {
    if (!fromHost(ev)) ticker.bumpOnce();
  };
  const listeners: ReadonlyArray<readonly [string, (ev: Event) => void]> = [
    ["click", onInteract],
    ["transitionrun", onInteract],
    ["animationstart", onInteract],
    ["transitionend", onFinish],
    ["animationend", onFinish],
  ];
  for (const [name, fn] of listeners) {
    document.addEventListener(name, fn, true);
  }
  return (): void => {
    for (const [name, fn] of listeners) {
      document.removeEventListener(name, fn, true);
    }
  };
}

function attachWatchers(
  host: HTMLElement | null,
  ticker: ReturnType<typeof createMotionTicker>,
  trackMotion: boolean,
): () => void {
  const rootObs =
    typeof MutationObserver === "undefined"
      ? null
      : new MutationObserver(ticker.bumpOnce);
  rootObs?.observe(document.documentElement, {
    attributes: true,
    attributeFilter: ["style", "data-page-full", "data-edge-drag"],
  });
  const resizeObs =
    typeof ResizeObserver === "undefined"
      ? null
      : new ResizeObserver(ticker.bumpOnce);
  if (resizeObs && document.body) {
    for (const child of document.body.children) {
      if (child instanceof HTMLElement && child.id !== OVERLAY_HOST_ID) {
        resizeObs.observe(child);
      }
    }
  }
  const detachMotion = trackMotion ? attachMotionListeners(host, ticker) : null;
  return (): void => {
    rootObs?.disconnect();
    resizeObs?.disconnect();
    detachMotion?.();
  };
}

export function useViewportTick(
  enabled: boolean,
  options?: {
    trackPageScroll?: boolean;
    trackInnerScroll?: boolean;
    trackMotion?: boolean;
  },
): number {
  const trackPageScroll = options?.trackPageScroll ?? false;
  const trackInnerScroll = options?.trackInnerScroll ?? true;
  const trackMotion = options?.trackMotion ?? false;
  const [tick, setTick] = useState(0);

  useEffect(() => {
    if (!enabled) return undefined;
    const ticker = createMotionTicker(() => setTick((prev) => prev + 1));
    const onScroll = (event: Event): void => {
      const target = event.target;
      const isInner =
        target instanceof Element &&
        target !== document.documentElement &&
        target !== document.body;
      if (trackPageScroll || (trackInnerScroll && isInner)) ticker.bumpOnce();
    };
    const host = document.getElementById(OVERLAY_HOST_ID);
    const observer = new MutationObserver((records) => {
      if (!records.some((r) => isExternalMutation(r, host))) return;
      if (trackMotion) ticker.pulseMotion();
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
    const detach = attachWatchers(host, ticker, trackMotion);
    window.addEventListener("scroll", onScroll, {
      passive: true,
      capture: true,
    });
    window.addEventListener("resize", ticker.bumpOnce, { passive: true });
    return (): void => {
      detach();
      observer.disconnect();
      ticker.stop();
      window.removeEventListener("scroll", onScroll, true);
      window.removeEventListener("resize", ticker.bumpOnce);
    };
  }, [enabled, trackPageScroll, trackInnerScroll, trackMotion]);

  return tick;
}
