import { useEffect, useEffectEvent, useRef, type RefObject } from "react";
import { prefersReducedMotion } from "./surfaceMotion.ts";

const SWIPE_SLOP_PX = 8;
const VERTICAL_ANGLE_RATIO = 0.85;
/** Inset band skips 0..19px so iOS Safari's system page-back gesture is never fought. */
const INSET_LEFT_MIN_PX = 20;
const INSET_LEFT_MAX_PX = 56;
const COMMIT_PROGRESS = 0.35;
const FLICK_VELOCITY_PX_MS = 0.55;
const FLICK_MIN_PROGRESS = 0.25;
const LIST_PEEK_OFFSET_PCT = 28;
const LIST_MIN_OPACITY = 0.72;
const CLICK_SUPPRESS_MS = 320;

const EDITABLE_SELECTOR =
  'input, textarea, select, [contenteditable="true"], [contenteditable=""]';

export interface MobileEdgeSwipeBackOptions {
  readonly enabled: boolean;
  readonly paneRef: RefObject<HTMLElement | null>;
  readonly listStageRef: RefObject<HTMLElement | null>;
  readonly onCommitBack: () => void;
}

function isEditableTarget(target: EventTarget | null): boolean {
  return (
    target instanceof Element && target.closest(EDITABLE_SELECTOR) !== null
  );
}

function hasHorizontalScrollAncestor(
  target: Element | null,
  stopAt: HTMLElement,
): boolean {
  let cur: Element | null = target;
  while (cur && cur !== stopAt) {
    if (cur instanceof HTMLElement && cur.scrollWidth > cur.clientWidth + 1) {
      const overflowX = window.getComputedStyle(cur).overflowX;
      if (overflowX === "auto" || overflowX === "scroll") return true;
    }
    cur = cur.parentElement;
  }
  return false;
}

function canStartBackSwipe(ev: PointerEvent, pane: HTMLElement): boolean {
  if (!ev.isPrimary) return false;
  if (ev.pointerType === "mouse" && ev.button !== 0) return false;
  if (isEditableTarget(ev.target)) return false;
  const targetEl = ev.target instanceof Element ? ev.target : null;
  if (targetEl?.closest(".cw-pane-bar")) return true;
  if (ev.clientX < INSET_LEFT_MIN_PX || ev.clientX > INSET_LEFT_MAX_PX) {
    return false;
  }
  return !hasHorizontalScrollAncestor(targetEl, pane);
}

