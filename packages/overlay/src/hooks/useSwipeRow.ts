import { useEffect, useEffectEvent, useRef, useSyncExternalStore } from "react";
import type { RefObject } from "react";

const SWIPE_SLOP_PX = 8;
const VERTICAL_ANGLE_RATIO = 0.85;
const OPEN_PROGRESS_THRESHOLD = 0.42;
const FLICK_VELOCITY_PX_MS = 0.35;
const FULL_SWIPE_RATIO = 0.62;
const FULL_SWIPE_EXTRA_PX = 56;
const CLICK_SUPPRESS_MS = 350;

let openSwipeRowId: string | null = null;
const swipeListeners = new Set<() => void>();

function notifySwipeListeners(): void {
  for (const listener of swipeListeners) listener();
}

export function getOpenSwipeRowId(): string | null {
  return openSwipeRowId;
}

export function setOpenSwipeRowId(id: string | null): void {
  if (openSwipeRowId === id) return;
  openSwipeRowId = id;
  notifySwipeListeners();
}

export function closeOpenSwipeRow(): void {
  setOpenSwipeRowId(null);
}

function subscribeOpenSwipeRow(listener: () => void): () => void {
  swipeListeners.add(listener);
  return (): void => {
    swipeListeners.delete(listener);
  };
}

export function useOpenSwipeRowId(): string | null {
  return useSyncExternalStore(
    subscribeOpenSwipeRow,
    getOpenSwipeRowId,
    () => null,
  );
}

export interface UseSwipeRowOptions {
  readonly rowId: string;
  readonly enabled: boolean;
  readonly fallbackTrayWidth: number;
  readonly onFullSwipe?: () => void;
  readonly rowRef: RefObject<HTMLDivElement | null>;
  readonly fgRef: RefObject<HTMLDivElement | null>;
  readonly trayRef: RefObject<HTMLDivElement | null>;
}

interface OffsetInput {
  readonly raw: number;
  readonly trayWidth: number;
  readonly rowWidth: number;
  readonly allowFullSwipe: boolean;
}

function computeSwipeOffset(input: OffsetInput): {
  readonly offset: number;
  readonly fullReady: boolean;
} {
  const { raw, trayWidth, rowWidth, allowFullSwipe } = input;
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
  const fullFloor = Math.max(
    trayWidth + FULL_SWIPE_EXTRA_PX,
    rowWidth * FULL_SWIPE_RATIO,
  );
  return { offset: -damped, fullReady: damped >= fullFloor };
}

interface ReleaseInput {
  readonly offset: number;
  readonly vx: number;
  readonly trayWidth: number;
  readonly rowWidth: number;
  readonly cancelled: boolean;
  readonly allowFullSwipe: boolean;
}

function decideSwipeRelease(input: ReleaseInput): "full" | "open" | "close" {
  const { offset, vx, trayWidth, rowWidth, cancelled, allowFullSwipe } = input;
  if (cancelled) return "close";
  const dist = -offset;
  if (allowFullSwipe) {
    const fullFloor = Math.max(
      trayWidth + FULL_SWIPE_EXTRA_PX,
      rowWidth * FULL_SWIPE_RATIO,
    );
    if (dist >= fullFloor) return "full";
  }
  if (vx >= FLICK_VELOCITY_PX_MS) return "close";
  if (dist >= trayWidth * OPEN_PROGRESS_THRESHOLD) return "open";
  if (vx <= -FLICK_VELOCITY_PX_MS && dist >= 20) return "open";
  return "close";
}

function measureTrayWidth(tray: HTMLElement | null, fallback: number): number {
  const measured = tray ? Math.round(tray.getBoundingClientRect().width) : 0;
  return measured > 0 ? measured : fallback;
}

function applyDragFrame(opts: {
  readonly row: HTMLElement;
  readonly fg: HTMLElement;
  readonly offset: number;
  readonly fullReady: boolean;
}): void {
  const { row, fg, offset, fullReady } = opts;
  fg.style.transform = `translate3d(${offset.toFixed(1)}px, 0, 0)`;
  row.dataset.trayVisible = offset < -2 ? "true" : "false";
  row.dataset.fullSwipe = fullReady ? "true" : "false";
}

