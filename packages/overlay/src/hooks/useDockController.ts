/**
 * Single-owner runtime controller for the floating dock: frame-seam observer,
 * slot/seam pointer drag, DOM translate & edge-clearance CSS var sync, host
 * popup overlap sensing, and live active DockSlot subscription.
 */
import type { PointerEvent as ReactPointerEvent, RefObject } from "react";
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { isVisibleHostPopup } from "../overlayShortcuts.ts";
import {
  clampFreeDockCoord,
  DEFAULT_FRAME_SEAM_EDGES,
  estimateDockSize,
  findNearestFrameSeamEdge,
  frameSeamEdgeToSlot,
  resolveDockAnchorOffsets,
  resolveDockClearancePx,
  resolveDockPlacement,
  resolveEffectiveDockSlot,
  resolveFrameSeamEdgeAvailable,
  resolveNearestDockSlot,
  slotToFrameSeamEdge,
  type DockCoord,
  type DockOrientation,
  type DockPlacement,
  type DockSlot,
  type DockTranslateOptions,
  type FrameSeamEdge,
  type FrameSeamSnapshot,
  type FrameSeamSnapTarget,
  type FrameSeamState,
  type SafeInsets,
} from "../state/dockModel.ts";
import {
  clearDesktopDockOverride,
  isDesktopDockExplicit,
  readActiveDockSlot,
  setAttachToFrame,
  setBarPlacementSlot,
  subscribeOverlayPrefs,
  toggleDockSlotEdge,
  type LayoutBucket,
} from "../state/overlayPrefs.ts";
import {
  readLayoutViewportSize,
  readVisualViewport,
  subscribeVisualViewport,
} from "../viewport.ts";

export { useDockMorph } from "./useDockMorph.ts";

export interface DockDragController {
  readonly still: boolean;
  readonly dragging: boolean;
  readonly previewSlot: DockSlot | null;
  readonly previewFrameSeamEdge: FrameSeamEdge | null;
  readonly onPointerDown: (event: ReactPointerEvent<HTMLDivElement>) => void;
  readonly onClickCapture: (event: React.MouseEvent<HTMLDivElement>) => void;
}

export interface DockSeamPlacement extends DockPlacement {
  readonly frameSeam: FrameSeamState;
  readonly seamAttached: boolean;
  readonly frameSeamTarget: FrameSeamSnapTarget | null;
}

// ── Active DockSlot subscription (replaces legacy App.tsx useDockPlace back-sync) ──

function computeActiveDockSlot(): DockSlot {
  const vp = readVisualViewport();
  return resolveEffectiveDockSlot(
    readActiveDockSlot(vp.width),
    vp.width,
    vp.height,
  );
}

export function useActiveDockSlot(): DockSlot {
  const [slot, setSlot] = useState<DockSlot>(computeActiveDockSlot);
  useEffect(() => {
    const sync = (): void => {
      const next = computeActiveDockSlot();
      setSlot((prev) => (prev === next ? prev : next));
    };
    sync();
    const unsubPrefs = subscribeOverlayPrefs(sync);
    const unsubVp = subscribeVisualViewport(sync);
    return (): void => {
      unsubPrefs();
      unsubVp();
    };
  }, []);
  return slot;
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

// ── Frame-seam observer ──

function queryFrameElement(selector: string | undefined): HTMLElement | null {
  if (!selector || typeof document === "undefined") return null;
  try {
    const el = document.querySelector(selector);
    return el instanceof HTMLElement ? el : null;
  } catch {
    return null;
  }
}

function readVisibleColor(value: string | null | undefined): string | null {
  if (!value || value === "transparent" || value === "rgba(0, 0, 0, 0)") {
    return null;
  }
  return value;
}

function readFrameColors(el: HTMLElement): {
  readonly surfaceBg: string | null;
  readonly surfaceBorder: string | null;
} {
  if (typeof window === "undefined") {
    return { surfaceBg: null, surfaceBorder: null };
  }
  const style = window.getComputedStyle(el);
  const surfaceBg = readVisibleColor(style.backgroundColor);
  let surfaceBorder: string | null = null;
  const sides = [
    [style.borderRightWidth, style.borderRightColor],
    [style.borderLeftWidth, style.borderLeftColor],
    [style.borderTopWidth, style.borderTopColor],
    [style.borderBottomWidth, style.borderBottomColor],
  ] as const;
  for (const [width, color] of sides) {
    const visible = parseFloat(width) > 0 ? readVisibleColor(color) : null;
    if (visible) {
      surfaceBorder = visible;
      break;
    }
  }
  return { surfaceBg, surfaceBorder };
}

function measureFrame(
  el: HTMLElement | null,
  viewportW: number,
  viewportH: number,
): FrameSeamSnapshot | null {
  if (!el) return null;
  const rect = el.getBoundingClientRect();
  if (rect.width <= 0 || rect.height <= 0) return null;
  const left = Math.round(rect.left);
  const right = Math.round(rect.right);
  const top = Math.round(rect.top);
  const bottom = Math.round(rect.bottom);
  const { surfaceBg, surfaceBorder } = readFrameColors(el);
  return {
    left,
    right,
    top,
    bottom,
    width: Math.round(rect.width),
    height: Math.round(rect.height),
    leftSpace: Math.max(0, left),
    rightSpace: Math.max(0, Math.round(viewportW - right)),
    topSpace: Math.max(0, top),
    bottomSpace: Math.max(0, Math.round(viewportH - bottom)),
    surfaceBg,
    surfaceBorder,
  };
}

const SNAPSHOT_KEYS = [
  "left",
  "right",
  "top",
  "bottom",
  "width",
  "height",
  "rightSpace",
  "bottomSpace",
  "surfaceBg",
  "surfaceBorder",
] as const;

function sameSnapshot(
  a: FrameSeamSnapshot | null,
  b: FrameSeamSnapshot | null,
): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  return SNAPSHOT_KEYS.every((key) => a[key] === b[key]);
}

