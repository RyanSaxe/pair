/**
 * Unified overlay surface interaction hook and geometry math: combines desktop
 * 8-edge resize (persisted per surface), desktop header drag with viewport
 * clamping, and mobile bottom-sheet detent drag/dismiss from a single
 * `useVisualViewport` subscription.
 */
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type MouseEvent as ReactMouseEvent,
  type PointerEvent as ReactPointerEvent,
  type RefObject,
} from "react";
import {
  readStorageJson,
  readStorageString,
  removeStorageKey,
  writeStorageJson,
  writeStorageString,
} from "../state/storage.ts";
import {
  capturePointer,
  readSafeInsets,
  readViewportSize,
  releasePointer,
  SHORT_VIEWPORT_MAX_PX,
  subscribeVisualViewport,
  useVisualViewport,
  ZERO_INSETS,
  type SafeInsets,
  type VisualViewportSnapshot,
} from "../viewport.ts";
import { measureSafeRect } from "../dock/safeRect.ts";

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
export type SheetDetent = "fit" | "expanded";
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
export interface SheetHeaderHandle {
  readonly enabled: boolean;
  readonly dragging: boolean;
  readonly detent: SheetDetent;
  readonly onPointerDown: (event: ReactPointerEvent<HTMLElement>) => void;
  readonly onPointerMove: (event: ReactPointerEvent<HTMLElement>) => void;
  readonly onPointerUp: (event: ReactPointerEvent<HTMLElement>) => void;
  readonly onPointerCancel: (event?: ReactPointerEvent<HTMLElement>) => void;
  readonly onClick: (event: ReactMouseEvent<HTMLElement>) => void;
}
export interface SurfaceInteraction {
  readonly size: SurfaceSize | undefined;
  readonly shift: SurfaceOffset;
  readonly dragOffset: SurfaceOffset;
  readonly resizing: boolean;
  readonly dragging: boolean;
  readonly draggingAttr: "true" | undefined;
  readonly hasExplicitHeight: boolean;
  readonly dragHandleProps: DragHandleProps;
  readonly resizeHandles: ResizeHandleControl;
  readonly sheetStyle: CSSProperties | undefined;
  readonly sheetHandle: SheetHeaderHandle;
  readonly resetAll: () => void;
}
export interface SurfaceInteractionOptions {
  readonly key: SurfaceKey;
  readonly surfaceRef: RefObject<HTMLElement | null>;
  readonly resetKey?: string;
  readonly clampTag?: string;
  readonly tall?: boolean;
  readonly bottomPad?: number;
  readonly onCollapse?: () => void;
}

// [minW, maxW, minH, maxH, viewportPad]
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

const NO_OFFSET: SurfaceOffset = { x: 0, y: 0 };
const DETENT_RATIOS: Readonly<Record<SheetDetent, number>> = {
  fit: 0.62,
  expanded: 0.92,
};
const INTERACTIVE_HEADER_SELECTOR =
  'button, a, input, textarea, select, option, label, [role="button"], [role="tab"], [role="menuitem"], [role="menu"], [role="combobox"], [contenteditable="true"], .pop-whisper-actions, .icon-btn, .seg, .cw-seg, .cw-q, .cw-menu';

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
interface ActiveSheetDrag {
  pointerId: number;
  startY: number;
  startHeight: number;
  lastY: number;
  lastTime: number;
  velocityY: number;
  moved: boolean;
}

function isInteractiveHeaderTarget(
  target: EventTarget | null,
  header: HTMLElement,
): boolean {
  if (!(target instanceof Element)) return false;
  const hit = target.closest(INTERACTIVE_HEADER_SELECTOR);
  return hit !== null && header.contains(hit);
}

export function composeSurfaceTranslate(opts: {
  readonly base?: string;
  readonly resize?: SurfaceOffset;
  readonly drag?: SurfaceOffset;
}): string | undefined {
  const r = opts.resize ?? NO_OFFSET;
  const d = opts.drag ?? NO_OFFSET;
  const x = r.x + d.x;
  const y = r.y + d.y;
  if (x === 0 && y === 0) return opts.base;
  return opts.base === "0 -50%"
    ? `${x}px calc(-50% + ${y}px)`
    : `${x}px ${y}px`;
}

function readStoredSize(key: SurfaceKey): SurfaceSize | null {
  const raw = readStorageJson("local", `pair-overlay:size:${key}`);
  if (typeof raw !== "object" || raw === null) return null;
  const pos = (k: string): number | undefined => {
    const v: unknown = Reflect.get(raw, k);
    return typeof v === "number" && Number.isFinite(v) && v > 0 ? v : undefined;
  };
  const width = pos("width");
  const height = pos("height");
  return width || height ? { width, height } : null;
}

