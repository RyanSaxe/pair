/**
 * Scrolls a thread container to show the latest message whenever its message
 * count or status changes, keeping the start of a tall trailing agent reply
 * visible instead of scrolling its opening lines off the top.
 */
import { useEffect, useRef, type RefObject } from "react";

export function useAutoScrollToBottom(
  depKey: string,
): RefObject<HTMLDivElement | null> {
  const ref = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    const el = ref.current;
    if (!el || depKey.length === 0) return;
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
  }, [depKey]);
  useEffect(() => {
    const el = ref.current;
    if (!el) return undefined;
    const onToggle = (event: Event): void => {
      if (
        event.target instanceof HTMLDetailsElement &&
        event.target.open &&
        typeof event.target.scrollIntoView === "function"
      ) {
        event.target.scrollIntoView({ block: "nearest" });
      }
    };
    el.addEventListener("toggle", onToggle, true);
    return (): void => el.removeEventListener("toggle", onToggle, true);
  }, []);
  return ref;
}
