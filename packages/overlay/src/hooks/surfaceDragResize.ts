import {
  type MouseEvent as ReactMouseEvent,
  type PointerEvent as ReactPointerEvent,
  type RefObject,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { measureSafeRect } from "../dock/dockMachine.ts";
import { readFiniteNumber, toRecord } from "../lib/decode.ts";
import type { SurfaceSize } from "../dockPanelLayout.ts";
import {
  readStorageJson,
  removeStorageKey,
  writeStorageJson,
} from "../state/storeUtils.ts";
import {
  clampRange,
  readViewportSize,
  subscribeVisualViewport,
  useVisualViewport,
  type SafeInsets,
  type VisualViewportSnapshot,
} from "../viewport.ts";
import { capturePointer, releasePointer } from "./useDomPrimitives.ts";

export type SurfaceKey =
  | "popover"
  | "thread"
  | "sheet"
  | "send"
  | "settings"
  | "host-modal"
  | "outline"
  | "comments";

export type ResizeEdge = "n" | "s" | "e" | "w" | "ne" | "nw" | "se" | "sw";

export interface SurfaceOffset {
  readonly x: number;
  readonly y: number;
}

export interface DragHandleProps {
  readonly "data-drag-handle"?: "true";
  readonly onMouseDown?: (event: ReactMouseEvent<HTMLElement>) => void;
  readonly onPointerDown?: (event: ReactPointerEvent<HTMLElement>) => void;
  readonly onDoubleClick?: (event: ReactMouseEvent<HTMLElement>) => void;
  readonly onClickCapture?: (event: ReactMouseEvent<HTMLElement>) => void;
}

export interface ResizeHandleControl {
  readonly enabled: boolean;
  readonly activeEdge: ResizeEdge | null;
  readonly onPointerDown: (
    edge: ResizeEdge,
    event: ReactPointerEvent<HTMLElement>,
  ) => void;
  readonly onPointerMove: (event: ReactPointerEvent<HTMLElement>) => void;
  readonly onPointerUp: (event?: ReactPointerEvent<HTMLElement>) => void;
  readonly onPointerCancel: (event?: ReactPointerEvent<HTMLElement>) => void;
  readonly onReset: () => void;
}

export interface SurfaceInteraction {
  readonly size: SurfaceSize | undefined;
  readonly shift: SurfaceOffset;
  readonly dragOffset: SurfaceOffset;
  readonly resizing: boolean;
  readonly draggingAttr: "true" | undefined;
  readonly dragHandleProps: DragHandleProps;
  readonly resizeHandles: ResizeHandleControl;
}

const NO_OFFSET: SurfaceOffset = { x: 0, y: 0 };
const INTERACTIVE_HEADER_SELECTOR =
  'button, a, input, textarea, select, option, label, [role="button"], [role="tab"], [role="menuitem"], [role="menu"], [role="combobox"], [contenteditable="true"], .pop-whisper-actions, .icon-btn, .seg, .cw-seg, .cw-q, .cw-menu';

const isInteractiveHeaderTarget = (
  target: EventTarget | null,
  header: HTMLElement,
): boolean => {
  if (!(target instanceof Element)) return false;
  const hit = target.closest(INTERACTIVE_HEADER_SELECTOR);
  return hit !== null && header.contains(hit);
};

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
  const vp = readViewportSize();
  const left = clampAxisPos(
    drag.startRect.left + (clientX - drag.startX),
    drag.startRect.width,
    {
      viewport: vp.width,
      center: true,
    },
  );
  const top = clampAxisPos(
    drag.startRect.top + (clientY - drag.startY),
    drag.startRect.height,
    {
      viewport: vp.height,
      center: false,
    },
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
  const rect = surface?.getBoundingClientRect();
  if (!rect || rect.width <= 0 || rect.height <= 0) return null;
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

function useDesktopHeaderDrag(opts: {
  surfaceRef: RefObject<HTMLElement | null>;
  vp: VisualViewportSnapshot;
  resetKey?: string;
  clampKey: string;
  pauseClamp: boolean;
}) {
  const { surfaceRef, vp, resetKey, clampKey, pauseClamp } = opts;
  const floating = vp.surfaceMode === "floating";
  const [draggingKey, setDraggingKey] = useState<string | null>(null);
  const [resetSeq, setResetSeq] = useState(0);
  const [state, setState] = useState({ key: resetKey, offset: NO_OFFSET });
  const dragRef = useRef<ActiveHeaderDrag | null>(null);
  const listenersRef = useRef<AbortController | null>(null);
  const suppressClickRef = useRef(false);

  const activeDragKey = resetKey ?? "__default__";
  const dragging = floating && draggingKey === activeDragKey;
  const offset = floating && state.key === resetKey ? state.offset : NO_OFFSET;

  const dropActiveDrag = useCallback((): ActiveHeaderDrag | null => {
    listenersRef.current?.abort();
    const drag = dragRef.current;
    dragRef.current = null;
    if (drag?.captured) releasePointer(drag.header, drag.pointerId);
    return drag;
  }, []);

  const finishDrag = useCallback(
    (revert: boolean): void => {
      const drag = dropActiveDrag();
      setDraggingKey(null);
      if (!drag?.engaged) return;
      if (revert) setState({ key: drag.resetKey, offset: drag.startOffset });
      suppressClickRef.current = true;
      window.setTimeout(() => {
        suppressClickRef.current = false;
      }, 0);
    },
    [dropActiveDrag],
  );

  const resetDrag = useCallback((): void => {
    finishDrag(false);
    setState({ key: resetKey, offset: NO_OFFSET });
    setResetSeq((s) => s + 1);
  }, [finishDrag, resetKey]);

  useEffect(() => {
    if (dragRef.current && dragRef.current.resetKey !== resetKey) {
      dropActiveDrag();
    }
    const unsub = subscribeVisualViewport((next) => {
      if (next.surfaceMode !== "floating") {
        finishDrag(false);
        setState({ key: resetKey, offset: NO_OFFSET });
      }
    });
    return (): void => {
      unsub();
      dropActiveDrag();
    };
  }, [dropActiveDrag, finishDrag, resetKey]);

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
      return undefined;
    }
    if (offset.x === 0 && offset.y === 0 && resetSeq === 0) {
      lastClampRef.current = clampToken;
      return undefined;
    }
    const rafId = requestAnimationFrame(() => {
      const el = surfaceRef.current;
      if (!el || el.hasAttribute("data-resizing")) return;
      lastClampRef.current = clampToken;
      const adj = computeClampAdjustment(el, vp, measureSafeRect());
      if (adj) {
        setState({
          key: resetKey,
          offset: { x: offset.x + adj.x, y: offset.y + adj.y },
        });
      }
    });
    return (): void => cancelAnimationFrame(rafId);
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
      if (!floating || !event.isPrimary || event.button !== 0) return;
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
      const listeners = new AbortController();
      const { signal } = listeners;
      listenersRef.current = listeners;
      window.addEventListener(
        "pointermove",
        (ev) => {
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
            setDraggingKey(activeDragKey);
          }
          const next = resolveHeaderMove(drag, ev.clientX, ev.clientY);
          setState((prev) =>
            prev.key === drag.resetKey &&
            prev.offset.x === next.x &&
            prev.offset.y === next.y
              ? prev
              : { key: drag.resetKey, offset: next },
          );
        },
        { signal },
      );
      window.addEventListener(
        "pointerup",
        (ev) => {
          if (dragRef.current?.pointerId === ev.pointerId) finishDrag(false);
        },
        { signal },
      );
      window.addEventListener(
        "pointercancel",
        (ev) => {
          if (dragRef.current?.pointerId === ev.pointerId) finishDrag(true);
        },
        { signal },
      );
      window.addEventListener("blur", () => finishDrag(false), { signal });
    },
    [activeDragKey, floating, surfaceRef, offset, resetKey, finishDrag],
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