function subscribeFrameObservers(
  frameSelector: string,
  onSnapshot: (next: FrameSeamSnapshot | null) => void,
): () => void {
  let observedEl: HTMLElement | null = null;
  let rafId: number | null = null;
  const resizeObserver =
    typeof ResizeObserver === "undefined"
      ? null
      : new ResizeObserver(() => scheduleSync());

  const sync = (): void => {
    rafId = null;
    const el = queryFrameElement(frameSelector);
    if (el !== observedEl && resizeObserver) {
      if (observedEl) resizeObserver.unobserve(observedEl);
      observedEl = el;
      if (observedEl) resizeObserver.observe(observedEl);
    }
    const vp = readLayoutViewportSize();
    onSnapshot(measureFrame(el, vp.width, vp.height));
  };
  const scheduleSync = (): void => {
    if (rafId !== null) return;
    rafId = window.requestAnimationFrame(sync);
  };

  const rootObserver =
    typeof MutationObserver === "undefined"
      ? null
      : new MutationObserver(scheduleSync);
  rootObserver?.observe(document.documentElement, {
    attributes: true,
    attributeFilter: [
      "style",
      "data-page-full",
      "data-edge-drag",
      "data-theme",
      "class",
    ],
  });
  const bodyObserver =
    typeof MutationObserver === "undefined" || !document.body
      ? null
      : new MutationObserver(scheduleSync);
  if (document.body) bodyObserver?.observe(document.body, { childList: true });

  scheduleSync();
  window.addEventListener("resize", scheduleSync, { passive: true });
  return (): void => {
    if (rafId !== null) window.cancelAnimationFrame(rafId);
    resizeObserver?.disconnect();
    rootObserver?.disconnect();
    bodyObserver?.disconnect();
    window.removeEventListener("resize", scheduleSync);
  };
}

