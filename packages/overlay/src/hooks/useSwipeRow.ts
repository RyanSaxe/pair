import {
  useEffect,
  useEffectEvent,
  useRef,
  useSyncExternalStore,
  type RefObject,
} from "react";
import { prefersReducedMotion } from "./surfaceMotion.ts";
import { capturePointer } from "./useDomPrimitives.ts";

const SWIPE_SLOP_PX = 8;
const VERTICAL_ANGLE_RATIO = 0.85;
const OPEN_PROGRESS_THRESHOLD = 0.42;
const ROW_FLICK_VELOCITY = 0.35;
const FULL_SWIPE_RATIO = 0.62;
const FULL_SWIPE_EXTRA_PX = 56;
const CLICK_SUPPRESS_MS = 350;
/** Inset band skips 0..19px so iOS Safari's system page-back gesture is never fought. */
const INSET_LEFT_MIN_PX = 20;
const INSET_LEFT_MAX_PX = 56;
const BACK_COMMIT_PROGRESS = 0.35;
const BACK_FLICK_VELOCITY = 0.55;
const BACK_FLICK_MIN_PROGRESS = 0.25;
const LIST_PEEK_OFFSET_PCT = 28;
const LIST_MIN_OPACITY = 0.72;
const EDITABLE_SELECTOR =
  'input, textarea, select, [contenteditable="true"], [contenteditable=""]';

let openSwipeRowId: string | null = null;
const swipeListeners = new Set<() => void>();

function setOpenSwipeRowId(id: string | null): void {
  if (openSwipeRowId === id) return;
  openSwipeRowId = id;
  for (const listener of swipeListeners) listener();
}

export const closeOpenSwipeRow = (): void => setOpenSwipeRowId(null);

function subscribeOpenSwipeRow(listener: () => void): () => void {
  swipeListeners.add(listener);
  return (): void => {
    swipeListeners.delete(listener);
  };
}

// ── Shared horizontal pointer-swipe engine ──

interface HorizontalSwipeState<TMeta> {
  readonly pointerId: number;
  readonly startX: number;
  readonly startY: number;
  readonly meta: TMeta;
  phase: "pending" | "dragging";
  lastX: number;
  lastTime: number;
  dx: number;
  vx: number;
}

interface HorizontalSwipeConfig<TMeta> {
  readonly target: HTMLElement;
  readonly onStart: (ev: PointerEvent) => TMeta | null;
  readonly shouldAbort: (dx: number, meta: TMeta) => boolean;
  readonly onLock: (ev: PointerEvent, meta: TMeta) => void;
  readonly onMove: (dx: number, state: HorizontalSwipeState<TMeta>) => void;
  readonly onEnd: (
    state: HorizontalSwipeState<TMeta>,
    cancelled: boolean,
  ) => void;
  readonly onClickWhileIdle?: (ev: MouseEvent) => void;
}

