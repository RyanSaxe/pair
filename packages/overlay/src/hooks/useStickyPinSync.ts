/**
 * Scroll-aware sticky-pin state hook: checks sticky header clipping and
 * sticky-anchored pin coordinates on scroll, triggering a re-render ONLY when
 * sticky visibility or a sticky-anchored pin's viewport position actually
 * changes (preserving 0 Shadow DOM mutations during scroll on ordinary pages).
 */
import { useEffect, useRef, useState } from "react";
import type { Note, Thread } from "@ryansaxe/pair-protocol/overlay-types";
import { resolveUnclippedAnchorGeometry } from "../anchors.ts";
import {
  collectTopStickyBars,
  findStickyOrFixedAncestor,
  stickyBottomForElement,
  type StickyBar,
} from "../lib/dom.ts";

function pinVisibilityToken(
  geom: { el: Element | null; rect: DOMRect },
  idx: number,
  bars: readonly StickyBar[],
): string {
  if (findStickyOrFixedAncestor(geom.el)) {
    return `f${idx}:${Math.round(geom.rect.left)},${Math.round(geom.rect.top)};`;
  }
  if (bars.length === 0) return "";
  const topBar = stickyBottomForElement(bars, geom.el);
  const topHidden = topBar > 0 && geom.rect.bottom <= topBar + 4;
  return `h${idx}:${topHidden ? 1 : 0};`;
}

function computeStickyFingerprint(
  notes: readonly Note[],
  threads: readonly Thread[],
): string {
  const bars = collectTopStickyBars();
  let maxStickyBottom = 0;
  for (const bar of bars) {
    maxStickyBottom = Math.max(maxStickyBottom, bar.bottom);
  }
  let parts = "";
  let idx = 0;
  for (const item of [...notes, ...threads]) {
    idx += 1;
    if (item.anchor.kind === "text" || item.anchor.kind === "page") continue;
    const geom = resolveUnclippedAnchorGeometry(item.anchor);
    if (geom) {
      parts += pinVisibilityToken(geom, idx, bars);
    }
  }
  return `${bars.length}|${Math.round(maxStickyBottom)}|${parts}`;
}

export function useStickyPinSync(options: {
  enabled: boolean;
  notes: readonly Note[];
  threads: readonly Thread[];
  safeBottom?: number;
}): number {
  const { enabled, notes, threads } = options;
  const [tick, setTick] = useState(0);
  const dataRef = useRef({ notes, threads });
  const lastFpRef = useRef<string | null>(null);

  useEffect(() => {
    dataRef.current = { notes, threads };
    lastFpRef.current = null;
  }, [notes, threads]);

  useEffect(() => {
    if (!enabled) return undefined;
    let rafId: number | null = null;
    const onScroll = (): void => {
      if (rafId !== null) return;
      rafId = window.requestAnimationFrame(() => {
        rafId = null;
        const { notes: curNotes, threads: curThreads } = dataRef.current;
        const nextFp = computeStickyFingerprint(curNotes, curThreads);
        if (lastFpRef.current === null) {
          lastFpRef.current = nextFp;
          if (nextFp !== "0|0|") setTick((prev) => prev + 1);
          return;
        }
        if (nextFp !== lastFpRef.current) {
          lastFpRef.current = nextFp;
          setTick((prev) => prev + 1);
        }
      });
    };
    window.addEventListener("scroll", onScroll, {
      passive: true,
      capture: true,
    });
    return (): void => {
      if (rafId !== null) window.cancelAnimationFrame(rafId);
      window.removeEventListener("scroll", onScroll, true);
    };
  }, [enabled]);

  return tick;
}
