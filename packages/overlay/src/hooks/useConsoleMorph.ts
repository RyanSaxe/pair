/**
 * Morphs the Top-Edge Console smoothly across any natural size change (tucked,
 * bar, shelf, or card/drawer updates) using the element's stylesheet transitions
 * while preserving live mid-flight geometry on interrupted updates and keeping
 * slide-in/slide-out presence transitions intact.
 */
import { useCallback, useEffect, useLayoutEffect, useRef } from "react";
import { prefersReducedMotion } from "./usePresencePhase.ts";

const MORPH_FALLBACK_MS = 360;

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

function readBox(el: HTMLElement): BoxSize | null {
  const rect = el.getBoundingClientRect();
  if (rect.width <= 0 || rect.height <= 0) return null;
  return { w: rect.width, h: rect.height };
}

function runMorph(el: HTMLElement, from: BoxSize, to: BoxSize): () => void {
  const pendingProps = new Set<string>();
  if (Math.abs(from.w - to.w) > 1) pendingProps.add("width");
  if (Math.abs(from.h - to.h) > 1) pendingProps.add("height");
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
    if (event.target !== el) return;
    pendingProps.delete(event.propertyName);
    if (pendingProps.size === 0) finish();
  };
  el.addEventListener("transitionend", onEnd);
  const timer = window.setTimeout(finish, MORPH_FALLBACK_MS);
  return finish;
}

function shouldRunMorph(
  el: HTMLElement,
  prev: BoxSize | null,
  next: BoxSize | null,
): prev is BoxSize {
  return (
    prev !== null &&
    next !== null &&
    el.dataset.phase === "open" &&
    !prefersReducedMotion() &&
    !isSameSize(prev, next)
  );
}

export function useConsoleMorph(
  consoleRef: { current: HTMLElement | null },
  morphKey: string,
  resetKey = "",
): { captureRect: () => void } {
  const prevSizeRef = useRef<BoxSize | null>(null);
  const prevResetRef = useRef(resetKey);
  const cleanupRef = useRef<(() => void) | null>(null);
  const isHidden = morphKey === "hidden";

  const captureRect = useCallback((): void => {
    const el = consoleRef.current;
    if (!el) return;
    const box = readBox(el);
    if (box) prevSizeRef.current = box;
  }, [consoleRef]);

  useEffect(() => {
    const el = consoleRef.current;
    if (isHidden || !el || typeof ResizeObserver === "undefined") {
      return undefined;
    }
    const observer = new ResizeObserver(() => {
      if (el.dataset.morphing === "true") return;
      const box = readBox(el);
      if (box) prevSizeRef.current = box;
    });
    observer.observe(el);
    return (): void => observer.disconnect();
  }, [consoleRef, isHidden]);

  useLayoutEffect(() => {
    const el = consoleRef.current;
    const slotReset = prevResetRef.current !== resetKey;
    prevResetRef.current = resetKey;
    if (!slotReset && el?.dataset.morphing === "true") {
      captureRect();
    }
    cleanupRef.current?.();
    cleanupRef.current = null;

    if (morphKey === "hidden" || !el) {
      prevSizeRef.current = null;
      return undefined;
    }
    clearMorphStyles(el);
    const next = readBox(el);
    const prev = slotReset ? null : prevSizeRef.current;
    prevSizeRef.current = next;
    if (!shouldRunMorph(el, prev, next) || !next) {
      return undefined;
    }
    const finish = runMorph(el, prev, next);
    cleanupRef.current = finish;
    return finish;
  }, [captureRect, consoleRef, morphKey, resetKey]);

  return { captureRect };
}

function resolveSteadyStatusHeight(opts: {
  readonly el: HTMLElement | null;
  readonly tucked: boolean;
  readonly narrow: boolean;
  readonly coarse: boolean;
}): number {
  const { el, tucked, narrow, coarse } = opts;
  const target = el?.querySelector(tucked ? ".tec-tuck-btn" : ".tec-row");
  if (target instanceof HTMLElement) {
    const measured = Math.round(target.getBoundingClientRect().height);
    if (measured > 0) return measured;
  }
  if (tucked) {
    if (narrow) return 22;
    return coarse ? 28 : 26;
  }
  return narrow || coarse ? 44 : 38;
}

export function useSyncStatusClearanceVars(opts: {
  readonly consoleRef: { current: HTMLElement | null };
  readonly active: boolean;
  readonly edge: "top" | "bottom";
  readonly tucked: boolean;
  readonly narrow: boolean;
  readonly coarse: boolean;
}): void {
  const { consoleRef, active, edge, tucked, narrow, coarse } = opts;
  useLayoutEffect(() => {
    const root = document.documentElement;
    if (!active) {
      root.style.setProperty("--pair-status-top", "0px");
      root.style.setProperty("--pair-status-bottom", "0px");
      return;
    }
    const h = resolveSteadyStatusHeight({
      el: consoleRef.current,
      tucked,
      narrow,
      coarse,
    });
    root.style.setProperty(
      "--pair-status-top",
      edge === "top" ? `${h}px` : "0px",
    );
    root.style.setProperty(
      "--pair-status-bottom",
      edge === "bottom" ? `${h}px` : "0px",
    );
  }, [consoleRef, active, edge, tucked, narrow, coarse]);

  useEffect(
    () => (): void => {
      const root = document.documentElement;
      root.style.removeProperty("--pair-status-top");
      root.style.removeProperty("--pair-status-bottom");
    },
    [],
  );
}
