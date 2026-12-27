import {
  type MouseEvent as ReactMouseEvent,
  type PointerEvent as ReactPointerEvent,
  type RefObject,
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  useMemo,
} from "react";
import { measureSafeRect } from "../dock/dockAnchor.ts";
import { capturePointer, releasePointer } from "./pointerTapSelection.ts";
import {
  readViewportSize,
  subscribeVisualViewport,
  type SafeInsets,
  type VisualViewportSnapshot,
} from "../viewport.ts";
import { readFiniteNumber, toRecord } from "../lib/decode.ts";
import {
  readStorageJson,
  removeStorageKey,
  writeStorageJson,
} from "../state/storeUtils.ts";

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

export interface SurfaceSize {
  readonly width?: number;
  readonly height?: number;
}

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

export interface SurfaceInteractionOptions {
  readonly key: SurfaceKey;
  readonly surfaceRef: RefObject<HTMLElement | null>;
  readonly resetKey?: string;
  readonly clampTag?: string;
}

export const NO_OFFSET: SurfaceOffset = { x: 0, y: 0 };

const INTERACTIVE_HEADER_SELECTOR =
  'button, a, input, textarea, select, option, label, [role="button"], [role="tab"], [role="menuitem"], [role="menu"], [role="combobox"], [contenteditable="true"], .pop-whisper-actions, .icon-btn, .seg, .cw-seg, .cw-q, .cw-menu';

/** Whether a header press belongs to a control inside it, not to dragging. */
export function isInteractiveHeaderTarget(
  target: EventTarget | null,
  header: HTMLElement,
): boolean {
  if (!(target instanceof Element)) return false;
  const hit = target.closest(INTERACTIVE_HEADER_SELECTOR);
  return hit !== null && header.contains(hit);
}

function clampRange(value: number, min: number, max: number): number {
  return Math.round(Math.min(max, Math.max(min, value)));
}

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
  const [draggingKey, setDraggingKey] = useState<string | null>(null);
  const [resetSeq, setResetSeq] = useState(0);
  const [state, setState] = useState({ key: resetKey, offset: NO_OFFSET });
  const dragRef = useRef<ActiveHeaderDrag | null>(null);
  const listenersRef = useRef<AbortController | null>(null);
  const suppressClickRef = useRef(false);

  const activeDragKey = resetKey ?? "__default__";
  const dragging = floating && draggingKey === activeDragKey;
  const offset = floating && state.key === resetKey ? state.offset : NO_OFFSET;
  const finishDrag = useCallback((revert: boolean): void => {
    listenersRef.current?.abort();
    const drag = dragRef.current;
    dragRef.current = null;
    if (drag?.captured) releasePointer(drag.header, drag.pointerId);
    setDraggingKey(null);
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
      listenersRef.current?.abort();
      const stale = dragRef.current;
      dragRef.current = null;
      if (stale.captured) releasePointer(stale.header, stale.pointerId);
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
    return (): void => {
      cancelAnimationFrame(rafId);
    };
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
  const [dragged, setDragged] = useState<{
    readonly vpKey: string;
    readonly box: DraggedBox;
  } | null>(null);
  const surfaceRef = useRef<HTMLElement | null>(null);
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
    const el = surfaceRef.current;
    if (!dragged || dragged.vpKey !== vpKey || !el) return undefined;
    const targetBox = dragged.box;
    const rafId = requestAnimationFrame(() => {
      if (!el.isConnected) return;
      const rect = el.getBoundingClientRect();
      const dx = targetBox.left - rect.left;
      const dy = targetBox.top - rect.top;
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
    });
    return (): void => {
      cancelAnimationFrame(rafId);
    };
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
      setDragged({ vpKey, box: drag.next });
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

/** Keeps the focused form field inside a scrollable modal body above the footer when the keyboard shrinks visualViewport. */
export function useKeepFocusedFieldInView(
  containerRef: RefObject<HTMLElement | null>,
): void {
  useEffect(() => {
    const el = containerRef.current;
    if (!el) return undefined;
    let rafId = 0;
    const scrollFocused = (): void => {
      const root = el.getRootNode();
      const active =
        root instanceof ShadowRoot
          ? root.activeElement
          : document.activeElement;
      if (
        active instanceof HTMLElement &&
        el.contains(active) &&
        (active.tagName === "INPUT" || active.tagName === "TEXTAREA")
      ) {
        active.scrollIntoView({ block: "nearest" });
      }
    };
    const schedule = (): void => {
      cancelAnimationFrame(rafId);
      rafId = requestAnimationFrame(scrollFocused);
    };
    const unsub = subscribeVisualViewport((snap) => {
      if (snap.keyboardOpen || snap.short) schedule();
    });
    el.addEventListener("focusin", schedule);
    return (): void => {
      cancelAnimationFrame(rafId);
      unsub();
      el.removeEventListener("focusin", schedule);
    };
  }, [containerRef]);
}
