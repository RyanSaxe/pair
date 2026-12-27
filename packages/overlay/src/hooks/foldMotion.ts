/**
 * Motion core helpers for WAAPI height folds, micro-pulses, and navigation
 * completion fades. Direct `el.animate()` calls live inside motion core
 * modules so reduced-motion guards and cancellation semantics stay uniform.
 */
import {
  cancelElementAnimations,
  MOTION_EASE,
  prefersReducedMotion,
} from "./surfaceMotion.ts";

const FOLD_EXIT_EASE = "cubic-bezier(0.4, 0, 0.2, 1)";

function clearFoldInlineStyle(el: HTMLElement): void {
  el.style.height = "";
  el.style.opacity = "";
}

/** Smooth WAAPI height fold that avoids WebKit's 0fr->1fr quadratic gap bug. */
export function runHeightFoldAnimation(
  el: HTMLElement,
  opts: {
    readonly open: boolean;
    readonly wasOpened: boolean;
    readonly ms: number;
  },
): (() => void) | undefined {
  const { open, wasOpened, ms } = opts;
  if (prefersReducedMotion() || typeof el.animate !== "function") {
    el.style.height = open ? "" : "0px";
    el.style.opacity = open ? "" : "0";
    return undefined;
  }
  const fromH = el.getBoundingClientRect().height;
  const fromOp =
    Number.parseFloat(window.getComputedStyle(el).opacity) || (open ? 0 : 1);
  cancelElementAnimations(el);
  if (!open) {
    if (!wasOpened) {
      el.style.height = "0px";
      el.style.opacity = "0";
      return undefined;
    }
    const anim = el.animate(
      [
        { height: `${fromH}px`, opacity: fromOp },
        { height: "0px", opacity: 0 },
      ],
      { duration: ms, easing: FOLD_EXIT_EASE, fill: "forwards" },
    );
    return () => anim.cancel();
  }
  el.style.height = "auto";
  el.style.opacity = "1";
  const targetH = el.getBoundingClientRect().height;
  if (Math.abs(targetH - fromH) <= 1) {
    clearFoldInlineStyle(el);
    return undefined;
  }
  const anim = el.animate(
    [
      { height: `${fromH}px`, opacity: fromOp },
      { height: `${targetH}px`, opacity: 1 },
    ],
    { duration: ms, easing: MOTION_EASE },
  );
  anim.addEventListener("finish", () => clearFoldInlineStyle(el), {
    once: true,
  });
  return () => anim.cancel();
}

/** Short scale pulse for incoming-item pills; no-op under reduced motion. */
export function pulseElementScale(el: HTMLElement | null): void {
  if (!el || prefersReducedMotion() || typeof el.animate !== "function") return;
  el.animate(
    [
      { transform: "translateY(0) scale(1)" },
      { transform: "translateY(0) scale(1.06)" },
      { transform: "translateY(0) scale(1)" },
    ],
    { duration: 180, easing: MOTION_EASE },
  );
}

function parseScaleX(raw: string): number {
  const matrix = /matrix\(\s*([0-9.eE+-]+)/.exec(raw);
  if (matrix?.[1]) return Number.parseFloat(matrix[1]) || 0.15;
  const scale = /scaleX\(\s*([0-9.eE+-]+)/.exec(raw);
  if (scale?.[1]) return Number.parseFloat(scale[1]) || 0.15;
  return 0.15;
}

/** Completes the top navigation progress bar fade-out and returns a cancel handle. */
export function fadeOutNavProgress(
  el: HTMLElement,
  opts: {
    readonly fromTransform: string;
    readonly durationMs: number;
    readonly onFinish: () => void;
  },
): (() => void) | null {
  if (typeof el.animate !== "function") return null;
  const startScale = Math.max(
    0.08,
    Math.min(1, parseScaleX(opts.fromTransform)),
  );
  const endScale = Math.min(1, startScale + 0.14);
  const anim = el.animate(
    [
      { transform: `scaleX(${startScale})`, opacity: 1 },
      { transform: `scaleX(${endScale})`, opacity: 0 },
    ],
    { duration: opts.durationMs, easing: "ease-out", fill: "forwards" },
  );
  anim.addEventListener("finish", opts.onFinish, { once: true });
  return () => anim.cancel();
}
