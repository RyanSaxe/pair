/**
 * Morphs the Top-Edge Console between its tucked, bar, and card sizes. The
 * console's own stylesheet transition animates the size, so the slide that
 * shows and hides the console keeps running through a morph.
 */
import { useCallback, useLayoutEffect, useRef } from "react";
import { prefersReducedMotion } from "./usePresencePhase.ts";

const MORPH_FALLBACK_MS = 340;
const MORPH_PROPERTIES = new Set(["width", "height"]);

interface BoxSize {
  readonly w: number;
  readonly h: number;
}

function clearMorphStyles(el: HTMLElement): void {
  el.style.width = "";
  el.style.height = "";
  el.style.maxWidth = "";
  el.style.transition = "";
  delete el.dataset.morphing;
}

function isSameSize(a: BoxSize, b: BoxSize): boolean {
  return Math.abs(a.w - b.w) <= 1 && Math.abs(a.h - b.h) <= 1;
}

function runMorph(el: HTMLElement, from: BoxSize, to: BoxSize): () => void {
  el.dataset.morphing = "true";
  el.style.transition = "none";
  // The tucked pill caps its width, which would clamp the starting size.
  el.style.maxWidth = "none";
  el.style.width = `${from.w}px`;
  el.style.height = `${from.h}px`;
  el.getBoundingClientRect();
  el.style.transition = "";
  el.style.width = `${to.w}px`;
  el.style.height = `${to.h}px`;

  let finished = false;
  const finish = (): void => {
    if (finished) return;
    finished = true;
    el.removeEventListener("transitionend", onEnd);
    window.clearTimeout(timer);
    clearMorphStyles(el);
  };
  const onEnd = (event: TransitionEvent): void => {
    if (event.target === el && MORPH_PROPERTIES.has(event.propertyName)) {
      finish();
    }
  };
  el.addEventListener("transitionend", onEnd);
  const timer = window.setTimeout(finish, MORPH_FALLBACK_MS);
  return finish;
}

export function useConsoleMorph(
  consoleRef: { current: HTMLElement | null },
  morphKey: string,
): { captureRect: () => void } {
  const prevSizeRef = useRef<BoxSize | null>(null);

  const captureRect = useCallback((): void => {
    const el = consoleRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    if (rect.width > 0 && rect.height > 0) {
      prevSizeRef.current = { w: rect.width, h: rect.height };
    }
  }, [consoleRef]);

  useLayoutEffect(() => {
    const el = consoleRef.current;
    if (morphKey === "hidden" || !el) {
      prevSizeRef.current = null;
      return undefined;
    }
    clearMorphStyles(el);
    const rect = el.getBoundingClientRect();
    const next = { w: rect.width, h: rect.height };
    const prev = prevSizeRef.current;
    prevSizeRef.current = next;
    if (!prev || prefersReducedMotion() || isSameSize(prev, next)) {
      return undefined;
    }
    return runMorph(el, prev, next);
  }, [consoleRef, morphKey]);

  return { captureRect };
}
