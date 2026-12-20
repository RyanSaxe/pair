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
  dockEdgeMargin,
  ZERO_INSETS,
  type DockCoord,
  type DockOrientation,
  type DockPlace,
  type SafeInsets,
} from "./useDockPosition.ts";

const FLOATING_DOCK_DEFAULT_ENV_BOTTOM_CAP_PX = 18;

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
  options: { safe?: SafeInsets; viewport?: { w: number; h: number } } = {},
): DockCoord {
  const safe = options.safe ?? ZERO_INSETS;
  const vw = options.viewport?.w ?? window.innerWidth;
  const vh = options.viewport?.h ?? window.innerHeight;
  const edge = dockEdgeMargin(vw);
  const minX = edge + safe.left;
  const maxX = Math.max(minX, vw - size.w - edge - safe.right);
  const minY = edge + safe.top;
  const maxY = Math.max(minY, vh - size.h - resolveDockBottomFloor(safe, edge));
  return {
    x: Math.round(Math.max(minX, Math.min(maxX, coord.x))),
    y: Math.round(Math.max(minY, Math.min(maxY, coord.y))),
  };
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
          x: vw - expandedSize.w - edge - safe.right,
          y: Math.round((vh - expandedSize.h) / 2),
        }
      : {
          x: Math.round((vw - expandedSize.w) / 2),
          y: vh - expandedSize.h - resolveDefaultDockBottom(safe, edge),
        };
  return clampFreeDockCoord(raw, expandedSize, {
    safe,
    viewport: { w: vw, h: vh },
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
  moved: boolean;
  captured: boolean;
}

export interface DockDragController {
  still: boolean;
  dragging: boolean;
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
    { safe: drag.safe },
  );
  drag.lastX = next.x;
  drag.lastY = next.y;
  if (el) {
    el.style.top = "0px";
    el.style.bottom = "auto";
    el.style.translate = `${next.x}px ${next.y}px`;
  }
}

export function useViewportSize(): { w: number; h: number } {
  const [size, setSize] = useState<{ w: number; h: number }>(() => ({
    w: window.innerWidth,
    h: window.innerHeight,
  }));

  useEffect(() => {
    const sync = (): void => {
      const w = window.innerWidth;
      const h = window.innerHeight;
      setSize((prev) => (prev.w === w && prev.h === h ? prev : { w, h }));
    };
    window.addEventListener("resize", sync, { passive: true });
    window.addEventListener("orientationchange", sync, { passive: true });
    window.visualViewport?.addEventListener("resize", sync, { passive: true });
    return (): void => {
      window.removeEventListener("resize", sync);
      window.removeEventListener("orientationchange", sync);
      window.visualViewport?.removeEventListener("resize", sync);
    };
  }, []);

  return size;
}