/** [minW, maxW, minH, maxH, viewportPad] */
type LimitTuple = readonly [number, number, number, number, number];

const LIMITS: Readonly<Record<SurfaceKey, LimitTuple>> = {
  popover: [280, 1400, 188, 1200, 12],
  thread: [300, 1400, 240, 1200, 12],
  sheet: [600, 2000, 360, 1400, 16],
  send: [300, 1200, 250, 1200, 12],
  settings: [460, 1400, 360, 1200, 16],
  "host-modal": [400, 1400, 320, 1200, 16],
  outline: [260, 900, 200, 1000, 12],
  comments: [280, 900, 180, 1000, 12],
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

function writeResizeShiftVars(
  el: HTMLElement | null,
  shift: SurfaceOffset,
): void {
  if (!el) return;
  if (shift.x === 0 && shift.y === 0) {
    el.style.removeProperty("--rz-dx");
    el.style.removeProperty("--rz-dy");
    return;
  }
  el.style.setProperty("--rz-dx", `${shift.x}px`);
  el.style.setProperty("--rz-dy", `${shift.y}px`);
}

const sizeStorageKey = (key: SurfaceKey): string => `pair-overlay:size:${key}`;
const readPos = (v: unknown): number | undefined => {
  const n = readFiniteNumber(v);
  return n !== null && n > 0 ? n : undefined;
};

function readStoredSize(key: SurfaceKey): SurfaceSize | null {
  const raw = toRecord(readStorageJson("local", sizeStorageKey(key)));
  const width = readPos(raw?.width);
  const height = readPos(raw?.height);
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

function useDesktopResize(key: SurfaceKey, vp: VisualViewportSnapshot) {
  const limits = LIMITS[key];
  const floating = vp.surfaceMode === "floating";
  const [preferred, setPreferred] = useState(() => readStoredSize(key));
  const [activeEdge, setActiveEdge] = useState<ResizeEdge | null>(null);
  const [dragged, setDragged] = useState<{
    readonly vpKey: string;
    readonly box: DraggedBox;
  } | null>(null);
  const surfaceRef = useRef<HTMLElement | null>(null);
  const shiftRef = useRef({ vpKey: "", value: NO_OFFSET });
  const dragRef = useRef<ActiveResize | null>(null);
  const vpKey = `${vp.width}x${vp.height}:${floating ? 1 : 0}`;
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
    const el = surfaceRef.current;
    if (!el || !el.isConnected) return;
    if (!floating || shiftRef.current.vpKey !== vpKey) {
      shiftRef.current = { vpKey, value: NO_OFFSET };
      writeResizeShiftVars(el, NO_OFFSET);
    }
    if (!dragged || dragged.vpKey !== vpKey) return;
    const rect = el.getBoundingClientRect();
    const dx = dragged.box.left - rect.left;
    const dy = dragged.box.top - rect.top;
    if (Math.abs(dx) < 0.25 && Math.abs(dy) < 0.25) return;
    const nextShift: SurfaceOffset = {
      x: Math.round((shiftRef.current.value.x + dx) * 2) / 2,
      y: Math.round((shiftRef.current.value.y + dy) * 2) / 2,
    };
    shiftRef.current = { vpKey, value: nextShift };
    writeResizeShiftVars(el, nextShift);
  }, [dragged, floating, vpKey]);

  const resetResize = useCallback((): void => {
    removeStorageKey("local", sizeStorageKey(key));
    setPreferred(null);
    setDragged(null);
    shiftRef.current = { vpKey: "", value: NO_OFFSET };
    writeResizeShiftVars(surfaceRef.current, NO_OFFSET);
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
      shiftRef.current = { vpKey: "", value: NO_OFFSET };
      writeResizeShiftVars(surfaceRef.current, NO_OFFSET);
    } else {
      writeStorageJson("local", sizeStorageKey(key), done.next.size);
    }
  };

  return {
    size,
    shift: NO_OFFSET,
    resizing: activeEdge !== null,
    resetResize,
    handles: {
      enabled: floating,
      activeEdge,
      onPointerDown: (
        edge: ResizeEdge,
        event: ReactPointerEvent<HTMLElement>,
      ) => {
        const surface = event.currentTarget.parentElement;
        if (!event.isPrimary || event.button !== 0 || !surface || !floating) {
          return;
        }
        capturePointer(event.currentTarget, event.pointerId);
        surface.setAttribute("data-resizing", "true");
        surfaceRef.current = surface;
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
      onPointerMove: (event: ReactPointerEvent<HTMLElement>) => {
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
        setDragged({ vpKey, box: drag.next });
      },
      onPointerUp: (ev?: ReactPointerEvent<HTMLElement>) =>
        endPointer(ev, false),
      onPointerCancel: (ev?: ReactPointerEvent<HTMLElement>) =>
        endPointer(ev, true),
    },
  };
}

export function useSurfaceInteraction(opts: {
  readonly key: SurfaceKey;
  readonly surfaceRef: RefObject<HTMLElement | null>;
  readonly resetKey?: string;
  readonly clampTag?: string;
}): SurfaceInteraction {
  const vp = useVisualViewport();
  const resize = useDesktopResize(opts.key, vp);
  const drag = useDesktopHeaderDrag({
    surfaceRef: opts.surfaceRef,
    vp,
    resetKey: opts.resetKey,
    clampKey: `${opts.clampTag ?? ""}:${resize.size?.width ?? ""}:${resize.size?.height ?? ""}`,
    pauseClamp: resize.resizing,
  });
  const resetAll = (): void => {
    resize.resetResize();
    drag.resetDrag();
  };
  return {
    size: resize.size,
    shift: resize.shift,
    dragOffset: drag.offset,
    resizing: resize.resizing,
    draggingAttr: drag.dragging ? "true" : undefined,
    dragHandleProps:
      vp.surfaceMode === "floating"
        ? {
            ...drag.handleProps,
            onDoubleClick: (ev) => {
              if (!isInteractiveHeaderTarget(ev.target, ev.currentTarget)) {
                resetAll();
              }
            },
          }
        : {},
    resizeHandles: { ...resize.handles, onReset: resetAll },
  };
}
