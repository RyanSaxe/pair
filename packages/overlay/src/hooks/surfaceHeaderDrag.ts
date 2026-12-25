/** Desktop drag of a surface by its header, kept inside the viewport. */
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type PointerEvent as ReactPointerEvent,
  type RefObject,
} from "react";
import { measureSafeRect } from "../dock/safeRect.ts";
import { capturePointer, releasePointer } from "./pointer/pointerCapture.ts";
import {
  readViewportSize,
  subscribeVisualViewport,
  type SafeInsets,
  type VisualViewportSnapshot,
} from "../viewport.ts";
import {
  isInteractiveHeaderTarget,
  NO_OFFSET,
  type DragHandleProps,
  type SurfaceOffset,
} from "./surfaceGeometry.ts";

interface ActiveHeaderDrag {
  pointerId: number;
  header: HTMLElement;
  startX: number;
  startY: number;
  startRect: DOMRect;
  startOffset: SurfaceOffset;
  resetKey: string | undefined;
  engaged: boolean;
  captured: boolean;
}

function clampAxisPos(
  desired: number,
  extent: number,
  bounds: {
    viewport: number;
    minSafe?: number;
    maxSafe?: number;
    center: boolean;
  },
): number {
  const min = 12 + (bounds.minSafe ?? 0);
  const max = bounds.viewport - 12 - (bounds.maxSafe ?? 0) - extent;
  if (max < min) {
    return bounds.center
      ? Math.max(0, Math.round((bounds.viewport - extent) / 2))
      : min;
  }
  return Math.min(max, Math.max(min, desired));
}

function resolveHeaderMove(
  drag: ActiveHeaderDrag,
  clientX: number,
  clientY: number,
): SurfaceOffset {
  const curVp = readViewportSize();
  const left = clampAxisPos(
    drag.startRect.left + (clientX - drag.startX),
    drag.startRect.width,
    { viewport: curVp.width, center: true },
  );
  const top = clampAxisPos(
    drag.startRect.top + (clientY - drag.startY),
    drag.startRect.height,
    { viewport: curVp.height, center: false },
  );
  return {
    x: Math.round(drag.startOffset.x + (left - drag.startRect.left)),
    y: Math.round(drag.startOffset.y + (top - drag.startRect.top)),
  };
}

function computeClampAdjustment(
  surface: HTMLElement | null,
  vp: VisualViewportSnapshot,
  safe: SafeInsets,
): SurfaceOffset | null {
  if (!surface) return null;
  const rect = surface.getBoundingClientRect();
  if (rect.width <= 0 || rect.height <= 0) return null;
  const dx =
    clampAxisPos(rect.left, rect.width, {
      viewport: vp.width,
      minSafe: safe.left,
      maxSafe: safe.right,
      center: true,
    }) - rect.left;
  const dy =
    clampAxisPos(rect.top, rect.height, {
      viewport: vp.height,
      minSafe: safe.top,
      maxSafe: safe.bottom,
      center: false,
    }) - rect.top;
  return Math.abs(dx) < 1 && Math.abs(dy) < 1
    ? null
    : { x: Math.round(dx), y: Math.round(dy) };
}