function attachHorizontalSwipe<TMeta>(
  cfg: HorizontalSwipeConfig<TMeta>,
): () => void {
  const rootAbort = new AbortController();
  let dragAbort: AbortController | null = null;
  let session: HorizontalSwipeState<TMeta> | null = null;
  let suppressClickUntil = 0;

  const endDrag = (cancelled: boolean): void => {
    dragAbort?.abort();
    dragAbort = null;
    const cur = session;
    session = null;
    if (!cur || cur.phase !== "dragging") return;
    suppressClickUntil = performance.now() + CLICK_SUPPRESS_MS;
    cfg.onEnd(cur, cancelled);
  };

  const onPointerMove = (ev: PointerEvent): void => {
    if (!session || ev.pointerId !== session.pointerId) return;
    const dx = ev.clientX - session.startX;
    const dy = ev.clientY - session.startY;
    if (session.phase === "pending") {
      if (Math.hypot(dx, dy) < SWIPE_SLOP_PX) return;
      if (
        Math.abs(dy) > Math.abs(dx) * VERTICAL_ANGLE_RATIO ||
        cfg.shouldAbort(dx, session.meta)
      ) {
        dragAbort?.abort();
        dragAbort = null;
        session = null;
        return;
      }
      session.phase = "dragging";
      cfg.onLock(ev, session.meta);
      capturePointer(cfg.target, ev.pointerId);
    }
    const now = performance.now();
    const dt = now - session.lastTime;
    if (dt > 4) {
      session.vx = (ev.clientX - session.lastX) / dt;
      session.lastX = ev.clientX;
      session.lastTime = now;
    }
    session.dx = dx;
    cfg.onMove(dx, session);
  };

  cfg.target.addEventListener(
    "pointerdown",
    (ev) => {
      if (!ev.isPrimary || (ev.pointerType === "mouse" && ev.button !== 0)) {
        return;
      }
      const meta = cfg.onStart(ev);
      if (meta === null) return;
      dragAbort?.abort();
      dragAbort = new AbortController();
      session = {
        pointerId: ev.pointerId,
        startX: ev.clientX,
        startY: ev.clientY,
        meta,
        phase: "pending",
        lastX: ev.clientX,
        lastTime: performance.now(),
        dx: 0,
        vx: 0,
      };
      const { signal } = dragAbort;
      window.addEventListener("pointermove", onPointerMove, {
        passive: true,
        signal,
      });
      window.addEventListener("pointerup", () => endDrag(false), { signal });
      window.addEventListener("pointercancel", () => endDrag(true), { signal });
    },
    { passive: true, signal: rootAbort.signal },
  );
  cfg.target.addEventListener(
    "click",
    (ev) => {
      if (performance.now() < suppressClickUntil) {
        ev.preventDefault();
        ev.stopPropagation();
        return;
      }
      cfg.onClickWhileIdle?.(ev);
    },
    { capture: true, signal: rootAbort.signal },
  );
  return (): void => {
    rootAbort.abort();
    dragAbort?.abort();
  };
}

// ── Swipeable list row (left-swipe action tray + optional full swipe) ──

interface RowSwipeMeta {
  readonly initialOffset: number;
  readonly trayWidth: number;
  readonly rowWidth: number;
  offset: number;
}

const fullSwipeFloor = (trayWidth: number, rowWidth: number): number =>
  Math.max(trayWidth + FULL_SWIPE_EXTRA_PX, rowWidth * FULL_SWIPE_RATIO);

function computeSwipeOffset(
  raw: number,
  meta: RowSwipeMeta,
  allowFullSwipe: boolean,
): { readonly offset: number; readonly fullReady: boolean } {
  const { trayWidth, rowWidth } = meta;
  if (raw >= 0) return { offset: 0, fullReady: false };
  if (raw >= -trayWidth) return { offset: raw, fullReady: false };
  const over = -raw - trayWidth;
  if (!allowFullSwipe) {
    return { offset: -(trayWidth + over * 0.22), fullReady: false };
  }
  const maxSlide = Math.max(
    trayWidth + FULL_SWIPE_EXTRA_PX + 24,
    rowWidth * 0.78,
  );
  const damped = Math.min(maxSlide, trayWidth + over * 0.68);
  return {
    offset: -damped,
    fullReady: damped >= fullSwipeFloor(trayWidth, rowWidth),
  };
}

function decideSwipeRelease(
  state: HorizontalSwipeState<RowSwipeMeta>,
  cancelled: boolean,
  allowFullSwipe: boolean,
): "full" | "open" | "close" {
  if (cancelled) return "close";
  const dist = -state.meta.offset;
  if (
    allowFullSwipe &&
    dist >= fullSwipeFloor(state.meta.trayWidth, state.meta.rowWidth)
  ) {
    return "full";
  }
  if (state.vx >= ROW_FLICK_VELOCITY) return "close";
  if (
    dist >= state.meta.trayWidth * OPEN_PROGRESS_THRESHOLD ||
    (state.vx <= -ROW_FLICK_VELOCITY && dist >= 20)
  ) {
    return "open";
  }
  return "close";
}

const measureTrayWidth = (
  tray: HTMLElement | null,
  fallback: number,
): number => {
  const measured = tray ? Math.round(tray.getBoundingClientRect().width) : 0;
  return measured > 0 ? measured : fallback;
};

function applySettledRowState(
  row: HTMLElement,
  fg: HTMLElement,
  opts: { readonly open: boolean; readonly trayWidth: number },
): void {
  delete row.dataset.swiping;
  delete row.dataset.fullSwipe;
  row.dataset.swipeOpen = opts.open ? "true" : "false";
  row.dataset.trayVisible = opts.open ? "true" : "false";
  fg.style.transform = opts.open
    ? `translate3d(${-opts.trayWidth}px, 0, 0)`
    : "";
}

