/**
 * Unified DOM synchronization hook for @/ui Tabs: single ResizeObserver for
 * overflow fades + sliding active-tab ink, wheel horizontal scrolling, smooth
 * panel height swap, active-tab scrollIntoView, and pair:reveal-anchor support.
 */
import type { RefObject } from "react";
import {
  useCallback,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { prefersReducedMotion } from "./useCompactMedia.ts";

interface TabsOverflowState {
  readonly isOverflowing: boolean;
  readonly canScrollLeft: boolean;
  readonly canScrollRight: boolean;
}

const TAB_EASE = "cubic-bezier(0.22, 1, 0.36, 1)";
const INK_INSET_PX = 4;

function measureOverflow(
  bar: HTMLDivElement,
  scroller: HTMLDivElement,
): TabsOverflowState {
  const isOverflowing = scroller.scrollWidth > bar.clientWidth + 1;
  return {
    isOverflowing,
    canScrollLeft: isOverflowing && scroller.scrollLeft > 1,
    canScrollRight:
      isOverflowing &&
      scroller.scrollLeft + scroller.clientWidth < scroller.scrollWidth - 1,
  };
}

function positionInk(
  scroller: HTMLDivElement,
  ink: HTMLSpanElement,
  opts: { readonly active: HTMLButtonElement; readonly animate: boolean },
): void {
  const nextWidth = `${Math.max(0, opts.active.offsetWidth - INK_INSET_PX * 2)}px`;
  const nextTransform = `translateX(${opts.active.offsetLeft + INK_INSET_PX}px)`;
  if (
    scroller.getAttribute("data-ink-ready") === "true" &&
    ink.style.width === nextWidth &&
    ink.style.transform === nextTransform
  ) {
    return;
  }
  if (!opts.animate) scroller.setAttribute("data-ink-snap", "true");
  ink.style.width = nextWidth;
  ink.style.transform = nextTransform;
  scroller.setAttribute("data-ink-ready", "true");
  if (!opts.animate) {
    ink.getBoundingClientRect();
    scroller.removeAttribute("data-ink-snap");
  }
}

export function scrollTabsByPage(
  scroller: HTMLDivElement | null,
  dir: -1 | 1,
): void {
  if (!scroller) return;
  scroller.scrollBy({
    left: dir * Math.max(120, Math.round(scroller.clientWidth * 0.65)),
    behavior: prefersReducedMotion() ? "auto" : "smooth",
  });
}

function findContainingTabId(
  selector: string,
  validIds: readonly string[],
): string | null {
  if (typeof document === "undefined") return null;
  let target: Element | null = null;
  try {
    target = document.querySelector(selector);
  } catch {
    return null;
  }
  let cur = target?.closest("[data-pair-tab-id]") ?? null;
  while (cur) {
    const id = cur.getAttribute("data-pair-tab-id");
    if (id && validIds.includes(id)) return id;
    cur = cur.parentElement?.closest("[data-pair-tab-id]") ?? null;
  }
  return null;
}

function resolveRevealTabId(
  event: Event,
  validIds: readonly string[],
): string | null {
  const detail: unknown = Reflect.get(event, "detail");
  if (typeof detail !== "object" || detail === null) return null;
  const tabId: unknown = Reflect.get(detail, "tabId");
  if (typeof tabId === "string" && validIds.includes(tabId)) return tabId;
  const selector: unknown = Reflect.get(detail, "selector");
  return typeof selector === "string" && selector
    ? findContainingTabId(selector, validIds)
    : null;
}

function animatePanelSwap(
  el: HTMLDivElement,
  from: number,
  refs: {
    readonly anim: RefObject<Animation | null>;
    readonly lastHeight: RefObject<number>;
  },
): void {
  const to = el.getBoundingClientRect().height;
  refs.lastHeight.current = to;
  if (
    prefersReducedMotion() ||
    from <= 0 ||
    to <= 0 ||
    Math.abs(to - from) <= 1 ||
    typeof el.animate !== "function"
  ) {
    return;
  }
  el.style.overflow = "hidden";
  const anim = el.animate([{ height: `${from}px` }, { height: `${to}px` }], {
    duration: 200,
    easing: TAB_EASE,
  });
  refs.anim.current = anim;
  anim.addEventListener("finish", () => {
    if (refs.anim.current !== anim) return;
    refs.anim.current = null;
    el.style.overflow = "";
    refs.lastHeight.current = el.getBoundingClientRect().height;
  });
}

export function useTabs(options: {
  readonly barRef: RefObject<HTMLDivElement | null>;
  readonly scrollerRef: RefObject<HTMLDivElement | null>;
  readonly inkRef: RefObject<HTMLSpanElement | null>;
  readonly panelsRef: RefObject<HTMLDivElement | null>;
  readonly tabRefs: RefObject<Map<string, HTMLButtonElement>>;
  readonly tabIds: readonly string[];
  readonly activeId: string;
  readonly onSelect: (id: string) => void;
}): { overflow: TabsOverflowState; syncOverflow: () => void } {
  const {
    barRef,
    scrollerRef,
    inkRef,
    panelsRef,
    tabRefs,
    tabIds,
    activeId,
    onSelect,
  } = options;
  const tabCount = tabIds.length;
  const [overflow, setOverflow] = useState<TabsOverflowState>({
    isOverflowing: false,
    canScrollLeft: false,
    canScrollRight: false,
  });
  const activeIdRef = useRef(activeId);
  const initializedRef = useRef(false);
  const prevKeyRef = useRef(activeId);
  const lastHeightRef = useRef(0);
  const animRef = useRef<Animation | null>(null);

  const syncOverflow = useCallback(() => {
    const bar = barRef.current;
    const scroller = scrollerRef.current;
    if (!bar || !scroller) return;
    const next = measureOverflow(bar, scroller);
    setOverflow((prev) =>
      prev.isOverflowing === next.isOverflowing &&
      prev.canScrollLeft === next.canScrollLeft &&
      prev.canScrollRight === next.canScrollRight
        ? prev
        : next,
    );
  }, [barRef, scrollerRef]);

  const onReveal = useEffectEvent((event: Event): void => {
    const id = resolveRevealTabId(event, tabIds);
    if (id) onSelect(id);
  });

  useEffect(() => {
    if (typeof window === "undefined") return undefined;
    window.addEventListener("pair:reveal-anchor", onReveal);
    return (): void =>
      window.removeEventListener("pair:reveal-anchor", onReveal);
  }, []);

  useEffect(() => {
    if (tabCount < 0) return undefined;
    const bar = barRef.current;
    const scroller = scrollerRef.current;
    const panels = panelsRef.current;
    if (!bar || !scroller) return undefined;
    const rafId = requestAnimationFrame(syncOverflow);
    const onWheel = (event: WheelEvent): void => {
      if (event.deltaX !== 0 || event.deltaY === 0) return;
      const state = measureOverflow(bar, scroller);
      if (
        (event.deltaY > 0 && state.canScrollRight) ||
        (event.deltaY < 0 && state.canScrollLeft)
      ) {
        event.preventDefault();
        scroller.scrollLeft += event.deltaY;
      }
    };
    scroller.addEventListener("wheel", onWheel, { passive: false });
    const ro =
      typeof ResizeObserver === "undefined"
        ? null
        : new ResizeObserver(() => {
            syncOverflow();
            const ink = inkRef.current;
            const active = tabRefs.current.get(activeIdRef.current);
            if (ink && active) {
              positionInk(scroller, ink, { active, animate: false });
            }
            if (panels && animRef.current === null) {
              lastHeightRef.current = panels.getBoundingClientRect().height;
            }
          });
    ro?.observe(bar);
    ro?.observe(scroller);
    if (panels) ro?.observe(panels);
    return (): void => {
      cancelAnimationFrame(rafId);
      scroller.removeEventListener("wheel", onWheel);
      ro?.disconnect();
      animRef.current?.cancel();
      animRef.current = null;
      if (panels) panels.style.overflow = "";
    };
  }, [barRef, inkRef, panelsRef, scrollerRef, syncOverflow, tabCount, tabRefs]);

  useLayoutEffect(() => {
    activeIdRef.current = activeId;
    const scroller = scrollerRef.current;
    const ink = inkRef.current;
    const active = tabRefs.current.get(activeId);
    const animate = initializedRef.current && !prefersReducedMotion();
    if (scroller && ink && active) {
      positionInk(scroller, ink, { active, animate });
    }
    if (initializedRef.current && active?.scrollIntoView) {
      active.scrollIntoView({
        block: "nearest",
        inline: "nearest",
        behavior: prefersReducedMotion() ? "auto" : "smooth",
      });
    }
    initializedRef.current = true;
  }, [activeId, inkRef, scrollerRef, tabRefs]);

  useLayoutEffect(() => {
    const panels = panelsRef.current;
    if (!panels) return;
    if (prevKeyRef.current === activeId) {
      lastHeightRef.current = panels.getBoundingClientRect().height;
      return;
    }
    prevKeyRef.current = activeId;
    panels.setAttribute("data-tab-switched", "true");
    const from =
      animRef.current === null
        ? lastHeightRef.current
        : panels.getBoundingClientRect().height;
    animRef.current?.cancel();
    animRef.current = null;
    panels.style.overflow = "";
    animatePanelSwap(panels, from, {
      anim: animRef,
      lastHeight: lastHeightRef,
    });
  }, [activeId, panelsRef]);

  return { overflow, syncOverflow };
}
