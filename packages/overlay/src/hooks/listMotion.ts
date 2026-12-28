/**
 * Unified list & indicator motion core: content-coordinate FLIP, owned scroll
 * anchoring, inert exit ghosts, send-note row enter/delete motion, sliding tab
 * and mode-pill indicators, and workbench list/detail transitions.
 */
import { useEffect, useLayoutEffect, useRef, type RefObject } from "react";
import {
  afterFirstPaint,
  cancelElementAnimations,
  MOTION_EASE,
  MOTION_ENTER_MS,
  MOTION_EXIT_MS,
  onAnimDone,
  prefersReducedMotion,
  readTransformShift,
} from "./surfaceMotion.ts";
import { activeElementInRoot, observeResizeFrame } from "./useDomPrimitives.ts";

const SCROLL_ANCHOR_THRESHOLD_PX = 8;
const EXIT_GHOST_MS = 110;
const VIEWPORT_BUFFER_PX = 180;
const FALLBACK_VIEWPORT_BAND_PX = 1400;

interface RowSnap {
  readonly top: number;
  readonly height: number;
  readonly clone: HTMLElement | null;
}

function isInViewportBand(
  top: number,
  height: number,
  scrollEl: HTMLElement | null,
): boolean {
  if (!scrollEl || scrollEl.clientHeight <= 0) {
    return top < FALLBACK_VIEWPORT_BAND_PX;
  }
  const minTop = scrollEl.scrollTop - VIEWPORT_BUFFER_PX;
  const maxTop =
    scrollEl.scrollTop + scrollEl.clientHeight + VIEWPORT_BUFFER_PX;
  return top + height >= minTop && top <= maxTop;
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

function computeScrollAnchorDelta(
  scrollEl: HTMLElement | null,
  prevSnaps: ReadonlyMap<string, RowSnap>,
  nextRows: ReadonlyMap<string, HTMLElement>,
): number {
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

function runOwnedAnimation(
  anims: Map<Element, Animation>,
  el: HTMLElement,
  opts: { readonly keyframes: Keyframe[]; readonly duration: number },
): void {
  if (typeof el.animate !== "function") return;
  const anim = el.animate(opts.keyframes, {
    duration: opts.duration,
    easing: MOTION_EASE,
  });
  anims.set(el, anim);
  onAnimDone(anim, () => {
    if (anims.get(el) === anim) anims.delete(el);
  });
}

function spawnExitGhost(
  container: HTMLElement,
  snap: RowSnap,
  opts: { readonly scrollDelta: number; readonly ghosts: Set<HTMLElement> },
): void {
  const { clone } = snap;
  if (!clone || typeof clone.animate !== "function") return;
  Object.assign(clone.style, {
    position: "absolute",
    left: "0",
    right: "0",
    top: `${snap.top + opts.scrollDelta}px`,
    pointerEvents: "none",
    zIndex: "0",
  });
  container.appendChild(clone);
  opts.ghosts.add(clone);
  onAnimDone(
    clone.animate(
      [
        { opacity: 1, transform: "translateY(0)" },
        { opacity: 0, transform: "translateY(-4px)" },
      ],
      { duration: EXIT_GHOST_MS, easing: "ease-out" },
    ),
    () => {
      opts.ghosts.delete(clone);
      clone.remove();
    },
  );
}

function animateRowMove(opts: {
  readonly el: HTMLElement;
  readonly prev: RowSnap | undefined;
  readonly liveOffset: number;
  readonly scrollEl: HTMLElement | null;
  readonly scrollDelta: number;
  readonly suppressed: boolean;
  readonly anims: Map<Element, Animation>;
}): void {
  const { el, prev, liveOffset, scrollEl, scrollDelta, suppressed, anims } =
    opts;
  const nextVisible = isInViewportBand(el.offsetTop, el.offsetHeight, scrollEl);
  if (!prev) {
    if (nextVisible) {
      runOwnedAnimation(anims, el, {
        keyframes: [{ opacity: 0 }, { opacity: 1 }],
        duration: 180,
      });
    }
    return;
  }
  if (suppressed) return;
  const dy = prev.top + liveOffset - el.offsetTop + scrollDelta;
  if (
    Math.abs(dy) > 1 &&
    (nextVisible || isInViewportBand(prev.top, prev.height, scrollEl))
  ) {
    runOwnedAnimation(anims, el, {
      keyframes: [
        { transform: `translateY(${dy}px)` },
        { transform: "translateY(0)" },
      ],
      duration: MOTION_ENTER_MS,
    });
  }
}

function animateListDiff(opts: {
  readonly container: HTMLElement;
  readonly scrollEl: HTMLElement | null;
  readonly prevSnaps: ReadonlyMap<string, RowSnap>;
  readonly nextRows: ReadonlyMap<string, HTMLElement>;
  readonly liveOffsets: ReadonlyMap<string, number>;
  readonly scrollDelta: number;
  readonly suppressed: boolean;
  readonly anims: Map<Element, Animation>;
  readonly ghosts: Set<HTMLElement>;
}): void {
  for (const [key, el] of opts.nextRows.entries()) {
    animateRowMove({
      el,
      prev: opts.prevSnaps.get(key),
      liveOffset: opts.liveOffsets.get(key) ?? 0,
      scrollEl: opts.scrollEl,
      scrollDelta: opts.scrollDelta,
      suppressed: opts.suppressed,
      anims: opts.anims,
    });
  }
  if (opts.suppressed) return;
  for (const [key, snap] of opts.prevSnaps.entries()) {
    if (!opts.nextRows.has(key) && snap.clone) {
      spawnExitGhost(opts.container, snap, {
        scrollDelta: opts.scrollDelta,
        ghosts: opts.ghosts,
      });
    }
  }
}

function captureSnaps(
  rows: ReadonlyMap<string, HTMLElement>,
  scrollEl: HTMLElement | null,
): Map<string, RowSnap> {
  const snaps = new Map<string, RowSnap>();
  for (const [key, el] of rows.entries()) {
    snaps.set(key, {
      top: el.offsetTop,
      height: el.offsetHeight,
      clone: isInViewportBand(el.offsetTop, el.offsetHeight, scrollEl)
        ? cloneExitGhost(el)
        : null,
    });
  }
  return snaps;
}

function cancelOwnedAndMeasureOffsets(
  rows: ReadonlyMap<string, HTMLElement>,
  anims: Map<Element, Animation>,
): Map<string, number> {
  const liveOffsets = new Map<string, number>();
  for (const [key, el] of rows.entries()) {
    const owned = anims.get(el);
    if (!owned) continue;
    liveOffsets.set(key, readTransformShift(window.getComputedStyle(el)).y);
    owned.cancel();
    anims.delete(el);
  }
  return liveOffsets;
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
  const {
    container,
    scrollEl,
    sameEpoch,
    suppressed,
    prevSnaps,
    anims,
    ghosts,
  } = opts;
  const nextRows = readKeyedRows(container);
  const liveOffsets = cancelOwnedAndMeasureOffsets(nextRows, anims);
  if (!sameEpoch || suppressed) {
    for (const ghost of ghosts) ghost.remove();
    ghosts.clear();
  }
  const scrollDelta =
    sameEpoch && !suppressed && opts.anchorScrollWhenScrolledDown
      ? computeScrollAnchorDelta(scrollEl, prevSnaps, nextRows)
      : 0;
  if (sameEpoch && prevSnaps.size > 0 && !prefersReducedMotion()) {
    animateListDiff({
      container,
      scrollEl,
      prevSnaps,
      nextRows,
      liveOffsets,
      scrollDelta,
      suppressed,
      anims,
      ghosts,
    });
  }
  return captureSnaps(nextRows, scrollEl);
}

export function useListMotion(opts: {
  readonly containerRef: RefObject<HTMLElement | null>;
  readonly scrollContainerRef?: RefObject<HTMLElement | null>;
  readonly epochKey: string;
  readonly orderSignature: string;
  readonly suppressFlipSeq?: number;
  readonly anchorScrollWhenScrolledDown?: boolean;
}): void {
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
      for (const ghost of ghosts) ghost.remove();
      ghosts.clear();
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

// ── Send-queue note row enter/delete motion ──

interface SendNoteRowSnap {
  readonly clone: HTMLElement;
  readonly height: number;
  readonly index: number;
}

interface PrevSendNoteSnap {
  readonly ids: Set<string>;
  readonly rows: Map<string, SendNoteRowSnap>;
}

const COLLAPSED_FRAME: Keyframe = {
  height: "0px",
  minHeight: "0px",
  paddingTop: "0px",
  paddingBottom: "0px",
  opacity: 0,
};

function collapseDeletedNoteGhost(
  listEl: HTMLElement,
  { clone, height, index }: SendNoteRowSnap,
): void {
  if (height <= 0 || typeof clone.animate !== "function") return;
  clone.removeAttribute("data-send-note-id");
  clone.setAttribute("data-send-note-ghost", "1");
  clone.setAttribute("aria-hidden", "true");
  Object.assign(clone.style, { pointerEvents: "none", overflow: "hidden" });
  const before =
    listEl.querySelectorAll<HTMLElement>("[data-send-note-id]")[index] ?? null;
  if (before?.parentNode) before.parentNode.insertBefore(clone, before);
  else listEl.appendChild(clone);
  onAnimDone(
    clone.animate(
      [
        { height: `${height}px`, opacity: 1 },
        { ...COLLAPSED_FRAME, borderBottomWidth: "0px" },
      ],
      { duration: MOTION_EXIT_MS, easing: MOTION_EASE },
    ),
    () => clone.remove(),
  );
}

function snapshotNoteRows(listEl: HTMLElement): PrevSendNoteSnap {
  const ids = new Set<string>();
  const rows = new Map<string, SendNoteRowSnap>();
  Array.from(
    listEl.querySelectorAll<HTMLElement>("[data-send-note-id]"),
  ).forEach((el, index) => {
    const id = el.getAttribute("data-send-note-id");
    const clone = id ? el.cloneNode(true) : null;
    if (!id) return;
    ids.add(id);
    if (clone instanceof HTMLElement) {
      rows.set(id, { clone, height: el.getBoundingClientRect().height, index });
    }
  });
  return { ids, rows };
}

function animateNewNoteRow(el: HTMLElement): void {
  if (typeof el.animate !== "function") return;
  cancelElementAnimations(el);
  const fullH = el.getBoundingClientRect().height;
  if (fullH > 0) {
    const prevOverflow = el.style.overflow;
    el.style.setProperty("overflow", "hidden");
    onAnimDone(
      el.animate(
        [
          { ...COLLAPSED_FRAME, transform: "translateY(-3px)" },
          { height: `${fullH}px`, opacity: 1, transform: "translateY(0)" },
        ],
        { duration: 260, easing: MOTION_EASE },
      ),
      () => {
        el.style.overflow = prevOverflow;
      },
    );
  }
  const baseBg = window.getComputedStyle(el).backgroundColor;
  el.animate(
    [
      { backgroundColor: "var(--accent-soft)" },
      { backgroundColor: "var(--accent-soft)", offset: 0.28 },
      { backgroundColor: baseBg },
    ],
    { duration: 800, easing: "ease-out" },
  );
}

function animateNoteRowsDiff(
  listEl: HTMLElement,
  prev: PrevSendNoteSnap,
  nextSnap: PrevSendNoteSnap,
): void {
  for (const [id, info] of prev.rows.entries()) {
    if (!nextSnap.ids.has(id)) collapseDeletedNoteGhost(listEl, info);
  }
  for (const el of listEl.querySelectorAll<HTMLElement>(
    "[data-send-note-id]",
  )) {
    const id = el.getAttribute("data-send-note-id");
    if (id && !prev.ids.has(id)) animateNewNoteRow(el);
  }
}

export function useSendNotesMotion(
  listRef: RefObject<HTMLDivElement | null>,
  noteIdsKey: string,
): void {
  const prevElRef = useRef<HTMLDivElement | null>(null);
  const prevRef = useRef<PrevSendNoteSnap | null>(null);
  useLayoutEffect(() => {
    const listEl = listRef.current;
    if (!listEl || noteIdsKey.length < 0) {
      prevElRef.current = null;
      prevRef.current = null;
      return;
    }
    for (const ghost of listEl.querySelectorAll("[data-send-note-ghost]")) {
      ghost.remove();
    }
    const prev = prevElRef.current === listEl ? prevRef.current : null;
    const nextSnap = snapshotNoteRows(listEl);
    if (prev && !prefersReducedMotion()) {
      animateNoteRowsDiff(listEl, prev, nextSnap);
    }
    prevElRef.current = listEl;
    prevRef.current = nextSnap;
  }, [listRef, noteIdsKey]);
}

// ── Shared ResizeObserver-synced indicator helper (tabs & mode pill) ──

function attachResizeSync(
  observed: HTMLElement,
  sync: () => void,
  ready: { readonly ref: RefObject<boolean>; readonly onFirst: () => void },
): () => void {
  let rafId = 0;
  sync();
  if (!ready.ref.current) {
    rafId = requestAnimationFrame(() => {
      ready.ref.current = true;
      ready.onFirst();
    });
  }
  const stopResize = observeResizeFrame([observed], sync);
  return (): void => {
    cancelAnimationFrame(rafId);
    stopResize();
  };
}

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
    const sync = (): void => {
      if (!list.isConnected || !bar.isConnected) return;
      const active = list.querySelector<HTMLElement>(
        `[data-tab="${activeKey}"]`,
      );
      if (!active) {
        bar.style.opacity = "0";
        return;
      }
      bar.style.opacity = "1";
      bar.style.transform = `translateX(${active.offsetLeft}px)`;
      bar.style.width = `${active.offsetWidth}px`;
    };
    return attachResizeSync(list, sync, {
      ref: readyRef,
      onFirst: () => {
        if (bar.isConnected) bar.dataset.ready = "true";
      },
    });
  }, [listRef, indicatorRef, activeKey]);
}

