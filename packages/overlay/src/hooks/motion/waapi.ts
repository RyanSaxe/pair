/** Shared motion timing, reduced-motion check, and one-shot WAAPI animations. */

export const MOTION_EASE = "cubic-bezier(0.22, 1, 0.36, 1)";
export const MOTION_ENTER_MS = 200;
export const MOTION_EXIT_MS = 180;

export function prefersReducedMotion(): boolean {
  return (
    typeof window !== "undefined" &&
    typeof window.matchMedia === "function" &&
    window.matchMedia("(prefers-reduced-motion: reduce)").matches
  );
}

export function afterFirstPaint(run: () => void): () => void {
  let second = 0;
  const first = requestAnimationFrame(() => {
    second = requestAnimationFrame(run);
  });
  return (): void => {
    cancelAnimationFrame(first);
    cancelAnimationFrame(second);
  };
}

export function cancelElementAnimations(el: Element | null | undefined): void {
  if (!el || typeof el.getAnimations !== "function") return;
  for (const anim of el.getAnimations()) anim.cancel();
}

interface OpenHeightOptions {
  readonly fromHeight?: number;
  readonly durationMs?: number;
  readonly translateY?: number;
  readonly fromOpacity?: number;
  /** Also grows padding and min-height, which would floor the height at 0. */
  readonly collapseBox?: boolean;
}

export function animateOpenHeight(
  el: HTMLElement,
  opts: OpenHeightOptions = {},
): Animation | null {
  if (prefersReducedMotion() || typeof el.animate !== "function") return null;
  cancelElementAnimations(el);
  const fullH = el.getBoundingClientRect().height;
  if (fullH <= 0) return null;
  const {
    fromHeight = 0,
    fromOpacity = 0,
    translateY = -4,
    durationMs = MOTION_ENTER_MS,
  } = opts;
  const fromH = Math.max(0, Math.min(fullH, fromHeight));
  const prevOverflow = el.style.overflow;
  el.style.overflow = "hidden";
  const anim = el.animate(
    [
      {
        height: `${fromH}px`,
        ...(opts.collapseBox
          ? { minHeight: "0px", paddingTop: "0px", paddingBottom: "0px" }
          : {}),
        opacity: fromOpacity,
        transform: `translateY(${translateY}px)`,
      },
      { height: `${fullH}px`, opacity: 1, transform: "translateY(0)" },
    ],
    { duration: durationMs, easing: MOTION_EASE },
  );
  const restore = (): void => {
    el.style.overflow = prevOverflow;
  };
  anim.addEventListener("finish", restore, { once: true });
  anim.addEventListener("cancel", restore, { once: true });
  return anim;
}

export function animateHighlightWash(el: HTMLElement, durationMs = 800): void {
  if (prefersReducedMotion() || typeof el.animate !== "function") return;
  const baseBg = window.getComputedStyle(el).backgroundColor;
  el.animate(
    [
      { backgroundColor: "var(--accent-soft)" },
      { backgroundColor: "var(--accent-soft)", offset: 0.28 },
      { backgroundColor: baseBg },
    ],
    { duration: durationMs, easing: "ease-out" },
  );
}