function resolveSeamDerived(opts: {
  readonly snapshot: FrameSeamSnapshot | null;
  readonly frameEdges: readonly FrameSeamEdge[];
  readonly prevEdge: FrameSeamEdge | null;
  readonly railWidth: number;
  readonly barHeight: number;
  readonly viewport: { readonly w: number; readonly h: number };
  readonly active: boolean;
  readonly attachEnabled: boolean;
  readonly targetEnabled: boolean;
  readonly preferredEdge: FrameSeamEdge | null;
}): {
  readonly resolved: FrameSeamSnapshot | null;
  readonly availableEdges: readonly FrameSeamEdge[];
  readonly attachedEdge: FrameSeamEdge | null;
  readonly target: FrameSeamSnapTarget | null;
} {
  const resolved =
    opts.active && opts.snapshot
      ? {
          ...opts.snapshot,
          leftSpace: Math.max(0, opts.snapshot.left),
          rightSpace: Math.max(
            0,
            Math.round(opts.viewport.w - opts.snapshot.right),
          ),
          topSpace: Math.max(0, opts.snapshot.top),
          bottomSpace: Math.max(
            0,
            Math.round(opts.viewport.h - opts.snapshot.bottom),
          ),
        }
      : null;
  const availableEdges = resolved
    ? opts.frameEdges.filter((edge) =>
        resolveFrameSeamEdgeAvailable({
          edge,
          wasAttached: opts.prevEdge === edge,
          snapshot: resolved,
          barThickness:
            edge === "left" || edge === "right"
              ? opts.railWidth
              : opts.barHeight,
        }),
      )
    : [];
  const attachedEdge =
    opts.attachEnabled &&
    opts.preferredEdge &&
    availableEdges.includes(opts.preferredEdge)
      ? opts.preferredEdge
      : null;
  const target =
    opts.targetEnabled && resolved && availableEdges.length > 0
      ? {
          snapshot: resolved,
          availableEdges,
          railWidth: opts.railWidth,
          barHeight: opts.barHeight,
        }
      : null;
  return { resolved, availableEdges, attachedEdge, target };
}

export function useDockSeamPlacement(opts: {
  readonly frameSelector?: string;
  readonly frameEdges?: readonly FrameSeamEdge[];
  readonly attachToFrame: boolean;
  readonly allowVertical: boolean;
  readonly bucket: LayoutBucket;
  readonly compact: boolean;
  readonly effectiveSlot: DockSlot;
  readonly viewport: { readonly w: number; readonly h: number };
}): DockSeamPlacement {
  const { frameSelector, allowVertical, attachToFrame, viewport } = opts;
  const railWidth = estimateDockSize("vertical", false, opts.compact).w;
  const barHeight = estimateDockSize("horizontal", false, opts.compact).h;
  const observe = allowVertical && opts.bucket === "desktop";
  const preferredEdge = slotToFrameSeamEdge(
    opts.effectiveSlot,
    isDesktopDockExplicit(),
  );

  const [snapshot, setSnapshot] = useState<FrameSeamSnapshot | null>(() =>
    observe
      ? measureFrame(queryFrameElement(frameSelector), viewport.w, viewport.h)
      : null,
  );
  const [prevEdge, setPrevEdge] = useState<FrameSeamEdge | null>(null);

  useEffect(() => {
    if (!frameSelector || !observe || typeof document === "undefined") {
      return undefined;
    }
    return subscribeFrameObservers(frameSelector, (nextSnap) => {
      setSnapshot((prev) => (sameSnapshot(prev, nextSnap) ? prev : nextSnap));
    });
  }, [frameSelector, observe]);

  const { resolved, availableEdges, attachedEdge, target } = resolveSeamDerived(
    {
      snapshot,
      frameEdges: opts.frameEdges ?? DEFAULT_FRAME_SEAM_EDGES,
      prevEdge,
      railWidth,
      barHeight,
      viewport,
      active: Boolean(frameSelector && observe),
      attachEnabled: observe && attachToFrame,
      targetEnabled: allowVertical && attachToFrame,
      preferredEdge,
    },
  );
  if (attachedEdge !== prevEdge) setPrevEdge(attachedEdge);

  const seamAttached = attachedEdge !== null && resolved !== null;
  return {
    frameSeam: {
      snapshot: resolved,
      availableEdges,
      available: availableEdges.length > 0,
      attachedEdge,
      attached: seamAttached,
    },
    seamAttached,
    frameSeamTarget: target,
    ...resolveDockPlacement({
      seamEdge: seamAttached ? attachedEdge : null,
      effectiveSlot: opts.effectiveSlot,
    }),
  };
}

export function commitFrameSeamEdge(edge: FrameSeamEdge): void {
  setAttachToFrame(true);
  if (edge === "right") {
    clearDesktopDockOverride();
    return;
  }
  setBarPlacementSlot({
    bucket: "desktop",
    target: "dock",
    slot: frameSeamEdgeToSlot(edge),
  });
}

export function toggleDockPlacementWithSeam(opts: {
  readonly bucket: LayoutBucket;
  readonly seamAttached: boolean;
  readonly frameSeam: FrameSeamState;
  readonly attachToFrame: boolean;
  readonly orientation: DockOrientation;
  readonly viewport: { readonly w: number; readonly h: number };
}): void {
  if (opts.seamAttached) {
    setBarPlacementSlot({ bucket: "desktop", target: "dock", slot: "bc" });
    return;
  }
  if (
    opts.bucket === "desktop" &&
    opts.attachToFrame &&
    opts.orientation === "horizontal" &&
    opts.frameSeam.availableEdges.includes("right")
  ) {
    clearDesktopDockOverride();
    return;
  }
  toggleDockSlotEdge(opts.viewport.w, opts.viewport.h);
}

