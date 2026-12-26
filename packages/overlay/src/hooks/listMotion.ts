/**
 * Single-owner list motion (content-coordinate FLIP, mid-flight continuation,
 * owned scroll anchoring, inert exit fade-outs, and sliding tab indicator).
 *
 * Tracks only its own WAAPI animations in a private Map so CSS highlights like
 * `cw-incoming-wash` are never cancelled.
 */
import { useLayoutEffect, useRef, type RefObject } from "react";
import {
  MOTION_EASE,
  MOTION_ENTER_MS,
  prefersReducedMotion,
} from "./surfaceMotion.ts";

const SCROLL_ANCHOR_THRESHOLD_PX = 8;
const EXIT_GHOST_MS = 110;

interface RowSnap {
  readonly top: number;
  readonly height: number;
  readonly clone: HTMLElement;
}

export interface ListMotionOptions {
  readonly containerRef: RefObject<HTMLElement | null>;
  readonly scrollContainerRef?: RefObject<HTMLElement | null>;
  readonly epochKey: string;
  readonly orderSignature: string;
  /** Incrementing this skips FLIP travel (used on pill reveal scroll-to-top). */
  readonly suppressFlipSeq?: number;
  readonly anchorScrollWhenScrolledDown?: boolean;
}

function readTranslateY(el: HTMLElement): number {
  const raw = window.getComputedStyle(el).transform;
  if (!raw || raw === "none" || typeof DOMMatrixReadOnly === "undefined") {
    return 0;
  }
  try {
    return new DOMMatrixReadOnly(raw).f;
  } catch {
    return 0;
  }
}

function cloneExitGhost(el: HTMLElement): HTMLElement {
  const node = el.cloneNode(true);
  const ghost =
    node instanceof HTMLElement ? node : document.createElement("div");
  ghost.removeAttribute("data-flip-key");
  for (const inner of ghost.querySelectorAll("[data-flip-key]")) {
    inner.removeAttribute("data-flip-key");
  }
  ghost.removeAttribute("id");
  ghost.removeAttribute("aria-selected");
  ghost.setAttribute("data-list-exit-ghost", "true");
  ghost.setAttribute("aria-hidden", "true");
  ghost.inert = true;
  ghost.tabIndex = -1;
  return ghost;
}

function readKeyedRows(container: HTMLElement): Map<string, HTMLElement> {
  const map = new Map<string, HTMLElement>();
  for (const child of container.children) {
    if (!(child instanceof HTMLElement)) continue;
    const key = child.getAttribute("data-flip-key");
    if (key) map.set(key, child);
  }
  return map;
}

function computeScrollAnchorDelta(opts: {
  readonly scrollEl: HTMLElement | null;
  readonly prevSnaps: ReadonlyMap<string, RowSnap>;
  readonly nextRows: ReadonlyMap<string, HTMLElement>;
}): number {
  const { scrollEl, prevSnaps, nextRows } = opts;
  if (!scrollEl || scrollEl.scrollTop <= SCROLL_ANCHOR_THRESHOLD_PX) return 0;
  const prevScrollTop = scrollEl.scrollTop;
  let anchorShift = 0;
  for (const [key, prev] of prevSnaps.entries()) {
    if (prev.top + prev.height <= prevScrollTop) continue;
    const nextEl = nextRows.get(key);
    if (!nextEl) continue;
    anchorShift = nextEl.offsetTop - prev.top;
    break;
  }
  if (Math.abs(anchorShift) <= 0.5) return 0;
  scrollEl.scrollTop = Math.max(0, prevScrollTop + anchorShift);
  return scrollEl.scrollTop - prevScrollTop;
}

function runOwnedAnimation(opts: {
  readonly anims: Map<Element, Animation>;
  readonly el: HTMLElement;
  readonly keyframes: Keyframe[];
  readonly duration: number;
}): void {
  const { anims, el, keyframes, duration } = opts;
  if (typeof el.animate !== "function") return;
  const anim = el.animate(keyframes, { duration, easing: MOTION_EASE });
  anims.set(el, anim);
  const cleanup = (): void => {
    if (anims.get(el) === anim) anims.delete(el);
  };
  anim.addEventListener("finish", cleanup, { once: true });
  anim.addEventListener("cancel", cleanup, { once: true });
}

