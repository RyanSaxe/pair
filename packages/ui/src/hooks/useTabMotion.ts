/**
 * Motion hooks for @/ui Tabs: a single sliding active-tab indicator using
 * transform, and smooth height transitions when switching between tab panels.
 */
import type { RefObject } from "react";
import { useLayoutEffect, useRef } from "react";

const TAB_EASE = "cubic-bezier(0.22, 1, 0.36, 1)";
const INK_INSET_PX = 4;

function prefersReducedMotion(): boolean {
  return (
    typeof window !== "undefined" &&
    typeof window.matchMedia === "function" &&
    window.matchMedia("(prefers-reduced-motion: reduce)").matches
  );
}

function positionTabInk(options: {
  readonly scroller: HTMLDivElement;
  readonly ink: HTMLSpanElement;
  readonly active: HTMLButtonElement;
  readonly animate: boolean;
}): void {
  const { scroller, ink, active, animate } = options;
  const width = Math.max(0, active.offsetWidth - INK_INSET_PX * 2);
  const left = active.offsetLeft + INK_INSET_PX;
  const nextWidth = `${width}px`;
  const nextTransform = `translateX(${left}px)`;
  const ready = scroller.getAttribute("data-ink-ready") === "true";
  if (
    ready &&
    ink.style.width === nextWidth &&
    ink.style.transform === nextTransform
  ) {
    return;
  }
  if (!animate) scroller.setAttribute("data-ink-snap", "true");
  ink.style.width = nextWidth;
  ink.style.transform = nextTransform;
  scroller.setAttribute("data-ink-ready", "true");
  if (!animate) {
    ink.getBoundingClientRect();
    scroller.removeAttribute("data-ink-snap");
  }
}

export function useTabInk(options: {
  readonly scrollerRef: RefObject<HTMLDivElement | null>;
  readonly inkRef: RefObject<HTMLSpanElement | null>;
  readonly tabRefs: RefObject<Map<string, HTMLButtonElement>>;
  readonly activeId: string;
}): void {
  const { scrollerRef, inkRef, tabRefs, activeId } = options;
  const initializedRef = useRef(false);
  const activeIdRef = useRef(activeId);

  useLayoutEffect(() => {
    activeIdRef.current = activeId;
    const scroller = scrollerRef.current;
    const ink = inkRef.current;
    const active = tabRefs.current.get(activeId);
    if (!scroller || !ink || !active) return;
    const animate = initializedRef.current && !prefersReducedMotion();
    initializedRef.current = true;
    positionTabInk({ scroller, ink, active, animate });
  }, [activeId, inkRef, scrollerRef, tabRefs]);

  useLayoutEffect(() => {
    const scroller = scrollerRef.current;
    if (!scroller || typeof ResizeObserver === "undefined") return undefined;
    const ro = new ResizeObserver(() => {
      const ink = inkRef.current;
      const active = tabRefs.current.get(activeIdRef.current);
      if (ink && active) {
        positionTabInk({ scroller, ink, active, animate: false });
      }
    });
    ro.observe(scroller);
    return (): void => ro.disconnect();
  }, [inkRef, scrollerRef, tabRefs]);
}

function cancelHeightAnimation(
  el: HTMLDivElement,
  animRef: RefObject<Animation | null>,
): void {
  if (!animRef.current) return;
  animRef.current.cancel();
  animRef.current = null;
  el.style.overflow = "";
}

export function useHeightSwap(
  ref: RefObject<HTMLDivElement | null>,
  activeKey: string,
): void {
  const prevKeyRef = useRef(activeKey);
  const lastHeightRef = useRef(0);
  const animRef = useRef<Animation | null>(null);

  useLayoutEffect(() => {
    const el = ref.current;
    if (!el || typeof ResizeObserver === "undefined") return undefined;
    const ro = new ResizeObserver(() => {
      if (animRef.current === null) {
        lastHeightRef.current = el.getBoundingClientRect().height;
      }
    });
    ro.observe(el);
    return (): void => {
      ro.disconnect();
      cancelHeightAnimation(el, animRef);
    };
  }, [ref]);

  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    if (prevKeyRef.current === activeKey) {
      lastHeightRef.current = el.getBoundingClientRect().height;
      return;
    }
    prevKeyRef.current = activeKey;
    el.setAttribute("data-tab-switched", "true");
    const from =
      animRef.current === null
        ? lastHeightRef.current
        : el.getBoundingClientRect().height;
    cancelHeightAnimation(el, animRef);
    const to = el.getBoundingClientRect().height;
    lastHeightRef.current = to;
    const canAnimate =
      !prefersReducedMotion() &&
      from > 0 &&
      to > 0 &&
      Math.abs(to - from) > 1 &&
      typeof el.animate === "function";
    if (!canAnimate) return;
    el.style.overflow = "hidden";
    const anim = el.animate([{ height: `${from}px` }, { height: `${to}px` }], {
      duration: 200,
      easing: TAB_EASE,
    });
    animRef.current = anim;
    anim.addEventListener("finish", () => {
      if (animRef.current !== anim) return;
      animRef.current = null;
      el.style.overflow = "";
      lastHeightRef.current = el.getBoundingClientRect().height;
    });
  }, [activeKey, ref]);
}
