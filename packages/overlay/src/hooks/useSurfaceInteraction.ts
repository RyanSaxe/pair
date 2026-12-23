/**
 * Unified overlay surface interaction hook: combines desktop 8-edge resize
 * (persisted per surface), desktop header drag with viewport clamping, and
 * mobile bottom-sheet detent drag/dismiss from a single `useVisualViewport`
 * subscription with zero CustomEvent ping-pong.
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
import { computeDesktopDockPanelStyle } from "../dockAnchorLayout.ts";
import { edgeOfSlot, type DockSlot } from "../state/dockModel.ts";
import {
  buildSheetStyle,
  clampSizeToViewport,
  composeSurfaceTranslate,
  computeClampAdjustment,
  DRAG_THRESHOLD_PX,
  isInteractiveHeaderTarget,
  NO_OFFSET,
  readStoredDetent,
  readStoredSize,
  resolveDragRelease,
  resolveHeaderDragOffset,
  resolveResizeDrag,
  resolveSheetGeometry,
  SURFACE_LIMITS,
  TAP_SLOP_PX,
  writeStoredDetent,
  writeStoredSize,
  type ActiveHeaderDrag,
  type ActiveResize,
  type ActiveSheetDrag,
  type DraggedBox,
  type ResizeEdge,
  type SheetDetent,
  type SheetDragPreview,
  type SurfaceKey,
  type SurfaceOffset,
  type SurfaceSize,
} from "../state/surfaceGeometry.ts";
import {
  capturePointer,
  readSafeInsets,
  releasePointer,
  subscribeVisualViewport,
  useVisualViewport,
  type VisualViewportSnapshot,
} from "../viewport.ts";
import { measureSafeRect } from "./useSafeRect.ts";

export {
  composeSurfaceTranslate,
  resolveDragRelease,
  type ResizeEdge,
  type SheetDetent,
  type SurfaceKey,
  type SurfaceOffset,
  type SurfaceSize,
};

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

// ── Internal sub-hooks sharing the single VisualViewportSnapshot ──

function useDesktopResize(
  key: SurfaceKey,
  vp: VisualViewportSnapshot,
  onResetAll: () => void,
) {
  const limits = SURFACE_LIMITS[key];
  const floating = vp.surfaceMode === "floating";
  const [preferred, setPreferred] = useState(() => readStoredSize(key));
  const [activeEdge, setActiveEdge] = useState<ResizeEdge | null>(null);
  const [shiftState, setShiftState] = useState<{
    readonly vpKey: string;
    readonly value: SurfaceOffset;
  }>(() => ({ vpKey: "", value: NO_OFFSET }));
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
    writeStoredSize(key, null);
    setPreferred(null);
    setDragged(null);
    setShiftState({ vpKey: "", value: NO_OFFSET });
  }, [key]);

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
    onPointerUp: (event) => {
      const drag = dragRef.current;
      if (event && drag && drag.pointerId !== event.pointerId) return;
      if (event && drag) releasePointer(event.currentTarget, drag.pointerId);
      const done = finish();
      if (done?.next) writeStoredSize(key, done.next.size);
    },
    onPointerCancel: (event) => {
      const drag = dragRef.current;
      if (event && drag && drag.pointerId !== event.pointerId) return;
      if (event && drag) releasePointer(event.currentTarget, drag.pointerId);
      const done = finish();
      if (!done?.next) return;
      setPreferred(done.startSize);
      setDragged(null);
      setShiftState({ vpKey: "", value: NO_OFFSET });
    },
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
  readonly surfaceRef: RefObject<HTMLElement | null>;
  readonly vp: VisualViewportSnapshot;
  readonly resetKey?: string;
  readonly clampKey: string;
  readonly pauseClamp: boolean;
  readonly onResetAll: () => void;
}) {
  const { surfaceRef, vp, resetKey, clampKey, pauseClamp, onResetAll } = opts;
  const floating = vp.surfaceMode === "floating";
  const [dragging, setDragging] = useState(false);
  const [resetSeq, setResetSeq] = useState(0);
  const [state, setState] = useState<{
    readonly key: string | undefined;
    readonly offset: SurfaceOffset;
  }>({
    key: resetKey,
    offset: NO_OFFSET,
  });
  const dragRef = useRef<ActiveHeaderDrag | null>(null);
  const cleanupRef = useRef<(() => void) | null>(null);
  const suppressClickRef = useRef(false);

  const offset = floating && state.key === resetKey ? state.offset : NO_OFFSET;
  const stopListeners = useCallback((): void => {
    cleanupRef.current?.();
    cleanupRef.current = null;
  }, []);

  const finishDrag = useCallback(
    (revert: boolean): void => {
      stopListeners();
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
    },
    [stopListeners],
  );

  const resetDrag = useCallback((): void => {
    finishDrag(false);
    setState({ key: resetKey, offset: NO_OFFSET });
    setResetSeq((s) => s + 1);
  }, [finishDrag, resetKey]);

  useEffect(
    () =>
      subscribeVisualViewport((next) => {
        if (next.surfaceMode !== "floating") {
          finishDrag(false);
          setState({ key: resetKey, offset: NO_OFFSET });
        }
      }),
    [finishDrag, resetKey],
  );

  useEffect(() => {
    if (dragRef.current && dragRef.current.resetKey !== resetKey) {
      finishDrag(false);
    }
  }, [resetKey, finishDrag]);

  useEffect(
    () => (): void => {
      stopListeners();
      const drag = dragRef.current;
      dragRef.current = null;
      if (drag?.captured) releasePointer(drag.header, drag.pointerId);
    },
    [stopListeners],
  );

  const clampToken = `${vp.width}x${vp.height}:${clampKey}:${resetSeq}`;
  const lastClampRef = useRef(clampToken);
  const canClamp = floating && !pauseClamp && !dragging;
  useLayoutEffect(() => {
    const surface = surfaceRef.current;
    if (!canClamp || surface?.hasAttribute("data-resizing")) return;
    if (lastClampRef.current === clampToken) return;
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

  const onMouseDown = useCallback(
    (event: ReactMouseEvent<HTMLElement>): void => {
      if (!floating || event.button !== 0) return;
      if (!isInteractiveHeaderTarget(event.target, event.currentTarget)) {
        event.preventDefault();
      }
    },
    [floating],
  );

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
            Math.hypot(ev.clientX - drag.startX, ev.clientY - drag.startY) <
            DRAG_THRESHOLD_PX
          ) {
            return;
          }
          drag.engaged = true;
          drag.captured = capturePointer(drag.header, drag.pointerId);
          setDragging(true);
        }
        const next = resolveHeaderDragOffset(drag, ev.clientX, ev.clientY);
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

  const onDoubleClick = useCallback(
    (event: ReactMouseEvent<HTMLElement>): void => {
      if (
        floating &&
        !isInteractiveHeaderTarget(event.target, event.currentTarget)
      ) {
        onResetAll();
      }
    },
    [floating, onResetAll],
  );

  const onClickCapture = useCallback(
    (event: ReactMouseEvent<HTMLElement>): void => {
      if (!suppressClickRef.current) return;
      suppressClickRef.current = false;
      event.preventDefault();
      event.stopPropagation();
    },
    [],
  );

  const handleProps = useMemo<DragHandleProps>(
    () =>
      floating
        ? {
            "data-drag-handle": "true",
            onMouseDown,
            onPointerDown,
            onDoubleClick,
            onClickCapture,
          }
        : {},
    [floating, onMouseDown, onPointerDown, onDoubleClick, onClickCapture],
  );

  return { dragging, offset, handleProps, resetDrag };
}

function useMobileSheetDrag(opts: {
  readonly key: SurfaceKey;
  readonly vp: VisualViewportSnapshot;
  readonly tall: boolean;
  readonly bottomPad?: number;
  readonly onCollapse?: () => void;
}) {
  const { key, vp, tall, bottomPad, onCollapse } = opts;
  const enabled = vp.surfaceMode === "sheet";
  const [detent, setDetent] = useState<SheetDetent>(() =>
    readStoredDetent(key, tall),
  );
  const [drag, setDrag] = useState<SheetDragPreview | null>(null);
  const [dragging, setDragging] = useState(false);
  const dragRef = useRef<ActiveSheetDrag | null>(null);
  const suppressClickRef = useRef(false);
  const suppressTimerRef = useRef<number | null>(null);
  const onCollapseRef = useRef(onCollapse);
  useEffect(() => {
    onCollapseRef.current = onCollapse;
  }, [onCollapse]);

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

  const { availHeight, detentHeights } = resolveSheetGeometry(vp, bottomPad);
  const commitDetent = (next: SheetDetent): void => {
    setDetent(next);
    if (!tall) writeStoredDetent(key, next);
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
      const now = event.timeStamp || performance.now();
      dragRef.current = {
        pointerId: event.pointerId,
        startY: event.clientY,
        startHeight: sheet.getBoundingClientRect().height,
        lastY: event.clientY,
        lastTime: now,
        velocityY: 0,
        moved: false,
      };
    },
    onPointerMove: (event) => {
      const active = dragRef.current;
      if (!active || active.pointerId !== event.pointerId) return;
      const deltaY = event.clientY - active.startY;
      if (!active.moved && Math.abs(deltaY) < TAP_SLOP_PX) return;
      active.moved = true;
      const now = event.timeStamp || performance.now();
      const dt = now - active.lastTime;
      if (dt > 0) {
        const instant = (event.clientY - active.lastY) / dt;
        active.velocityY =
          dt < 80 ? instant * 0.7 + active.velocityY * 0.3 : instant;
      }
      active.lastY = event.clientY;
      active.lastTime = now;
      const maxH = tall ? Math.round(availHeight * 0.96) : availHeight;
      const baseH = tall
        ? active.startHeight
        : Math.min(active.startHeight, detentHeights.fit);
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
      suppressClickRef.current = true;
      if (suppressTimerRef.current !== null) {
        window.clearTimeout(suppressTimerRef.current);
      }
      suppressTimerRef.current = window.setTimeout(() => {
        suppressTimerRef.current = null;
        suppressClickRef.current = false;
      }, 400);
      const travel = event.clientY - active.startY;
      const outcome = resolveDragRelease({
        detent,
        finalHeight: active.startHeight - travel,
        collapseTravel: travel,
        collapseVelocity: active.velocityY,
        detentHeights,
        tall,
      });
      if (outcome === "collapse") {
        onCollapseRef.current?.();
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
      dragRef.current = null;
      setDrag(null);
      setDragging(false);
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
      detentHeights,
      availHeight,
    }),
    handle,
  };
}

// ── Public unified hook + dock-anchored panel helper ──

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

export function useDockAnchoredSurface(opts: {
  readonly surfaceKey: SurfaceKey;
  readonly dialogRef: RefObject<HTMLElement | null>;
  readonly dockSlot: DockSlot;
  readonly dockFolded: boolean;
  readonly defaultWidth: number;
  readonly maxHeightCap?: number;
  readonly openBottomClearPx?: number;
  readonly clampTag: string;
  readonly onClose: () => void;
}): {
  readonly interaction: SurfaceInteraction;
  readonly floatingStyle: CSSProperties;
  readonly floatingBaseTranslate: string | undefined;
  readonly bottomClear: number;
} {
  const safe = readSafeInsets();
  let bottomClear = 0;
  if (edgeOfSlot(opts.dockSlot) === "bottom") {
    bottomClear = opts.dockFolded ? 56 : (opts.openBottomClearPx ?? 68);
  }
  const interaction = useSurfaceInteraction({
    key: opts.surfaceKey,
    surfaceRef: opts.dialogRef,
    clampTag: opts.clampTag,
    bottomPad: bottomClear + safe.bottom + 12,
    onCollapse: opts.onClose,
  });
  const floatingRaw = computeDesktopDockPanelStyle({
    dockSlot: opts.dockSlot,
    dockFolded: opts.dockFolded,
    defaultWidth: opts.defaultWidth,
    maxHeightCap: opts.maxHeightCap,
    size: interaction.size,
  });
  const floatingBaseTranslate =
    typeof floatingRaw.translate === "string"
      ? floatingRaw.translate
      : undefined;
  const { translate: _unused, ...floatingStyle } = floatingRaw;
  return { interaction, floatingStyle, floatingBaseTranslate, bottomClear };
}