function readStoredDetent(key: SurfaceKey, tall: boolean): SheetDetent {
  if (tall) return "expanded";
  const n = Number.parseFloat(
    readStorageString("local", `pair-overlay:sheet-height:${key}`) ?? "",
  );
  return Number.isFinite(n) && n >= 0.77 && n <= 1 ? "expanded" : "fit";
}

function clampRange(value: number, min: number, max: number): number {
  return Math.round(Math.min(max, Math.max(min, value)));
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
  safe: SafeInsets = ZERO_INSETS,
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

function shouldCollapseSheet(p: {
  detent: SheetDetent;
  finalHeight: number;
  travel: number;
  velocity: number;
  tall: boolean;
}): boolean {
  const isBase = p.tall || p.detent === "fit";
  if (p.travel > 0 && p.finalHeight < 160) return true;
  if (isBase && p.travel >= 110) return true;
  return p.velocity > 0.6 && p.travel >= (isBase ? 24 : 90);
}

function resolveDragRelease(p: {
  detent: SheetDetent;
  finalHeight: number;
  travel: number;
  velocity: number;
  heights: Readonly<Record<SheetDetent, number>>;
  tall: boolean;
}): SheetDetent | "collapse" {
  if (shouldCollapseSheet(p)) return "collapse";
  if (p.tall) return "expanded";
  if (p.velocity > 0.6 && p.travel >= 24) return "fit";
  if (p.velocity < -0.6 && p.travel <= -24) return "expanded";
  return Math.abs(p.finalHeight - p.heights.expanded) <
    Math.abs(p.finalHeight - p.heights.fit)
    ? "expanded"
    : "fit";
}

function resolveSheetGeometry(
  vp: VisualViewportSnapshot,
  bottomPad: number | undefined,
): { availHeight: number; heights: Readonly<Record<SheetDetent, number>> } {
  const safe = readSafeInsets();
  let effectiveBottom = 0;
  if (!vp.narrow) {
    effectiveBottom = vp.keyboardOpen ? 8 : (bottomPad ?? 10 + safe.bottom);
  }
  const availHeight = Math.max(
    160,
    Math.round(vp.height - Math.max(8, safe.top) - effectiveBottom),
  );
  const fitRatio =
    vp.height <= SHORT_VIEWPORT_MAX_PX || vp.keyboardOpen ? 0.88 : 0.62;
  const fit = Math.min(
    availHeight,
    Math.max(160, Math.round(vp.height * fitRatio)),
  );
  const expanded = Math.min(
    availHeight,
    Math.max(fit, Math.round(vp.height * DETENT_RATIOS.expanded)),
  );
  return { availHeight, heights: { fit, expanded } };
}

function buildSheetStyle(opts: {
  enabled: boolean;
  tall: boolean;
  detent: SheetDetent;
  drag: { height: number; offset: number } | null;
  heights: Readonly<Record<SheetDetent, number>>;
  availHeight: number;
}): CSSProperties | undefined {
  if (!opts.enabled) return undefined;
  const maxCap = `min(${opts.availHeight}px, 100%)`;
  if (opts.drag !== null) {
    const cap = `min(${opts.drag.height}px, ${maxCap})`;
    return {
      height: cap,
      maxHeight: cap,
      translate: `0 ${opts.drag.offset}px`,
    };
  }
  if (opts.tall) return undefined;
  if (opts.detent === "expanded") {
    const cap = `min(${opts.heights.expanded}px, ${maxCap})`;
    return { height: cap, maxHeight: cap };
  }
  return { maxHeight: `min(${opts.heights.fit}px, ${maxCap})` };
}

function useDesktopResize(
  key: SurfaceKey,
  vp: VisualViewportSnapshot,
  onResetAll: () => void,
) {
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
    removeStorageKey("local", `pair-overlay:size:${key}`);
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
      writeStorageJson("local", `pair-overlay:size:${key}`, done.next.size);
    }
  };

  const handles: ResizeHandleControl = {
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
    onReset: onResetAll,
  };

  return {
    size,
    shift: floating ? shift : NO_OFFSET,
    resizing: activeEdge !== null,
    handles,
    resetResize,
  };
}

