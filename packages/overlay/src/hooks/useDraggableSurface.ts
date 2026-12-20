/**
 * Desktop header-drag shared by floating overlay surfaces (Popover,
 * SendPopover, CommandSheet, SettingsModal, and OutlinePopover): movement
 * threshold before engagement, pointer capture, viewport clamping on drag and
 * resize, double-click reset, and clean translate composition with
 * useResizableSurface. Disabled on coarse pointers and narrow (<= 640px)
 * viewports.
 */
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type MouseEvent as ReactMouseEvent,
  type PointerEvent as ReactPointerEvent,
  type RefObject,
} from "react";
import { isCompactViewport } from "../viewport.ts";
import { ZERO_INSETS, type SafeInsets } from "./useDockPosition.ts";
import type { SurfaceSize } from "./useResizableSurface.ts";
import { measureSafeRect } from "./useSafeRect.ts";

const SURFACE_RESET_EVENT = "pair-overlay:surface-reset";
const RESIZE_RESET_EVENT = "pair-overlay:resize-reset";

export interface SurfaceOffset {
  readonly x: number;
  readonly y: number;
}

export interface DraggableSurfaceOptions {
  readonly surfaceRef: RefObject<HTMLElement | null>;
  /** Resets the drag offset whenever this key changes (e.g. Popover target). */
  readonly resetKey?: string;
  /** Re-clamps non-zero offsets when surface dimensions change. */
  readonly clampKey?: string;
  /** Skips layout re-clamping while an edge-resize is actively adjusting shift. */
  readonly pauseClamp?: boolean;
}

export interface DragHandleProps {
  readonly "data-drag-handle"?: "true";
  readonly onMouseDown?: (event: ReactMouseEvent<HTMLElement>) => void;
  readonly onPointerDown?: (event: ReactPointerEvent<HTMLElement>) => void;
  readonly onDoubleClick?: (event: ReactMouseEvent<HTMLElement>) => void;
  readonly onClickCapture?: (event: ReactMouseEvent<HTMLElement>) => void;
}

export interface DraggableSurface {
  readonly enabled: boolean;
  readonly dragging: boolean;
  readonly draggingAttr: "true" | undefined;
  readonly offset: SurfaceOffset;
  readonly reset: () => void;
  readonly handleProps: DragHandleProps;
}

interface DragViewport {
  readonly width: number;
  readonly height: number;
  readonly enabled: boolean;
}

interface ActiveHeaderDrag {
  readonly pointerId: number;
  readonly header: HTMLElement;
  readonly startX: number;
  readonly startY: number;
  readonly startRect: DOMRect;
  readonly startOffset: SurfaceOffset;
  readonly resetKey: string | undefined;
  engaged: boolean;
  captured: boolean;
}

const DRAG_THRESHOLD_PX = 4;
const VIEWPORT_PAD_PX = 12;
const NO_OFFSET: SurfaceOffset = { x: 0, y: 0 };

const INTERACTIVE_SELECTOR = [
  "button",
  "a",
  "input",
  "textarea",
  "select",
  "option",
  "label",
  '[role="button"]',
  '[role="tab"]',
  '[role="menuitem"]',
  '[role="menu"]',
  '[role="combobox"]',
  '[contenteditable="true"]',
  ".pop-whisper-actions",
  ".icon-btn",
  ".seg",
  ".cw-seg",
  ".cw-menu",
].join(", ");

export function surfaceSizeKey(size: SurfaceSize | undefined): string {
  return `${size?.width ?? ""}:${size?.height ?? ""}`;
}

export function composeSurfaceTranslate(opts: {
  readonly base?: string;
  readonly resize?: SurfaceOffset;
  readonly drag?: SurfaceOffset;
}): string | undefined {
  const resize = opts.resize ?? NO_OFFSET;
  const drag = opts.drag ?? NO_OFFSET;
  const x = resize.x + drag.x;
  const y = resize.y + drag.y;
  if (x === 0 && y === 0) return opts.base;
  if (opts.base === "0 -50%") {
    return `${x}px calc(-50% + ${y}px)`;
  }
  return `${x}px ${y}px`;
}

function readDragViewport(): DragViewport {
  if (typeof window === "undefined") {
    return { width: 0, height: 0, enabled: false };
  }
  return {
    width: window.innerWidth,
    height: window.innerHeight,
    enabled: !isCompactViewport(),
  };
}

function isInteractiveDragTarget(
  target: EventTarget | null,
  header: HTMLElement,
): boolean {
  if (!(target instanceof Element)) return false;
  const hit = target.closest(INTERACTIVE_SELECTOR);
  return hit !== null && header.contains(hit);
}

function clampHorizontal(
  desiredLeft: number,
  width: number,
  bounds: { viewportWidth: number; safe?: SafeInsets },
): number {
  const safe = bounds.safe ?? ZERO_INSETS;
  const minLeft = VIEWPORT_PAD_PX + safe.left;
  const maxLeft = bounds.viewportWidth - VIEWPORT_PAD_PX - safe.right - width;
  if (maxLeft < minLeft) {
    return Math.max(0, Math.round((bounds.viewportWidth - width) / 2));
  }
  return Math.min(maxLeft, Math.max(minLeft, desiredLeft));
}

