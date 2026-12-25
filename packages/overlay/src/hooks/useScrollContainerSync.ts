/**
 * Moves pins with their scroll container: a compositor-driven WAAPI
 * ScrollTimeline where supported, and a passive scroll listener elsewhere.
 */
import { useEffect, useLayoutEffect, useRef, type RefObject } from "react";
import { createFrameTask, createSingleTimer } from "./scheduling.ts";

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

const isDocumentRoot = (source: Element): boolean =>
  source === document.scrollingElement || source === document.documentElement;

/** Restarts one axis's animation only when its scroll range changes. */
function createAxisTimeline(el: HTMLElement, source: Element, axis: "x" | "y") {
  let anim: Animation | null = null;
  let lastRange = -1;
  return {
    sync: (): void => {
      const overflow =
        axis === "y"
          ? source.scrollHeight - source.clientHeight
          : source.scrollWidth - source.clientWidth;
      const maxScroll = Math.max(0, Math.round(overflow));
      if (maxScroll === lastRange) return;
      lastRange = maxScroll;
      anim?.cancel();
      anim = createAxisAnimation({ el, source, axis, maxScroll });
    },
    cancel: (): void => anim?.cancel(),
  };
}

function attachScrollTimelines(
  source: Element,
  yEl: HTMLElement,
  xEl: HTMLElement,
) {
  const axes = [
    createAxisTimeline(yEl, source, "y"),
    createAxisTimeline(xEl, source, "x"),
  ];
  const sync = (): void => {
    for (const axis of axes) axis.sync();
  };
  sync();
  const { schedule, cancel } = createFrameTask(sync);
  const ro = new ResizeObserver(schedule);
  ro.observe(source);
  const child = isDocumentRoot(source)
    ? document.body
    : source.firstElementChild;
  if (child) ro.observe(child);
  window.addEventListener("resize", sync, { passive: true });
  return {
    sync,
    cleanup: (): void => {
      ro.disconnect();
      cancel();
      window.removeEventListener("resize", sync);
      for (const axis of axes) axis.cancel();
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
    const settleTimer = createSingleTimer();
    const syncFallback = (): void => {
      yEl.style.transform = `translate3d(${-source.scrollLeft}px, ${-source.scrollTop}px, 0px)`;
      if (!fadeOnFallback || !clipEl) return;
      clipEl.dataset.scrolling = "true";
      settleTimer.start(() => {
        delete clipEl.dataset.scrolling;
      }, 140);
    };
    syncFallback();
    const target: EventTarget = isDocumentRoot(source) ? window : source;
    target.addEventListener("scroll", syncFallback, { passive: true });
    return (): void => {
      target.removeEventListener("scroll", syncFallback);
      settleTimer.clear();
      if (clipEl) delete clipEl.dataset.scrolling;
    };
  }, [source, clipRef, groupYRef, groupXRef, fadeOnFallback]);
}
