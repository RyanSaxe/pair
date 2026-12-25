/** Desktop 8-edge resize with a saved size per surface. */
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type PointerEvent as ReactPointerEvent,
} from "react";
import { readFiniteNumber, toRecord } from "../lib/decode.ts";
import {
  readStorageJson,
  removeStorageKey,
  writeStorageJson,
} from "../state/storage.ts";
import { capturePointer, releasePointer } from "./pointer/pointerCapture.ts";
import {
  subscribeVisualViewport,
  type VisualViewportSnapshot,
} from "../viewport.ts";
import {
  clampRange,
  NO_OFFSET,
  type ResizeEdge,
  type ResizeHandleControl,
  type SurfaceKey,
  type SurfaceSize,
} from "./surfaceGeometry.ts";

/** [minW, maxW, minH, maxH, viewportPad] */
type LimitTuple = readonly [number, number, number, number, number];

const LIMITS: Readonly<Record<SurfaceKey, LimitTuple>> = {
  popover: [280, 900, 120, 900, 12],
  thread: [300, 1000, 240, 1100, 12],
  sheet: [600, 1600, 360, 1200, 16],
  send: [300, 720, 240, 900, 12],
  settings: [460, 1000, 360, 900, 16],
  "host-modal": [400, 960, 320, 900, 16],
  outline: [260, 560, 200, 760, 12],
  comments: [280, 520, 180, 720, 12],
};

interface DraggedBox {
  size: SurfaceSize;
  left: number;
  top: number;
}

interface ActiveResize {
  pointerId: number;
  edge: ResizeEdge;
  surface: HTMLElement;
  startX: number;
  startY: number;
  startRect: DOMRect;
  startSize: SurfaceSize | null;
  next: DraggedBox | null;
}

const sizeStorageKey = (key: SurfaceKey): string => `pair-overlay:size:${key}`;

function readPositiveNumber(raw: unknown): number | undefined {
  const value = readFiniteNumber(raw);
  return value !== null && value > 0 ? value : undefined;
}

function readStoredSize(key: SurfaceKey): SurfaceSize | null {
  const raw = toRecord(readStorageJson("local", sizeStorageKey(key)));
  const width = readPositiveNumber(raw?.width);
  const height = readPositiveNumber(raw?.height);
  return width || height ? { width, height } : null;
}

function clampSizeToViewport(
  size: SurfaceSize | null,
  [minW, maxW, minH, maxH, pad]: LimitTuple,
  vp: VisualViewportSnapshot,
): SurfaceSize | undefined {
  if (!size || vp.surfaceMode !== "floating") return undefined;
  return {
    width:
      size.width &&
      clampRange(size.width, minW, Math.min(maxW, vp.width - pad * 2)),
    height:
      size.height &&
      clampRange(size.height, minH, Math.min(maxH, vp.height - pad * 2)),
  };
}

function axisDir(edge: ResizeEdge, neg: "w" | "n", pos: "e" | "s"): -1 | 0 | 1 {
  const fn = neg === "w" ? "endsWith" : "startsWith";
  if (edge[fn](neg)) return -1;
  return edge[fn](pos) ? 1 : 0;
}

function resizeAxis(
  span: { start: number; extent: number; delta: number; dir: -1 | 0 | 1 },
  bounds: { min: number; max: number; viewport: number; pad: number },
): { start: number; extent: number } {
  if (span.dir === 0) return span;
  const end = span.start + span.extent;
  const room =
    span.dir === 1
      ? bounds.viewport - bounds.pad - span.start
      : end - bounds.pad;
  const next = clampRange(
    span.extent + span.delta * span.dir,
    bounds.min,
    Math.min(bounds.max, Math.max(room, span.extent)),
  );
  return { start: span.dir === 1 ? span.start : end - next, extent: next };
}

function resolveResizeDrag(
  drag: ActiveResize,
  pointer: { clientX: number; clientY: number },
  ctx: { limits: LimitTuple; vp: VisualViewportSnapshot },
): DraggedBox {
  const [minW, maxW, minH, maxH, pad] = ctx.limits;
  const dirX = axisDir(drag.edge, "w", "e");
  const dirY = axisDir(drag.edge, "n", "s");
  const h = resizeAxis(
    {
      start: drag.startRect.left,
      extent: drag.startRect.width,
      delta: pointer.clientX - drag.startX,
      dir: dirX,
    },
    { min: minW, max: maxW, viewport: ctx.vp.width, pad },
  );
  const v = resizeAxis(
    {
      start: drag.startRect.top,
      extent: drag.startRect.height,
      delta: pointer.clientY - drag.startY,
      dir: dirY,
    },
    { min: minH, max: maxH, viewport: ctx.vp.height, pad },
  );
  return {
    size: {
      width: dirX === 0 ? drag.startSize?.width : h.extent,
      height: dirY === 0 ? drag.startSize?.height : v.extent,
    },
    left: h.start,
    top: v.start,
  };
}