// ── Slot / seam pointer drag ──

interface DragState {
  pointerId: number;
  startX: number;
  startY: number;
  origX: number;
  origY: number;
  size: { w: number; h: number };
  safe: SafeInsets;
  allowVertical: boolean;
  previewSlot: DockSlot | null;
  previewFrameSeamEdge: FrameSeamEdge | null;
  moved: boolean;
  captured: boolean;
}

const MOUSE_DRAG_THRESHOLD_PX = 6;
const TOUCH_DRAG_THRESHOLD_PX = 16;

function isGripEventTarget(target: EventTarget | null): boolean {
  return target instanceof Element && target.closest(".pill.grip") !== null;
}

function tryCapture(el: HTMLDivElement | null, pointerId: number): boolean {
  if (!el) return false;
  try {
    el.setPointerCapture(pointerId);
    return true;
  } catch {
    return false;
  }
}

function tryRelease(el: HTMLDivElement | null, drag: DragState | null): void {
  if (!drag?.captured || !el) return;
  try {
    el.releasePointerCapture(drag.pointerId);
  } catch {
    // Capture may already be released by the browser
  }
}

function resolveDropPreview(
  drag: DragState,
  event: PointerEvent,
  seam: FrameSeamSnapTarget | null,
): {
  readonly nearSeamEdge: FrameSeamEdge | null;
  readonly nextSlot: DockSlot | null;
} {
  const vp = readVisualViewport();
  const nearSeamEdge =
    drag.allowVertical && seam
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

function applyLiveDragPosition(
  el: HTMLDivElement | null,
  drag: DragState,
  delta: { readonly dx: number; readonly dy: number },
): void {
  if (!el) return;
  const next = clampFreeDockCoord(
    { x: drag.origX + delta.dx, y: drag.origY + delta.dy },
    drag.size,
    { safe: drag.safe, flushX: true },
  );
  el.style.left = "0px";
  el.style.right = "auto";
  el.style.top = "0px";
  el.style.bottom = "auto";
  el.style.translate = `${next.x}px ${next.y}px`;
}

function buildInitialDragState(opts: {
  readonly event: ReactPointerEvent<HTMLDivElement>;
  readonly rect: DOMRect | undefined;
  readonly coord: DockCoord;
  readonly size: { w: number; h: number };
  readonly safe: SafeInsets;
  readonly allowVertical: boolean;
}): DragState {
  const { event, rect, coord, size, safe, allowVertical } = opts;
  return {
    pointerId: event.pointerId,
    startX: event.clientX,
    startY: event.clientY,
    origX: rect ? Math.round(rect.left) : coord.x,
    origY: rect ? Math.round(rect.top) : coord.y,
    size: rect
      ? { w: Math.round(rect.width), h: Math.round(rect.height) }
      : size,
    safe,
    allowVertical,
    previewSlot: null,
    previewFrameSeamEdge: null,
    moved: false,
    captured: false,
  };
}

export function useDockDrag(options: {
  readonly dockRef: RefObject<HTMLDivElement | null>;
  readonly folded: boolean;
  readonly allowVertical: boolean;
  readonly safe: SafeInsets;
  readonly size: { w: number; h: number };
  readonly coord: DockCoord;
  readonly frameSeamTarget: FrameSeamSnapTarget | null;
  readonly guardUntilRef?: { current: number };
  readonly onSlotCommit: (slot: DockSlot) => void;
  readonly onFrameSeamCommit: (edge: FrameSeamEdge) => void;
}): DockDragController {
  const {
    dockRef,
    folded,
    allowVertical,
    safe,
    size,
    coord,
    frameSeamTarget,
    guardUntilRef,
    onSlotCommit,
    onFrameSeamCommit,
  } = options;
  const dragRef = useRef<DragState | null>(null);
  const callbacksRef = useRef({
    onSlotCommit,
    onFrameSeamCommit,
    frameSeamTarget,
  });
  const suppressClickUntilRef = useRef(0);
  const [still, setStill] = useState(true);
  const [dragging, setDragging] = useState(false);
  const [previewSlot, setPreviewSlot] = useState<DockSlot | null>(null);
  const [previewFrameSeamEdge, setPreviewFrameSeamEdge] =
    useState<FrameSeamEdge | null>(null);

  useEffect(() => {
    callbacksRef.current = { onSlotCommit, onFrameSeamCommit, frameSeamTarget };
  });

  const finishDrag = useCallback(
    (commit: boolean): void => {
      const drag = dragRef.current;
      dragRef.current = null;
      const el = dockRef.current;
      tryRelease(el, drag);
      setDragging(false);
      setPreviewSlot(null);
      setPreviewFrameSeamEdge(null);
      if (!drag?.moved) return;
      suppressClickUntilRef.current = performance.now() + 400;
      if (commit && drag.previewFrameSeamEdge) {
        callbacksRef.current.onFrameSeamCommit(drag.previewFrameSeamEdge);
        return;
      }
      if (commit && drag.previewSlot) {
        callbacksRef.current.onSlotCommit(drag.previewSlot);
        return;
      }
      if (el) {
        el.style.top = "0px";
        el.style.bottom = "auto";
        el.style.translate = `${drag.origX}px ${drag.origY}px`;
      }
    },
    [dockRef],
  );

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
      const threshold =
        event.pointerType === "mouse"
          ? MOUSE_DRAG_THRESHOLD_PX
          : TOUCH_DRAG_THRESHOLD_PX;
      if (!drag.moved) {
        if (Math.hypot(dx, dy) < threshold) return;
        drag.moved = true;
        drag.captured = tryCapture(dockRef.current, event.pointerId);
        setDragging(true);
      }
      applyLiveDragPosition(dockRef.current, drag, { dx, dy });
      const preview = resolveDropPreview(
        drag,
        event,
        callbacksRef.current.frameSeamTarget,
      );
      if (drag.previewFrameSeamEdge !== preview.nearSeamEdge) {
        drag.previewFrameSeamEdge = preview.nearSeamEdge;
        setPreviewFrameSeamEdge(preview.nearSeamEdge);
      }
      if (drag.previewSlot !== preview.nextSlot) {
        drag.previewSlot = preview.nextSlot;
        setPreviewSlot(preview.nextSlot);
      }
    };
    const onUp = (event: PointerEvent): void => {
      if (dragRef.current?.pointerId === event.pointerId) finishDrag(true);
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
        allowVertical,
      });
    },
    [allowVertical, coord, dockRef, guardUntilRef, safe, size],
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

