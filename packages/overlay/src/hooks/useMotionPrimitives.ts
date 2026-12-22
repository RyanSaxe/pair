/**
 * Shared WAAPI motion primitives and list FLIP hook used across overlay
 * surfaces (`TopEdgeConsole`, `WorkbenchList`, `WorkbenchHubList`,
 * `WorkbenchPane`, `ThreadMessages`, and `SendPopover`).
 *
 * Every animation uses 180-210ms ease-out motion, cancels prior in-flight
 * animations cleanly on rapid updates, and bypasses completely when
 * `prefers-reduced-motion: reduce` is active.
 */
import { useLayoutEffect, useRef, type RefObject } from "react";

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

export function cancelElementAnimations(el: Element | null | undefined): void {
  if (!el || typeof el.getAnimations !== "function") return;
  for (const anim of el.getAnimations()) {
    anim.cancel();
  }
}

export interface OpenHeightOptions {
  readonly fromHeight?: number;
  readonly durationMs?: number;
  readonly translateY?: number;
  readonly fromOpacity?: number;
}

function buildOpenHeightKeyframes(
  fullH: number,
  opts: OpenHeightOptions,
): Keyframe[] {
  const fromH = Math.max(0, Math.min(fullH, opts.fromHeight ?? 0));
  const dy = opts.translateY ?? -4;
  return [
    {
      height: `${fromH}px`,
      opacity: opts.fromOpacity ?? 0,
      transform: dy === 0 ? "none" : `translateY(${dy}px)`,
    },
    {
      height: `${fullH}px`,
      opacity: 1,
      transform: "translateY(0)",
    },
  ];
}

export function animateOpenHeight(
  el: HTMLElement,
  opts: OpenHeightOptions = {},
): Animation | null {
  if (prefersReducedMotion() || typeof el.animate !== "function") return null;
  cancelElementAnimations(el);
  const fullH = el.getBoundingClientRect().height;
  if (fullH <= 0) return null;
  const prevOverflow = el.style.overflow;
  el.style.overflow = "hidden";
  const anim = el.animate(buildOpenHeightKeyframes(fullH, opts), {
    duration: opts.durationMs ?? MOTION_ENTER_MS,
    easing: MOTION_EASE,
  });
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

function measureFlipRows(rows: readonly HTMLElement[]): Map<string, number> {
  const map = new Map<string, number>();
  for (const row of rows) {
    const key = row.getAttribute("data-flip-key");
    if (!key) continue;
    cancelElementAnimations(row);
    map.set(key, row.getBoundingClientRect().top);
  }
  return map;
}

function animateFlipRow(
  row: HTMLElement,
  prevTop: number | undefined,
  nextTop: number | undefined,
): void {
  if (nextTop === undefined || typeof row.animate !== "function") return;
  if (prevTop === undefined) {
    row.animate(
      [
        { opacity: 0, transform: "translateY(-4px)" },
        { opacity: 1, transform: "translateY(0)" },
      ],
      { duration: 190, easing: MOTION_EASE },
    );
    return;
  }
  const deltaY = prevTop - nextTop;
  if (Math.abs(deltaY) > 1) {
    row.animate(
      [
        { transform: `translateY(${deltaY}px)` },
        { transform: "translateY(0)" },
      ],
      { duration: MOTION_ENTER_MS, easing: MOTION_EASE },
    );
  }
}

/**
 * Cross-section FLIP glide for keyed list rows (`[data-flip-key]`).
 * Animates only within the same `epochKey` (same tab + same filter/query),
 * keeping tab switches and live search typing immediate.
 */
export function useListFlip(
  containerRef: RefObject<HTMLElement | null>,
  epochKey: string,
  orderSignature: string,
): void {
  const prevEpochRef = useRef<string | null>(null);
  const prevPositionsRef = useRef<Map<string, number>>(new Map());

  useLayoutEffect(() => {
    const box = containerRef.current;
    if (!box || orderSignature.length < 0) return;
    const rows = Array.from(
      box.querySelectorAll<HTMLElement>("[data-flip-key]"),
    );
    const sameEpoch = prevEpochRef.current === epochKey;
    const prevMap = prevPositionsRef.current;
    const nextMap = measureFlipRows(rows);

    if (sameEpoch && prevMap.size > 0 && !prefersReducedMotion()) {
      for (const row of rows) {
        const key = row.getAttribute("data-flip-key");
        if (key) animateFlipRow(row, prevMap.get(key), nextMap.get(key));
      }
    }

    prevEpochRef.current = epochKey;
    prevPositionsRef.current = nextMap;
  }, [containerRef, epochKey, orderSignature]);
}
