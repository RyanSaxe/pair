/**
 * Scrolls a thread container to show the latest message whenever its message
 * count or status changes, keeping the start of a tall trailing agent reply
 * visible instead of scrolling its opening lines off the top.
 */
import { useEffect, useRef, type RefObject } from "react";

function scrollThreadToLatest(el: HTMLDivElement): void {
  const last = el.lastElementChild;
  if (
    last instanceof HTMLElement &&
    last.classList.contains("agent") &&
    last.offsetHeight > el.clientHeight * 0.7
  ) {
    el.scrollTop = Math.max(0, last.offsetTop - 8);
    return;
  }
  el.scrollTop = el.scrollHeight;
}

export function useAutoScrollToBottom(
  depKey: string,
): RefObject<HTMLDivElement | null> {
  const ref = useRef<HTMLDivElement | null>(null);
  const pinnedBottomRef = useRef(true);

  useEffect(() => {
    const el = ref.current;
    if (!el || depKey.length === 0) return;
    scrollThreadToLatest(el);
    pinnedBottomRef.current = true;
  }, [depKey]);

  useEffect(() => {
    const el = ref.current;
    if (!el) return undefined;
    let prevHeight = el.clientHeight;

    const onScroll = (): void => {
      const gap = el.scrollHeight - el.clientHeight - el.scrollTop;
      pinnedBottomRef.current = gap <= 32;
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

    let observer: ResizeObserver | null = null;
    if (typeof ResizeObserver !== "undefined") {
      observer = new ResizeObserver(() => {
        const nextHeight = el.clientHeight;
        if (nextHeight < prevHeight && pinnedBottomRef.current) {
          scrollThreadToLatest(el);
        }
        prevHeight = nextHeight;
      });
      observer.observe(el);
    }

    return (): void => {
      el.removeEventListener("scroll", onScroll);
      el.removeEventListener("toggle", onToggle, true);
      observer?.disconnect();
    };
  }, []);
  return ref;
}