function spawnExitGhost(opts: {
  readonly container: HTMLElement;
  readonly snap: RowSnap;
  readonly scrollDelta: number;
  readonly ghosts: Set<HTMLElement>;
}): void {
  const { container, snap, scrollDelta, ghosts } = opts;
  const { clone } = snap;
  if (typeof clone.animate !== "function") return;
  clone.style.position = "absolute";
  clone.style.left = "0";
  clone.style.right = "0";
  clone.style.top = `${snap.top + scrollDelta}px`;
  clone.style.pointerEvents = "none";
  clone.style.zIndex = "0";
  container.appendChild(clone);
  ghosts.add(clone);
  const anim = clone.animate(
    [
      { opacity: 1, transform: "translateY(0)" },
      { opacity: 0, transform: "translateY(-4px)" },
    ],
    {
      duration: EXIT_GHOST_MS,
      easing: "ease-out",
    },
  );
  const cleanup = (): void => {
    ghosts.delete(clone);
    clone.remove();
  };
  anim.addEventListener("finish", cleanup, { once: true });
  anim.addEventListener("cancel", cleanup, { once: true });
}

function clearGhosts(ghosts: Set<HTMLElement>): void {
  for (const ghost of ghosts) ghost.remove();
  ghosts.clear();
}

function captureNextSnaps(
  rows: ReadonlyMap<string, HTMLElement>,
): Map<string, RowSnap> {
  const snaps = new Map<string, RowSnap>();
  for (const [key, el] of rows.entries()) {
    snaps.set(key, {
      top: el.offsetTop,
      height: el.offsetHeight,
      clone: cloneExitGhost(el),
    });
  }
  return snaps;
}

function captureLiveOffsetsAndCancelOwned(
  rows: ReadonlyMap<string, HTMLElement>,
  anims: Map<Element, Animation>,
): Map<string, number> {
  const liveOffsets = new Map<string, number>();
  for (const [key, el] of rows.entries()) {
    const owned = anims.get(el);
    if (!owned) continue;
    liveOffsets.set(key, readTranslateY(el));
    owned.cancel();
    anims.delete(el);
  }
  return liveOffsets;
}

function animateListDiff(opts: {
  readonly container: HTMLElement;
  readonly prevSnaps: ReadonlyMap<string, RowSnap>;
  readonly nextRows: ReadonlyMap<string, HTMLElement>;
  readonly liveOffsets: ReadonlyMap<string, number>;
  readonly scrollDelta: number;
  readonly suppressed: boolean;
  readonly anims: Map<Element, Animation>;
  readonly ghosts: Set<HTMLElement>;
}): void {
  const { container, prevSnaps, nextRows, liveOffsets, scrollDelta } = opts;
  const { suppressed, anims, ghosts } = opts;
  for (const [key, el] of nextRows.entries()) {
    const prev = prevSnaps.get(key);
    if (!prev) {
      runOwnedAnimation({
        anims,
        el,
        keyframes: [{ opacity: 0 }, { opacity: 1 }],
        duration: 180,
      });
      continue;
    }
    if (suppressed) continue;
    const visualPrevTop = prev.top + (liveOffsets.get(key) ?? 0);
    const dy = visualPrevTop - el.offsetTop + scrollDelta;
    if (Math.abs(dy) > 1) {
      runOwnedAnimation({
        anims,
        el,
        keyframes: [
          { transform: `translateY(${dy}px)` },
          { transform: "translateY(0)" },
        ],
        duration: MOTION_ENTER_MS,
      });
    }
  }
  if (suppressed) return;
  for (const [key, snap] of prevSnaps.entries()) {
    if (!nextRows.has(key)) {
      spawnExitGhost({ container, snap, scrollDelta, ghosts });
    }
  }
}

