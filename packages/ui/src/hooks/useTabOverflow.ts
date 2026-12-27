/**
 * External DOM synchronization hook for scrollable Tabs bars: tracks horizontal
 * overflow via ResizeObserver, maps vertical mouse wheel deltas to horizontal
 * scrolling when overflowing, and scrolls the newly active tab into view.
 */
import {
  useCallback,
  useEffect,
  useEffectEvent,
  useRef,
  useState,
} from "react";

export interface TabsOverflowState {
  readonly isOverflowing: boolean;
  readonly canScrollLeft: boolean;
  readonly canScrollRight: boolean;
}

function prefersReducedMotion(): boolean {
  return (
    typeof window !== "undefined" &&
    typeof window.matchMedia === "function" &&
    window.matchMedia("(prefers-reduced-motion: reduce)").matches
  );
}

function measureTabsOverflow(
  bar: HTMLDivElement,
  scroller: HTMLDivElement,
): TabsOverflowState {
  const isOverflowing = scroller.scrollWidth > bar.clientWidth + 1;
  const canScrollLeft = isOverflowing && scroller.scrollLeft > 1;
  const canScrollRight =
    isOverflowing &&
    scroller.scrollLeft + scroller.clientWidth < scroller.scrollWidth - 1;
  return { isOverflowing, canScrollLeft, canScrollRight };
}

export function scrollTabsByPage(
  scroller: HTMLDivElement | null,
  dir: -1 | 1,
): void {
  if (!scroller) return;
  const step = Math.max(120, Math.round(scroller.clientWidth * 0.65));
  scroller.scrollBy({
    left: dir * step,
    behavior: prefersReducedMotion() ? "auto" : "smooth",
  });
}

export function useTabOverflow(options: {
  readonly barRef: { current: HTMLDivElement | null };
  readonly scrollerRef: { current: HTMLDivElement | null };
  readonly tabRefs: { current: Map<string, HTMLButtonElement> };
  readonly tabCount: number;
  readonly activeId: string;
}): { overflow: TabsOverflowState; syncOverflow: () => void } {
  const { barRef, scrollerRef, tabRefs, tabCount, activeId } = options;
  const didMountRef = useRef(false);
  const [overflow, setOverflow] = useState<TabsOverflowState>({
    isOverflowing: false,
    canScrollLeft: false,
    canScrollRight: false,
  });

  const syncOverflow = useCallback(() => {
    const bar = barRef.current;
    const scroller = scrollerRef.current;
    if (!bar || !scroller) return;
    const next = measureTabsOverflow(bar, scroller);
    setOverflow((prev) =>
      prev.isOverflowing === next.isOverflowing &&
      prev.canScrollLeft === next.canScrollLeft &&
      prev.canScrollRight === next.canScrollRight
        ? prev
        : next,
    );
  }, [barRef, scrollerRef]);

  useEffect(() => {
    if (tabCount < 0) return undefined;
    const bar = barRef.current;
    const scroller = scrollerRef.current;
    if (!bar || !scroller) return undefined;
    const rafId = requestAnimationFrame(syncOverflow);
    if (typeof ResizeObserver === "undefined") {
      return (): void => {
        cancelAnimationFrame(rafId);
      };
    }
    const ro = new ResizeObserver(syncOverflow);
    ro.observe(bar);
    ro.observe(scroller);
    return (): void => {
      cancelAnimationFrame(rafId);
      ro.disconnect();
    };
  }, [barRef, scrollerRef, syncOverflow, tabCount]);

  useEffect(() => {
    const scroller = scrollerRef.current;
    if (!scroller) return undefined;
    const onWheel = (event: WheelEvent): void => {
      const bar = barRef.current;
      if (!bar || event.deltaX !== 0 || event.deltaY === 0) return;
      const state = measureTabsOverflow(bar, scroller);
      const shouldConsume =
        (event.deltaY > 0 && state.canScrollRight) ||
        (event.deltaY < 0 && state.canScrollLeft);
      if (shouldConsume) {
        event.preventDefault();
        scroller.scrollLeft += event.deltaY;
      }
    };
    scroller.addEventListener("wheel", onWheel, { passive: false });
    return () => scroller.removeEventListener("wheel", onWheel);
  }, [barRef, scrollerRef]);

  useEffect(() => {
    if (!didMountRef.current) {
      didMountRef.current = true;
      return;
    }
    const tabEl = tabRefs.current.get(activeId);
    if (!tabEl || typeof tabEl.scrollIntoView !== "function") return;
    tabEl.scrollIntoView({
      block: "nearest",
      inline: "nearest",
      behavior: prefersReducedMotion() ? "auto" : "smooth",
    });
  }, [activeId, tabRefs]);

  return { overflow, syncOverflow };
}

interface RevealDetail {
  tabId?: string;
  selector?: string;
}

function extractRevealDetail(event: Event): RevealDetail | null {
  const detail: unknown = Reflect.get(event, "detail");
  if (typeof detail !== "object" || detail === null) return null;
  const tabId: unknown = Reflect.get(detail, "tabId");
  const selector: unknown = Reflect.get(detail, "selector");
  return {
    tabId: typeof tabId === "string" && tabId.length > 0 ? tabId : undefined,
    selector:
      typeof selector === "string" && selector.length > 0
        ? selector
        : undefined,
  };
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
  if (!target) return null;
  let current: Element | null = target.closest("[data-pair-tab-id]");
  while (current) {
    const tabId = current.getAttribute("data-pair-tab-id");
    if (tabId && validIds.includes(tabId)) return tabId;
    current = current.parentElement?.closest("[data-pair-tab-id]") ?? null;
  }
  return null;
}

function resolveTargetTabId(
  detail: RevealDetail,
  validIds: readonly string[],
): string | null {
  if (detail.tabId && validIds.includes(detail.tabId)) return detail.tabId;
  if (detail.selector) {
    return findContainingTabId(detail.selector, validIds);
  }
  return null;
}

export function useTabReveal(
  validIds: readonly string[],
  onSelect: (id: string) => void,
): void {
  const onReveal = useEffectEvent((event: Event): void => {
    const detail = extractRevealDetail(event);
    if (!detail) return;
    const targetId = resolveTargetTabId(detail, validIds);
    if (targetId) onSelect(targetId);
  });

  useEffect(() => {
    if (typeof window === "undefined") return undefined;
    window.addEventListener("pair:reveal-anchor", onReveal);
    return (): void => {
      window.removeEventListener("pair:reveal-anchor", onReveal);
    };
  }, []);
}
