/**
 * Drag-resizing shared by the Popover, CommandSheet, SendPopover, and
 * SettingsModal surfaces: edge and corner pointer capture, viewport clamping,
 * per-surface localStorage persistence, and double-click reset. Disabled on
 * coarse pointers and phone-width viewports.
 */
import {
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type PointerEvent,
} from "react";
import { isCoarsePointer } from "../viewport.ts";

export type ResizableSurfaceKey =
  | "popover"
  | "thread"
  | "sheet"
  | "send"
  | "settings";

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
  /** Centered surfaces grow on both sides at once. */
  readonly centered: boolean;
}

const SURFACE_LIMITS: Readonly<Record<ResizableSurfaceKey, SurfaceLimits>> = {
  popover: {
    width: { min: 280, max: 900 },
    height: { min: 120, max: 900 },
    viewportPad: 12,
    centered: false,
  },
  thread: {
    width: { min: 300, max: 1000 },
    height: { min: 240, max: 1100 },
    viewportPad: 12,
    centered: false,
  },
  sheet: {
    width: { min: 600, max: 1600 },
    height: { min: 360, max: 1200 },
    viewportPad: 16,
    centered: true,
  },
  send: {
    width: { min: 300, max: 720 },
    height: { min: 240, max: 900 },
    viewportPad: 12,
    centered: false,
  },
  settings: {
    width: { min: 460, max: 1000 },
    height: { min: 360, max: 900 },
    viewportPad: 16,
    centered: true,
  },
};

const NARROW_VIEWPORT_MAX_PX = 640;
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
  readonly onPointerUp: () => void;
  readonly onPointerCancel: () => void;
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
  return {
    width: window.innerWidth,
    height: window.innerHeight,
    enabled: window.innerWidth > NARROW_VIEWPORT_MAX_PX && !isCoarsePointer(),
  };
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
    centered: boolean;
  },
): AxisSpan {
  const { start, extent } = span;
  const { limits, viewport, pad } = bounds;
  if (drag.direction === 0) return span;
  const growth = drag.delta * drag.direction;
  if (bounds.centered) {
    const next = clampExtent(extent + growth * 2, limits, viewport - pad * 2);
    return { start: start - (next - extent) / 2, extent: next };
  }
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
  const shared = { pad: limits.viewportPad, centered: limits.centered };
  const directionX = horizontalDirection(drag.edge);
  const directionY = verticalDirection(drag.edge);
  const horizontal = dragAxis(
    { start: startRect.left, extent: startRect.width },
    { delta: pointer.clientX - drag.startX, direction: directionX },
    { limits: limits.width, viewport: viewport.width, ...shared },
  );
  const vertical = dragAxis(
    { start: startRect.top, extent: startRect.height },
    { delta: pointer.clientY - drag.startY, direction: directionY },
    { limits: limits.height, viewport: viewport.height, ...shared },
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

  useEffect(() => {
    const sync = (): void => {
      setViewport(readResizeViewport());
      setShift(NO_SHIFT);
    };
    const pointerQuery = window.matchMedia("(pointer: coarse)");
    window.addEventListener("resize", sync);
    pointerQuery.addEventListener("change", sync);
    return (): void => {
      window.removeEventListener("resize", sync);
      pointerQuery.removeEventListener("change", sync);
    };
  }, []);

  useLayoutEffect(() => {
    const surface = dragRef.current?.surface;
    if (!dragged || !surface || limits.centered) return;
    const rect = surface.getBoundingClientRect();
    const x = Math.round(dragged.left - rect.left);
    const y = Math.round(dragged.top - rect.top);
    if (x === 0 && y === 0) return;
    setShift((prev) => ({ x: prev.x + x, y: prev.y + y }));
  }, [dragged, limits]);

  const finishDrag = (): ActiveDrag | null => {
    const drag = dragRef.current;
    dragRef.current = null;
    setActiveEdge(null);
    return drag;
  };

  const handles: ResizeHandleControl = {
    enabled: viewport.enabled,
    activeEdge,
    onPointerDown: (edge, event) => {
      const surface = event.currentTarget.parentElement;
      if (event.button !== 0 || !surface) return;
      event.currentTarget.setPointerCapture(event.pointerId);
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
    onPointerUp: () => {
      const drag = finishDrag();
      if (drag?.next) writeStoredSize(key, drag.next.size);
    },
    onPointerCancel: () => {
      const drag = finishDrag();
      if (!drag?.next) return;
      setPreferred(drag.startSize);
      setShift(NO_SHIFT);
    },
    onReset: () => {
      writeStoredSize(key, null);
      setPreferred(null);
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