function clampVertical(
  desiredTop: number,
  height: number,
  bounds: { viewportHeight: number; safe?: SafeInsets },
): number {
  const safe = bounds.safe ?? ZERO_INSETS;
  const minTop = VIEWPORT_PAD_PX + safe.top;
  const maxTop = bounds.viewportHeight - VIEWPORT_PAD_PX - safe.bottom - height;
  if (maxTop < minTop) {
    // Keep the top header bar reachable inside the viewport
    return minTop;
  }
  return Math.min(maxTop, Math.max(minTop, desiredTop));
}

function resolveClampedDragOffset(
  drag: ActiveHeaderDrag,
  clientX: number,
  clientY: number,
): SurfaceOffset {
  const dx = clientX - drag.startX;
  const dy = clientY - drag.startY;
  const left = clampHorizontal(drag.startRect.left + dx, drag.startRect.width, {
    viewportWidth: window.innerWidth,
  });
  const top = clampVertical(drag.startRect.top + dy, drag.startRect.height, {
    viewportHeight: window.innerHeight,
  });
  return {
    x: Math.round(drag.startOffset.x + (left - drag.startRect.left)),
    y: Math.round(drag.startOffset.y + (top - drag.startRect.top)),
  };
}

function computeViewportAdjustment(
  surface: HTMLElement | null,
  viewport: DragViewport,
  safe: SafeInsets = ZERO_INSETS,
): SurfaceOffset | null {
  if (!surface) return null;
  const rect = surface.getBoundingClientRect();
  if (rect.width <= 0 || rect.height <= 0) return null;
  const diffX =
    clampHorizontal(rect.left, rect.width, {
      viewportWidth: viewport.width,
      safe,
    }) - rect.left;
  const diffY =
    clampVertical(rect.top, rect.height, {
      viewportHeight: viewport.height,
      safe,
    }) - rect.top;
  if (Math.abs(diffX) < 1 && Math.abs(diffY) < 1) return null;
  return { x: Math.round(diffX), y: Math.round(diffY) };
}

function isClampPaused(opts: {
  enabled: boolean;
  pauseClamp?: boolean;
  dragging: boolean;
  surface: HTMLElement | null;
}): boolean {
  return (
    !opts.enabled ||
    Boolean(opts.pauseClamp) ||
    opts.dragging ||
    opts.surface?.hasAttribute("data-resizing") === true
  );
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
    if (el.hasPointerCapture(pointerId)) el.releasePointerCapture(pointerId);
  } catch {
    // Capture may already have been released by the browser
  }
}