function useDesktopHeaderDrag(opts: {
  surfaceRef: RefObject<HTMLElement | null>;
  vp: VisualViewportSnapshot;
  resetKey?: string;
  clampKey: string;
  pauseClamp: boolean;
  onResetAll: () => void;
}) {
  const { surfaceRef, vp, resetKey, clampKey, pauseClamp, onResetAll } = opts;
  const floating = vp.surfaceMode === "floating";
  const [dragging, setDragging] = useState(false);
  const [resetSeq, setResetSeq] = useState(0);
  const [state, setState] = useState({ key: resetKey, offset: NO_OFFSET });
  const dragRef = useRef<ActiveHeaderDrag | null>(null);
  const cleanupRef = useRef<(() => void) | null>(null);
  const suppressClickRef = useRef(false);

  const offset = floating && state.key === resetKey ? state.offset : NO_OFFSET;
  const finishDrag = useCallback((revert: boolean): void => {
    cleanupRef.current?.();
    cleanupRef.current = null;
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
      cleanupRef.current?.();
      cleanupRef.current = null;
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
      const onBlur = (): void => finishDrag(false);
      window.addEventListener("pointermove", onMove);
      window.addEventListener("pointerup", onUp);
      window.addEventListener("pointercancel", onCancel);
      window.addEventListener("blur", onBlur);
      cleanupRef.current = (): void => {
        window.removeEventListener("pointermove", onMove);
        window.removeEventListener("pointerup", onUp);
        window.removeEventListener("pointercancel", onCancel);
        window.removeEventListener("blur", onBlur);
      };
    },
    [floating, surfaceRef, offset, resetKey, finishDrag],
  );

  const handleProps: DragHandleProps = floating
    ? {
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
        onDoubleClick: (ev) => {
          if (!isInteractiveHeaderTarget(ev.target, ev.currentTarget)) {
            onResetAll();
          }
        },
        onClickCapture: (ev) => {
          if (!suppressClickRef.current) return;
          suppressClickRef.current = false;
          ev.preventDefault();
          ev.stopPropagation();
        },
      }
    : {};
  return { dragging, offset, handleProps, resetDrag };
}