// ── DOM translate & clearance vars ──

function writeAnchoredTranslate(
  el: HTMLDivElement,
  pos: {
    readonly x: number;
    readonly y: number;
    readonly rightOffset?: number;
    readonly bottomOffset?: number;
  },
): void {
  const { rightOffset, bottomOffset } = pos;
  el.style.left = rightOffset === undefined ? "0px" : "auto";
  el.style.right = rightOffset === undefined ? "auto" : `${rightOffset}px`;
  el.style.top = bottomOffset === undefined ? "0px" : "auto";
  el.style.bottom = bottomOffset === undefined ? "auto" : `${bottomOffset}px`;
  el.style.translate = `${rightOffset === undefined ? pos.x : 0}px ${bottomOffset === undefined ? pos.y : 0}px`;
}

export function applyDockTranslate(
  el: HTMLDivElement,
  opts: DockTranslateOptions,
): void {
  const { rightOffset, bottomOffset } = resolveDockAnchorOffsets(opts);
  writeAnchoredTranslate(el, {
    x: opts.coord.x,
    y: opts.coord.y,
    rightOffset,
    bottomOffset,
  });
}

export function useSyncDockTranslate(
  dockRef: RefObject<HTMLDivElement | null>,
  opts: DockTranslateOptions & { readonly dragging: boolean },
): void {
  const { dragging } = opts;
  const { rightOffset, bottomOffset } = resolveDockAnchorOffsets(opts);
  const { x, y } = opts.coord;
  useLayoutEffect(() => {
    const el = dockRef.current;
    if (!el || dragging || el.dataset.morphing === "true") return;
    writeAnchoredTranslate(el, { x, y, rightOffset, bottomOffset });
  }, [bottomOffset, dockRef, dragging, rightOffset, x, y]);
}

