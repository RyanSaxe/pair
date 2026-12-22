/**
 * Full-rect FLIP morph (left/top or right/bottom-anchored + width/height with
 * clipped overflow) for dock minimize/expand and slot/frame-seam transitions.
 */
import type { RefObject } from "react";
import { useCallback, useLayoutEffect, useRef } from "react";

const DOCK_MORPH_EASING = "170ms cubic-bezier(0.2, 0.9, 0.3, 1)";
const DOCK_MORPH_FALLBACK_MS = 200;
const DOCK_MORPH_TRANSITION = [
  `width ${DOCK_MORPH_EASING}`,
  `height ${DOCK_MORPH_EASING}`,
  `margin-left ${DOCK_MORPH_EASING}`,
  `margin-right ${DOCK_MORPH_EASING}`,
  `margin-top ${DOCK_MORPH_EASING}`,
  `margin-bottom ${DOCK_MORPH_EASING}`,
  `border-radius ${DOCK_MORPH_EASING}`,
  "box-shadow 170ms ease",
].join(", ");

interface MorphRect {
  readonly left: number;
  readonly right: number;
  readonly top: number;
  readonly bottom: number;
  readonly w: number;
  readonly h: number;
  readonly anchorAxis: string;
}

function readAnchorAxis(el: HTMLDivElement): string {
  const isRight = el.style.right !== "" && el.style.right !== "auto";
  const isBottom = el.style.bottom !== "" && el.style.bottom !== "auto";
  return `${isRight ? "r" : "l"}:${isBottom ? "b" : "t"}`;
}

function prefersReducedMotion(): boolean {
  return (
    typeof window !== "undefined" &&
    typeof window.matchMedia === "function" &&
    window.matchMedia("(prefers-reduced-motion: reduce)").matches
  );
}

function clearMorphInlineStyles(el: HTMLDivElement): void {
  el.style.width = "";
  el.style.height = "";
  el.style.marginLeft = "";
  el.style.marginRight = "";
  el.style.marginTop = "";
  el.style.marginBottom = "";
  el.style.overflow = "";
  el.style.transition = "";
  delete el.dataset.morphing;
}

function isNegligibleMorph(prev: MorphRect, next: MorphRect): boolean {
  return (
    Math.abs(prev.w - next.w) <= 1 &&
    Math.abs(prev.h - next.h) <= 1 &&
    Math.abs(prev.left - next.left) <= 1 &&
    Math.abs(prev.top - next.top) <= 1
  );
}

function startDockFlipMorph(
  el: HTMLDivElement,
  opts: {
    readonly prev: MorphRect;
    readonly next: MorphRect;
    readonly onMorphEnd?: () => void;
  },
): () => void {
  const { prev, next, onMorphEnd } = opts;
  const isRightAnchored = el.style.right !== "" && el.style.right !== "auto";
  const isBottomAnchored = el.style.bottom !== "" && el.style.bottom !== "auto";
  const dx = isRightAnchored
    ? Math.round(next.right - prev.right)
    : Math.round(prev.left - next.left);
  const dy = isBottomAnchored
    ? Math.round(prev.bottom - next.bottom)
    : Math.round(prev.top - next.top);
  el.dataset.morphing = "true";
  el.style.transition = "none";
  el.style.overflow = "hidden";
  el.style.width = `${Math.round(prev.w)}px`;
  el.style.height = `${Math.round(prev.h)}px`;
  if (isRightAnchored) {
    el.style.marginRight = `${dx}px`;
  } else {
    el.style.marginLeft = `${dx}px`;
  }
  if (isBottomAnchored) {
    el.style.marginBottom = `${-dy}px`;
  } else {
    el.style.marginTop = `${dy}px`;
  }
  el.getBoundingClientRect();
  el.style.transition = DOCK_MORPH_TRANSITION;
  el.style.width = `${next.w}px`;
  el.style.height = `${next.h}px`;
  el.style.marginLeft = "0px";
  el.style.marginRight = "0px";
  el.style.marginTop = "0px";
  el.style.marginBottom = "0px";

  let finished = false;
  let timerId: number | null = null;
  const finish = (): void => {
    if (finished) return;
    finished = true;
    el.removeEventListener("transitionend", onEnd);
    if (timerId !== null) window.clearTimeout(timerId);
    clearMorphInlineStyles(el);
    onMorphEnd?.();
  };
  const onEnd = (ev: TransitionEvent): void => {
    if (
      ev.target === el &&
      (ev.propertyName === "width" ||
        ev.propertyName === "height" ||
        ev.propertyName === "margin-left" ||
        ev.propertyName === "margin-right" ||
        ev.propertyName === "margin-top")
    ) {
      finish();
    }
  };
  el.addEventListener("transitionend", onEnd);
  timerId = window.setTimeout(finish, DOCK_MORPH_FALLBACK_MS);
  return finish;
}

