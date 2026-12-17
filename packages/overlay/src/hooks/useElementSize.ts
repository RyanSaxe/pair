/**
 * Tracks a DOM element's rendered dimensions and viewport resizes so the
 * floating dock and its adjacent status pill align to exact 14px edges.
 */
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useState,
  type RefObject,
} from "react";

export function useElementSize(
  ref: RefObject<HTMLElement | null>,
  fallback: { w: number; h: number },
): { w: number; h: number; vw: number; vh: number } {
  const [box, setBox] = useState(() => ({
    w: fallback.w,
    h: fallback.h,
    vw: window.innerWidth,
    vh: window.innerHeight,
  }));

  const measure = useCallback((): void => {
    const el = ref.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    setBox((prev) => {
      const w = rect.width > 0 ? Math.round(rect.width) : fallback.w;
      const h = rect.height > 0 ? Math.round(rect.height) : fallback.h;
      const vw = window.innerWidth;
      const vh = window.innerHeight;
      if (prev.w === w && prev.h === h && prev.vw === vw && prev.vh === vh) {
        return prev;
      }
      return { w, h, vw, vh };
    });
  }, [ref, fallback.w, fallback.h]);

  useLayoutEffect(measure, [measure]);

  useEffect(() => {
    const el = ref.current;
    if (!el) return undefined;
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    window.addEventListener("resize", measure);
    return (): void => {
      ro.disconnect();
      window.removeEventListener("resize", measure);
    };
  }, [ref, measure]);

  return box;
}
