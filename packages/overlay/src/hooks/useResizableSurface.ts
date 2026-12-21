/**
 * Drag-resizing shared by the Popover, CommandSheet, SendPopover, and
 * SettingsModal surfaces: edge and corner pointer capture, viewport clamping,
 * per-surface localStorage persistence, and double-click reset. Disabled on
 * coarse pointers and phone-width viewports.
 */
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type PointerEvent,
} from "react";
import { readVisualViewport, subscribeVisualViewport } from "../viewport.ts";

export type ResizableSurfaceKey =
  | "popover"
  | "thread"
  | "sheet"
  | "send"
  | "settings"
  | "host-modal"
  | "outline"
  | "comments";

export type ResizeEdge = "n" | "s" | "e" | "w" | "ne" | "nw" | "se" | "sw";

/** An unset dimension keeps the surface's default sizing on that axis. */
export interface SurfaceSize {
  readonly width?: number;
  readonly height?: number;
}

interface AxisLimits {
  readonly min: number;
  readonly max: number;
}

interface SurfaceLimits {
  readonly width: AxisLimits;
  readonly height: AxisLimits;
  readonly viewportPad: number;
}

const SURFACE_LIMITS: Readonly<Record<ResizableSurfaceKey, SurfaceLimits>> = {
  popover: {
    width: { min: 280, max: 900 },
    height: { min: 120, max: 900 },
    viewportPad: 12,
  },
  thread: {
    width: { min: 300, max: 1000 },
    height: { min: 240, max: 1100 },
    viewportPad: 12,
  },
  sheet: {
    width: { min: 600, max: 1600 },
    height: { min: 360, max: 1200 },
    viewportPad: 16,
  },
  send: {
    width: { min: 300, max: 720 },
    height: { min: 240, max: 900 },
    viewportPad: 12,
  },
  settings: {
    width: { min: 460, max: 1000 },
    height: { min: 360, max: 900 },
    viewportPad: 16,
  },
  "host-modal": {
    width: { min: 400, max: 960 },
    height: { min: 320, max: 900 },
    viewportPad: 16,
  },
  outline: {
    width: { min: 260, max: 560 },
    height: { min: 200, max: 760 },
    viewportPad: 12,
  },
  comments: {
    width: { min: 280, max: 520 },
    height: { min: 180, max: 720 },
    viewportPad: 12,
  },
};

const NO_SHIFT = { x: 0, y: 0 };

interface ResizeViewport {
  readonly width: number;
  readonly height: number;
  readonly enabled: boolean;
}

interface DraggedBox {
  readonly size: SurfaceSize;
  readonly left: number;
  readonly top: number;
}

interface ActiveDrag {
  readonly pointerId: number;
  readonly edge: ResizeEdge;
  readonly surface: HTMLElement;
  readonly startX: number;
  readonly startY: number;
  readonly startRect: DOMRect;
  readonly startSize: SurfaceSize | null;
  /** Set by the first move, so a plain click never stores a size. */
  next: DraggedBox | null;
}

export interface ResizeHandleControl {
  readonly enabled: boolean;
  readonly activeEdge: ResizeEdge | null;
  readonly onPointerDown: (
    edge: ResizeEdge,
    event: PointerEvent<HTMLElement>,
  ) => void;
  readonly onPointerMove: (event: PointerEvent<HTMLElement>) => void;
  readonly onPointerUp: (event?: PointerEvent<HTMLElement>) => void;
  readonly onPointerCancel: (event?: PointerEvent<HTMLElement>) => void;
  readonly onReset: () => void;
}

export interface ResizableSurface {
  readonly size: SurfaceSize | undefined;
  /** Offset added by non-centered edge resizes so drag translation can compose cleanly. */
  readonly shift: { readonly x: number; readonly y: number };
  /** Keeps the undragged edges still when a surface's own layout moves them. */
  readonly translate: string | undefined;
  readonly resizing: boolean;
  readonly handles: ResizeHandleControl;
}

function storageKey(key: ResizableSurfaceKey): string {
  return `pair-overlay:size:${key}`;
}

function positiveNumber(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) && value > 0
    ? value
    : undefined;
}