function measureMorphTargetRect(
  el: HTMLDivElement,
  resolveTargetPosition?: (
    el: HTMLDivElement,
    naturalSize: { readonly w: number; readonly h: number },
  ) => void,
): MorphRect {
  clearMorphInlineStyles(el);
  const natural = el.getBoundingClientRect();
  const nextSize = {
    w: Math.round(natural.width),
    h: Math.round(natural.height),
  };
  if (nextSize.w > 0 && nextSize.h > 0) {
    resolveTargetPosition?.(el, nextSize);
  }
  const target = el.getBoundingClientRect();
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

function shouldRunDockMorph(
  prev: MorphRect | null,
  next: MorphRect,
): prev is MorphRect {
  return (
    prev !== null &&
    prev.w > 0 &&
    prev.h > 0 &&
    next.w > 0 &&
    next.h > 0 &&
    prev.anchorAxis === next.anchorAxis &&
    !prefersReducedMotion() &&
    !isNegligibleMorph(prev, next)
  );
}

function toPositiveRect(next: MorphRect): MorphRect | null {
  return next.w > 0 && next.h > 0 ? next : null;
}

export function useDockMorph(
  dockRef: RefObject<HTMLDivElement | null>,
  opts: {
    readonly morphKey: string;
    readonly liveRectKey?: string;
    readonly viewportKey?: string;
    readonly disabled: boolean;
    readonly onMorphEnd?: () => void;
    readonly resolveTargetPosition?: (
      el: HTMLDivElement,
      naturalSize: { readonly w: number; readonly h: number },
    ) => void;
  },
): { captureRect: () => void } {
  const {
    morphKey,
    liveRectKey,
    viewportKey,
    disabled,
    onMorphEnd,
    resolveTargetPosition,
  } = opts;
  const prevRectRef = useRef<MorphRect | null>(null);
  const prevViewportKeyRef = useRef<string | undefined>(viewportKey);
  const cleanupRef = useRef<(() => void) | null>(null);
  const resolveTargetRef = useRef(resolveTargetPosition);
  const onMorphEndRef = useRef(onMorphEnd);
  useLayoutEffect(() => {
    resolveTargetRef.current = resolveTargetPosition;
    onMorphEndRef.current = onMorphEnd;
  });

  const captureRect = useCallback((): void => {
    const el = dockRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    if (rect.width > 0 && rect.height > 0) {
      prevRectRef.current = {
        left: rect.left,
        right: rect.right,
        top: rect.top,
        bottom: rect.bottom,
        w: rect.width,
        h: rect.height,
        anchorAxis: readAnchorAxis(el),
      };
    }
  }, [dockRef]);

  useLayoutEffect(() => {
    const viewportChanged = prevViewportKeyRef.current !== viewportKey;
    prevViewportKeyRef.current = viewportKey;
    if (viewportChanged) prevRectRef.current = null;
  }, [viewportKey]);

  useLayoutEffect(() => {
    const el = dockRef.current;
    if (el?.dataset.morphing === "true") captureRect();
    cleanupRef.current?.();
    cleanupRef.current = null;
    if (!morphKey || !el || disabled) {
      prevRectRef.current = null;
      return undefined;
    }
    const next = measureMorphTargetRect(el, resolveTargetRef.current);
    const prev = prevRectRef.current;
    prevRectRef.current = toPositiveRect(next);
    if (!shouldRunDockMorph(prev, next)) {
      onMorphEndRef.current?.();
      return undefined;
    }
    const finish = startDockFlipMorph(el, {
      prev,
      next,
      onMorphEnd: () => onMorphEndRef.current?.(),
    });
    cleanupRef.current = finish;
    return finish;
  }, [captureRect, disabled, dockRef, morphKey]);

  useLayoutEffect(() => {
    const el = dockRef.current;
    if (!liveRectKey || !el || disabled || el.dataset.morphing === "true") {
      return;
    }
    captureRect();
  }, [captureRect, disabled, dockRef, liveRectKey]);

  return { captureRect };
}
