/**
 * Shared box-size and anchored-FLIP morph hook for floating overlay chrome
 * (the Dock and Top-Edge Console). Handles mid-flight interruption capture,
 * reduced-motion bypass, transitionend + fallback cleanup, and viewport/slot
 * reset without duplicating morph machinery across components.
 */
import type { RefObject } from "react";
import { useCallback, useEffect, useLayoutEffect, useRef } from "react";
import { prefersReducedMotion } from "./usePresencePhase.ts";

const DOCK_EASING = "170ms cubic-bezier(0.2, 0.9, 0.3, 1)";
const DOCK_TRANSITION = [
  `width ${DOCK_EASING}`,
  `height ${DOCK_EASING}`,
  `margin-left ${DOCK_EASING}`,
  `margin-right ${DOCK_EASING}`,
  `margin-top ${DOCK_EASING}`,
  `margin-bottom ${DOCK_EASING}`,
  `border-radius ${DOCK_EASING}`,
  "box-shadow 170ms ease",
].join(", ");

const DOCK_FALLBACK_MS = 200;
const CONSOLE_FALLBACK_MS = 360;

interface MorphRect {
  readonly left: number;
  readonly right: number;
  readonly top: number;
  readonly bottom: number;
  readonly w: number;
  readonly h: number;
  readonly anchorAxis: string;
}

export interface BoxMorphOptions<T extends HTMLElement> {
  readonly morphKey: string;
  readonly resetKey?: string;
  readonly liveRectKey?: string;
  readonly observeResize?: boolean;
  readonly disabled?: boolean;
  readonly requireOpenPhase?: boolean;
  readonly positionFlip?: boolean;
  readonly onMorphEnd?: () => void;
  readonly resolveTargetPosition?: (
    el: T,
    naturalSize: { readonly w: number; readonly h: number },
  ) => void;
}

function readAnchorAxis(el: HTMLElement): string {
  const isRight = el.style.right !== "" && el.style.right !== "auto";
  const isBottom = el.style.bottom !== "" && el.style.bottom !== "auto";
  return `${isRight ? "r" : "l"}:${isBottom ? "b" : "t"}`;
}

function readMorphRect(el: HTMLElement): MorphRect | null {
  const rect = el.getBoundingClientRect();
  if (rect.width <= 0 || rect.height <= 0) return null;
  return {
    left: rect.left,
    right: rect.right,
    top: rect.top,
    bottom: rect.bottom,
    w: rect.width,
    h: rect.height,
    anchorAxis: readAnchorAxis(el),
  };
}

function clearMorphStyles(el: HTMLElement): void {
  el.style.width = "";
  el.style.height = "";
  el.style.maxWidth = "";
  el.style.marginLeft = "";
  el.style.marginRight = "";
  el.style.marginTop = "";
  el.style.marginBottom = "";
  el.style.overflow = "";
  el.style.transition = "";
  delete el.dataset.morphing;
}

function isNegligible(
  a: MorphRect,
  b: MorphRect,
  positionFlip: boolean,
): boolean {
  const sameSize = Math.abs(a.w - b.w) <= 1 && Math.abs(a.h - b.h) <= 1;
  if (!positionFlip) return sameSize;
  return (
    sameSize && Math.abs(a.left - b.left) <= 1 && Math.abs(a.top - b.top) <= 1
  );
}

function applyStartFrame(
  el: HTMLElement,
  opts: {
    readonly prev: MorphRect;
    readonly next: MorphRect;
    readonly positionFlip: boolean;
  },
): void {
  const { prev, next, positionFlip } = opts;
  el.dataset.morphing = "true";
  el.style.transition = "none";
  if (positionFlip) {
    const isRight = el.style.right !== "" && el.style.right !== "auto";
    const isBottom = el.style.bottom !== "" && el.style.bottom !== "auto";
    const dx = isRight
      ? Math.round(next.right - prev.right)
      : Math.round(prev.left - next.left);
    const dy = isBottom
      ? Math.round(prev.bottom - next.bottom)
      : Math.round(prev.top - next.top);
    el.style.overflow = "hidden";
    el.style.width = `${Math.round(prev.w)}px`;
    el.style.height = `${Math.round(prev.h)}px`;
    if (isRight) el.style.marginRight = `${dx}px`;
    else el.style.marginLeft = `${dx}px`;
    if (isBottom) el.style.marginBottom = `${-dy}px`;
    else el.style.marginTop = `${dy}px`;
  } else {
    el.style.maxWidth = "none";
    el.style.width = `${prev.w}px`;
    el.style.height = `${prev.h}px`;
  }
  el.getBoundingClientRect();
  el.style.transition = positionFlip ? DOCK_TRANSITION : "";
  el.style.width = `${next.w}px`;
  el.style.height = `${next.h}px`;
  if (positionFlip) {
    el.style.marginLeft = "0px";
    el.style.marginRight = "0px";
    el.style.marginTop = "0px";
    el.style.marginBottom = "0px";
  }
}

