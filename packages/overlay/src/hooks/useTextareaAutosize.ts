/**
 * Keeps the composer textarea focused on open (including on mobile WebKit)
 * and auto-sized to its content (36px single line up to 132px max) whenever
 * its value changes, unless the composer fills a resized popover.
 */
import { useEffect, useRef, type RefObject } from "react";

export function useTextareaAutosize(
  ref: RefObject<HTMLTextAreaElement | null>,
  value: string,
  options: { autoFocus: boolean; fill?: boolean },
): void {
  const { autoFocus, fill } = options;
  const prevLenRef = useRef(value.length);
  useEffect(() => {
    const el = ref.current;
    if (!el || !autoFocus) return undefined;
    const focusNow = (): void => {
      if (!el.isConnected) return;
      el.focus({ preventScroll: true });
      const end = el.value.length;
      try {
        el.setSelectionRange(end, end);
      } catch {
        // Ignore selection errors on unsupported environments
      }
    };
    focusNow();
    const rafId = window.requestAnimationFrame(() => {
      const root = el.getRootNode();
      const active =
        root instanceof ShadowRoot
          ? root.activeElement
          : document.activeElement;
      if (active !== el) focusNow();
    });
    return (): void => window.cancelAnimationFrame(rafId);
  }, [ref, autoFocus]);

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const prevLen = prevLenRef.current;
    prevLenRef.current = value.length;
    if (fill) {
      if (el.style.height !== "auto") el.style.height = "auto";
      return;
    }
    const lines = value.split("\n").length;
    const minForLines = Math.max(36, lines * 20 + 16);
    const currentHeight = Number.parseFloat(el.style.height) || 36;
    let measured = el.scrollHeight;
    if (value.length < prevLen && currentHeight > 36) {
      el.style.height = "auto";
      measured = el.scrollHeight;
    }
    const nextCss = `${Math.min(132, Math.max(minForLines, measured))}px`;
    if (el.style.height !== nextCss) {
      el.style.height = nextCss;
    }
  }, [ref, value, fill]);
}