export function useSwipeRow(opts: {
  readonly rowId: string;
  readonly enabled: boolean;
  readonly fallbackTrayWidth: number;
  readonly onFullSwipe?: () => void;
  readonly rowRef: RefObject<HTMLDivElement | null>;
  readonly fgRef: RefObject<HTMLDivElement | null>;
  readonly trayRef: RefObject<HTMLDivElement | null>;
}): { readonly isOpen: boolean } {
  const { rowId, enabled, fallbackTrayWidth, rowRef, fgRef, trayRef } = opts;
  const openId = useSyncExternalStore(
    subscribeOpenSwipeRow,
    () => openSwipeRowId,
    () => null,
  );
  const isOpen = enabled && openId === rowId;
  const draggingRef = useRef(false);
  const hasFullSwipe = opts.onFullSwipe !== undefined;
  const runFullSwipe = useEffectEvent(() => opts.onFullSwipe?.());

  useEffect(() => {
    const row = isOpen ? rowRef.current : null;
    if (!row) return undefined;
    const abort = new AbortController();
    const { signal } = abort;
    window.addEventListener(
      "pointerdown",
      (ev) => {
        if (!ev.composedPath().includes(row)) closeOpenSwipeRow();
      },
      { capture: true, passive: true, signal },
    );
    row.closest(".ov-scroll")?.addEventListener("scroll", closeOpenSwipeRow, {
      passive: true,
      signal,
    });
    return (): void => abort.abort();
  }, [isOpen, rowRef]);

  useEffect(() => {
    const row = rowRef.current;
    const fg = fgRef.current;
    if (!row || !fg || draggingRef.current) return;
    applySettledRowState(row, fg, {
      open: isOpen,
      trayWidth: measureTrayWidth(trayRef.current, fallbackTrayWidth),
    });
  }, [isOpen, fallbackTrayWidth, rowRef, fgRef, trayRef]);

  useEffect(
    () => (): void => {
      if (openSwipeRowId === rowId) closeOpenSwipeRow();
    },
    [rowId],
  );

  useEffect(() => {
    if (!enabled) {
      if (openSwipeRowId === rowId) closeOpenSwipeRow();
      return undefined;
    }
    const row = rowRef.current;
    const fg = fgRef.current;
    if (!row || !fg) return undefined;
    const detach = attachHorizontalSwipe<RowSwipeMeta>({
      target: fg,
      onStart: () => {
        const trayWidth = measureTrayWidth(trayRef.current, fallbackTrayWidth);
        if (trayWidth <= 0) return null;
        const initialOffset = openSwipeRowId === rowId ? -trayWidth : 0;
        return {
          initialOffset,
          trayWidth,
          rowWidth: Math.max(1, row.getBoundingClientRect().width),
          offset: initialOffset,
        };
      },
      shouldAbort: (dx, meta) => meta.initialOffset === 0 && dx > 0,
      onLock: () => {
        draggingRef.current = true;
        if (openSwipeRowId !== rowId) setOpenSwipeRowId(null);
        row.dataset.swiping = "true";
      },
      onMove: (dx, state) => {
        const { offset, fullReady } = computeSwipeOffset(
          state.meta.initialOffset + dx,
          state.meta,
          hasFullSwipe,
        );
        state.meta.offset = offset;
        fg.style.transform = `translate3d(${offset.toFixed(1)}px, 0, 0)`;
        row.dataset.trayVisible = offset < -2 ? "true" : "false";
        row.dataset.fullSwipe = fullReady ? "true" : "false";
      },
      onEnd: (state, cancelled) => {
        draggingRef.current = false;
        const outcome = decideSwipeRelease(state, cancelled, hasFullSwipe);
        const nextOpen = outcome === "open";
        setOpenSwipeRowId(nextOpen ? rowId : null);
        applySettledRowState(row, fg, {
          open: nextOpen,
          trayWidth: state.meta.trayWidth,
        });
        if (outcome === "full") runFullSwipe();
      },
      onClickWhileIdle: (ev) => {
        if (openSwipeRowId !== rowId) return;
        ev.preventDefault();
        ev.stopPropagation();
        closeOpenSwipeRow();
      },
    });
    return (): void => {
      detach();
      draggingRef.current = false;
      applySettledRowState(row, fg, {
        open: false,
        trayWidth: fallbackTrayWidth,
      });
    };
  }, [enabled, fallbackTrayWidth, hasFullSwipe, rowId, rowRef, fgRef, trayRef]);

  return { isOpen };
}

