/**
 * Keeps the composer textarea focused on open and auto-sized to its content
 * (36px single line up to 132px max) synchronously before paint whenever its
 * value or container width changes, unless the composer fills a resized popover.
 */
import { useEffect, useLayoutEffect, type RefObject } from "react";

const MIN_TEXTAREA_HEIGHT_PX = 36;
const MAX_TEXTAREA_HEIGHT_PX = 132;

function measureTextareaHeight(
  el: HTMLTextAreaElement,
  value: string,
  uncapped: boolean,
): number {
  const cs = window.getComputedStyle(el);
  const lineH = Number.parseFloat(cs.lineHeight) || 20;
  const padY =
    (Number.parseFloat(cs.paddingTop) || 0) +
    (Number.parseFloat(cs.paddingBottom) || 0);
  const lines = value.split("\n").length;
  const baseMin = uncapped ? Math.ceil(lineH + padY) : MIN_TEXTAREA_HEIGHT_PX;
  const minForLines = Math.max(baseMin, Math.ceil(lines * lineH + padY));
  el.style.height = "auto";
  const measured = el.scrollHeight;
  const natural = Math.max(minForLines, measured);
  return uncapped ? natural : Math.min(MAX_TEXTAREA_HEIGHT_PX, natural);
}

export function useTextareaAutosize(
  ref: RefObject<HTMLTextAreaElement | null>,
  value: string,
  options: { autoFocus: boolean; fill?: boolean; uncapped?: boolean },
): void {
  const { autoFocus, fill, uncapped = false } = options;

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

  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return undefined;
    const apply = (): void => {
      if (fill) {
        if (el.style.height !== "auto") el.style.height = "auto";
        return;
      }
      const nextCss = `${measureTextareaHeight(el, value, uncapped)}px`;
      if (el.style.height !== nextCss) {
        el.style.height = nextCss;
      }
    };
    apply();
    if (typeof ResizeObserver === "undefined") return undefined;
    let lastW = el.clientWidth;
    const ro = new ResizeObserver(() => {
      if (el.clientWidth === lastW) return;
      lastW = el.clientWidth;
      apply();
    });
    ro.observe(el);
    return (): void => ro.disconnect();
  }, [ref, value, fill, uncapped]);
}