export function useDesktopResize(key: SurfaceKey, vp: VisualViewportSnapshot) {
  const limits = LIMITS[key];
  const floating = vp.surfaceMode === "floating";
  const [preferred, setPreferred] = useState(() => readStoredSize(key));
  const [activeEdge, setActiveEdge] = useState<ResizeEdge | null>(null);
  const [shiftState, setShiftState] = useState({ vpKey: "", value: NO_OFFSET });
  const [dragged, setDragged] = useState<DraggedBox | null>(null);
  const dragRef = useRef<ActiveResize | null>(null);

  const vpKey = `${vp.width}x${vp.height}:${floating ? 1 : 0}`;
  const shift =
    floating && shiftState.vpKey === vpKey ? shiftState.value : NO_OFFSET;
  const size = useMemo(
    () => clampSizeToViewport(preferred, limits, vp),
    [preferred, limits, vp],
  );
  const finish = useCallback((): ActiveResize | null => {
    const drag = dragRef.current;
    dragRef.current = null;
    drag?.surface.removeAttribute("data-resizing");
    setActiveEdge(null);
    return drag;
  }, []);

  useEffect(() => {
    const onBlur = (): void => {
      if (dragRef.current) finish();
    };
    const unsub = subscribeVisualViewport((next) => {
      if (next.surfaceMode !== "floating" && dragRef.current) finish();
    });
    window.addEventListener("blur", onBlur);
    return (): void => {
      unsub();
      window.removeEventListener("blur", onBlur);
      dragRef.current?.surface.removeAttribute("data-resizing");
      dragRef.current = null;
    };
  }, [finish]);

  useLayoutEffect(() => {
    const surface = dragRef.current?.surface;
    if (!dragged || !surface) return;
    const rect = surface.getBoundingClientRect();
    const dx = dragged.left - rect.left;
    const dy = dragged.top - rect.top;
    if (Math.abs(dx) < 0.25 && Math.abs(dy) < 0.25) return;
    setShiftState((prev) => {
      const base = prev.vpKey === vpKey ? prev.value : NO_OFFSET;
      return {
        vpKey,
        value: {
          x: Math.round((base.x + dx) * 2) / 2,
          y: Math.round((base.y + dy) * 2) / 2,
        },
      };
    });
  }, [dragged, vpKey]);

  const resetResize = useCallback((): void => {
    removeStorageKey("local", sizeStorageKey(key));
    setPreferred(null);
    setDragged(null);
    setShiftState({ vpKey: "", value: NO_OFFSET });
  }, [key]);

  const endPointer = (
    event: ReactPointerEvent<HTMLElement> | undefined,
    cancel: boolean,
  ): void => {
    const drag = dragRef.current;
    if (event && drag && drag.pointerId !== event.pointerId) return;
    if (event && drag) releasePointer(event.currentTarget, drag.pointerId);
    const done = finish();
    if (!done?.next) return;
    if (cancel) {
      setPreferred(done.startSize);
      setDragged(null);
      setShiftState({ vpKey: "", value: NO_OFFSET });
    } else {
      writeStorageJson("local", sizeStorageKey(key), done.next.size);
    }
  };

  const handles: Omit<ResizeHandleControl, "onReset"> = {
    enabled: floating,
    activeEdge,
    onPointerDown: (edge, event) => {
      const surface = event.currentTarget.parentElement;
      if (event.button !== 0 || !surface || !floating) return;
      capturePointer(event.currentTarget, event.pointerId);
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
      if (
        !drag.next &&
        event.clientX === drag.startX &&
        event.clientY === drag.startY
      ) {
        return;
      }
      drag.next = resolveResizeDrag(drag, event, { limits, vp });
      setPreferred(drag.next.size);
      setDragged(drag.next);
    },
    onPointerUp: (ev) => endPointer(ev, false),
    onPointerCancel: (ev) => endPointer(ev, true),
  };

  return {
    size,
    shift: floating ? shift : NO_OFFSET,
    resizing: activeEdge !== null,
    handles,
    resetResize,
  };
}