function useMobileSheetDrag(opts: {
  key: SurfaceKey;
  vp: VisualViewportSnapshot;
  tall: boolean;
  bottomPad?: number;
  onCollapse?: () => void;
}) {
  const { key, vp, tall, bottomPad, onCollapse } = opts;
  const enabled = vp.surfaceMode === "sheet";
  const [detent, setDetent] = useState<SheetDetent>(() =>
    readStoredDetent(key, tall),
  );
  const [drag, setDrag] = useState<{ height: number; offset: number } | null>(
    null,
  );
  const [dragging, setDragging] = useState(false);
  const dragRef = useRef<ActiveSheetDrag | null>(null);
  const suppressClickRef = useRef(false);
  const suppressTimerRef = useRef<number | null>(null);

  useEffect(() => {
    const endDrag = (): void => {
      dragRef.current = null;
      setDrag(null);
      setDragging(false);
    };
    if (!enabled) endDrag();
    window.addEventListener("blur", endDrag);
    return (): void => {
      window.removeEventListener("blur", endDrag);
      if (suppressTimerRef.current !== null) {
        window.clearTimeout(suppressTimerRef.current);
        suppressTimerRef.current = null;
      }
    };
  }, [enabled]);

  const { availHeight, heights } = resolveSheetGeometry(vp, bottomPad);
  const commitDetent = (next: SheetDetent): void => {
    setDetent(next);
    if (!tall) {
      writeStorageString(
        "local",
        `pair-overlay:sheet-height:${key}`,
        String(DETENT_RATIOS[next]),
      );
    }
  };

  const scheduleSuppressClick = (): void => {
    suppressClickRef.current = true;
    if (suppressTimerRef.current !== null) {
      window.clearTimeout(suppressTimerRef.current);
    }
    suppressTimerRef.current = window.setTimeout(() => {
      suppressTimerRef.current = null;
      suppressClickRef.current = false;
    }, 400);
  };

  const resetSheetDrag = (): void => {
    dragRef.current = null;
    setDrag(null);
    setDragging(false);
  };

  const handle: SheetHeaderHandle = {
    enabled,
    dragging,
    detent,
    onPointerDown: (event) => {
      if (!enabled || event.button !== 0 || !event.isPrimary) return;
      if (isInteractiveHeaderTarget(event.target, event.currentTarget)) return;
      const sheet =
        event.currentTarget.closest("dialog") ??
        event.currentTarget.parentElement;
      if (!(sheet instanceof HTMLElement)) return;
      capturePointer(event.currentTarget, event.pointerId);
      dragRef.current = {
        pointerId: event.pointerId,
        startY: event.clientY,
        startHeight: sheet.getBoundingClientRect().height,
        lastY: event.clientY,
        lastTime: event.timeStamp || performance.now(),
        velocityY: 0,
        moved: false,
      };
    },
    onPointerMove: (event) => {
      const active = dragRef.current;
      if (!active || active.pointerId !== event.pointerId) return;
      const deltaY = event.clientY - active.startY;
      if (!active.moved && Math.abs(deltaY) < 6) return;
      active.moved = true;
      const now = event.timeStamp || performance.now();
      const dt = now - active.lastTime;
      if (dt > 0) {
        const inst = (event.clientY - active.lastY) / dt;
        active.velocityY = dt < 80 ? inst * 0.7 + active.velocityY * 0.3 : inst;
      }
      active.lastY = event.clientY;
      active.lastTime = now;
      const maxH = tall ? Math.round(availHeight * 0.96) : availHeight;
      const baseH = tall
        ? active.startHeight
        : Math.min(active.startHeight, heights.fit);
      const raw = Math.round(active.startHeight - deltaY);
      setDrag({
        height: Math.max(baseH, Math.min(maxH, raw)),
        offset: Math.max(0, baseH - raw),
      });
      setDragging(true);
    },
    onPointerUp: (event) => {
      const active = dragRef.current;
      if (!active || active.pointerId !== event.pointerId) return;
      dragRef.current = null;
      releasePointer(event.currentTarget, event.pointerId);
      setDragging(false);
      if (!active.moved) return;
      scheduleSuppressClick();
      const travel = event.clientY - active.startY;
      const outcome = resolveDragRelease({
        detent,
        finalHeight: active.startHeight - travel,
        travel,
        velocity: active.velocityY,
        heights,
        tall,
      });
      if (outcome === "collapse") {
        onCollapse?.();
        return;
      }
      setDrag(null);
      commitDetent(outcome);
    },
    onPointerCancel: (event) => {
      const active = dragRef.current;
      if (event && active && active.pointerId !== event.pointerId) return;
      if (event && active) {
        releasePointer(event.currentTarget, active.pointerId);
      }
      resetSheetDrag();
    },
    onClick: (event) => {
      if (
        !enabled ||
        tall ||
        isInteractiveHeaderTarget(event.target, event.currentTarget)
      ) {
        return;
      }
      if (suppressClickRef.current) {
        suppressClickRef.current = false;
        return;
      }
      commitDetent(detent === "expanded" ? "fit" : "expanded");
    },
  };

  return {
    dragging,
    hasExplicitHeight: (!tall && detent === "expanded") || drag !== null,
    style: buildSheetStyle({
      enabled,
      tall,
      detent,
      drag,
      heights,
      availHeight,
    }),
    handle,
  };
}

export function useSurfaceInteraction(
  opts: SurfaceInteractionOptions,
): SurfaceInteraction {
  const vp = useVisualViewport();
  const resetFnsRef = useRef<{ resize?: () => void; drag?: () => void }>({});
  const resetAll = useCallback((): void => {
    resetFnsRef.current.resize?.();
    resetFnsRef.current.drag?.();
  }, []);
  const resize = useDesktopResize(opts.key, vp, resetAll);
  const clampKey = `${opts.clampTag ?? ""}:${resize.size?.width ?? ""}:${resize.size?.height ?? ""}`;
  const drag = useDesktopHeaderDrag({
    surfaceRef: opts.surfaceRef,
    vp,
    resetKey: opts.resetKey,
    clampKey,
    pauseClamp: resize.resizing,
    onResetAll: resetAll,
  });
  const sheet = useMobileSheetDrag({
    key: opts.key,
    vp,
    tall: opts.tall === true,
    bottomPad: opts.bottomPad,
    onCollapse: opts.onCollapse,
  });
  useEffect(() => {
    resetFnsRef.current = { resize: resize.resetResize, drag: drag.resetDrag };
  });
  return {
    size: resize.size,
    shift: resize.shift,
    dragOffset: drag.offset,
    resizing: resize.resizing || sheet.dragging,
    dragging: drag.dragging,
    draggingAttr: drag.dragging ? "true" : undefined,
    hasExplicitHeight: sheet.hasExplicitHeight,
    dragHandleProps: drag.handleProps,
    resizeHandles: resize.handles,
    sheetStyle: sheet.style,
    sheetHandle: sheet.handle,
    resetAll,
  };
}
