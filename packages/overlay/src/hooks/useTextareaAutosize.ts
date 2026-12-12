/**
 * Keeps the composer textarea focused on open (including on mobile WebKit)
 * and auto-sized to its content (36px single line up to 132px max) whenever
 * its value changes.
 */
import { useEffect, type RefObject } from "react";

export function useTextareaAutosize(
  ref: RefObject<HTMLTextAreaElement | null>,
  value: string,
  autoFocus: boolean,
): void {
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
    el.style.height = "auto";
    const lines = value.split("\n").length;
    el.style.height = `${Math.min(132, Math.max(36, el.scrollHeight, lines * 20 + 16))}px`;
  }, [ref, value]);
}
