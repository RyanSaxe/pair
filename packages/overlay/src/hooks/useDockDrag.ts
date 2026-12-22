/**
 * Window-level free-placement pointer drag hook for the floating dock.
 * Attaches window listeners immediately on pointerdown, updates CSS translate
 * directly in the DOM at exact 1:1 pointer speed inside safe viewport margins
 * (zero magnetic edge snapping, zero snap ghosts, zero mid-drag morphing),
 * suppresses synthetic clicks after a move, and clears cleanly on
 * pointercancel or window blur.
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
  resolveNearestDockSlot,
  type DockEdgeFlush,
  type DockSlot,
} from "../state/dockSlots.ts";
import {
  findNearestFrameSeamEdge,
  type FrameSeamEdge,
  type FrameSeamSnapshot,
} from "./useFrameSeam.ts";
import { readVisualViewport, subscribeVisualViewport } from "../viewport.ts";
import {
  dockEdgeMargin,
  ZERO_INSETS,
  type DockCoord,
  type DockOrientation,
  type DockPlace,
  type SafeInsets,
} from "./useDockPosition.ts";

const FLOATING_DOCK_DEFAULT_ENV_BOTTOM_CAP_PX = 18;
const EDGE_FLUSH_SNAP_PX = 20;

export type { DockEdgeFlush };

function resolveDockBottomFloor(safe: SafeInsets, edge: number): number {
  const bottomBar = safe.domBottom ?? safe.bottom;
  return edge + bottomBar;
}

function resolveDefaultDockBottom(safe: SafeInsets, edge: number): number {
  const floor = resolveDockBottomFloor(safe, edge);
  if (safe.domBottom === undefined) return floor;
  return Math.max(
    floor,
    Math.min(safe.bottom, FLOATING_DOCK_DEFAULT_ENV_BOTTOM_CAP_PX),
  );
}

export function clampFreeDockCoord(
  coord: DockCoord,
  size: { w: number; h: number },
  options: {
    safe?: SafeInsets;
    viewport?: { w: number; h: number };
    flushX?: boolean;
  } = {},
): DockCoord {
  const safe = options.safe ?? ZERO_INSETS;
  const vw = options.viewport?.w ?? window.innerWidth;
  const vh = options.viewport?.h ?? window.innerHeight;
  const edge = dockEdgeMargin(vw);
  const edgeX = options.flushX ? 0 : edge;
  const minX = edgeX + safe.left;
  const maxX = Math.max(minX, vw - size.w - edgeX - safe.right);
  const minY = edge + safe.top;
  const maxY = Math.max(minY, vh - size.h - resolveDockBottomFloor(safe, edge));
  return {
    x: Math.round(Math.max(minX, Math.min(maxX, coord.x))),
    y: Math.round(Math.max(minY, Math.min(maxY, coord.y))),
  };
}

export function snapFreeDockCoord(input: {
  readonly coord: DockCoord;
  readonly size: { readonly w: number; readonly h: number };
  readonly orientation: DockOrientation;
  readonly safe?: SafeInsets;
  readonly viewport?: { readonly w: number; readonly h: number };
}): DockCoord {
  const safe = input.safe ?? ZERO_INSETS;
  const vw = input.viewport?.w ?? window.innerWidth;
  const vh = input.viewport?.h ?? window.innerHeight;
  const flushX = input.orientation === "vertical";
  const clamped = clampFreeDockCoord(input.coord, input.size, {
    safe,
    viewport: { w: vw, h: vh },
    flushX,
  });
  if (input.orientation !== "vertical") return clamped;
  const minX = safe.left;
  const maxX = Math.max(minX, vw - input.size.w - safe.right);
  if (maxX - clamped.x <= EDGE_FLUSH_SNAP_PX) {
    return { x: Math.round(maxX), y: clamped.y };
  }
  if (clamped.x - minX <= EDGE_FLUSH_SNAP_PX) {
    return { x: Math.round(minX), y: clamped.y };
  }
  return clamped;
}

export function resolveDockEdgeFlush(input: {
  readonly coord: DockCoord;
  readonly size: { readonly w: number; readonly h: number };
  readonly orientation: DockOrientation;
  readonly safe: SafeInsets;
  readonly viewport: { readonly w: number; readonly h: number };
  readonly dragging: boolean;
}): DockEdgeFlush {
  if (input.dragging) return "none";
  if (input.orientation === "vertical") {
    const rightEdge = input.viewport.w - input.safe.right;
    if (input.coord.x + input.size.w >= rightEdge - 2) return "right";
    if (input.coord.x <= input.safe.left + 2) return "left";
    return "none";
  }
  const bottomFloor = Math.max(0, input.safe.domBottom ?? 0);
  if (input.coord.y + input.size.h >= input.viewport.h - bottomFloor - 2) {
    return "bottom";
  }
  return "none";
}

export function computeDefaultFreeCoord(
  orientation: DockOrientation,
  expandedSize: { w: number; h: number },
  options: { safe?: SafeInsets; viewport?: { w: number; h: number } } = {},
): DockCoord {
  const safe = options.safe ?? ZERO_INSETS;
  const vw = options.viewport?.w ?? window.innerWidth;
  const vh = options.viewport?.h ?? window.innerHeight;
  const edge = dockEdgeMargin(vw);
  const raw =
    orientation === "vertical"
      ? {
          x: vw - expandedSize.w - safe.right,
          y: Math.round((vh - expandedSize.h) / 2),
        }
      : {
          x: Math.round((vw - expandedSize.w) / 2),
          y: vh - expandedSize.h - resolveDefaultDockBottom(safe, edge),
        };
  return clampFreeDockCoord(raw, expandedSize, {
    safe,
    viewport: { w: vw, h: vh },
    flushX: orientation === "vertical",
  });
}

export function deriveDockPlace(input: {
  coord: DockCoord;
  size: { w: number; h: number };
  orientation: DockOrientation;
  viewport?: { w: number; h: number };
}): DockPlace {
  const vw = input.viewport?.w ?? window.innerWidth;
  const vh = input.viewport?.h ?? window.innerHeight;
  const cx = input.coord.x + input.size.w / 2;
  const cy = input.coord.y + input.size.h / 2;
  if (input.orientation === "vertical") {
    return cx < vw / 2 ? "ml" : "mr";
  }
  const row = cy < vh / 2 ? "t" : "b";
  let col: "l" | "c" | "r" = "c";
  if (cx < vw / 3) col = "l";
  else if (cx > (vw * 2) / 3) col = "r";
  return `${row}${col}`;
}

export interface FrameSeamSnapTarget {
  readonly snapshot: FrameSeamSnapshot;
  readonly availableEdges: readonly FrameSeamEdge[];
  readonly railWidth: number;
  readonly barHeight: number;
}

interface DragState {
  pointerId: number;
  startX: number;
  startY: number;
  origX: number;
  origY: number;
  lastX: number;
  lastY: number;
  size: { w: number; h: number };
  safe: SafeInsets;
  flushX: boolean;
  allowVertical: boolean;
  previewSlot: DockSlot | null;
  previewFrameSeamEdge: FrameSeamEdge | null;
  moved: boolean;
  captured: boolean;
}

export interface DockDragController {
  still: boolean;
  dragging: boolean;
  previewSlot: DockSlot | null;
  previewFrameSeamEdge: FrameSeamEdge | null;
  onPointerDown: (event: ReactPointerEvent<HTMLDivElement>) => void;
  onClickCapture: (event: React.MouseEvent<HTMLDivElement>) => void;
}

const MOUSE_DRAG_THRESHOLD_PX = 6;
const TOUCH_DRAG_THRESHOLD_PX = 16;

function dragThresholdForPointer(pointerType: string): number {
  return pointerType === "mouse"
    ? MOUSE_DRAG_THRESHOLD_PX
    : TOUCH_DRAG_THRESHOLD_PX;
}

function isGripEventTarget(target: EventTarget | null): boolean {
  return target instanceof Element && target.closest(".pill.grip") !== null;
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

function applyFreeDragMove(
  drag: DragState,
  event: PointerEvent,
  el: HTMLDivElement | null,
): void {
  const next = clampFreeDockCoord(
    {
      x: drag.origX + (event.clientX - drag.startX),
      y: drag.origY + (event.clientY - drag.startY),
    },
    drag.size,
    { safe: drag.safe, flushX: drag.flushX },
  );
  drag.lastX = next.x;
  drag.lastY = next.y;
  if (el) {
    el.style.left = "0px";
    el.style.right = "auto";
    el.style.top = "0px";
    el.style.bottom = "auto";
    el.style.translate = `${next.x}px ${next.y}px`;
  }
}

export function useViewportSize(): { w: number; h: number } {
  const [size, setSize] = useState<{ w: number; h: number }>(() => {
    const vp = readVisualViewport();
    return { w: vp.width, h: vp.height };
  });

  useEffect(() => {
    const sync = (): void => {
      const vp = readVisualViewport();
      setSize((prev) =>
        prev.w === vp.width && prev.h === vp.height
          ? prev
          : { w: vp.width, h: vp.height },
      );
    };
    sync();
    return subscribeVisualViewport(sync);
  }, []);

  return size;
}

function buildInitialDragState(opts: {
  readonly event: ReactPointerEvent<HTMLDivElement>;
  readonly rect: DOMRect | undefined;
  readonly coord: DockCoord;
  readonly size: { w: number; h: number };
  readonly safe: SafeInsets;
  readonly flushX: boolean;
  readonly allowVertical: boolean;
}): DragState {
  const { event, rect, coord, size, safe, flushX, allowVertical } = opts;
  const origX = rect ? Math.round(rect.left) : coord.x;
  const origY = rect ? Math.round(rect.top) : coord.y;
  return {
    pointerId: event.pointerId,
    startX: event.clientX,
    startY: event.clientY,
    origX,
    origY,
    lastX: origX,
    lastY: origY,
    size: rect
      ? { w: Math.round(rect.width), h: Math.round(rect.height) }
      : size,
    safe,
    flushX,
    allowVertical,
    previewSlot: null,
    previewFrameSeamEdge: null,
    moved: false,
    captured: false,
  };
}

function resolveDragDropPreview(
  drag: DragState,
  event: PointerEvent,
  seam: FrameSeamSnapTarget | null,
): {
  readonly nearSeamEdge: FrameSeamEdge | null;
  readonly nextSlot: DockSlot | null;
} {
  const vp = readVisualViewport();
  const nearSeamEdge =
    drag.allowVertical && seam !== null
      ? findNearestFrameSeamEdge({
          pointerX: event.clientX,
          pointerY: event.clientY,
          snapshot: seam.snapshot,
          availableEdges: seam.availableEdges,
          viewport: { w: vp.width, h: vp.height },
          railWidth: seam.railWidth,
          barHeight: seam.barHeight,
        })
      : null;
  if (nearSeamEdge) return { nearSeamEdge, nextSlot: null };
  return {
    nearSeamEdge: null,
    nextSlot: resolveNearestDockSlot({
      pointerX: event.clientX,
      pointerY: event.clientY,
      viewport: { w: vp.width, h: vp.height },
      allowVertical: drag.allowVertical,
    }),
  };
}

function commitDragOutcome(
  drag: DragState,
  el: HTMLDivElement | null,
  handlers: {
    readonly commit: boolean;
    readonly onFrameSeamCommit?: (edge: FrameSeamEdge) => void;
    readonly onSlotCommit?: (slot: DockSlot) => void;
    readonly onPositionCommit?: (coord: DockCoord) => void;
  },
): void {
  if (
    handlers.commit &&
    drag.previewFrameSeamEdge &&
    handlers.onFrameSeamCommit
  ) {
    handlers.onFrameSeamCommit(drag.previewFrameSeamEdge);
    return;
  }
  if (handlers.commit && drag.previewSlot && handlers.onSlotCommit) {
    handlers.onSlotCommit(drag.previewSlot);
    return;
  }
  if (handlers.commit && handlers.onPositionCommit) {
    handlers.onPositionCommit({
      x: Math.round(drag.lastX),
      y: Math.round(drag.lastY),
    });
    return;
  }
  if (el) {
    el.style.top = "0px";
    el.style.bottom = "auto";
    el.style.translate = `${drag.origX}px ${drag.origY}px`;
  }
}

function syncDragPreviewState(opts: {
  readonly drag: DragState;
  readonly event: PointerEvent;
  readonly seam: FrameSeamSnapTarget | null;
  readonly setPreviewFrameSeamEdge: (next: FrameSeamEdge | null) => void;
  readonly setPreviewSlot: (next: DockSlot | null) => void;
}): void {
  const preview = resolveDragDropPreview(opts.drag, opts.event, opts.seam);
  if (opts.drag.previewFrameSeamEdge !== preview.nearSeamEdge) {
    opts.drag.previewFrameSeamEdge = preview.nearSeamEdge;
    opts.setPreviewFrameSeamEdge(preview.nearSeamEdge);
  }
  if (opts.drag.previewSlot !== preview.nextSlot) {
    opts.drag.previewSlot = preview.nextSlot;
    opts.setPreviewSlot(preview.nextSlot);
  }
}

export function useDockDrag(options: {
  dockRef: RefObject<HTMLDivElement | null>;
  folded: boolean;
  flushX?: boolean;
  allowVertical?: boolean;
  safe: SafeInsets;
  size: { w: number; h: number };
  coord: DockCoord;
  frameSeamTarget?: FrameSeamSnapTarget | null;
  guardUntilRef?: { current: number };
  onPositionCommit?: (coord: DockCoord) => void;
  onSlotCommit?: (slot: DockSlot) => void;
  onFrameSeamCommit?: (edge: FrameSeamEdge) => void;
}): DockDragController {
  const {
    dockRef,
    folded,
    flushX = false,
    allowVertical = true,
    safe,
    size,
    coord,
    frameSeamTarget = null,
    guardUntilRef,
    onPositionCommit,
    onSlotCommit,
    onFrameSeamCommit,
  } = options;
  const dragRef = useRef<DragState | null>(null);
  const onCommitRef = useRef(onPositionCommit);
  const onSlotCommitRef = useRef(onSlotCommit);
  const onFrameSeamCommitRef = useRef(onFrameSeamCommit);
  const frameSeamTargetRef = useRef(frameSeamTarget);
  const suppressClickUntilRef = useRef(0);
  const [still, setStill] = useState(true);
  const [dragging, setDragging] = useState(false);
  const [previewSlot, setPreviewSlot] = useState<DockSlot | null>(null);
  const [previewFrameSeamEdge, setPreviewFrameSeamEdge] =
    useState<FrameSeamEdge | null>(null);

  useEffect(() => {
    onCommitRef.current = onPositionCommit;
    onSlotCommitRef.current = onSlotCommit;
    onFrameSeamCommitRef.current = onFrameSeamCommit;
    frameSeamTargetRef.current = frameSeamTarget;
  });

  const finishDrag = useCallback(
    (commit: boolean): void => {
      const drag = dragRef.current;
      dragRef.current = null;
      const el = dockRef.current;
      tryReleaseDockPointer(el, drag);
      setDragging(false);
      setPreviewSlot(null);
      setPreviewFrameSeamEdge(null);
      if (!drag?.moved) return;
      suppressClickUntilRef.current = performance.now() + 400;
      commitDragOutcome(drag, el, {
        commit,
        onFrameSeamCommit: onFrameSeamCommitRef.current,
        onSlotCommit: onSlotCommitRef.current,
        onPositionCommit: onCommitRef.current,
      });
    },
    [dockRef],
  );

  // Keep initial mount instant across first layout and rAF size measurements
  // so the dock never flies in from an unmeasured fallback coordinate.
  useLayoutEffect(() => {
    let raf2: number | null = null;
    const raf1 = window.requestAnimationFrame(() => {
      raf2 = window.requestAnimationFrame(() => setStill(false));
    });
    return (): void => {
      window.cancelAnimationFrame(raf1);
      if (raf2 !== null) window.cancelAnimationFrame(raf2);
    };
  }, []);

  useLayoutEffect(() => {
    const el = dockRef.current;
    if (el) el.dataset.folded = String(folded);
  }, [dockRef, folded]);

  useEffect(() => {
    const onMove = (event: PointerEvent): void => {
      const drag = dragRef.current;
      if (!drag || drag.pointerId !== event.pointerId) return;
      if (event.buttons === 0 && event.pointerType === "mouse") {
        finishDrag(false);
        return;
      }
      const dx = event.clientX - drag.startX;
      const dy = event.clientY - drag.startY;
      const threshold = dragThresholdForPointer(event.pointerType);
      if (!drag.moved && Math.hypot(dx, dy) < threshold) return;
      if (!drag.moved) {
        drag.moved = true;
        drag.captured = tryCaptureDockPointer(dockRef.current, event.pointerId);
        setDragging(true);
      }
      applyFreeDragMove(drag, event, dockRef.current);
      if (onSlotCommitRef.current) {
        syncDragPreviewState({
          drag,
          event,
          seam: frameSeamTargetRef.current,
          setPreviewFrameSeamEdge,
          setPreviewSlot,
        });
      }
    };

    const onUp = (event: PointerEvent): void => {
      if (!dragRef.current || dragRef.current.pointerId !== event.pointerId) {
        return;
      }
      finishDrag(true);
    };

    const onCancel = (event?: Event): void => {
      const drag = dragRef.current;
      if (!drag) return;
      if (event instanceof PointerEvent && event.pointerId !== drag.pointerId) {
        return;
      }
      finishDrag(false);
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
  }, [dockRef, finishDrag]);

  const onPointerDown = useCallback(
    (event: ReactPointerEvent<HTMLDivElement>): void => {
      const guarded =
        guardUntilRef !== undefined &&
        performance.now() < guardUntilRef.current &&
        !isGripEventTarget(event.target);
      if (guarded) {
        event.preventDefault();
        event.stopPropagation();
        return;
      }
      if (event.button !== 0 || !event.isPrimary || dragRef.current) return;
      suppressClickUntilRef.current = 0;
      dragRef.current = buildInitialDragState({
        event,
        rect: dockRef.current?.getBoundingClientRect(),
        coord,
        size,
        safe,
        flushX,
        allowVertical,
      });
    },
    [allowVertical, coord, dockRef, flushX, guardUntilRef, safe, size],
  );

  const onClickCapture = useCallback(
    (event: React.MouseEvent<HTMLDivElement>): void => {
      if (
        !isGripEventTarget(event.target) &&
        guardUntilRef &&
        performance.now() < guardUntilRef.current
      ) {
        event.preventDefault();
        event.stopPropagation();
        return;
      }
      if (performance.now() >= suppressClickUntilRef.current) return;
      suppressClickUntilRef.current = 0;
      event.preventDefault();
      event.stopPropagation();
    },
    [guardUntilRef],
  );

  return {
    still,
    dragging,
    previewSlot,
    previewFrameSeamEdge,
    onPointerDown,
    onClickCapture,
  };
}

function canBottomAnchor(opts: {
  readonly orientation?: DockOrientation;
  readonly place?: DockPlace;
  readonly frameSeamAttached?: boolean;
  readonly size?: { readonly w: number; readonly h: number };
  readonly viewport?: { readonly w: number; readonly h: number };
}): boolean {
  return (
    !opts.frameSeamAttached &&
    opts.orientation === "horizontal" &&
    Boolean(opts.place?.startsWith("b")) &&
    Boolean(opts.size) &&
    Boolean(opts.viewport)
  );
}

function resolveBottomAnchorOffset(opts: {
  readonly orientation?: DockOrientation;
  readonly place?: DockPlace;
  readonly edgeFlush?: DockEdgeFlush;
  readonly frameSeamAttached?: boolean;
  readonly coord: DockCoord;
  readonly size?: { readonly w: number; readonly h: number };
  readonly safe?: SafeInsets;
  readonly viewport?: { readonly w: number; readonly h: number };
}): number | undefined {
  if (!canBottomAnchor(opts) || !opts.size || !opts.viewport) return undefined;
  const safe = opts.safe ?? ZERO_INSETS;
  if (opts.edgeFlush === "bottom") {
    return Math.max(0, safe.domBottom ?? 0);
  }
  const floor =
    dockEdgeMargin(opts.viewport.w) + (safe.domBottom ?? safe.bottom);
  return Math.max(
    floor,
    Math.round(opts.viewport.h - (opts.coord.y + opts.size.h)),
  );
}

function resolveRightAnchorOffset(opts: {
  readonly orientation?: DockOrientation;
  readonly edgeFlush?: DockEdgeFlush;
  readonly frameSeamAttached?: boolean;
  readonly safe?: SafeInsets;
}): number | undefined {
  if (
    opts.frameSeamAttached ||
    opts.orientation !== "vertical" ||
    opts.edgeFlush !== "right"
  ) {
    return undefined;
  }
  return Math.max(0, Math.round(opts.safe?.right ?? 0));
}

function applyDockEdgeStyle(
  el: HTMLDivElement,
  pos: {
    readonly coord: DockCoord;
    readonly rightOffset: number | undefined;
    readonly bottomOffset: number | undefined;
  },
): void {
  const tx = pos.rightOffset === undefined ? pos.coord.x : 0;
  const ty = pos.bottomOffset === undefined ? pos.coord.y : 0;
  if (pos.rightOffset === undefined) {
    el.style.left = "0px";
    el.style.right = "auto";
  } else {
    el.style.left = "auto";
    el.style.right = `${pos.rightOffset}px`;
  }
  if (pos.bottomOffset === undefined) {
    el.style.top = "0px";
    el.style.bottom = "auto";
  } else {
    el.style.top = "auto";
    el.style.bottom = `${pos.bottomOffset}px`;
  }
  el.style.translate = `${tx}px ${ty}px`;
}

const SIDEBAR_REAPPEAR_MS = 320;
let dockHiddenBySidebar = false;

export function useSidebarReappear(): { attr?: "true" } {
  const [reappearing, setReappearing] = useState<boolean>(() => {
    const prev = dockHiddenBySidebar;
    dockHiddenBySidebar = false;
    return prev;
  });
  useEffect(() => {
    if (!reappearing) return undefined;
    const id = window.setTimeout(
      () => setReappearing(false),
      SIDEBAR_REAPPEAR_MS,
    );
    return (): void => window.clearTimeout(id);
  }, [reappearing]);
  useEffect(
    () => (): void => {
      if (document.documentElement.hasAttribute("data-pair-sidebar-open")) {
        dockHiddenBySidebar = true;
      }
    },
    [],
  );
  return reappearing ? { attr: "true" } : {};
}

export function applyDockTranslate(
  el: HTMLDivElement,
  opts: {
    readonly coord: DockCoord;
    readonly orientation?: DockOrientation;
    readonly place?: DockPlace;
    readonly edgeFlush?: DockEdgeFlush;
    readonly frameSeamAttached?: boolean;
    readonly size?: { readonly w: number; readonly h: number };
    readonly safe?: SafeInsets;
    readonly viewport?: { readonly w: number; readonly h: number };
  },
): void {
  applyDockEdgeStyle(el, {
    coord: opts.coord,
    rightOffset: resolveRightAnchorOffset(opts),
    bottomOffset: resolveBottomAnchorOffset(opts),
  });
}

export function useSyncDockTranslate(
  dockRef: RefObject<HTMLDivElement | null>,
  opts: {
    readonly coord: DockCoord;
    readonly dragging: boolean;
    readonly orientation?: DockOrientation;
    readonly place?: DockPlace;
    readonly edgeFlush?: DockEdgeFlush;
    readonly frameSeamAttached?: boolean;
    readonly size?: { readonly w: number; readonly h: number };
    readonly safe?: SafeInsets;
    readonly viewport?: { readonly w: number; readonly h: number };
  },
): void {
  const { coord, dragging } = opts;
  const rightOffset = resolveRightAnchorOffset(opts);
  const bottomOffset = resolveBottomAnchorOffset(opts);
  useLayoutEffect(() => {
    const el = dockRef.current;
    if (!el || dragging || el.dataset.morphing === "true") return;
    applyDockEdgeStyle(el, { coord, rightOffset, bottomOffset });
  }, [bottomOffset, coord, dockRef, dragging, rightOffset]);
}

const EDGE_CLEARANCE_PROXIMITY_PX = 40;

/**
 * Publishes live dock edge footprints (`--pair-dock-right`, `--pair-dock-left`,
 * `--pair-dock-bottom`) on `document.documentElement` so host shells can clear
 * the floating dock geometrically without hardcoded viewport width media queries.
 */