export function useModePillIndicator(
  dialogRef: RefObject<HTMLDialogElement | null>,
  mode: "note" | "ask",
  active: boolean,
): void {
  const readyRef = useRef(false);
  useLayoutEffect(() => {
    const dialog = dialogRef.current;
    const list = active
      ? dialog?.querySelector<HTMLElement>(".mode-inline")
      : null;
    if (!dialog || !list) {
      readyRef.current = false;
      return undefined;
    }
    const sync = (): void => {
      if (!dialog.isConnected || !list.isConnected) return;
      const pill =
        list.querySelector<HTMLElement>(`.mode-pill.${mode}`) ??
        list.querySelector<HTMLElement>(".mode-pill.on");
      if (!pill) return;
      list.style.setProperty("--mode-pill-x", `${pill.offsetLeft}px`);
      list.style.setProperty("--mode-pill-w", `${pill.offsetWidth}px`);
    };
    return attachResizeSync(list, sync, {
      ref: readyRef,
      onFirst: () => {
        if (list.isConnected) list.dataset.indicatorReady = "true";
      },
    });
  }, [dialogRef, mode, active]);
}

export function useDetailSlideView(
  dialogRef: RefObject<HTMLDialogElement | null>,
  mobileView: "list" | "detail",
  isNarrow: boolean,
): void {
  const prevRef = useRef(mobileView);
  useLayoutEffect(() => {
    const el = dialogRef.current;
    const prev = prevRef.current;
    prevRef.current = mobileView;
    if (!el) return undefined;
    if (
      mobileView === "detail" &&
      prev === "list" &&
      isNarrow &&
      !prefersReducedMotion()
    ) {
      el.dataset.view = "entering";
      return afterFirstPaint(() => {
        if (dialogRef.current === el) el.dataset.view = "detail";
      });
    }
    el.dataset.view = mobileView;
    return undefined;
  }, [dialogRef, mobileView, isNarrow]);
}

