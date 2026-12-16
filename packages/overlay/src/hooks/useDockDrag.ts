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
  dockEdgeMargin,
  estimateDockSize,
  findNearestPlace,
  type DockCoord,
  type DockPlace,
  type SafeInsets,
} from "./useDockPosition.ts";

interface DragState {
  pointerId: number;
  startPlace: DockPlace;
  startX: number;
  startY: number;
  origX: number;
  origY: number;
  lastX: number;
  lastY: number;
  lastClientX: number;
  lastClientY: number;
  size: { w: number; h: number };
  targetBarSize: { w: number; h: number };
  targetRailSize: { w: number; h: number };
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

const DRAG_SETTLE_MS = 320;
const MOUSE_DRAG_THRESHOLD_PX = 6;
const TOUCH_DRAG_THRESHOLD_PX = 16;

function isSideRailPlace(place: DockPlace): boolean {
  return place === "ml" || place === "mr";
}

function dragThresholdForPointer(pointerType: string): number {
  return pointerType === "mouse"
    ? MOUSE_DRAG_THRESHOLD_PX
    : TOUCH_DRAG_THRESHOLD_PX;
}

function clampCoord(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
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
    x: clampCoord(drag.origX + dx, minX, maxX),
    y: clampCoord(drag.origY + dy, minY, maxY),
  };
}

function computeCenteredRailY(drag: DragState, nextY: number): number {
  const edge = dockEdgeMargin(window.innerWidth);
  const minY = edge + drag.safe.top;
  const targetH = drag.targetRailSize.h;
  const maxY = Math.max(
    minY,
    window.innerHeight - targetH - edge - drag.safe.bottom,
  );
  const rawY =
    !drag.folded && !isSideRailPlace(drag.startPlace)
      ? nextY + drag.size.h / 2 - targetH / 2
      : nextY;
  return Math.round(clampCoord(rawY, minY, maxY));
}

function reanchorFlippedDock(
  drag: DragState,
  target: DockPlace,
  el: HTMLDivElement | null,
): void {
  if (!el || drag.folded) return;
  const toRail = isSideRailPlace(target);
  if (isSideRailPlace(drag.startPlace) === toRail) return;
  const targetSize = toRail ? drag.targetRailSize : drag.targetBarSize;
  const edge = dockEdgeMargin(window.innerWidth);
  const minX = edge + drag.safe.left;
  const maxX = Math.max(
    minX,
    window.innerWidth - targetSize.w - edge - drag.safe.right,
  );
  const minY = edge + drag.safe.top;
  const maxY = Math.max(
    minY,
    window.innerHeight - targetSize.h - edge - drag.safe.bottom,
  );
  const centerX = toRail ? drag.lastX + drag.size.w / 2 : drag.lastClientX;
  const centerY = toRail ? drag.lastY + drag.size.h / 2 : drag.lastClientY;
  const anchorX = Math.round(
    clampCoord(centerX - targetSize.w / 2, minX, maxX),
  );
  const anchorY = Math.round(
    clampCoord(centerY - targetSize.h / 2, minY, maxY),
  );
  el.style.top = "0px";
  el.style.bottom = "auto";
  el.style.translate = `${anchorX}px ${anchorY}px`;
  el.getBoundingClientRect();
}

function tryReleaseDockPointer(
  el: HTMLDivElement | null,
  drag: DragState | null,
): void {
  if (!drag?.captured || !el) return;
  try {
    el.releasePointerCapture(drag.pointerId);
  } catch {
    // Capture may already be released by the browser
  }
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
  drag.lastX = next.x;
  drag.lastY = next.y;
  drag.lastClientX = event.clientX;
  drag.lastClientY = event.clientY;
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
    railY: isSideRailPlace(nearest) ? computeCenteredRailY(drag, next.y) : null,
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
  expandedBarWidth?: number;
  expandedRailHeight?: number;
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
    expandedBarWidth,
    expandedRailHeight,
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
      tryReleaseDockPointer(dockRef.current, drag);
      const target = ghostRef.current;
      ghostRef.current = null;
      setDragging(false);
      setGhostPlace(null);
      setDragY(null);
      if (!drag?.moved) return;
      suppressClickRef.current = true;
      window.setTimeout(() => {
        suppressClickRef.current = false;
      }, 0);
      const commitTarget = commit ? target : null;
      if (commitTarget) {
        reanchorFlippedDock(drag, commitTarget, dockRef.current);
      }
      clearSettleTimer();
      setSettling(true);
      settleTimerRef.current = window.setTimeout(() => {
        settleTimerRef.current = null;
        setSettling(false);
      }, DRAG_SETTLE_MS);
      if (commitTarget) onPlaceChange(commitTarget);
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
      const origX = rect ? rect.left : coord.x;
      const origY = rect ? rect.top : coord.y;
      const baseBar = estimateDockSize("bc", false, compact);
      const baseRail = estimateDockSize("mr", false, compact);
      dragRef.current = {
        pointerId: event.pointerId,
        startPlace: place,
        startX: event.clientX,
        startY: event.clientY,
        origX,
        origY,
        lastX: origX,
        lastY: origY,
        lastClientX: event.clientX,
        lastClientY: event.clientY,
        size: rect
          ? { w: Math.round(rect.width), h: Math.round(rect.height) }
          : size,
        targetBarSize: { w: expandedBarWidth ?? baseBar.w, h: baseBar.h },
        targetRailSize: { w: baseRail.w, h: expandedRailHeight ?? baseRail.h },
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
      expandedBarWidth,
      expandedRailHeight,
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
