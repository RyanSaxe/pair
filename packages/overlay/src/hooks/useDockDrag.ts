/**
 * Window-level pointer drag hook for the floating dock. Attaches window
 * listeners immediately on pointerdown, updates CSS translate directly in the
 * DOM for zero-jank dragging, snaps against each candidate's estimated center,
 * suppresses synthetic clicks after a move, and clears cleanly on pointercancel
 * or window blur.
 */
import type { PointerEvent as ReactPointerEvent, RefObject } from "react";
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import {
  findNearestPlace,
  type DockCoord,
  type DockPlace,
  type SafeInsets,
} from "./useDockPosition.ts";

interface DragState {
  pointerId: number;
  startX: number;
  startY: number;
  origX: number;
  origY: number;
  size: { w: number; h: number };
  folded: boolean;
  compact: boolean;
  safe: SafeInsets;
  moved: boolean;
  captured: boolean;
}

export interface DockDragController {
  still: boolean;
  dragging: boolean;
  settling: boolean;
  ghostPlace: DockPlace | null;
  dragY: number | null;
  onPointerDown: (event: ReactPointerEvent<HTMLDivElement>) => void;
  onClickCapture: (event: React.MouseEvent<HTMLDivElement>) => void;
}

const DRAG_SETTLE_MS = 280;
const MOUSE_DRAG_THRESHOLD_PX = 4;
const TOUCH_DRAG_THRESHOLD_PX = 16;

function dragThresholdForPointer(pointerType: string): number {
  return pointerType === "mouse"
    ? MOUSE_DRAG_THRESHOLD_PX
    : TOUCH_DRAG_THRESHOLD_PX;
}

function clampDragPosition(
  drag: DragState,
  dx: number,
  dy: number,
): { x: number; y: number } {
  const minX = 8 + drag.safe.left;
  const maxX = Math.max(
    minX,
    window.innerWidth - drag.size.w - 8 - drag.safe.right,
  );
  const minY = 8 + drag.safe.top;
  const maxY = Math.max(
    minY,
    window.innerHeight - drag.size.h - 8 - drag.safe.bottom,
  );
  return {
    x: Math.max(minX, Math.min(maxX, drag.origX + dx)),
    y: Math.max(minY, Math.min(maxY, drag.origY + dy)),
  };
}

function tryCaptureDockPointer(
  el: HTMLDivElement | null,
  pointerId: number,
): boolean {
  if (!el) return false;
  try {
    el.setPointerCapture(pointerId);
    return true;
  } catch {
    return false;
  }
}

function applyDockDragMove(
  drag: DragState,
  event: PointerEvent,
  el: HTMLDivElement | null,
): { nearest: DockPlace; railY: number | null } {
  const next = clampDragPosition(
    drag,
    event.clientX - drag.startX,
    event.clientY - drag.startY,
  );
  if (el) {
    el.style.top = "0px";
    el.style.bottom = "auto";
    el.style.translate = `${next.x}px ${next.y}px`;
  }
  const nearest = findNearestPlace(
    { x: next.x + drag.size.w / 2, y: next.y + drag.size.h / 2 },
    { folded: drag.folded, compact: drag.compact, safe: drag.safe },
  );
  return {
    nearest,
    railY: nearest === "ml" || nearest === "mr" ? Math.round(next.y) : null,
  };
}

