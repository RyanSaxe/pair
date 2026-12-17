/**
 * Scroll-aware sticky-pin state hook: checks sticky header clipping and
 * sticky-anchored pin coordinates on scroll, triggering a re-render ONLY when
 * sticky visibility or a sticky-anchored pin's viewport position actually
 * changes (preserving 0 Shadow DOM mutations during scroll on ordinary pages).
 */
import { useEffect, useRef, useState } from "react";
import type { Note, Thread } from "@ryansaxe/pair-protocol/overlay-types";
import { resolveAnchorGeometry } from "../anchors.ts";
import { OVERLAY_HOST_ID } from "../chromeIgnore.ts";
import {
  collectTopStickyBars,
  findStickyOrFixedAncestor,
  stickyBottomForElement,
  type StickyBar,
} from "../sticky.ts";

function readCssBottomBarInset(propSafeBottom = 0): number {
  let cssBar = 0;
  if (typeof document !== "undefined" && typeof window !== "undefined") {
    const host = document.getElementById(OVERLAY_HOST_ID);
    if (host) {
      const raw = window
        .getComputedStyle(host)
        .getPropertyValue("--pair-bar-b");
      const parsed = Number.parseFloat(raw);
      if (Number.isFinite(parsed) && parsed > 0) cssBar = parsed;
    }
  }
  return Math.max(propSafeBottom, cssBar);
}

function pinVisibilityToken(
  geom: { el: Element | null; rect: DOMRect },
  idx: number,
  ctx: { bars: readonly StickyBar[]; safeBottom: number; bottomLimit: number },
): string {
  if (findStickyOrFixedAncestor(geom.el)) {
    return `f${idx}:${Math.round(geom.rect.left)},${Math.round(geom.rect.top)};`;
  }
  if (ctx.bars.length === 0 && ctx.safeBottom <= 0) return "";
  const topBar = stickyBottomForElement(ctx.bars, geom.el);
  const topHidden = topBar > 0 && geom.rect.top < topBar;
  const botHidden = ctx.safeBottom > 0 && geom.rect.top + 8 > ctx.bottomLimit;
  return `h${idx}:${topHidden || botHidden ? 1 : 0};`;
}

function computeStickyFingerprint(
  notes: readonly Note[],
  threads: readonly Thread[],
  propSafeBottom = 0,
): string {
  const bars = collectTopStickyBars();
  const safeBottom = readCssBottomBarInset(propSafeBottom);
  const bottomLimit =
    safeBottom > 0 ? window.innerHeight - safeBottom : Infinity;
  let parts = "";
  let idx = 0;
  for (const item of [...notes, ...threads]) {
    idx += 1;
    if (item.anchor.kind === "text" || item.anchor.kind === "page") continue;
    const geom = resolveAnchorGeometry(item.anchor);
    if (geom) {
      parts += pinVisibilityToken(geom, idx, { bars, safeBottom, bottomLimit });
    }
  }
  return `${bars.length}|${Math.round(safeBottom)}|${parts}`;
}

export function useStickyPinSync(options: {
  enabled: boolean;
  notes: readonly Note[];
  threads: readonly Thread[];
  safeBottom?: number;
}): number {
  const { enabled, notes, threads, safeBottom = 0 } = options;
  const [tick, setTick] = useState(0);
  const dataRef = useRef({ notes, threads, safeBottom });
  const lastFpRef = useRef<string | null>(null);

  useEffect(() => {
    dataRef.current = { notes, threads, safeBottom };
    lastFpRef.current = null;
  }, [notes, threads, safeBottom]);

  useEffect(() => {
    if (!enabled) return undefined;
    let rafId: number | null = null;
    const onScroll = (): void => {
      if (rafId !== null) return;
      rafId = window.requestAnimationFrame(() => {
        rafId = null;
        const {
          notes: curNotes,
          threads: curThreads,
          safeBottom: curBottom,
        } = dataRef.current;
        const nextFp = computeStickyFingerprint(
          curNotes,
          curThreads,
          curBottom,
        );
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