function readStoredSize(key: ResizableSurfaceKey): SurfaceSize | null {
  try {
    const raw: unknown = JSON.parse(
      window.localStorage.getItem(storageKey(key)) ?? "null",
    );
    if (typeof raw !== "object" || raw === null) return null;
    const width = positiveNumber(Reflect.get(raw, "width"));
    const height = positiveNumber(Reflect.get(raw, "height"));
    return width || height ? { width, height } : null;
  } catch {
    return null;
  }
}

function writeStoredSize(
  key: ResizableSurfaceKey,
  size: SurfaceSize | null,
): void {
  try {
    if (size) {
      window.localStorage.setItem(storageKey(key), JSON.stringify(size));
    } else {
      window.localStorage.removeItem(storageKey(key));
    }
  } catch {
    // Storage can be blocked, in which case the size lasts until close
  }
}

function readResizeViewport(): ResizeViewport {
  const vp = readVisualViewport();
  return {
    width: vp.width,
    height: vp.height,
    enabled: vp.surfaceMode === "floating",
  };
}

function tryCapturePointer(el: HTMLElement, pointerId: number): boolean {
  try {
    el.setPointerCapture(pointerId);
    return true;
  } catch {
    return false;
  }
}

function tryReleasePointer(el: HTMLElement, pointerId: number): void {
  try {
    if (el.hasPointerCapture(pointerId)) {
      el.releasePointerCapture(pointerId);
    }
  } catch {
    // Capture already released
  }
}

function clampExtent(value: number, limits: AxisLimits, room: number): number {
  const max = Math.min(limits.max, room);
  return Math.round(Math.min(max, Math.max(limits.min, value)));
}

function clampToViewport(
  size: SurfaceSize | null,
  limits: SurfaceLimits,
  viewport: ResizeViewport,
): SurfaceSize | undefined {
  if (!size || !viewport.enabled) return undefined;
  const { width, height } = size;
  const pad = limits.viewportPad * 2;
  return {
    width: width && clampExtent(width, limits.width, viewport.width - pad),
    height: height && clampExtent(height, limits.height, viewport.height - pad),
  };
}

type AxisDirection = -1 | 0 | 1;

function horizontalDirection(edge: ResizeEdge): AxisDirection {
  if (edge.endsWith("w")) return -1;
  return edge.endsWith("e") ? 1 : 0;
}

function verticalDirection(edge: ResizeEdge): AxisDirection {
  if (edge.startsWith("n")) return -1;
  return edge.startsWith("s") ? 1 : 0;
}

interface AxisSpan {
  readonly start: number;
  readonly extent: number;
}

function dragAxis(
  span: AxisSpan,
  drag: { delta: number; direction: AxisDirection },
  bounds: {
    limits: AxisLimits;
    viewport: number;
    pad: number;
  },
): AxisSpan {
  const { start, extent } = span;
  const { limits, viewport, pad } = bounds;
  if (drag.direction === 0) return span;
  const growth = drag.delta * drag.direction;
  const end = start + extent;
  const edgeRoom = drag.direction === 1 ? viewport - pad - start : end - pad;
  // A surface already past the margin keeps its size when grabbed
  const next = clampExtent(extent + growth, limits, Math.max(edgeRoom, extent));
  return { start: drag.direction === 1 ? start : end - next, extent: next };
}

function resolveDrag(
  drag: ActiveDrag,
  pointer: { clientX: number; clientY: number },
  bounds: { limits: SurfaceLimits; viewport: ResizeViewport },
): DraggedBox {
  const { startRect, startSize } = drag;
  const { limits, viewport } = bounds;
  const directionX = horizontalDirection(drag.edge);
  const directionY = verticalDirection(drag.edge);
  const horizontal = dragAxis(
    { start: startRect.left, extent: startRect.width },
    { delta: pointer.clientX - drag.startX, direction: directionX },
    { limits: limits.width, viewport: viewport.width, pad: limits.viewportPad },
  );
  const vertical = dragAxis(
    { start: startRect.top, extent: startRect.height },
    { delta: pointer.clientY - drag.startY, direction: directionY },
    {
      limits: limits.height,
      viewport: viewport.height,
      pad: limits.viewportPad,
    },
  );
  return {
    size: {
      width: directionX === 0 ? startSize?.width : horizontal.extent,
      height: directionY === 0 ? startSize?.height : vertical.extent,
    },
    left: horizontal.start,
    top: vertical.start,
  };
}