function applyBackSwipeFrame(opts: {
  readonly pane: HTMLElement;
  readonly listStage: HTMLElement | null;
  readonly dx: number;
  readonly width: number;
}): void {
  const { pane, listStage, dx, width } = opts;
  const clamped = Math.max(0, Math.min(width, dx));
  const progress = clamped / width;
  pane.style.transform = `translate3d(${clamped.toFixed(1)}px, 0, 0)`;
  if (!listStage) return;
  const peekPct = -LIST_PEEK_OFFSET_PCT * (1 - progress);
  const opacity = LIST_MIN_OPACITY + (1 - LIST_MIN_OPACITY) * progress;
  listStage.style.transform = `translate3d(${peekPct.toFixed(2)}%, 0, 0)`;
  listStage.style.opacity = opacity.toFixed(3);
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

function shouldCommitBack(opts: {
  readonly progress: number;
  readonly vx: number;
  readonly cancelled: boolean;
}): boolean {
  if (opts.cancelled) return false;
  if (opts.progress >= COMMIT_PROGRESS) return true;
  return opts.vx >= FLICK_VELOCITY_PX_MS && opts.progress >= FLICK_MIN_PROGRESS;
}

interface BackSwipeSession {
  readonly pointerId: number;
  readonly startX: number;
  readonly startY: number;
  readonly width: number;
  phase: "pending" | "dragging" | "aborted";
  lastX: number;
  lastTime: number;
  dx: number;
  vx: number;
}

function updateBackVelocity(session: BackSwipeSession, clientX: number): void {
  const now = performance.now();
  const dt = now - session.lastTime;
  if (dt <= 4) return;
  session.vx = (clientX - session.lastX) / dt;
  session.lastX = clientX;
  session.lastTime = now;
}

function checkBackDirection(dx: number, dy: number): "wait" | "lock" | "abort" {
  if (Math.hypot(dx, dy) < SWIPE_SLOP_PX) return "wait";
  if (dx <= 0 || Math.abs(dy) > Math.abs(dx) * VERTICAL_ANGLE_RATIO) {
    return "abort";
  }
  return "lock";
}

function activateBackDrag(
  pane: HTMLElement,
  listStage: HTMLElement | null,
  pointerId: number,
): void {
  pane.dataset.backSwiping = "true";
  pane.style.transition = "none";
  if (listStage) {
    listStage.dataset.backSwiping = "true";
    listStage.style.transition = "none";
  }
  try {
    pane.setPointerCapture(pointerId);
  } catch {
    // Synthetic test events may not hold an active pointer capture target.
  }
}

export function useMobileEdgeSwipeBack(opts: MobileEdgeSwipeBackOptions): void {
  const { enabled, paneRef, listStageRef } = opts;
  const commitBack = useEffectEvent(() => opts.onCommitBack());
  const suppressClickUntilRef = useRef(0);

  useEffect(() => {
    const pane = paneRef.current;
    const listStage = listStageRef.current;
    if (!enabled || !pane) {
      if (pane) clearBackSwipeStyles(pane, listStage);
      return undefined;
    }

    const rootAbort = new AbortController();
    let dragAbort: AbortController | null = null;
    let session: BackSwipeSession | null = null;

    const finishDrag = (cancelled: boolean): void => {
      dragAbort?.abort();
      dragAbort = null;
      const cur = session;
      session = null;
      if (!cur || cur.phase !== "dragging") return;
      suppressClickUntilRef.current = performance.now() + CLICK_SUPPRESS_MS;
      const progress = Math.max(0, Math.min(1, cur.dx / cur.width));
      const commit = shouldCommitBack({ progress, vx: cur.vx, cancelled });
      if (!prefersReducedMotion()) {
        // Flush the live dragged frame before clearing inline transforms so CSS transitions smoothly.
        pane.getBoundingClientRect();
      }
      clearBackSwipeStyles(pane, listStage);
      if (commit) commitBack();
    };

    const onPointerMove = (ev: PointerEvent): void => {
      if (!session || ev.pointerId !== session.pointerId) return;
      const dx = ev.clientX - session.startX;
      const dy = ev.clientY - session.startY;
      if (session.phase === "pending") {
        const dir = checkBackDirection(dx, dy);
        if (dir === "wait") return;
        if (dir === "abort") {
          session.phase = "aborted";
          dragAbort?.abort();
          dragAbort = null;
          session = null;
          return;
        }
        session.phase = "dragging";
        activateBackDrag(pane, listStage, ev.pointerId);
      }
      updateBackVelocity(session, ev.clientX);
      session.dx = Math.max(0, dx);
      applyBackSwipeFrame({
        pane,
        listStage,
        dx: session.dx,
        width: session.width,
      });
    };

    const onPointerDown = (ev: PointerEvent): void => {
      if (!canStartBackSwipe(ev, pane)) return;
      dragAbort?.abort();
      dragAbort = new AbortController();
      session = {
        pointerId: ev.pointerId,
        startX: ev.clientX,
        startY: ev.clientY,
        width: Math.max(1, pane.getBoundingClientRect().width),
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
      window.addEventListener("pointerup", () => finishDrag(false), { signal });
      window.addEventListener("pointercancel", () => finishDrag(true), {
        signal,
      });
    };

    const onClickCapture = (ev: MouseEvent): void => {
      if (performance.now() < suppressClickUntilRef.current) {
        ev.preventDefault();
        ev.stopPropagation();
      }
    };

    pane.addEventListener("pointerdown", onPointerDown, {
      passive: true,
      signal: rootAbort.signal,
    });
    pane.addEventListener("click", onClickCapture, {
      capture: true,
      signal: rootAbort.signal,
    });

    return (): void => {
      rootAbort.abort();
      dragAbort?.abort();
      clearBackSwipeStyles(pane, listStage);
    };
  }, [enabled, paneRef, listStageRef]);
}
