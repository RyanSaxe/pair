/** Size and edge-position FLIP for the Dock and Top-Edge Console boxes. */
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  type RefObject,
} from "react";
import { prefersReducedMotion } from "./waapi.ts";

const DOCK_EASE = "170ms cubic-bezier(0.2, 0.9, 0.3, 1)";
const DOCK_TRANSITION = [
  "width",
  "height",
  "margin-left",
  "margin-right",
  "margin-top",
  "margin-bottom",
  "border-radius",
]
  .map((p) => `${p} ${DOCK_EASE}`)
  .concat("box-shadow 170ms ease")
  .join(", ");
const DOCK_MORPH_PROPS = new Set([
  "width",
  "height",
  "margin-left",
  "margin-right",
  "margin-top",
]);

interface MorphRect {
  left: number;
  right: number;
  top: number;
  bottom: number;
  w: number;
  h: number;
  anchorAxis: string;
}

interface BoxMorphOptions<T extends HTMLElement> {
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
  const isR = el.style.right !== "" && el.style.right !== "auto";
  const isB = el.style.bottom !== "" && el.style.bottom !== "auto";
  return `${isR ? "r" : "l"}:${isB ? "b" : "t"}`;
}

function readMorphRect(el: HTMLElement): MorphRect | null {
  const r = el.getBoundingClientRect();
  if (r.width <= 0 || r.height <= 0) return null;
  return {
    left: r.left,
    right: r.right,
    top: r.top,
    bottom: r.bottom,
    w: r.width,
    h: r.height,
    anchorAxis: readAnchorAxis(el),
  };
}

const MORPH_STYLE_PROPS = [
  "width",
  "height",
  "max-width",
  "margin-left",
  "margin-right",
  "margin-top",
  "margin-bottom",
  "overflow",
  "transition",
] as const;

function clearMorphStyles(el: HTMLElement): void {
  for (const prop of MORPH_STYLE_PROPS) el.style.removeProperty(prop);
  delete el.dataset.morphing;
}

function applyMorphStart(
  el: HTMLElement,
  opts: { prev: MorphRect; next: MorphRect; positionFlip: boolean },
): void {
  const { prev, next, positionFlip } = opts;
  el.dataset.morphing = "true";
  el.style.transition = "none";
  if (positionFlip) {
    const isR = el.style.right !== "" && el.style.right !== "auto";
    const isB = el.style.bottom !== "" && el.style.bottom !== "auto";
    const dx = Math.round(
      isR ? next.right - prev.right : prev.left - next.left,
    );
    const dy = Math.round(
      isB ? prev.bottom - next.bottom : prev.top - next.top,
    );
    el.style.overflow = "hidden";
    el.style.width = `${Math.round(prev.w)}px`;
    el.style.height = `${Math.round(prev.h)}px`;
    if (isR) el.style.marginRight = `${dx}px`;
    else el.style.marginLeft = `${dx}px`;
    if (isB) el.style.marginBottom = `${-dy}px`;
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
    prev: MorphRect;
    next: MorphRect;
    positionFlip: boolean;
    onMorphEnd?: () => void;
  },
): () => void {
  const { prev, next, positionFlip, onMorphEnd } = opts;
  const pending = new Set<string>();
  if (!positionFlip) {
    if (Math.abs(prev.w - next.w) > 1) pending.add("width");
    if (Math.abs(prev.h - next.h) > 1) pending.add("height");
  }
  applyMorphStart(el, { prev, next, positionFlip });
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
      if (DOCK_MORPH_PROPS.has(ev.propertyName)) finish();
      return;
    }
    pending.delete(ev.propertyName);
    if (pending.size === 0) finish();
  };
  el.addEventListener("transitionend", onEnd);
  timerId = window.setTimeout(finish, positionFlip ? 200 : 360);
  return finish;
}

function measureMorphTarget<T extends HTMLElement>(
  el: T,
  resolveTarget?: BoxMorphOptions<T>["resolveTargetPosition"],
): MorphRect | null {
  clearMorphStyles(el);
  if (!resolveTarget) return readMorphRect(el);
  const nat = el.getBoundingClientRect();
  const w = Math.round(nat.width);
  const h = Math.round(nat.height);
  if (w <= 0 || h <= 0) return null;
  resolveTarget(el, { w, h });
  const t = el.getBoundingClientRect();
  return {
    left: t.left,
    right: t.right,
    top: t.top,
    bottom: t.bottom,
    w,
    h,
    anchorAxis: readAnchorAxis(el),
  };
}

function isMorphSignificant(
  prev: MorphRect,
  next: MorphRect,
  positionFlip: boolean,
): boolean {
  if (Math.abs(prev.w - next.w) > 1 || Math.abs(prev.h - next.h) > 1) {
    return true;
  }
  if (!positionFlip) return false;
  return (
    Math.abs(prev.left - next.left) > 1 || Math.abs(prev.top - next.top) > 1
  );
}

function canRunMorph(opts: {
  el: HTMLElement;
  prev: MorphRect | null;
  next: MorphRect | null;
  positionFlip: boolean;
  requireOpenPhase: boolean;
}): { prev: MorphRect; next: MorphRect } | null {
  const { el, prev, next, positionFlip, requireOpenPhase } = opts;
  if (!prev || !next || prefersReducedMotion()) return null;
  if (requireOpenPhase && el.dataset.phase !== "open") return null;
  if (positionFlip && prev.anchorAxis !== next.anchorAxis) return null;
  return isMorphSignificant(prev, next, positionFlip) ? { prev, next } : null;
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
  const cbRef = useRef({ resolveTargetPosition, onMorphEnd });
  useLayoutEffect(() => {
    cbRef.current = { resolveTargetPosition, onMorphEnd };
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
    const ro = new ResizeObserver(() => {
      if (el.dataset.morphing === "true") return;
      const rect = readMorphRect(el);
      if (rect) prevRectRef.current = rect;
    });
    ro.observe(el);
    return (): void => ro.disconnect();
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
    const next = measureMorphTarget(el, cbRef.current.resolveTargetPosition);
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
      cbRef.current.onMorphEnd?.();
      return undefined;
    }
    const finish = startBoxMorph(el, {
      ...pair,
      positionFlip,
      onMorphEnd: () => cbRef.current.onMorphEnd?.(),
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
    if (liveRectKey && el && !disabled && el.dataset.morphing !== "true") {
      captureRect();
    }
  }, [captureRect, disabled, liveRectKey, ref]);

  return { captureRect };
}
