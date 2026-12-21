/**
 * Keeps the composer textarea focused on open and auto-sized to its content
 * synchronously before paint whenever its value or container width changes,
 * unless the composer fills a resized popover. Avoids collapsing height back
 * to "auto" while typing forward so iOS Safari never resets inner scroll or
 * chases the caret by scrolling the outer viewport.
 */
import { useEffect, useLayoutEffect, useRef, type RefObject } from "react";

const MIN_TEXTAREA_HEIGHT_PX = 36;
const MAX_TEXTAREA_HEIGHT_PX = 132;

function resolveEffectiveMaxHeight(
  cs: CSSStyleDeclaration,
  maxHeight: number | undefined,
): number {
  const limit = maxHeight ?? MAX_TEXTAREA_HEIGHT_PX;
  const cssMax = Number.parseFloat(cs.maxHeight);
  if (Number.isFinite(cssMax) && cssMax > 0) {
    return Math.min(limit, Math.floor(cssMax));
  }
  return limit;
}

function measureShrinkingHeight(
  el: HTMLTextAreaElement,
  minForLines: number,
  cap: number,
): number {
  const savedScrollTop = el.scrollTop;
  const parent = el.parentElement;
  const savedParentTop = parent ? parent.scrollTop : 0;
  el.style.height = "auto";
  const next = Math.min(cap, Math.max(minForLines, el.scrollHeight));
  el.style.height = `${next}px`;
  el.scrollTop = savedScrollTop;
  if (parent && parent.scrollTop !== savedParentTop) {
    parent.scrollTop = savedParentTop;
  }
  return next;
}

function syncTextareaOverflowFade(el: HTMLTextAreaElement): void {
  const overflowing = el.scrollHeight > el.clientHeight + 2;
  if (!overflowing) {
    delete el.dataset.fade;
    return;
  }
  const hasAbove = el.scrollTop > 2;
  const hasBelow = el.scrollTop + el.clientHeight < el.scrollHeight - 2;
  if (hasAbove && hasBelow) el.dataset.fade = "both";
  else if (hasAbove) el.dataset.fade = "top";
  else if (hasBelow) el.dataset.fade = "bottom";
  else delete el.dataset.fade;
}

function measureTextareaHeight(
  el: HTMLTextAreaElement,
  value: string,
  opts: {
    readonly maxHeight?: number;
    readonly shrinkCheck: boolean;
  },
): number {
  const cs = window.getComputedStyle(el);
  const lineH = Number.parseFloat(cs.lineHeight) || 20;
  const padY =
    (Number.parseFloat(cs.paddingTop) || 0) +
    (Number.parseFloat(cs.paddingBottom) || 0);
  const lines = value.split("\n").length;
  const baseMin = opts.maxHeight
    ? Math.ceil(lineH + padY)
    : MIN_TEXTAREA_HEIGHT_PX;
  const minForLines = Math.max(baseMin, Math.ceil(lines * lineH + padY));
  const cap = resolveEffectiveMaxHeight(cs, opts.maxHeight);
  const prevHeight = Number.parseFloat(el.style.height) || 0;

  if (!opts.shrinkCheck && prevHeight >= cap) return cap;
  if (opts.shrinkCheck) return measureShrinkingHeight(el, minForLines, cap);
  if (prevHeight === 0) {
    el.style.height = `${Math.min(cap, minForLines)}px`;
  }
  return Math.min(cap, Math.max(prevHeight, minForLines, el.scrollHeight));
}

export function useTextareaAutosize(
  ref: RefObject<HTMLTextAreaElement | null>,
  value: string,
  options: { autoFocus: boolean; fill?: boolean; maxHeight?: number },
): void {
  const { autoFocus, fill, maxHeight } = options;
  const prevValueLenRef = useRef<number>(value.length);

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
    const prevLen = prevValueLenRef.current;
    prevValueLenRef.current = value.length;
    const apply = (shrinkCheck: boolean): void => {
      if (fill) {
        if (el.style.height !== "auto") el.style.height = "auto";
        syncTextareaOverflowFade(el);
        return;
      }
      const nextCss = `${measureTextareaHeight(el, value, { maxHeight, shrinkCheck })}px`;
      if (el.style.height !== nextCss) {
        el.style.height = nextCss;
      }
      syncTextareaOverflowFade(el);
    };
    const onScroll = (): void => {
      syncTextareaOverflowFade(el);
    };
    el.addEventListener("scroll", onScroll, { passive: true });
    apply(value.length < prevLen || value.length === 0);
    if (typeof ResizeObserver === "undefined") {
      return (): void => {
        el.removeEventListener("scroll", onScroll);
      };
    }
    let lastW = el.clientWidth;
    const ro = new ResizeObserver(() => {
      if (el.clientWidth === lastW) return;
      lastW = el.clientWidth;
      apply(true);
    });
    ro.observe(el);
    return (): void => {
      el.removeEventListener("scroll", onScroll);
      ro.disconnect();
    };
  }, [ref, value, fill, maxHeight]);
}