export function useDraggableSurface(
  options: DraggableSurfaceOptions,
): DraggableSurface {
  const { surfaceRef, resetKey, clampKey, pauseClamp } = options;
  const [viewport, setViewport] = useState(readDragViewport);
  const [dragging, setDragging] = useState(false);
  const [resetSeq, setResetSeq] = useState(0);
  const [dragState, setDragState] = useState<{
    readonly key: string | undefined;
    readonly offset: SurfaceOffset;
  }>({ key: resetKey, offset: NO_OFFSET });

  const dragRef = useRef<ActiveHeaderDrag | null>(null);
  const cleanupRef = useRef<(() => void) | null>(null);
  const suppressClickRef = useRef(false);

  const offset =
    viewport.enabled && dragState.key === resetKey
      ? dragState.offset
      : NO_OFFSET;

  const stopListeners = useCallback((): void => {
    const cleanup = cleanupRef.current;
    cleanupRef.current = null;
    if (cleanup) cleanup();
  }, []);

  const finishDrag = useCallback(
    (revert: boolean): void => {
      stopListeners();
      const drag = dragRef.current;
      dragRef.current = null;
      if (drag?.captured) tryReleasePointer(drag.header, drag.pointerId);
      setDragging(false);
      if (!drag?.engaged) return;
      if (revert) {
        setDragState({ key: drag.resetKey, offset: drag.startOffset });
      }
      suppressClickRef.current = true;
      window.setTimeout(() => {
        suppressClickRef.current = false;
      }, 0);
    },
    [stopListeners],
  );

  const reset = useCallback((): void => {
    finishDrag(false);
    setDragState({ key: resetKey, offset: NO_OFFSET });
    setResetSeq((seq) => seq + 1);
    surfaceRef.current?.dispatchEvent(new CustomEvent(SURFACE_RESET_EVENT));
  }, [finishDrag, resetKey, surfaceRef]);

  useEffect(() => {
    const surface = surfaceRef.current;
    if (!surface) return undefined;
    const onResizeReset = (): void => {
      finishDrag(false);
      setDragState({ key: resetKey, offset: NO_OFFSET });
      setResetSeq((seq) => seq + 1);
    };
    surface.addEventListener(RESIZE_RESET_EVENT, onResizeReset);
    return (): void => {
      surface.removeEventListener(RESIZE_RESET_EVENT, onResizeReset);
    };
  }, [finishDrag, resetKey, surfaceRef]);

  useEffect(() => {
    const sync = (): void => {
      const next = readDragViewport();
      setViewport(next);
      if (!next.enabled) {
        finishDrag(false);
        setDragState({ key: resetKey, offset: NO_OFFSET });
      }
    };
    const pointerQuery = window.matchMedia("(pointer: coarse)");
    window.addEventListener("resize", sync);
    pointerQuery.addEventListener("change", sync);
    return (): void => {
      window.removeEventListener("resize", sync);
      pointerQuery.removeEventListener("change", sync);
    };
  }, [finishDrag, resetKey]);

  useEffect(() => {
    if (dragRef.current && dragRef.current.resetKey !== resetKey) {
      finishDrag(false);
    }
  }, [resetKey, finishDrag]);

  useEffect(() => {
    return (): void => {
      stopListeners();
      const drag = dragRef.current;
      dragRef.current = null;
      if (drag?.captured) tryReleasePointer(drag.header, drag.pointerId);
    };
  }, [stopListeners]);

  const clampToken = `${viewport.width}x${viewport.height}:${clampKey ?? ""}:${resetSeq}`;
  const lastClampTokenRef = useRef(clampToken);

  useLayoutEffect(() => {
    const surface = surfaceRef.current;
    if (
      isClampPaused({
        enabled: viewport.enabled,
        pauseClamp,
        dragging,
        surface,
      }) ||
      lastClampTokenRef.current === clampToken
    ) {
      return;
    }
    lastClampTokenRef.current = clampToken;
    if (offset.x === 0 && offset.y === 0 && resetSeq === 0) return;
    const adj = computeViewportAdjustment(surface, viewport, measureSafeRect());
    if (!adj) return;
    setDragState({
      key: resetKey,
      offset: { x: offset.x + adj.x, y: offset.y + adj.y },
    });
  }, [
    viewport,
    clampToken,
    pauseClamp,
    dragging,
    resetKey,
    resetSeq,
    surfaceRef,
    offset.x,
    offset.y,
  ]);

  const onMouseDown = useCallback(
    (event: ReactMouseEvent<HTMLElement>): void => {
      if (!viewport.enabled || event.button !== 0) return;
      if (isInteractiveDragTarget(event.target, event.currentTarget)) return;
      // Preserve focus in composer/inputs and prevent title selection on drag/dblclick
      event.preventDefault();
    },
    [viewport.enabled],
  );

  const onPointerDown = useCallback(
    (event: ReactPointerEvent<HTMLElement>): void => {
      if (!viewport.enabled || event.button !== 0) return;
      const header = event.currentTarget;
      const surface = surfaceRef.current;
      if (!surface || isInteractiveDragTarget(event.target, header)) return;
      finishDrag(false);
      const active: ActiveHeaderDrag = {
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
      dragRef.current = active;

      const onMove = (moveEvent: PointerEvent): void => {
        const drag = dragRef.current;
        if (!drag || drag.pointerId !== moveEvent.pointerId) return;
        const dx = moveEvent.clientX - drag.startX;
        const dy = moveEvent.clientY - drag.startY;
        if (!drag.engaged) {
          if (Math.hypot(dx, dy) < DRAG_THRESHOLD_PX) return;
          drag.engaged = true;
          drag.captured = tryCapturePointer(drag.header, drag.pointerId);
          setDragging(true);
        }
        const next = resolveClampedDragOffset(
          drag,
          moveEvent.clientX,
          moveEvent.clientY,
        );
        setDragState((prev) =>
          prev.key === drag.resetKey &&
          prev.offset.x === next.x &&
          prev.offset.y === next.y
            ? prev
            : { key: drag.resetKey, offset: next },
        );
      };
      const onUp = (upEvent: PointerEvent): void => {
        if (dragRef.current?.pointerId === upEvent.pointerId) finishDrag(false);
      };
      const onCancel = (cancelEvent: PointerEvent): void => {
        if (dragRef.current?.pointerId === cancelEvent.pointerId) {
          finishDrag(true);
        }
      };
      const onBlur = (): void => {
        finishDrag(false);
      };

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
    [viewport.enabled, surfaceRef, offset, resetKey, finishDrag],
  );

  const onDoubleClick = useCallback(
    (event: ReactMouseEvent<HTMLElement>): void => {
      if (!viewport.enabled) return;
      if (isInteractiveDragTarget(event.target, event.currentTarget)) return;
      reset();
    },
    [viewport.enabled, reset],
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
      viewport.enabled
        ? {
            "data-drag-handle": "true",
            onMouseDown,
            onPointerDown,
            onDoubleClick,
            onClickCapture,
          }
        : {},
    [
      viewport.enabled,
      onMouseDown,
      onPointerDown,
      onDoubleClick,
      onClickCapture,
    ],
  );

  return {
    enabled: viewport.enabled,
    dragging,
    draggingAttr: dragging ? "true" : undefined,
    offset,
    reset,
    handleProps,
  };
}