// ── Mobile edge swipe-back gesture ──

function hasHorizontalScrollAncestor(
  target: Element | null,
  stopAt: HTMLElement,
): boolean {
  for (
    let cur: Element | null = target;
    cur && cur !== stopAt;
    cur = cur.parentElement
  ) {
    if (cur instanceof HTMLElement && cur.scrollWidth > cur.clientWidth + 1) {
      const overflowX = window.getComputedStyle(cur).overflowX;
      if (overflowX === "auto" || overflowX === "scroll") return true;
    }
  }
  return false;
}

function clearBackSwipeStyles(
  pane: HTMLElement,
  listStage: HTMLElement | null,
): void {
  delete pane.dataset.backSwiping;
  pane.style.transition = "";
  pane.style.transform = "";
  if (!listStage) return;
  delete listStage.dataset.backSwiping;
  listStage.style.transition = "";
  listStage.style.transform = "";
  listStage.style.opacity = "";
}

export function useMobileEdgeSwipeBack(opts: {
  readonly enabled: boolean;
  readonly paneRef: RefObject<HTMLElement | null>;
  readonly listStageRef: RefObject<HTMLElement | null>;
  readonly onCommitBack: () => void;
}): void {
  const { enabled, paneRef, listStageRef } = opts;
  const commitBack = useEffectEvent(() => opts.onCommitBack());

  useEffect(() => {
    const pane = paneRef.current;
    const listStage = listStageRef.current;
    if (!enabled || !pane) {
      if (pane) clearBackSwipeStyles(pane, listStage);
      return undefined;
    }
    const detach = attachHorizontalSwipe<{ readonly width: number }>({
      target: pane,
      onStart: (ev) => {
        const targetEl = ev.target instanceof Element ? ev.target : null;
        if (targetEl?.closest(EDITABLE_SELECTOR)) return null;
        const inInset =
          ev.clientX >= INSET_LEFT_MIN_PX && ev.clientX <= INSET_LEFT_MAX_PX;
        if (
          !targetEl?.closest(".cw-pane-bar") &&
          (!inInset || hasHorizontalScrollAncestor(targetEl, pane))
        ) {
          return null;
        }
        return { width: Math.max(1, pane.getBoundingClientRect().width) };
      },
      shouldAbort: (dx) => dx <= 0,
      onLock: () => {
        pane.dataset.backSwiping = "true";
        pane.style.transition = "none";
        if (listStage) {
          listStage.dataset.backSwiping = "true";
          listStage.style.transition = "none";
        }
      },
      onMove: (dx, state) => {
        const clamped = Math.max(0, Math.min(state.meta.width, dx));
        const progress = clamped / state.meta.width;
        pane.style.transform = `translate3d(${clamped.toFixed(1)}px, 0, 0)`;
        if (!listStage) return;
        listStage.style.transform = `translate3d(${(-LIST_PEEK_OFFSET_PCT * (1 - progress)).toFixed(2)}%, 0, 0)`;
        listStage.style.opacity = (
          LIST_MIN_OPACITY +
          (1 - LIST_MIN_OPACITY) * progress
        ).toFixed(3);
      },
      onEnd: (state, cancelled) => {
        const progress = Math.max(
          0,
          Math.min(1, Math.max(0, state.dx) / state.meta.width),
        );
        const commit =
          !cancelled &&
          (progress >= BACK_COMMIT_PROGRESS ||
            (state.vx >= BACK_FLICK_VELOCITY &&
              progress >= BACK_FLICK_MIN_PROGRESS));
        if (!prefersReducedMotion()) pane.getBoundingClientRect();
        clearBackSwipeStyles(pane, listStage);
        if (commit) commitBack();
      },
    });
    return (): void => {
      detach();
      clearBackSwipeStyles(pane, listStage);
    };
  }, [enabled, paneRef, listStageRef]);
}
