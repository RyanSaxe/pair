/**
 * Scrolls a thread container to show the latest message whenever its message
 * count or status changes, keeping the start of a tall trailing agent reply
 * visible instead of scrolling its opening lines off the top.
 */
import { useEffect, useRef, type RefObject } from "react";

function scrollThreadToLatest(el: HTMLDivElement): void {
  el.scrollTop = el.scrollHeight;
}

function isPinnedToLatest(el: HTMLDivElement): boolean {
  const gap = el.scrollHeight - el.clientHeight - el.scrollTop;
  return gap <= 32;
}

export function useAutoScrollToBottom(
  depKey: string,
): RefObject<HTMLDivElement | null> {
  const ref = useRef<HTMLDivElement | null>(null);
  const pinnedBottomRef = useRef(true);
  const prevScrollHeightRef = useRef(0);

  useEffect(() => {
    const el = ref.current;
    if (!el || depKey.length === 0) return undefined;
    scrollThreadToLatest(el);
    pinnedBottomRef.current = true;
    prevScrollHeightRef.current = el.scrollHeight;
    const rafId = window.requestAnimationFrame(() => {
      scrollThreadToLatest(el);
      prevScrollHeightRef.current = el.scrollHeight;
    });
    return (): void => {
      window.cancelAnimationFrame(rafId);
    };
  }, [depKey]);

  useEffect(() => {
    const el = ref.current;
    if (!el) return undefined;
    let prevHeight = el.clientHeight;
    prevScrollHeightRef.current = el.scrollHeight;

    const onScroll = (): void => {
      pinnedBottomRef.current = isPinnedToLatest(el);
    };
    const onToggle = (event: Event): void => {
      if (
        event.target instanceof HTMLDetailsElement &&
        event.target.open &&
        typeof event.target.scrollIntoView === "function"
      ) {
        event.target.scrollIntoView({ block: "nearest" });
      }
    };
    el.addEventListener("scroll", onScroll, { passive: true });
    el.addEventListener("toggle", onToggle, true);

    let resizeObserver: ResizeObserver | null = null;
    if (typeof ResizeObserver !== "undefined") {
      resizeObserver = new ResizeObserver(() => {
        const nextHeight = el.clientHeight;
        if (nextHeight < prevHeight && pinnedBottomRef.current) {
          scrollThreadToLatest(el);
        }
        prevHeight = nextHeight;
      });
      resizeObserver.observe(el);
    }

    let mutationObserver: MutationObserver | null = null;
    if (typeof MutationObserver !== "undefined") {
      mutationObserver = new MutationObserver(() => {
        const nextScrollHeight = el.scrollHeight;
        if (
          nextScrollHeight > prevScrollHeightRef.current &&
          pinnedBottomRef.current
        ) {
          scrollThreadToLatest(el);
        }
        prevScrollHeightRef.current = el.scrollHeight;
      });
      mutationObserver.observe(el, {
        subtree: true,
        childList: true,
        attributes: true,
        attributeFilter: ["style"],
      });
    }

    return (): void => {
      el.removeEventListener("scroll", onScroll);
      el.removeEventListener("toggle", onToggle, true);
      resizeObserver?.disconnect();
      mutationObserver?.disconnect();
    };
  }, []);
  return ref;
}
