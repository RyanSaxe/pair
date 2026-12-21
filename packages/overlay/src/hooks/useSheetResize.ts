/**
 * Unified bottom-anchored editorial tray drag-to-resize & swipe-down-to-dismiss
 * attached directly to `.ov-hd` (SurfaceHeader) in sheet mode. Dragging between
 * detents resizes the tray; dragging below its base height moves the whole
 * tray with the finger, so a dismissal slides out from where it was released.
 *
 * Supports 2 clean detents (`fit` = auto-fit up to 62% of `--vv-h`,
 * `expanded` = 92% of `--vv-h`) plus tall-tray dismiss-only mode (`Settings` &
 * `CommandSheet` at 94% of `--vv-h`), staying active even when the on-screen
 * keyboard is open.
 */
import {
  useEffect,
  useRef,
  useState,
  type CSSProperties,
  type MouseEvent as ReactMouseEvent,
  type PointerEvent as ReactPointerEvent,
} from "react";
import {
  readVisualViewport,
  SHORT_VIEWPORT_MAX_PX,
  subscribeVisualViewport,
} from "../viewport.ts";
import { readSafeInsets } from "./useDockPosition.ts";

export type SheetResizeKey =
  | "popover"
  | "thread"
  | "send"
  | "outline"
  | "comments"
  | "settings"
  | "host-modal"
  | "sheet";

export type SheetDetent = "fit" | "expanded";

