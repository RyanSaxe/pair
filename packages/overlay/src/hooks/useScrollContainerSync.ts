/**
 * Synchronizes an overlay mark group to a scroll container using WAAPI
 * ScrollTimeline (0-frame GPU compositor sync) when available, falling back
 * to passive scroll transforms plus a quiet scroll-fade.
 */
import { useEffect, useLayoutEffect, useRef, type RefObject } from "react";

type ScrollTimelineCtor = new (opts: {
  source: Element;
  axis: "x" | "y" | "block" | "inline";
}) => AnimationTimeline;

declare global {
  interface Window {
    ScrollTimeline?: ScrollTimelineCtor;
  }
}

function supportsScrollTimeline(): boolean {
  return (
    typeof window !== "undefined" &&
    typeof Element !== "undefined" &&
    typeof window.ScrollTimeline === "function" &&
    typeof Element.prototype.animate === "function"
  );
}

function createAxisAnimation(opts: {
  el: HTMLElement;
  source: Element;
  axis: "x" | "y";
  maxScroll: number;
}): Animation | null {
  const { el, source, axis, maxScroll } = opts;
  if (maxScroll <= 0) {
    el.style.transform = "translate3d(0px, 0px, 0px)";
    return null;
  }
  const Ctor = window.ScrollTimeline;
  if (typeof Ctor !== "function") return null;
  const end =
    axis === "y"
      ? `translate3d(0px, ${-maxScroll}px, 0px)`
      : `translate3d(${-maxScroll}px, 0px, 0px)`;
  try {
    el.style.transform = "";
    return el.animate(
      [{ transform: "translate3d(0px, 0px, 0px)" }, { transform: end }],
      { timeline: new Ctor({ source, axis }), fill: "both" },
    );
  } catch {
    return null;
  }
}

function attachScrollTimelines(
  source: Element,
  yEl: HTMLElement,
  xEl: HTMLElement,
) {
  let animY: Animation | null = null;
  let animX: Animation | null = null;
  let lastY = -1;
  let lastX = -1;
  const sync = (): void => {
    const maxY = Math.max(
      0,
      Math.round(source.scrollHeight - source.clientHeight),
    );
    const maxX = Math.max(
      0,
      Math.round(source.scrollWidth - source.clientWidth),
    );
    if (maxY !== lastY) {
      animY?.cancel();
      animY = createAxisAnimation({
        el: yEl,
        source,
        axis: "y",
        maxScroll: maxY,
      });
      lastY = maxY;
    }
    if (maxX !== lastX) {
      animX?.cancel();
      animX = createAxisAnimation({
        el: xEl,
        source,
        axis: "x",
        maxScroll: maxX,
      });
      lastX = maxX;
    }
  };
  sync();
  const ro =
    typeof ResizeObserver === "undefined" ? null : new ResizeObserver(sync);
  ro?.observe(source);
  const isDocRoot =
    source === document.scrollingElement || source === document.documentElement;
  const child = isDocRoot ? document.body : source.firstElementChild;
  if (child) ro?.observe(child);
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
    const yEl = groupYRef.current;
    const xEl = groupXRef.current;
    if (!source || !yEl || !xEl) return undefined;
    if (supportsScrollTimeline()) {
      const handle = attachScrollTimelines(source, yEl, xEl);
      syncRef.current = handle.sync;
      return (): void => {
        syncRef.current = null;
        handle.cleanup();
      };
    }
    const clipEl = clipRef.current;
    let timer: number | null = null;
    const syncFallback = (): void => {
      yEl.style.transform = `translate3d(${-source.scrollLeft}px, ${-source.scrollTop}px, 0px)`;
      if (!fadeOnFallback || !clipEl) return;
      clipEl.dataset.scrolling = "true";
      if (timer !== null) window.clearTimeout(timer);
      timer = window.setTimeout(() => {
        timer = null;
        delete clipEl.dataset.scrolling;
      }, 140);
    };
    syncFallback();
    const isDocRoot =
      source === document.scrollingElement ||
      source === document.documentElement;
    const target: EventTarget = isDocRoot ? window : source;
    target.addEventListener("scroll", syncFallback, { passive: true });
    return (): void => {
      target.removeEventListener("scroll", syncFallback);
      if (timer !== null) window.clearTimeout(timer);
      if (clipEl) delete clipEl.dataset.scrolling;
    };
  }, [source, clipRef, groupYRef, groupXRef, fadeOnFallback]);
}
