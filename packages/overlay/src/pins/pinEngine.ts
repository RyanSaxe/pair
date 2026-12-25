/**
 * Single-rAF coalesced engine that tells the pin layer when to re-measure, and
 * repaints and hit-tests text highlights.
 */
import type { Note, Thread } from "@ryansaxe/pair-protocol/overlay-types";
import {
  invalidateAnchorTextCache,
  resolveUnclippedAnchorGeometry,
} from "../anchors.ts";
import {
  ensureHighlightStyles,
  hitTestPaintedRange,
  paintHighlights,
  type PaintedRange,
} from "../highlights.ts";
import { prefersReducedMotion } from "../hooks/surfaceMotion.ts";
import {
  collectTopStickyBars,
  findStickyOrFixedAncestor,
  stickyBottomForElement,
} from "../lib/dom.ts";
import { createListenerSet } from "../state/reducerStore.ts";

/**
 * Changes only when scrolling moves a mark relative to sticky or fixed chrome,
 * so ordinary pages scroll without touching the Shadow DOM.
 */
function computeStickyFingerprint(
  notes: readonly Note[],
  threads: readonly Thread[],
): string {
  const bars = collectTopStickyBars();
  const maxStickyBottom = Math.max(0, ...bars.map((bar) => bar.bottom));
  let parts = "";
  let idx = 0;
  for (const item of [...notes, ...threads]) {
    idx += 1;
    if (item.anchor.kind === "text" || item.anchor.kind === "page") continue;
    const geom = resolveUnclippedAnchorGeometry(item.anchor);
    if (!geom) continue;
    if (findStickyOrFixedAncestor(geom.el)) {
      parts += `f${idx}:${Math.round(geom.rect.left)},${Math.round(geom.rect.top)};`;
    } else if (bars.length > 0) {
      const topBar = stickyBottomForElement(bars, geom.el);
      parts += `h${idx}:${topBar > 0 && geom.rect.bottom <= topBar + 4 ? 1 : 0};`;
    }
  }
  return `${bars.length}|${Math.round(maxStickyBottom)}|${parts}`;
}

// ── Single-rAF Coalesced Pin & Highlight Engine Store ──

export interface HighlightSyncInput {
  readonly notes: readonly Note[];
  readonly threads: readonly Thread[];
  readonly activeId: string | null;
  readonly hoveredId: string | null;
  readonly currentRoute?: string;
  readonly artifactId?: string;
}

export interface PinEngine {
  readonly getTick: () => number;
  readonly subscribe: (listener: () => void) => () => void;
  readonly bumpOnce: () => void;
  readonly pulseMotion: (durationMs?: number) => void;
  readonly resetSticky: () => void;
  readonly checkStickyOnScroll: (
    notes: readonly Note[],
    threads: readonly Thread[],
  ) => void;
  readonly syncHighlights: (input: HighlightSyncInput) => void;
  readonly scheduleHighlightRepaint: () => void;
  readonly hitTestHighlight: (
    clientX: number,
    clientY: number,
  ) => PaintedRange | null;
  readonly stop: () => void;
}

export function createPinEngine(): PinEngine {
  let tick = 0;
  let rafId: number | null = null;
  let stickyRafId: number | null = null;
  let repaintTimer: number | null = null;
  let trackUntil = 0;
  let spanStart = 0;
  let lastBodyH = 0;
  let lastStickyFp: string | null = null;
  let painted: PaintedRange[] = [];
  let lastHlInput: HighlightSyncInput | null = null;
  const listeners = createListenerSet();

  const emitTick = (): void => {
    tick += 1;
    listeners.emit();
  };

  const step = (now: number): void => {
    rafId = null;
    emitTick();
    const bodyH = document.body?.scrollHeight ?? 0;
    if (lastBodyH > 0 && bodyH !== lastBodyH) {
      trackUntil = Math.max(trackUntil, now + 180);
    }
    lastBodyH = bodyH;
    if (now < trackUntil && now - spanStart < 1500) {
      rafId = window.requestAnimationFrame(step);
    } else {
      trackUntil = 0;
      spanStart = 0;
      lastBodyH = 0;
    }
  };

  const bumpOnce = (): void => {
    if (rafId === null) rafId = window.requestAnimationFrame(step);
  };

  const pulseMotion = (durationMs = 320): void => {
    if (prefersReducedMotion()) {
      bumpOnce();
      return;
    }
    const now = performance.now();
    if (spanStart === 0 || now >= trackUntil) {
      spanStart = now;
      lastBodyH = document.body?.scrollHeight ?? 0;
    }
    trackUntil = Math.max(trackUntil, now + durationMs);
    bumpOnce();
  };

  const repaintHighlightsNow = (): void => {
    if (!lastHlInput) return;
    ensureHighlightStyles();
    painted = paintHighlights(lastHlInput);
  };

  return {
    getTick: () => tick,
    subscribe: listeners.subscribe,
    bumpOnce,
    pulseMotion,
    resetSticky: () => {
      lastStickyFp = null;
    },
    checkStickyOnScroll: (notes, threads) => {
      if (stickyRafId !== null) return;
      stickyRafId = window.requestAnimationFrame(() => {
        stickyRafId = null;
        const nextFp = computeStickyFingerprint(notes, threads);
        const changed =
          lastStickyFp === null ? nextFp !== "0|0|" : nextFp !== lastStickyFp;
        lastStickyFp = nextFp;
        if (changed) emitTick();
      });
    },
    syncHighlights: (input) => {
      lastHlInput = input;
      invalidateAnchorTextCache();
      repaintHighlightsNow();
    },
    scheduleHighlightRepaint: () => {
      if (
        !lastHlInput ||
        (lastHlInput.notes.length === 0 && lastHlInput.threads.length === 0)
      ) {
        return;
      }
      invalidateAnchorTextCache();
      if (repaintTimer !== null) window.clearTimeout(repaintTimer);
      repaintTimer = window.setTimeout(() => {
        repaintTimer = null;
        repaintHighlightsNow();
      }, 100);
    },
    hitTestHighlight: (clientX, clientY) =>
      hitTestPaintedRange(painted, clientX, clientY),
    stop: () => {
      trackUntil = 0;
      spanStart = 0;
      lastBodyH = 0;
      if (rafId !== null) window.cancelAnimationFrame(rafId);
      if (stickyRafId !== null) window.cancelAnimationFrame(stickyRafId);
      if (repaintTimer !== null) window.clearTimeout(repaintTimer);
      rafId = null;
      stickyRafId = null;
      repaintTimer = null;
    },
  };
}