export function useDockDrag(options: {
  dockRef: RefObject<HTMLDivElement | null>;
  place: DockPlace;
  folded: boolean;
  compact: boolean;
  safe: SafeInsets;
  size: { w: number; h: number };
  coord: DockCoord;
  guardUntilRef?: { current: number };
  onPlaceChange: (place: DockPlace) => void;
}): DockDragController {
  const {
    dockRef,
    place,
    folded,
    compact,
    safe,
    size,
    coord,
    guardUntilRef,
    onPlaceChange,
  } = options;
  const dragRef = useRef<DragState | null>(null);
  const ghostRef = useRef<DockPlace | null>(null);
  const suppressClickRef = useRef(false);
  const settleTimerRef = useRef<number | null>(null);
  const [still, setStill] = useState(true);
  const [dragging, setDragging] = useState(false);
  const [settling, setSettling] = useState(false);
  const [ghostPlace, setGhostPlace] = useState<DockPlace | null>(null);
  const [dragY, setDragY] = useState<number | null>(null);

  const clearSettleTimer = useCallback((): void => {
    if (settleTimerRef.current !== null) {
      window.clearTimeout(settleTimerRef.current);
      settleTimerRef.current = null;
    }
  }, []);

  const resetDrag = useCallback(
    (commit: boolean): void => {
      const drag = dragRef.current;
      dragRef.current = null;
      if (drag?.captured && dockRef.current) {
        try {
          dockRef.current.releasePointerCapture(drag.pointerId);
        } catch {
          // Capture may already be released by the browser
        }
      }
      const target = ghostRef.current;
      ghostRef.current = null;
      setDragging(false);
      setGhostPlace(null);
      setDragY(null);
      if (drag?.moved) {
        suppressClickRef.current = true;
        window.setTimeout(() => {
          suppressClickRef.current = false;
        }, 0);
        clearSettleTimer();
        setSettling(true);
        settleTimerRef.current = window.setTimeout(() => {
          settleTimerRef.current = null;
          setSettling(false);
        }, DRAG_SETTLE_MS);
        if (commit && target) onPlaceChange(target);
      }
    },
    [clearSettleTimer, dockRef, onPlaceChange],
  );

  // Keep initial mount instant across first layout measurement so the dock
  // never flies in from (0, 0).
  useLayoutEffect(() => {
    const id = window.requestAnimationFrame(() => setStill(false));
    return (): void => window.cancelAnimationFrame(id);
  }, []);

  useEffect(
    () => (): void => {
      clearSettleTimer();
    },
    [clearSettleTimer],
  );

  useLayoutEffect(() => {
    const el = dockRef.current;
    if (el) el.dataset.folded = String(folded);
  }, [dockRef, folded]);

  useEffect(() => {
    const onMove = (event: PointerEvent): void => {
      const drag = dragRef.current;
      if (!drag || drag.pointerId !== event.pointerId) return;
      if (event.buttons === 0 && event.pointerType === "mouse") {
        resetDrag(false);
        return;
      }
      const dx = event.clientX - drag.startX;
      const dy = event.clientY - drag.startY;
      const threshold = dragThresholdForPointer(event.pointerType);
      if (!drag.moved && Math.hypot(dx, dy) < threshold) return;
      if (!drag.moved) {
        drag.moved = true;
        drag.captured = tryCaptureDockPointer(dockRef.current, event.pointerId);
        clearSettleTimer();
        setSettling(false);
        setDragging(true);
      }
      const { nearest, railY } = applyDockDragMove(
        drag,
        event,
        dockRef.current,
      );
      if (nearest !== ghostRef.current) {
        ghostRef.current = nearest;
        setGhostPlace(nearest);
      }
      setDragY(railY);
    };

    const onUp = (event: PointerEvent): void => {
      if (!dragRef.current || dragRef.current.pointerId !== event.pointerId) {
        return;
      }
      resetDrag(true);
    };

    const onCancel = (): void => {
      if (dragRef.current) resetDrag(false);
    };

    const onDragStart = (event: DragEvent): void => {
      if (!dragRef.current) return;
      event.preventDefault();
      event.stopPropagation();
    };

    window.addEventListener("pointermove", onMove, { passive: true });
    window.addEventListener("pointerup", onUp);
    window.addEventListener("pointercancel", onCancel);
    window.addEventListener("dragstart", onDragStart, true);
    window.addEventListener("blur", onCancel);
    return (): void => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointercancel", onCancel);
      window.removeEventListener("dragstart", onDragStart, true);
      window.removeEventListener("blur", onCancel);
    };
  }, [clearSettleTimer, dockRef, resetDrag]);

  const onPointerDown = useCallback(
    (event: ReactPointerEvent<HTMLDivElement>): void => {
      if (guardUntilRef && performance.now() < guardUntilRef.current) {
        event.preventDefault();
        event.stopPropagation();
        return;
      }
      if (event.button !== 0) return;
      const rect = dockRef.current?.getBoundingClientRect();
      dragRef.current = {
        pointerId: event.pointerId,
        startX: event.clientX,
        startY: event.clientY,
        origX: rect ? rect.left : coord.x,
        origY: rect ? rect.top : coord.y,
        size: rect
          ? { w: Math.round(rect.width), h: Math.round(rect.height) }
          : size,
        folded,
        compact,
        safe,
        moved: false,
        captured: false,
      };
      ghostRef.current = place;
    },
    [
      compact,
      coord.x,
      coord.y,
      dockRef,
      folded,
      guardUntilRef,
      place,
      safe,
      size,
    ],
  );

  const onClickCapture = useCallback(
    (event: React.MouseEvent<HTMLDivElement>): void => {
      if (guardUntilRef && performance.now() < guardUntilRef.current) {
        event.preventDefault();
        event.stopPropagation();
        return;
      }
      if (!suppressClickRef.current) return;
      suppressClickRef.current = false;
      event.preventDefault();
      event.stopPropagation();
    },
    [guardUntilRef],
  );

  return {
    still,
    dragging,
    settling,
    ghostPlace,
    dragY,
    onPointerDown,
    onClickCapture,
  };
}