export function useListSelectionSync(opts: {
  readonly listRef: RefObject<HTMLDivElement | null>;
  readonly scrollContainerRef?: RefObject<HTMLElement | null>;
  readonly resetScrollKey?: string;
  readonly revealSeq: number;
  readonly pillRef?: RefObject<HTMLButtonElement | null>;
  readonly incomingCount?: number;
  readonly incomingPulseSeq?: number;
}): void {
  const { listRef, scrollContainerRef, resetScrollKey, revealSeq, pillRef } =
    opts;
  const incomingCount = opts.incomingCount ?? 0;
  const incomingPulseSeq = opts.incomingPulseSeq ?? 0;
  const prevRef = useRef({
    pulse: incomingPulseSeq,
    reset: resetScrollKey,
    reveal: revealSeq,
  });

  useLayoutEffect(() => {
    if (resetScrollKey === prevRef.current.reset) return;
    prevRef.current.reset = resetScrollKey;
    scrollContainerRef?.current?.scrollTo(0, 0);
  }, [scrollContainerRef, resetScrollKey]);

  useEffect(() => {
    if (incomingPulseSeq === prevRef.current.pulse) return;
    prevRef.current.pulse = incomingPulseSeq;
    const el = incomingCount > 0 ? (pillRef?.current ?? null) : null;
    if (!el || prefersReducedMotion() || typeof el.animate !== "function") {
      return;
    }
    el.animate(
      [
        { transform: "translateY(0) scale(1)" },
        { transform: "translateY(0) scale(1.06)" },
        { transform: "translateY(0) scale(1)" },
      ],
      { duration: 180, easing: MOTION_EASE },
    );
  }, [pillRef, incomingPulseSeq, incomingCount]);

  useEffect(() => {
    if (revealSeq === prevRef.current.reveal) return;
    prevRef.current.reveal = revealSeq;
    const box = listRef.current;
    const active = box?.querySelector('[aria-selected="true"]');
    if (!box || !(active instanceof HTMLElement)) return;
    active.scrollIntoView({ block: "nearest" });
    const focused = activeElementInRoot(box);
    if (focused && focused !== active && box.contains(focused)) {
      active.focus({ preventScroll: true });
    }
  }, [listRef, revealSeq]);
}