export interface SheetResizeOptions {
  readonly key: SheetResizeKey;
  /** Tall tray mode (Settings & CommandSheet): opens tall (94% of --vv-h) with swipe-down-to-dismiss. */
  readonly tall?: boolean;
  readonly bottomPad?: number;
  readonly onCollapse: () => void;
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

export interface SheetResizeState {
  readonly enabled: boolean;
  readonly dragging: boolean;
  readonly detent: SheetDetent;
  readonly ratio: number;
  readonly style: CSSProperties | undefined;
  readonly hasExplicitHeight: boolean;
  readonly handle: SheetHeaderHandle;
}

const FIT_RATIO = 0.62;
const SHORT_FIT_RATIO = 0.88;
const EXPANDED_RATIO = 0.92;
const MIN_AVAIL_HEIGHT_PX = 160;
const COLLAPSE_HEIGHT_PX = 160;
const DISMISS_TRAVEL_PX = 110;
const COLLAPSE_VELOCITY_PX_MS = 0.6;
const MIN_FLING_COLLAPSE_PX = 90;
const MIN_FLING_STEP_PX = 24;
const TAP_SLOP_PX = 6;

const DETENT_RATIOS: Readonly<Record<SheetDetent, number>> = {
  fit: FIT_RATIO,
  expanded: EXPANDED_RATIO,
};

const INTERACTIVE_HEADER_SELECTOR = [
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
  ".cw-q",
  ".cw-menu",
].join(", ");

interface SheetViewportMetrics {
  readonly enabled: boolean;
  readonly narrow: boolean;
  readonly vpHeight: number;
  readonly safeTop: number;
  readonly safeBottom: number;
  readonly keyboardOpen: boolean;
}

interface SheetDragPreview {
  readonly height: number;
  /** Distance the tray has been pulled below its base height. */
  readonly offset: number;
}

interface ActiveSheetDrag {
  readonly pointerId: number;
  readonly startY: number;
  readonly startHeight: number;
  lastY: number;
  lastTime: number;
  velocityY: number;
  moved: boolean;
}

function isInteractiveHandleTarget(
  target: EventTarget | null,
  header: HTMLElement,
): boolean {
  if (!(target instanceof Element)) return false;
  const hit = target.closest(INTERACTIVE_HEADER_SELECTOR);
  return hit !== null && header.contains(hit);
}

function storageKey(key: SheetResizeKey): string {
  return `pair-overlay:sheet-height:${key}`;
}

function ratioToDetent(ratio: number): SheetDetent {
  return ratio >= 0.77 ? "expanded" : "fit";
}

function readStoredDetent(key: SheetResizeKey, tall: boolean): SheetDetent {
  if (tall) return "expanded";
  try {
    const raw = window.localStorage.getItem(storageKey(key));
    if (raw === null) return "fit";
    const parsed = Number.parseFloat(raw);
    if (!Number.isFinite(parsed) || parsed <= 0 || parsed > 1) return "fit";
    return ratioToDetent(parsed);
  } catch {
    return "fit";
  }
}

function writeStoredRatio(key: SheetResizeKey, ratio: number): void {
  try {
    window.localStorage.setItem(storageKey(key), String(ratio));
  } catch {
    // Storage may be unavailable in private browsing contexts
  }
}

function readSheetMetrics(): SheetViewportMetrics {
  if (typeof window === "undefined") {
    return {
      enabled: false,
      narrow: false,
      vpHeight: 800,
      safeTop: 0,
      safeBottom: 0,
      keyboardOpen: false,
    };
  }
  const vp = readVisualViewport();
  const safe = readSafeInsets();
  return {
    enabled: vp.surfaceMode === "sheet",
    narrow: vp.narrow,
    vpHeight: vp.height,
    safeTop: safe.top,
    safeBottom: safe.bottom,
    keyboardOpen: vp.keyboardOpen,
  };
}

function computeAvailableHeight(
  metrics: SheetViewportMetrics,
  bottomPad: number | undefined,
): number {
  const topPad = Math.max(8, metrics.safeTop);
  let effectiveBottom = 0;
  if (!metrics.narrow) {
    effectiveBottom = metrics.keyboardOpen
      ? 8
      : (bottomPad ?? 10 + metrics.safeBottom);
  }
  const raw = metrics.vpHeight - topPad - effectiveBottom;
  return Math.max(MIN_AVAIL_HEIGHT_PX, Math.round(raw));
}

function resolveDetentHeights(
  availHeight: number,
  metrics: SheetViewportMetrics,
): Readonly<Record<SheetDetent, number>> {
  const isCompactHeight =
    metrics.vpHeight <= SHORT_VIEWPORT_MAX_PX || metrics.keyboardOpen;
  const fitRatio = isCompactHeight ? SHORT_FIT_RATIO : FIT_RATIO;
  const fit = Math.min(
    availHeight,
    Math.max(MIN_AVAIL_HEIGHT_PX, Math.round(metrics.vpHeight * fitRatio)),
  );
  const expanded = Math.min(
    availHeight,
    Math.max(fit, Math.round(metrics.vpHeight * EXPANDED_RATIO)),
  );
  return { fit, expanded };
}

interface DragReleaseParams {
  readonly detent: SheetDetent;
  readonly finalHeight: number;
  readonly collapseTravel: number;
  readonly collapseVelocity: number;
  readonly detentHeights: Readonly<Record<SheetDetent, number>>;
  readonly tall?: boolean;
}

function shouldCollapseDrag(params: DragReleaseParams): boolean {
  const isBaseDetent = Boolean(params.tall) || params.detent === "fit";
  if (params.collapseTravel > 0 && params.finalHeight < COLLAPSE_HEIGHT_PX) {
    return true;
  }
  if (isBaseDetent && params.collapseTravel >= DISMISS_TRAVEL_PX) return true;
  if (params.collapseVelocity <= COLLAPSE_VELOCITY_PX_MS) return false;
  const flingThreshold = isBaseDetent
    ? MIN_FLING_STEP_PX
    : MIN_FLING_COLLAPSE_PX;
  return params.collapseTravel >= flingThreshold;
}

export function resolveDragRelease(
  params: DragReleaseParams,
): SheetDetent | "collapse" {
  if (shouldCollapseDrag(params)) return "collapse";
  if (params.tall) return "expanded";
  if (
    params.collapseVelocity > COLLAPSE_VELOCITY_PX_MS &&
    params.collapseTravel >= MIN_FLING_STEP_PX
  ) {
    return "fit";
  }
  if (
    params.collapseVelocity < -COLLAPSE_VELOCITY_PX_MS &&
    params.collapseTravel <= -MIN_FLING_STEP_PX
  ) {
    return "expanded";
  }
  const fitDist = Math.abs(params.finalHeight - params.detentHeights.fit);
  const expDist = Math.abs(params.finalHeight - params.detentHeights.expanded);
  return expDist < fitDist ? "expanded" : "fit";
}

function findSheetContainer(el: HTMLElement): HTMLElement | null {
  const dialog = el.closest("dialog");
  if (dialog instanceof HTMLElement) return dialog;
  return el.parentElement;
}

function releaseCaptureSafely(el: HTMLElement, pointerId: number): void {
  try {
    if (el.hasPointerCapture(pointerId)) {
      el.releasePointerCapture(pointerId);
    }
  } catch {
    // Capture may already have been released by the browser
  }
}

function resolveSheetStyle(params: {
  metrics: SheetViewportMetrics;
  tall: boolean;
  detent: SheetDetent;
  drag: SheetDragPreview | null;
  detentHeights: Readonly<Record<SheetDetent, number>>;
  availHeight: number;
}): CSSProperties | undefined {
  if (!params.metrics.enabled) return undefined;
  const maxCap = `min(${params.availHeight}px, 100%)`;
  if (params.drag !== null) {
    const cap = `min(${params.drag.height}px, ${maxCap})`;
    return {
      height: cap,
      maxHeight: cap,
      translate: `0 ${params.drag.offset}px`,
    };
  }
  if (params.tall) return undefined;
  if (params.detent === "expanded") {
    const cap = `min(${params.detentHeights.expanded}px, ${maxCap})`;
    return { height: cap, maxHeight: cap };
  }
  return {
    maxHeight: `min(${params.detentHeights.fit}px, ${maxCap})`,
  };
}

export function useSheetResize(options: SheetResizeOptions): SheetResizeState {
  const tall = options.tall === true;
  const [detent, setDetent] = useState<SheetDetent>(() =>
    readStoredDetent(options.key, tall),
  );
  const [metrics, setMetrics] =
    useState<SheetViewportMetrics>(readSheetMetrics);
  const [drag, setDrag] = useState<SheetDragPreview | null>(null);
  const [dragging, setDragging] = useState(false);
  const dragRef = useRef<ActiveSheetDrag | null>(null);
  const suppressClickRef = useRef(false);
  const suppressTimerRef = useRef<number | null>(null);
  const onCollapseRef = useRef(options.onCollapse);

  useEffect(() => {
    onCollapseRef.current = options.onCollapse;
  }, [options.onCollapse]);

  useEffect(() => {
    const sync = (): void => {
      const next = readSheetMetrics();
      setMetrics((prev) =>
        prev.enabled === next.enabled &&
        prev.narrow === next.narrow &&
        prev.vpHeight === next.vpHeight &&
        prev.safeTop === next.safeTop &&
        prev.safeBottom === next.safeBottom &&
        prev.keyboardOpen === next.keyboardOpen
          ? prev
          : next,
      );
      if (!next.enabled) endDrag();
    };
    const endDrag = (): void => {
      dragRef.current = null;
      setDrag(null);
      setDragging(false);
    };
    const onBlur = endDrag;
    const unsubscribe = subscribeVisualViewport(sync);
    window.addEventListener("blur", onBlur);
    return (): void => {
      unsubscribe();
      window.removeEventListener("blur", onBlur);
      if (suppressTimerRef.current !== null) {
        window.clearTimeout(suppressTimerRef.current);
        suppressTimerRef.current = null;
      }
    };
  }, []);

  const availHeight = computeAvailableHeight(metrics, options.bottomPad);
  const detentHeights = resolveDetentHeights(availHeight, metrics);

  const commitDetent = (next: SheetDetent): void => {
    setDetent(next);
    if (!tall) writeStoredRatio(options.key, DETENT_RATIOS[next]);
  };

  const onPointerDown = (event: ReactPointerEvent<HTMLElement>): void => {
    if (!metrics.enabled || event.button !== 0 || !event.isPrimary) return;
    if (isInteractiveHandleTarget(event.target, event.currentTarget)) return;
    const sheet = findSheetContainer(event.currentTarget);
    if (!sheet) return;
    try {
      event.currentTarget.setPointerCapture(event.pointerId);
    } catch {
      // Capture may fail on synthetic or canceled pointers
    }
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
  };

  const onPointerMove = (event: ReactPointerEvent<HTMLElement>): void => {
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
    const maxHeight = tall ? Math.round(availHeight * 0.96) : availHeight;
    const baseHeight = tall
      ? active.startHeight
      : Math.min(active.startHeight, detentHeights.fit);
    const raw = Math.round(active.startHeight - deltaY);
    setDrag({
      height: Math.max(baseHeight, Math.min(maxHeight, raw)),
      offset: Math.max(0, baseHeight - raw),
    });
    setDragging(true);
  };

  const onPointerUp = (event: ReactPointerEvent<HTMLElement>): void => {
    const active = dragRef.current;
    if (!active || active.pointerId !== event.pointerId) return;
    dragRef.current = null;
    releaseCaptureSafely(event.currentTarget, event.pointerId);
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
    const collapseTravel = event.clientY - active.startY;
    const outcome = resolveDragRelease({
      detent,
      finalHeight: active.startHeight - collapseTravel,
      collapseTravel,
      collapseVelocity: active.velocityY,
      detentHeights,
      tall,
    });
    if (outcome === "collapse") {
      // The tray keeps its released position while it slides away.
      onCollapseRef.current();
      return;
    }
    setDrag(null);
    commitDetent(outcome);
  };

  const onPointerCancel = (event?: ReactPointerEvent<HTMLElement>): void => {
    const active = dragRef.current;
    if (event && active && active.pointerId !== event.pointerId) return;
    if (event && active) {
      releaseCaptureSafely(event.currentTarget, active.pointerId);
    }
    dragRef.current = null;
    setDrag(null);
    setDragging(false);
  };

  const onClick = (event: ReactMouseEvent<HTMLElement>): void => {
    if (!metrics.enabled || tall) return;
    if (isInteractiveHandleTarget(event.target, event.currentTarget)) return;
    if (suppressClickRef.current) {
      suppressClickRef.current = false;
      return;
    }
    commitDetent(detent === "expanded" ? "fit" : "expanded");
  };

  const style = resolveSheetStyle({
    metrics,
    tall,
    detent,
    drag,
    detentHeights,
    availHeight,
  });

  return {
    enabled: metrics.enabled,
    dragging,
    detent,
    ratio: DETENT_RATIOS[detent],
    style,
    hasExplicitHeight: (!tall && detent === "expanded") || drag !== null,
    handle: {
      enabled: metrics.enabled,
      dragging,
      detent,
      onPointerDown,
      onPointerMove,
      onPointerUp,
      onPointerCancel,
      onClick,
    },
  };
}