export function useResizableSurface(
  key: ResizableSurfaceKey,
): ResizableSurface {
  const limits = SURFACE_LIMITS[key];
  const [preferred, setPreferred] = useState(() => readStoredSize(key));
  const [viewport, setViewport] = useState(readResizeViewport);
  const [activeEdge, setActiveEdge] = useState<ResizeEdge | null>(null);
  const [shift, setShift] = useState(NO_SHIFT);
  const [dragged, setDragged] = useState<DraggedBox | null>(null);
  const dragRef = useRef<ActiveDrag | null>(null);
  const size = useMemo(
    () => clampToViewport(preferred, limits, viewport),
    [preferred, limits, viewport],
  );

  const finishDrag = useCallback((): ActiveDrag | null => {
    const drag = dragRef.current;
    dragRef.current = null;
    drag?.surface.removeAttribute("data-resizing");
    setActiveEdge(null);
    return drag;
  }, []);

  useEffect(() => {
    const sync = (): void => {
      const next = readResizeViewport();
      setViewport(next);
      setShift(NO_SHIFT);
      if (!next.enabled) finishDrag();
    };
    return subscribeVisualViewport(sync);
  }, [finishDrag]);

  useEffect(() => {
    const onBlur = (): void => {
      if (dragRef.current) finishDrag();
    };
    window.addEventListener("blur", onBlur);
    return (): void => {
      window.removeEventListener("blur", onBlur);
      if (dragRef.current) {
        dragRef.current.surface.removeAttribute("data-resizing");
        dragRef.current = null;
      }
    };
  }, [finishDrag]);

  useLayoutEffect(() => {
    const surface = dragRef.current?.surface;
    if (!dragged || !surface) return;
    const rect = surface.getBoundingClientRect();
    const dx = dragged.left - rect.left;
    const dy = dragged.top - rect.top;
    if (Math.abs(dx) < 0.25 && Math.abs(dy) < 0.25) return;
    setShift((prev) => ({
      x: Math.round((prev.x + dx) * 2) / 2,
      y: Math.round((prev.y + dy) * 2) / 2,
    }));
  }, [dragged]);

  const handles: ResizeHandleControl = {
    enabled: viewport.enabled,
    activeEdge,
    onPointerDown: (edge, event) => {
      const surface = event.currentTarget.parentElement;
      if (event.button !== 0 || !surface || !viewport.enabled) return;
      tryCapturePointer(event.currentTarget, event.pointerId);
      surface.setAttribute("data-resizing", "true");
      dragRef.current = {
        pointerId: event.pointerId,
        edge,
        surface,
        startX: event.clientX,
        startY: event.clientY,
        startRect: surface.getBoundingClientRect(),
        startSize: preferred,
        next: null,
      };
      setActiveEdge(edge);
    },
    onPointerMove: (event) => {
      const drag = dragRef.current;
      if (!drag || drag.pointerId !== event.pointerId) return;
      const still =
        event.clientX === drag.startX && event.clientY === drag.startY;
      if (!drag.next && still) return;
      drag.next = resolveDrag(drag, event, { limits, viewport });
      setPreferred(drag.next.size);
      setDragged(drag.next);
    },
    onPointerUp: (event?: PointerEvent<HTMLElement>) => {
      const drag = dragRef.current;
      if (event && drag && drag.pointerId !== event.pointerId) return;
      if (event && drag) {
        tryReleasePointer(event.currentTarget, drag.pointerId);
      }
      const done = finishDrag();
      if (done?.next) writeStoredSize(key, done.next.size);
    },
    onPointerCancel: (event?: PointerEvent<HTMLElement>) => {
      const drag = dragRef.current;
      if (event && drag && drag.pointerId !== event.pointerId) return;
      if (event && drag) {
        tryReleasePointer(event.currentTarget, drag.pointerId);
      }
      const done = finishDrag();
      if (!done?.next) return;
      setPreferred(done.startSize);
      setDragged(null);
      setShift(NO_SHIFT);
    },
    onReset: () => {
      writeStoredSize(key, null);
      setPreferred(null);
      setDragged(null);
      setShift(NO_SHIFT);
    },
  };

  const shifted = viewport.enabled && (shift.x !== 0 || shift.y !== 0);
  return {
    size,
    shift: shifted ? shift : NO_SHIFT,
    translate: shifted ? `${shift.x}px ${shift.y}px` : undefined,
    resizing: activeEdge !== null,
    handles,
  };
}
