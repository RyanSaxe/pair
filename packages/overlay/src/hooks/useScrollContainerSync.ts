/**
 * Synchronizes an overlay mark group to a scroll container using WAAPI
 * ScrollTimeline (0-frame GPU compositor sync across Shadow DOM with zero host
 * DOM/CSS mutation) when available, falling back cleanly to passive scroll
 * transforms plus a quiet scroll-fade on browsers without ScrollTimeline.
 */
import type { RefObject } from "react";
import { useEffect, useLayoutEffect, useRef } from "react";

interface ScrollTimelineOptions {
  source: Element;
  axis: "x" | "y" | "block" | "inline";
}

type ScrollTimelineCtor = new (
  options: ScrollTimelineOptions,
) => AnimationTimeline;

declare global {
  interface Window {
    ScrollTimeline?: ScrollTimelineCtor;
  }
}

const FALLBACK_SETTLE_MS = 140;

export function supportsScrollTimeline(): boolean {
  if (typeof window === "undefined" || typeof Element === "undefined") {
    return false;
  }
  return (
    typeof window.ScrollTimeline === "function" &&
    typeof Element.prototype.animate === "function"
  );
}

function createAxisAnimation(opts: {
  readonly el: HTMLElement;
  readonly source: Element;
  readonly axis: "x" | "y";
  readonly maxScroll: number;
}): Animation | null {
  const { el, source, axis, maxScroll } = opts;
  if (maxScroll <= 0) {
    el.style.transform = "translate3d(0px, 0px, 0px)";
    return null;
  }
  const Ctor = window.ScrollTimeline;
  if (typeof Ctor !== "function") return null;
  const endTransform =
    axis === "y"
      ? `translate3d(0px, ${-maxScroll}px, 0px)`
      : `translate3d(${-maxScroll}px, 0px, 0px)`;
  try {
    el.style.transform = "";
    return el.animate(
      [
        { transform: "translate3d(0px, 0px, 0px)" },
        { transform: endTransform },
      ],
      {
        timeline: new Ctor({ source, axis }),
        fill: "both",
      },
    );
  } catch {
    return null;
  }
}

function readMaxScroll(source: Element): { maxX: number; maxY: number } {
  return {
    maxX: Math.max(0, Math.round(source.scrollWidth - source.clientWidth)),
    maxY: Math.max(0, Math.round(source.scrollHeight - source.clientHeight)),
  };
}

function attachScrollTimelines(opts: {
  readonly source: Element;
  readonly yEl: HTMLElement;
  readonly xEl: HTMLElement;
}): { readonly sync: () => void; readonly cleanup: () => void } {
  const { source, yEl, xEl } = opts;
  let animY: Animation | null = null;
  let animX: Animation | null = null;
  let lastMaxY = -1;
  let lastMaxX = -1;

  const sync = (): void => {
    const { maxX, maxY } = readMaxScroll(source);
    if (maxY !== lastMaxY) {
      animY?.cancel();
      animY = createAxisAnimation({
        el: yEl,
        source,
        axis: "y",
        maxScroll: maxY,
      });
      lastMaxY = maxY;
    }
    if (maxX !== lastMaxX) {
      animX?.cancel();
      animX = createAxisAnimation({
        el: xEl,
        source,
        axis: "x",
        maxScroll: maxX,
      });
      lastMaxX = maxX;
    }
  };

  sync();
  const ro =
    typeof ResizeObserver === "undefined" ? null : new ResizeObserver(sync);
  ro?.observe(source);
  const isDocRoot =
    source === document.scrollingElement || source === document.documentElement;
  const contentChild = isDocRoot ? document.body : source.firstElementChild;
  if (contentChild) ro?.observe(contentChild);
  window.addEventListener("resize", sync, { passive: true });
  return {
    sync,
    cleanup: (): void => {
      ro?.disconnect();
      window.removeEventListener("resize", sync);
      animY?.cancel();
      animX?.cancel();
    },
  };
}

function attachScrollFallback(opts: {
  readonly source: Element;
  readonly yEl: HTMLElement;
  readonly clipEl: HTMLDivElement | null;
  readonly fadeOnFallback: boolean;
}): () => void {
  const { source, yEl, clipEl, fadeOnFallback } = opts;
  let settleTimer: number | null = null;
  const syncFallback = (): void => {
    yEl.style.transform = `translate3d(${-source.scrollLeft}px, ${-source.scrollTop}px, 0px)`;
    if (!fadeOnFallback || !clipEl) return;
    clipEl.dataset.scrolling = "true";
    if (settleTimer !== null) window.clearTimeout(settleTimer);
    settleTimer = window.setTimeout(() => {
      settleTimer = null;
      delete clipEl.dataset.scrolling;
    }, FALLBACK_SETTLE_MS);
  };

  syncFallback();
  const isDocRoot =
    source === document.scrollingElement || source === document.documentElement;
  const eventTarget: EventTarget = isDocRoot ? window : source;
  eventTarget.addEventListener("scroll", syncFallback, { passive: true });
  return (): void => {
    eventTarget.removeEventListener("scroll", syncFallback);
    if (settleTimer !== null) window.clearTimeout(settleTimer);
    if (clipEl) delete clipEl.dataset.scrolling;
  };
}

export function useScrollContainerSync(opts: {
  readonly source: Element | null;
  readonly clipRef: RefObject<HTMLDivElement | null>;
  readonly groupYRef: RefObject<HTMLDivElement | null>;
  readonly groupXRef: RefObject<HTMLDivElement | null>;
  readonly fadeOnFallback?: boolean;
}): void {
  const { source, clipRef, groupYRef, groupXRef, fadeOnFallback = true } = opts;
  const syncRef = useRef<(() => void) | null>(null);

  useLayoutEffect(() => {
    if (!source) return;
    if (supportsScrollTimeline()) {
      syncRef.current?.();
      return;
    }
    const yEl = groupYRef.current;
    if (yEl) {
      yEl.style.transform = `translate3d(${-source.scrollLeft}px, ${-source.scrollTop}px, 0px)`;
    }
  });

  useEffect(() => {
    if (!source) return undefined;
    const yEl = groupYRef.current;
    const xEl = groupXRef.current;
    const clipEl = clipRef.current;
    if (!yEl || !xEl) return undefined;

    if (supportsScrollTimeline()) {
      const handle = attachScrollTimelines({ source, yEl, xEl });
      syncRef.current = handle.sync;
      return (): void => {
        syncRef.current = null;
        handle.cleanup();
      };
    }

    return attachScrollFallback({ source, yEl, clipEl, fadeOnFallback });
  }, [source, clipRef, groupYRef, groupXRef, fadeOnFallback]);
}
