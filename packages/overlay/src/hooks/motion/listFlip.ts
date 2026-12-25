/** FLIP reorder animation for rows marked with `data-flip-key`. */
import { useLayoutEffect, useRef, type RefObject } from "react";
import {
  cancelElementAnimations,
  MOTION_EASE,
  MOTION_ENTER_MS,
  prefersReducedMotion,
} from "./waapi.ts";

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
  const dy = prevTop - nextTop;
  if (Math.abs(dy) > 1) {
    row.animate(
      [{ transform: `translateY(${dy}px)` }, { transform: "translateY(0)" }],
      { duration: MOTION_ENTER_MS, easing: MOTION_EASE },
    );
  }
}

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
    const nextMap = new Map<string, number>();
    for (const row of rows) {
      const key = row.getAttribute("data-flip-key");
      if (!key) continue;
      cancelElementAnimations(row);
      nextMap.set(key, row.getBoundingClientRect().top);
    }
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