function applySettledState(opts: {
  readonly row: HTMLElement;
  readonly fg: HTMLElement;
  readonly open: boolean;
  readonly trayWidth: number;
}): void {
  const { row, fg, open, trayWidth } = opts;
  delete row.dataset.swiping;
  delete row.dataset.fullSwipe;
  row.dataset.swipeOpen = open ? "true" : "false";
  row.dataset.trayVisible = open ? "true" : "false";
  fg.style.transform = open ? `translate3d(${-trayWidth}px, 0, 0)` : "";
}

function shouldStartSwipeDrag(ev: PointerEvent): boolean {
  if (!ev.isPrimary) return false;
  return ev.pointerType !== "mouse" || ev.button === 0;
}

interface DragSession {
  readonly pointerId: number;
  readonly startX: number;
  readonly startY: number;
  readonly initialOffset: number;
  readonly trayWidth: number;
  readonly rowWidth: number;
  phase: "pending" | "dragging" | "aborted";
  lastX: number;
  lastTime: number;
  offset: number;
  vx: number;
}

function lockDragDirection(
  session: DragSession,
  dx: number,
  dy: number,
): "wait" | "lock" | "abort" {
  if (Math.hypot(dx, dy) < SWIPE_SLOP_PX) return "wait";
  if (Math.abs(dy) > Math.abs(dx) * VERTICAL_ANGLE_RATIO) return "abort";
  if (session.initialOffset === 0 && dx > 0) return "abort";
  return "lock";
}

function updateSessionVelocity(session: DragSession, clientX: number): void {
  const now = performance.now();
  const dt = now - session.lastTime;
  if (dt <= 4) return;
  session.vx = (clientX - session.lastX) / dt;
  session.lastX = clientX;
  session.lastTime = now;
}

function useSwipeOutsideDismiss(
  isOpen: boolean,
  rowRef: RefObject<HTMLDivElement | null>,
): void {
  useEffect(() => {
    if (!isOpen) return undefined;
    const row = rowRef.current;
    if (!row) return undefined;
    const abort = new AbortController();
    const { signal } = abort;
    const onOutsidePointer = (ev: PointerEvent): void => {
      if (!ev.composedPath().includes(row)) closeOpenSwipeRow();
    };
    window.addEventListener("pointerdown", onOutsidePointer, {
      capture: true,
      passive: true,
      signal,
    });
    const scroller = row.closest(".ov-scroll");
    scroller?.addEventListener("scroll", closeOpenSwipeRow, {
      passive: true,
      signal,
    });
    return (): void => abort.abort();
  }, [isOpen, rowRef]);
}

