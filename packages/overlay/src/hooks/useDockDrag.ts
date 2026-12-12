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
}

export interface DockDragController {
  still: boolean;
  dragging: boolean;
  settling: boolean;
  ghostPlace: DockPlace | null;
  onPointerDown: (event: ReactPointerEvent<HTMLDivElement>) => void;
  onClickCapture: (event: React.MouseEvent<HTMLDivElement>) => void;
}

const DRAG_SETTLE_MS = 280;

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

export function useDockDrag(options: {
  dockRef: RefObject<HTMLDivElement | null>;
  place: DockPlace;
  folded: boolean;
  compact: boolean;
  safe: SafeInsets;
  size: { w: number; h: number };
  coord: DockCoord;
  selectionActive?: boolean;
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
    selectionActive = false,
    guardUntilRef,
    onPlaceChange,
  } = options;
  const dragRef = useRef<DragState | null>(null);
  const ghostRef = useRef<DockPlace | null>(null);
  const suppressClickRef = useRef(false);
  const settleTimerRef = useRef<number | null>(null);
  const [still, setStill] = useState(true);
  const [prevSelActive, setPrevSelActive] = useState(selectionActive);
  if (prevSelActive !== selectionActive) {
    setPrevSelActive(selectionActive);
    setStill(true);
  }
  const [dragging, setDragging] = useState(false);
  const [settling, setSettling] = useState(false);
  const [ghostPlace, setGhostPlace] = useState<DockPlace | null>(null);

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
      const target = ghostRef.current;
      ghostRef.current = null;
      setDragging(false);
      setGhostPlace(null);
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
      } else {
        const el = dockRef.current;
        if (el) el.style.translate = `${coord.x}px ${coord.y}px`;
      }
    },
    [clearSettleTimer, coord.x, coord.y, dockRef, onPlaceChange],
  );

  // Keep initial mount and selection-mode morphs instant across first layout &
  // size measurements so the dock never flies or lurches sideways while width changes.
  useLayoutEffect(() => {
    if (!still) return undefined;
    let raf2 = 0;
    const raf1 = window.requestAnimationFrame(() => {
      raf2 = window.requestAnimationFrame(() => {
        setStill(false);
      });
    });
    return (): void => {
      window.cancelAnimationFrame(raf1);
      window.cancelAnimationFrame(raf2);
    };
  }, [still]);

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
      if (!drag.moved && Math.hypot(dx, dy) < 4) return;
      if (!drag.moved) {
        drag.moved = true;
        clearSettleTimer();
        setSettling(false);
        setDragging(true);
      }
      const next = clampDragPosition(drag, dx, dy);
      const el = dockRef.current;
      if (el) el.style.translate = `${next.x}px ${next.y}px`;
      const nearest = findNearestPlace(
        { x: next.x + drag.size.w / 2, y: next.y + drag.size.h / 2 },
        { folded: drag.folded, compact: drag.compact, safe: drag.safe },
      );
      if (nearest !== ghostRef.current) {
        ghostRef.current = nearest;
        setGhostPlace(nearest);
      }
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

    window.addEventListener("pointermove", onMove, { passive: true });
    window.addEventListener("pointerup", onUp);
    window.addEventListener("pointercancel", onCancel);
    window.addEventListener("blur", onCancel);
    return (): void => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointercancel", onCancel);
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
    onPointerDown,
    onClickCapture,
  };
}