export function useDesktopHeaderDrag(opts: {
  surfaceRef: RefObject<HTMLElement | null>;
  vp: VisualViewportSnapshot;
  resetKey?: string;
  clampKey: string;
  pauseClamp: boolean;
}) {
  const { surfaceRef, vp, resetKey, clampKey, pauseClamp } = opts;
  const floating = vp.surfaceMode === "floating";
  const [dragging, setDragging] = useState(false);
  const [resetSeq, setResetSeq] = useState(0);
  const [state, setState] = useState({ key: resetKey, offset: NO_OFFSET });
  const dragRef = useRef<ActiveHeaderDrag | null>(null);
  const listenersRef = useRef<AbortController | null>(null);
  const suppressClickRef = useRef(false);

  const offset = floating && state.key === resetKey ? state.offset : NO_OFFSET;
  const finishDrag = useCallback((revert: boolean): void => {
    listenersRef.current?.abort();
    const drag = dragRef.current;
    dragRef.current = null;
    if (drag?.captured) releasePointer(drag.header, drag.pointerId);
    setDragging(false);
    if (!drag?.engaged) return;
    if (revert) setState({ key: drag.resetKey, offset: drag.startOffset });
    suppressClickRef.current = true;
    window.setTimeout(() => {
      suppressClickRef.current = false;
    }, 0);
  }, []);

  const resetDrag = useCallback((): void => {
    finishDrag(false);
    setState({ key: resetKey, offset: NO_OFFSET });
    setResetSeq((s) => s + 1);
  }, [finishDrag, resetKey]);

  useEffect(() => {
    if (dragRef.current && dragRef.current.resetKey !== resetKey) {
      finishDrag(false);
    }
    const unsub = subscribeVisualViewport((next) => {
      if (next.surfaceMode !== "floating") {
        finishDrag(false);
        setState({ key: resetKey, offset: NO_OFFSET });
      }
    });
    return (): void => {
      unsub();
      listenersRef.current?.abort();
      const drag = dragRef.current;
      dragRef.current = null;
      if (drag?.captured) releasePointer(drag.header, drag.pointerId);
    };
  }, [finishDrag, resetKey]);

  const clampToken = `${vp.width}x${vp.height}:${clampKey}:${resetSeq}`;
  const lastClampRef = useRef(clampToken);
  const canClamp = floating && !pauseClamp && !dragging;
  useLayoutEffect(() => {
    const surface = surfaceRef.current;
    if (
      !canClamp ||
      surface?.hasAttribute("data-resizing") ||
      lastClampRef.current === clampToken
    ) {
      return;
    }
    lastClampRef.current = clampToken;
    if (offset.x === 0 && offset.y === 0 && resetSeq === 0) return;
    const adj = computeClampAdjustment(surface, vp, measureSafeRect());
    if (adj) {
      setState({
        key: resetKey,
        offset: { x: offset.x + adj.x, y: offset.y + adj.y },
      });
    }
  }, [
    vp,
    canClamp,
    clampToken,
    resetKey,
    resetSeq,
    surfaceRef,
    offset.x,
    offset.y,
  ]);

  const onPointerDown = useCallback(
    (event: ReactPointerEvent<HTMLElement>): void => {
      if (!floating || event.button !== 0) return;
      const header = event.currentTarget;
      const surface = surfaceRef.current;
      if (!surface || isInteractiveHeaderTarget(event.target, header)) return;
      finishDrag(false);
      dragRef.current = {
        pointerId: event.pointerId,
        header,
        startX: event.clientX,
        startY: event.clientY,
        startRect: surface.getBoundingClientRect(),
        startOffset: offset,
        resetKey,
        engaged: false,
        captured: false,
      };
      const onMove = (ev: PointerEvent): void => {
        const drag = dragRef.current;
        if (!drag || drag.pointerId !== ev.pointerId) return;
        if (!drag.engaged) {
          if (
            Math.hypot(ev.clientX - drag.startX, ev.clientY - drag.startY) < 4
          ) {
            return;
          }
          drag.engaged = true;
          drag.captured = capturePointer(drag.header, drag.pointerId);
          setDragging(true);
        }
        const next = resolveHeaderMove(drag, ev.clientX, ev.clientY);
        setState((prev) =>
          prev.key === drag.resetKey &&
          prev.offset.x === next.x &&
          prev.offset.y === next.y
            ? prev
            : { key: drag.resetKey, offset: next },
        );
      };
      const onUp = (ev: PointerEvent): void => {
        if (dragRef.current?.pointerId === ev.pointerId) finishDrag(false);
      };
      const onCancel = (ev: PointerEvent): void => {
        if (dragRef.current?.pointerId === ev.pointerId) finishDrag(true);
      };
      const listeners = new AbortController();
      const { signal } = listeners;
      listenersRef.current = listeners;
      window.addEventListener("pointermove", onMove, { signal });
      window.addEventListener("pointerup", onUp, { signal });
      window.addEventListener("pointercancel", onCancel, { signal });
      window.addEventListener("blur", () => finishDrag(false), { signal });
    },
    [floating, surfaceRef, offset, resetKey, finishDrag],
  );

  const handleProps: DragHandleProps = {
    "data-drag-handle": "true",
    onMouseDown: (ev) => {
      if (
        ev.button === 0 &&
        !isInteractiveHeaderTarget(ev.target, ev.currentTarget)
      ) {
        ev.preventDefault();
      }
    },
    onPointerDown,
    onClickCapture: (ev) => {
      if (!suppressClickRef.current) return;
      suppressClickRef.current = false;
      ev.preventDefault();
      ev.stopPropagation();
    },
  };
  return { dragging, offset, handleProps, resetDrag };
}