export function useSwipeRow(opts: UseSwipeRowOptions): {
  readonly isOpen: boolean;
} {
  const { rowId, enabled, fallbackTrayWidth, rowRef, fgRef, trayRef } = opts;
  const openId = useOpenSwipeRowId();
  const isOpen = enabled && openId === rowId;
  const draggingRef = useRef(false);
  const suppressClickUntilRef = useRef(0);

  const hasFullSwipe = opts.onFullSwipe !== undefined;
  const runFullSwipe = useEffectEvent(() => opts.onFullSwipe?.());

  useSwipeOutsideDismiss(isOpen, rowRef);

  useEffect(() => {
    const row = rowRef.current;
    const fg = fgRef.current;
    if (!row || !fg || draggingRef.current) return;
    const trayWidth = measureTrayWidth(trayRef.current, fallbackTrayWidth);
    applySettledState({ row, fg, open: isOpen, trayWidth });
  }, [isOpen, fallbackTrayWidth, rowRef, fgRef, trayRef]);

  useEffect(
    () => (): void => {
      if (getOpenSwipeRowId() === rowId) closeOpenSwipeRow();
    },
    [rowId],
  );

  useEffect(() => {
    if (!enabled) {
      if (getOpenSwipeRowId() === rowId) closeOpenSwipeRow();
      return undefined;
    }
    const row = rowRef.current;
    const fg = fgRef.current;
    if (!row || !fg) return undefined;

    const rootAbort = new AbortController();
    let dragAbort: AbortController | null = null;
    let session: DragSession | null = null;

    const endDrag = (cancelled: boolean): void => {
      dragAbort?.abort();
      dragAbort = null;
      const cur = session;
      session = null;
      if (!cur || cur.phase !== "dragging") return;
      draggingRef.current = false;
      suppressClickUntilRef.current = performance.now() + CLICK_SUPPRESS_MS;
      const outcome = decideSwipeRelease({
        offset: cur.offset,
        vx: cur.vx,
        trayWidth: cur.trayWidth,
        rowWidth: cur.rowWidth,
        cancelled,
        allowFullSwipe: hasFullSwipe,
      });
      if (outcome === "full") {
        setOpenSwipeRowId(null);
        applySettledState({ row, fg, open: false, trayWidth: cur.trayWidth });
        runFullSwipe();
        return;
      }
      const nextOpen = outcome === "open";
      setOpenSwipeRowId(nextOpen ? rowId : null);
      applySettledState({ row, fg, open: nextOpen, trayWidth: cur.trayWidth });
    };

    const onPointerMove = (ev: PointerEvent): void => {
      if (!session || ev.pointerId !== session.pointerId) return;
      const dx = ev.clientX - session.startX;
      const dy = ev.clientY - session.startY;
      if (session.phase === "pending") {
        const decision = lockDragDirection(session, dx, dy);
        if (decision === "wait") return;
        if (decision === "abort") {
          session.phase = "aborted";
          dragAbort?.abort();
          dragAbort = null;
          session = null;
          return;
        }
        session.phase = "dragging";
        draggingRef.current = true;
        if (getOpenSwipeRowId() !== rowId) setOpenSwipeRowId(null);
        row.dataset.swiping = "true";
        try {
          fg.setPointerCapture(ev.pointerId);
        } catch {
          // Synthetic pointers in tests may not have an active pointer capture target.
        }
      }
      updateSessionVelocity(session, ev.clientX);
      const { offset, fullReady } = computeSwipeOffset({
        raw: session.initialOffset + dx,
        trayWidth: session.trayWidth,
        rowWidth: session.rowWidth,
        allowFullSwipe: hasFullSwipe,
      });
      session.offset = offset;
      applyDragFrame({ row, fg, offset, fullReady });
    };

    const onPointerDown = (ev: PointerEvent): void => {
      if (!shouldStartSwipeDrag(ev)) return;
      const trayWidth = measureTrayWidth(trayRef.current, fallbackTrayWidth);
      if (trayWidth <= 0) return;
      dragAbort?.abort();
      dragAbort = new AbortController();
      const alreadyOpen = getOpenSwipeRowId() === rowId;
      session = {
        pointerId: ev.pointerId,
        startX: ev.clientX,
        startY: ev.clientY,
        initialOffset: alreadyOpen ? -trayWidth : 0,
        trayWidth,
        rowWidth: Math.max(1, row.getBoundingClientRect().width),
        phase: "pending",
        lastX: ev.clientX,
        lastTime: performance.now(),
        offset: alreadyOpen ? -trayWidth : 0,
        vx: 0,
      };
      const { signal } = dragAbort;
      window.addEventListener("pointermove", onPointerMove, {
        passive: true,
        signal,
      });
      window.addEventListener("pointerup", () => endDrag(false), { signal });
      window.addEventListener("pointercancel", () => endDrag(true), { signal });
    };

    const onClickCapture = (ev: MouseEvent): void => {
      if (performance.now() < suppressClickUntilRef.current) {
        ev.preventDefault();
        ev.stopPropagation();
        return;
      }
      if (getOpenSwipeRowId() === rowId) {
        ev.preventDefault();
        ev.stopPropagation();
        closeOpenSwipeRow();
      }
    };

    fg.addEventListener("pointerdown", onPointerDown, {
      passive: true,
      signal: rootAbort.signal,
    });
    fg.addEventListener("click", onClickCapture, {
      capture: true,
      signal: rootAbort.signal,
    });

    return (): void => {
      rootAbort.abort();
      dragAbort?.abort();
      draggingRef.current = false;
      applySettledState({ row, fg, open: false, trayWidth: fallbackTrayWidth });
    };
  }, [enabled, fallbackTrayWidth, hasFullSwipe, rowId, rowRef, fgRef, trayRef]);

  return { isOpen };
}
