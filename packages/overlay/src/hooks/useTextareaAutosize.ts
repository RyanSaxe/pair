/** Grows a textarea with its text up to a cap, and focuses it on open. */
import { useEffect, useLayoutEffect, useRef, type RefObject } from "react";

function measureShrinkingTextarea(
  el: HTMLTextAreaElement,
  minForLines: number,
  cap: number,
): number {
  const savedScroll = el.scrollTop;
  const parent = el.parentElement;
  const savedParent = parent ? parent.scrollTop : 0;
  el.style.height = "auto";
  const next = Math.min(cap, Math.max(minForLines, el.scrollHeight));
  el.style.height = `${next}px`;
  el.scrollTop = savedScroll;
  if (parent && parent.scrollTop !== savedParent) {
    parent.scrollTop = savedParent;
  }
  return next;
}

function resolveTextareaCap(
  cs: CSSStyleDeclaration,
  maxHeight: number | undefined,
): number {
  const limit = maxHeight ?? 152;
  const cssMax = Number.parseFloat(cs.maxHeight);
  return Number.isFinite(cssMax) && cssMax > 0
    ? Math.min(limit, Math.floor(cssMax))
    : limit;
}

function measureTextareaHeight(
  el: HTMLTextAreaElement,
  value: string,
  opts: { maxHeight?: number; shrinkCheck: boolean },
): number {
  const cs = window.getComputedStyle(el);
  const lineH = Number.parseFloat(cs.lineHeight) || 20;
  const padY =
    (Number.parseFloat(cs.paddingTop) || 0) +
    (Number.parseFloat(cs.paddingBottom) || 0);
  const baseMin = opts.maxHeight ? Math.ceil(lineH + padY) : 56;
  const minForLines = Math.max(
    baseMin,
    Math.ceil(value.split("\n").length * lineH + padY),
  );
  const cap = resolveTextareaCap(cs, opts.maxHeight);
  const prevH = Number.parseFloat(el.style.height) || 0;
  if (!opts.shrinkCheck && prevH >= cap) return cap;
  if (opts.shrinkCheck) return measureShrinkingTextarea(el, minForLines, cap);
  if (prevH === 0) el.style.height = `${Math.min(cap, minForLines)}px`;
  return Math.min(cap, Math.max(prevH, minForLines, el.scrollHeight));
}

export function useTextareaAutosize(
  ref: RefObject<HTMLTextAreaElement | null>,
  value: string,
  options: { autoFocus: boolean; fill?: boolean; maxHeight?: number },
): void {
  const { autoFocus, fill, maxHeight } = options;
  const prevLenRef = useRef(value.length);

  useEffect(() => {
    const el = ref.current;
    if (!el || !autoFocus) return undefined;
    const focusNow = (): void => {
      if (!el.isConnected) return;
      el.focus({ preventScroll: true });
      try {
        el.setSelectionRange(el.value.length, el.value.length);
      } catch {
        // Ignore selection errors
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
    const prevLen = prevLenRef.current;
    prevLenRef.current = value.length;
    const apply = (shrinkCheck: boolean): void => {
      const next = fill
        ? "auto"
        : `${measureTextareaHeight(el, value, { maxHeight, shrinkCheck })}px`;
      if (el.style.height !== next) el.style.height = next;
    };
    apply(value.length < prevLen || value.length === 0);
    if (typeof ResizeObserver === "undefined") return undefined;
    let lastW = el.clientWidth;
    let rafId: number | null = null;
    const ro = new ResizeObserver(() => {
      if (rafId !== null) window.cancelAnimationFrame(rafId);
      rafId = window.requestAnimationFrame(() => {
        rafId = null;
        if (el.clientWidth === lastW) return;
        lastW = el.clientWidth;
        apply(true);
      });
    });
    ro.observe(el);
    return (): void => {
      if (rafId !== null) window.cancelAnimationFrame(rafId);
      ro.disconnect();
    };
  }, [ref, value, fill, maxHeight]);
}