export function resolveRotatedCoord(opts: {
  readonly currentCoord: DockCoord;
  readonly currentSize: { readonly w: number; readonly h: number };
  readonly nextSize: { readonly w: number; readonly h: number };
  readonly nextOrientation: DockOrientation;
  readonly safe: SafeInsets;
  readonly viewport: { readonly w: number; readonly h: number };
}): DockCoord {
  const {
    currentCoord,
    currentSize,
    nextSize,
    nextOrientation,
    safe,
    viewport,
  } = opts;
  if (nextOrientation === "vertical") {
    const centerX = currentCoord.x + currentSize.w / 2;
    const snapRight = centerX >= viewport.w / 2;
    const targetX = snapRight
      ? viewport.w - nextSize.w - safe.right
      : safe.left;
    return clampFreeDockCoord({ x: targetX, y: currentCoord.y }, nextSize, {
      safe,
      viewport,
      flushX: true,
    });
  }
  return clampFreeDockCoord(currentCoord, nextSize, { safe, viewport });
}

export function useSyncDockClearanceVars(opts: {
  readonly orientation: DockOrientation;
  readonly coord: DockCoord;
  readonly size: { readonly w: number; readonly h: number };
  readonly expandedBarHeight?: number;
  readonly viewport: { readonly w: number; readonly h: number };
  readonly frameSeamAttached?: boolean;
}): void {
  const {
    orientation,
    coord,
    size,
    expandedBarHeight,
    viewport,
    frameSeamAttached = false,
  } = opts;
  useLayoutEffect(() => {
    const root = document.documentElement;
    let rightPx = 0;
    let leftPx = 0;
    let bottomPx = 0;
    if (orientation === "vertical" && !frameSeamAttached) {
      const rightGap = viewport.w - (coord.x + size.w);
      if (rightGap <= EDGE_CLEARANCE_PROXIMITY_PX) {
        rightPx = Math.min(
          size.w + 24,
          Math.max(size.w + 8, Math.round(viewport.w - coord.x)),
        );
      } else if (coord.x <= EDGE_CLEARANCE_PROXIMITY_PX) {
        leftPx = Math.min(
          size.w + 24,
          Math.max(size.w + 8, Math.round(coord.x + size.w)),
        );
      }
    } else if (orientation === "horizontal") {
      const bottomGap = viewport.h - (coord.y + size.h);
      if (bottomGap <= EDGE_CLEARANCE_PROXIMITY_PX) {
        const steadyH = Math.max(size.h, expandedBarHeight ?? size.h);
        bottomPx = Math.min(
          steadyH + 24,
          Math.max(0, Math.round(bottomGap + steadyH)),
        );
      }
    }
    root.style.setProperty("--pair-dock-right", `${rightPx}px`);
    root.style.setProperty("--pair-dock-left", `${leftPx}px`);
    root.style.setProperty("--pair-dock-bottom", `${bottomPx}px`);
  }, [
    orientation,
    coord.x,
    coord.y,
    size.w,
    size.h,
    expandedBarHeight,
    viewport.w,
    viewport.h,
    frameSeamAttached,
  ]);

  useEffect(
    () => (): void => {
      const root = document.documentElement;
      root.style.removeProperty("--pair-dock-right");
      root.style.removeProperty("--pair-dock-left");
      root.style.removeProperty("--pair-dock-bottom");
    },
    [],
  );
}

export { useDockMorph } from "./useDockMorph.ts";