function startBoxMorph(
  el: HTMLElement,
  opts: {
    readonly prev: MorphRect;
    readonly next: MorphRect;
    readonly positionFlip: boolean;
    readonly onMorphEnd?: () => void;
  },
): () => void {
  const { prev, next, positionFlip, onMorphEnd } = opts;
  const pendingProps = new Set<string>();
  if (!positionFlip) {
    if (Math.abs(prev.w - next.w) > 1) pendingProps.add("width");
    if (Math.abs(prev.h - next.h) > 1) pendingProps.add("height");
  }
  applyStartFrame(el, { prev, next, positionFlip });

  let finished = false;
  let timerId: number | null = null;
  const finish = (): void => {
    if (finished) return;
    finished = true;
    el.removeEventListener("transitionend", onEnd);
    if (timerId !== null) window.clearTimeout(timerId);
    clearMorphStyles(el);
    onMorphEnd?.();
  };
  const onEnd = (ev: TransitionEvent): void => {
    if (ev.target !== el) return;
    if (positionFlip) {
      if (
        ev.propertyName === "width" ||
        ev.propertyName === "height" ||
        ev.propertyName === "margin-left" ||
        ev.propertyName === "margin-right" ||
        ev.propertyName === "margin-top"
      ) {
        finish();
      }
      return;
    }
    pendingProps.delete(ev.propertyName);
    if (pendingProps.size === 0) finish();
  };
  el.addEventListener("transitionend", onEnd);
  timerId = window.setTimeout(
    finish,
    positionFlip ? DOCK_FALLBACK_MS : CONSOLE_FALLBACK_MS,
  );
  return finish;
}

function measureTargetRect<T extends HTMLElement>(
  el: T,
  resolveTargetPosition?: BoxMorphOptions<T>["resolveTargetPosition"],
): MorphRect | null {
  clearMorphStyles(el);
  if (!resolveTargetPosition) return readMorphRect(el);
  const natural = el.getBoundingClientRect();
  const nextSize = {
    w: Math.round(natural.width),
    h: Math.round(natural.height),
  };
  if (nextSize.w > 0 && nextSize.h > 0) {
    resolveTargetPosition(el, nextSize);
  }
  const target = el.getBoundingClientRect();
  if (nextSize.w <= 0 || nextSize.h <= 0) return null;
  return {
    left: target.left,
    right: target.right,
    top: target.top,
    bottom: target.bottom,
    w: nextSize.w,
    h: nextSize.h,
    anchorAxis: readAnchorAxis(el),
  };
}

function canRunMorph(opts: {
  readonly el: HTMLElement;
  readonly prev: MorphRect | null;
  readonly next: MorphRect | null;
  readonly positionFlip: boolean;
  readonly requireOpenPhase: boolean;
}): { readonly prev: MorphRect; readonly next: MorphRect } | null {
  const { el, prev, next, positionFlip, requireOpenPhase } = opts;
  if (!prev || !next || prefersReducedMotion()) return null;
  if (requireOpenPhase && el.dataset.phase !== "open") return null;
  if (positionFlip && prev.anchorAxis !== next.anchorAxis) return null;
  return isNegligible(prev, next, positionFlip) ? null : { prev, next };
}

export function useBoxMorph<T extends HTMLElement>(
  ref: RefObject<T | null>,
  opts: BoxMorphOptions<T>,
): { captureRect: () => void } {
  const {
    morphKey,
    resetKey = "",
    liveRectKey,
    observeResize = false,
    disabled = false,
    requireOpenPhase = false,
    positionFlip = false,
    onMorphEnd,
    resolveTargetPosition,
  } = opts;
  const prevRectRef = useRef<MorphRect | null>(null);
  const prevResetRef = useRef(resetKey);
  const cleanupRef = useRef<(() => void) | null>(null);
  const resolveTargetRef = useRef(resolveTargetPosition);
  const onMorphEndRef = useRef(onMorphEnd);
  useLayoutEffect(() => {
    resolveTargetRef.current = resolveTargetPosition;
    onMorphEndRef.current = onMorphEnd;
  });

  const captureRect = useCallback((): void => {
    const el = ref.current;
    if (!el) return;
    const rect = readMorphRect(el);
    if (rect) prevRectRef.current = rect;
  }, [ref]);

  useEffect(() => {
    const el = ref.current;
    if (
      !observeResize ||
      disabled ||
      !el ||
      typeof ResizeObserver === "undefined"
    ) {
      return undefined;
    }
    const observer = new ResizeObserver(() => {
      if (el.dataset.morphing === "true") return;
      const rect = readMorphRect(el);
      if (rect) prevRectRef.current = rect;
    });
    observer.observe(el);
    return (): void => observer.disconnect();
  }, [disabled, observeResize, ref]);

  const resetPending = useCallback((): void => {
    cleanupRef.current?.();
    cleanupRef.current = null;
  }, []);

  useLayoutEffect(() => {
    const el = ref.current;
    const didReset = prevResetRef.current !== resetKey;
    prevResetRef.current = resetKey;
    if (!didReset && el?.dataset.morphing === "true") captureRect();
    resetPending();
    if (!morphKey || !el || disabled) {
      prevRectRef.current = null;
      return undefined;
    }
    const next = measureTargetRect(el, resolveTargetRef.current);
    const prev = didReset ? null : prevRectRef.current;
    prevRectRef.current = next;
    const pair = canRunMorph({
      el,
      prev,
      next,
      positionFlip,
      requireOpenPhase,
    });
    if (!pair) {
      onMorphEndRef.current?.();
      return undefined;
    }
    const finish = startBoxMorph(el, {
      prev: pair.prev,
      next: pair.next,
      positionFlip,
      onMorphEnd: () => onMorphEndRef.current?.(),
    });
    cleanupRef.current = finish;
    return finish;
  }, [
    captureRect,
    disabled,
    morphKey,
    positionFlip,
    ref,
    requireOpenPhase,
    resetKey,
    resetPending,
  ]);

  useLayoutEffect(() => {
    const el = ref.current;
    if (!liveRectKey || !el || disabled || el.dataset.morphing === "true") {
      return;
    }
    captureRect();
  }, [captureRect, disabled, liveRectKey, ref]);

  return { captureRect };
}