export function useDockDrag(options: {
  dockRef: RefObject<HTMLDivElement | null>;
  folded: boolean;
  safe: SafeInsets;
  size: { w: number; h: number };
  coord: DockCoord;
  guardUntilRef?: { current: number };
  onPositionCommit: (coord: DockCoord) => void;
}): DockDragController {
  const {
    dockRef,
    folded,
    safe,
    size,
    coord,
    guardUntilRef,
    onPositionCommit,
  } = options;
  const dragRef = useRef<DragState | null>(null);
  const onCommitRef = useRef(onPositionCommit);
  const suppressClickRef = useRef(false);
  const [still, setStill] = useState(true);
  const [dragging, setDragging] = useState(false);

  useEffect(() => {
    onCommitRef.current = onPositionCommit;
  });

  const finishDrag = useCallback(
    (commit: boolean): void => {
      const drag = dragRef.current;
      dragRef.current = null;
      const el = dockRef.current;
      tryReleaseDockPointer(el, drag);
      setDragging(false);
      if (!drag?.moved) return;
      suppressClickRef.current = true;
      window.setTimeout(() => {
        suppressClickRef.current = false;
      }, 0);
      if (commit) {
        onCommitRef.current({
          x: Math.round(drag.lastX),
          y: Math.round(drag.lastY),
        });
      } else if (el) {
        el.style.top = "0px";
        el.style.bottom = "auto";
        el.style.translate = `${drag.origX}px ${drag.origY}px`;
      }
    },
    [dockRef],
  );

  // Keep initial mount instant across first layout measurement so the dock
  // never flies in from (0, 0).
  useLayoutEffect(() => {
    const id = window.requestAnimationFrame(() => setStill(false));
    return (): void => window.cancelAnimationFrame(id);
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
    };

    const onUp = (event: PointerEvent): void => {
      if (!dragRef.current || dragRef.current.pointerId !== event.pointerId) {
        return;
      }
      finishDrag(true);
    };

    const onCancel = (): void => {
      if (dragRef.current) finishDrag(false);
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
      if (
        !isGripEventTarget(event.target) &&
        guardUntilRef &&
        performance.now() < guardUntilRef.current
      ) {
        event.preventDefault();
        event.stopPropagation();
        return;
      }
      if (event.button !== 0) return;
      const rect = dockRef.current?.getBoundingClientRect();
      const origX = rect ? Math.round(rect.left) : coord.x;
      const origY = rect ? Math.round(rect.top) : coord.y;
      dragRef.current = {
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
        moved: false,
        captured: false,
      };
    },
    [coord.x, coord.y, dockRef, guardUntilRef, safe, size],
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
      if (!suppressClickRef.current) return;
      suppressClickRef.current = false;
      event.preventDefault();
      event.stopPropagation();
    },
    [guardUntilRef],
  );

  return {
    still,
    dragging,
    onPointerDown,
    onClickCapture,
  };
}

function resolveBottomAnchorOffset(opts: {
  readonly orientation?: DockOrientation;
  readonly place?: DockPlace;
  readonly coord: DockCoord;
  readonly size?: { readonly w: number; readonly h: number };
  readonly safe?: SafeInsets;
  readonly viewport?: { readonly w: number; readonly h: number };
}): number | undefined {
  if (
    opts.orientation !== "horizontal" ||
    !opts.place?.startsWith("b") ||
    !opts.size ||
    !opts.viewport
  ) {
    return undefined;
  }
  const safe = opts.safe ?? ZERO_INSETS;
  const floor =
    dockEdgeMargin(opts.viewport.w) + (safe.domBottom ?? safe.bottom);
  return Math.max(
    floor,
    Math.round(opts.viewport.h - (opts.coord.y + opts.size.h)),
  );
}

const SIDEBAR_REAPPEAR_MS = 320;
let dockHiddenBySidebar = false;

export function useSidebarReappear(): { attr?: "true"; pillClass?: string } {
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
  return reappearing ? { attr: "true", pillClass: "sidebar-reappear" } : {};
}

export function useSyncDockTranslate(
  dockRef: RefObject<HTMLDivElement | null>,
  opts: {
    readonly coord: DockCoord;
    readonly dragging: boolean;
    readonly orientation?: DockOrientation;
    readonly place?: DockPlace;
    readonly size?: { readonly w: number; readonly h: number };
    readonly safe?: SafeInsets;
    readonly viewport?: { readonly w: number; readonly h: number };
  },
): void {
  const { coord, dragging } = opts;
  const bottomAnchorOffset = resolveBottomAnchorOffset(opts);
  useLayoutEffect(() => {
    const el = dockRef.current;
    if (!el || dragging) return;
    if (bottomAnchorOffset === undefined) {
      el.style.top = "0px";
      el.style.bottom = "auto";
      el.style.translate = `${coord.x}px ${coord.y}px`;
      return;
    }
    el.style.top = "auto";
    el.style.bottom = `${bottomAnchorOffset}px`;
    el.style.translate = `${coord.x}px 0px`;
  }, [bottomAnchorOffset, coord.x, coord.y, dockRef, dragging]);
}