export function useSyncDockClearanceVars(opts: {
  readonly orientation: DockOrientation;
  readonly coord: DockCoord;
  readonly size: { readonly w: number; readonly h: number };
  readonly expandedBarHeight?: number;
  readonly viewport: { readonly w: number; readonly h: number };
  readonly frameSeamAttached?: boolean;
}): void {
  const { rightPx, leftPx, topPx, bottomPx } = resolveDockClearancePx(opts);
  useLayoutEffect(() => {
    const root = document.documentElement;
    root.style.setProperty("--pair-dock-right", `${rightPx}px`);
    root.style.setProperty("--pair-dock-left", `${leftPx}px`);
    root.style.setProperty("--pair-dock-top", `${topPx}px`);
    root.style.setProperty("--pair-dock-bottom", `${bottomPx}px`);
  }, [rightPx, leftPx, topPx, bottomPx]);
  useEffect(
    () => (): void => {
      const root = document.documentElement;
      root.style.removeProperty("--pair-dock-right");
      root.style.removeProperty("--pair-dock-left");
      root.style.removeProperty("--pair-dock-top");
      root.style.removeProperty("--pair-dock-bottom");
    },
    [],
  );
}

// ── Host popup overlap & shield focus blur ──

const OVERLAP_POPUP_SELECTOR =
  '[role="listbox"], [role="menu"], [data-radix-popper-content-wrapper]';

function rectsIntersect(a: DOMRect, b: DOMRect): boolean {
  return (
    a.width > 0 &&
    a.height > 0 &&
    b.width > 0 &&
    b.height > 0 &&
    a.left < b.right &&
    a.right > b.left &&
    a.top < b.bottom &&
    a.bottom > b.top
  );
}

function hasOverlappingHostPopup(dockEl: HTMLElement | null): boolean {
  if (!dockEl || typeof document === "undefined") return false;
  const dockRect = dockEl.getBoundingClientRect();
  if (dockRect.width <= 0 || dockRect.height <= 0) return false;
  const root = dockEl.getRootNode();
  const hostEl =
    root instanceof ShadowRoot && root.host instanceof HTMLElement
      ? root.host
      : undefined;
  for (const popup of Array.from(
    document.querySelectorAll(OVERLAP_POPUP_SELECTOR),
  )) {
    if (
      isVisibleHostPopup(popup, hostEl) &&
      rectsIntersect(dockRect, popup.getBoundingClientRect())
    ) {
      return true;
    }
  }
  return false;
}

export function useDockHostEffects(
  dockRef: RefObject<HTMLDivElement | null>,
  opts: {
    readonly commentMode: boolean;
    readonly captureMode?: boolean;
    readonly dragging: boolean;
  },
): {
  readonly popupOverlap: boolean;
  readonly overlapAttr: "true" | undefined;
} {
  const shieldActive = Boolean(opts.commentMode || opts.captureMode);
  const enabled = !shieldActive && !opts.dragging;
  const [overlaps, setOverlaps] = useState(false);

  useEffect(() => {
    if (!enabled || typeof document === "undefined" || !document.body) {
      return undefined;
    }
    let rafId: number | null = null;
    const schedule = (): void => {
      if (rafId !== null) return;
      rafId = window.requestAnimationFrame(() => {
        rafId = null;
        const next = hasOverlappingHostPopup(dockRef.current);
        setOverlaps((prev) => (prev === next ? prev : next));
      });
    };
    const observer =
      typeof MutationObserver === "undefined"
        ? null
        : new MutationObserver(schedule);
    observer?.observe(document.body, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ["style", "data-state", "hidden"],
    });
    schedule();
    window.addEventListener("resize", schedule, { passive: true });
    window.addEventListener("scroll", schedule, {
      capture: true,
      passive: true,
    });
    return (): void => {
      observer?.disconnect();
      if (rafId !== null) window.cancelAnimationFrame(rafId);
      window.removeEventListener("resize", schedule);
      window.removeEventListener("scroll", schedule, true);
    };
  }, [dockRef, enabled]);

  useEffect(() => {
    if (!shieldActive) return;
    const el = dockRef.current;
    if (!el) return;
    const root = el.getRootNode();
    const focused =
      root instanceof ShadowRoot ? root.activeElement : document.activeElement;
    if (focused instanceof HTMLElement && el.contains(focused)) focused.blur();
  }, [dockRef, shieldActive]);

  const popupOverlap = enabled && overlaps;
  return { popupOverlap, overlapAttr: popupOverlap ? "true" : undefined };
}