function stepListMotion(opts: {
  readonly container: HTMLElement;
  readonly scrollEl: HTMLElement | null;
  readonly sameEpoch: boolean;
  readonly suppressed: boolean;
  readonly anchorScrollWhenScrolledDown: boolean;
  readonly prevSnaps: ReadonlyMap<string, RowSnap>;
  readonly anims: Map<Element, Animation>;
  readonly ghosts: Set<HTMLElement>;
}): Map<string, RowSnap> {
  const { container, scrollEl, sameEpoch, suppressed, prevSnaps } = opts;
  const { anims, ghosts } = opts;
  const nextRows = readKeyedRows(container);
  const liveOffsets = captureLiveOffsetsAndCancelOwned(nextRows, anims);
  if (!sameEpoch || suppressed) clearGhosts(ghosts);

  const shouldAnchor =
    sameEpoch && !suppressed && opts.anchorScrollWhenScrolledDown;
  const scrollDelta = shouldAnchor
    ? computeScrollAnchorDelta({ scrollEl, prevSnaps, nextRows })
    : 0;

  if (sameEpoch && prevSnaps.size > 0 && !prefersReducedMotion()) {
    animateListDiff({
      container,
      prevSnaps,
      nextRows,
      liveOffsets,
      scrollDelta,
      suppressed,
      anims,
      ghosts,
    });
  }
  return captureNextSnaps(nextRows);
}

export function useListMotion(opts: ListMotionOptions): void {
  const {
    containerRef,
    scrollContainerRef,
    epochKey,
    orderSignature,
    suppressFlipSeq = 0,
    anchorScrollWhenScrolledDown = false,
  } = opts;
  const prevEpochRef = useRef<string | null>(null);
  const prevSuppressRef = useRef(suppressFlipSeq);
  const prevSnapsRef = useRef<Map<string, RowSnap>>(new Map());
  const animsRef = useRef<Map<Element, Animation>>(new Map());
  const ghostsRef = useRef<Set<HTMLElement>>(new Set());

  useLayoutEffect(() => {
    const anims = animsRef.current;
    const ghosts = ghostsRef.current;
    return (): void => {
      for (const anim of anims.values()) anim.cancel();
      anims.clear();
      clearGhosts(ghosts);
    };
  }, []);

  useLayoutEffect(() => {
    const container = containerRef.current;
    if (!container || orderSignature.length < 0) return;
    const sameEpoch = prevEpochRef.current === epochKey;
    const suppressed = suppressFlipSeq !== prevSuppressRef.current;
    prevEpochRef.current = epochKey;
    prevSuppressRef.current = suppressFlipSeq;
    prevSnapsRef.current = stepListMotion({
      container,
      scrollEl: scrollContainerRef?.current ?? null,
      sameEpoch,
      suppressed,
      anchorScrollWhenScrolledDown,
      prevSnaps: prevSnapsRef.current,
      anims: animsRef.current,
      ghosts: ghostsRef.current,
    });
  }, [
    containerRef,
    scrollContainerRef,
    epochKey,
    orderSignature,
    suppressFlipSeq,
    anchorScrollWhenScrolledDown,
  ]);
}

function applyTabIndicatorPosition(
  list: HTMLElement,
  bar: HTMLElement,
  activeKey: string,
): void {
  const active = list.querySelector<HTMLElement>(`[data-tab="${activeKey}"]`);
  if (!active) {
    bar.style.opacity = "0";
    return;
  }
  bar.style.opacity = "1";
  bar.style.transform = `translateX(${active.offsetLeft}px)`;
  bar.style.width = `${active.offsetWidth}px`;
}

/** Positions a single sliding underline indicator under the active tab button. */
export function useTabIndicator(
  listRef: RefObject<HTMLElement | null>,
  indicatorRef: RefObject<HTMLElement | null>,
  activeKey: string,
): void {
  const readyRef = useRef(false);
  useLayoutEffect(() => {
    const list = listRef.current;
    const bar = indicatorRef.current;
    if (!list || !bar) return undefined;
    let rafId = 0;
    const sync = (): void => {
      applyTabIndicatorPosition(list, bar, activeKey);
      if (!readyRef.current) {
        readyRef.current = true;
        rafId = requestAnimationFrame(() => {
          if (bar.isConnected) bar.dataset.ready = "true";
        });
      }
    };
    sync();
    if (typeof ResizeObserver === "undefined") {
      return (): void => cancelAnimationFrame(rafId);
    }
    const ro = new ResizeObserver(() => {
      cancelAnimationFrame(rafId);
      rafId = requestAnimationFrame(() => {
        if (list.isConnected && bar.isConnected) {
          applyTabIndicatorPosition(list, bar, activeKey);
        }
      });
    });
    ro.observe(list);
    return (): void => {
      cancelAnimationFrame(rafId);
      ro.disconnect();
    };
  }, [listRef, indicatorRef, activeKey]);
}
