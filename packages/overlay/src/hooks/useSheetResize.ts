/**
 * Native iOS touch bottom-sheet drag-to-resize with 3 detents (compact ~38%,
 * medium ~60% default, expanded ~92%), velocity/threshold collapse, tap-to-cycle
 * accessibility, visualViewport clamping, and per-surface localStorage ratio
 * persistence. Active only on compact/coarse-pointer viewports.
 */
import {
  useEffect,
  useRef,
  useState,
  type CSSProperties,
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
  | "comments";

export type SheetDetent = "compact" | "medium" | "expanded";

export interface SheetResizeOptions {
  readonly key: SheetResizeKey;
  readonly edge?: "top" | "bottom";
  readonly bottomPad?: number;
  readonly onCollapse: () => void;
}

export interface SheetGrabberControl {
  readonly enabled: boolean;
  readonly dragging: boolean;
  readonly detent: SheetDetent;
  readonly edge: "top" | "bottom";
  readonly onPointerDown: (event: ReactPointerEvent<HTMLElement>) => void;
  readonly onPointerMove: (event: ReactPointerEvent<HTMLElement>) => void;
  readonly onPointerUp: (event: ReactPointerEvent<HTMLElement>) => void;
  readonly onPointerCancel: (event?: ReactPointerEvent<HTMLElement>) => void;
  readonly onClick: () => void;
}

export interface SheetResizeState {
  readonly enabled: boolean;
  readonly dragging: boolean;
  readonly detent: SheetDetent;
  readonly ratio: number;
  readonly style: CSSProperties | undefined;
  readonly hasExplicitHeight: boolean;
  readonly grabber: SheetGrabberControl;
}

const COMPACT_RATIO = 0.38;
const MEDIUM_RATIO = 0.6;
const EXPANDED_RATIO = 0.92;
const MIN_COMPACT_HEIGHT_PX = 220;
const MIN_AVAIL_HEIGHT_PX = 180;
const MIN_DRAG_PREVIEW_PX = 100;
const COLLAPSE_HEIGHT_PX = 160;
const COLLAPSE_VELOCITY_PX_MS = 0.6;
const TAP_SLOP_PX = 6;

const DETENT_RATIOS: Readonly<Record<SheetDetent, number>> = {
  compact: COMPACT_RATIO,
  medium: MEDIUM_RATIO,
  expanded: EXPANDED_RATIO,
};

interface SheetViewportMetrics {
  readonly enabled: boolean;
  readonly vpHeight: number;
  readonly safeTop: number;
  readonly safeBottom: number;
  readonly keyboardOpen: boolean;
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

function storageKey(key: SheetResizeKey): string {
  return `pair-overlay:sheet-height:${key}`;
}

function ratioToDetent(ratio: number): SheetDetent {
  if (ratio <= 0.49) return "compact";
  if (ratio >= 0.76) return "expanded";
  return "medium";
}

function readStoredDetent(key: SheetResizeKey): {
  detent: SheetDetent;
  stored: boolean;
} {
  try {
    const raw = window.localStorage.getItem(storageKey(key));
    if (raw === null) return { detent: "medium", stored: false };
    const parsed = Number.parseFloat(raw);
    if (!Number.isFinite(parsed) || parsed <= 0 || parsed > 1) {
      return { detent: "medium", stored: false };
    }
    return { detent: ratioToDetent(parsed), stored: true };
  } catch {
    return { detent: "medium", stored: false };
  }
}

function writeStoredRatio(key: SheetResizeKey, ratio: number): void {
  try {
    window.localStorage.setItem(storageKey(key), String(ratio));
  } catch {
    // Storage may be unavailable in private browsing contexts
  }
}

function nextCycleDetent(detent: SheetDetent): SheetDetent {
  if (detent === "medium") return "expanded";
  if (detent === "expanded") return "compact";
  return "medium";
}

function readSheetMetrics(): SheetViewportMetrics {
  if (typeof window === "undefined") {
    return {
      enabled: false,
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
    vpHeight: vp.height,
    safeTop: safe.top,
    safeBottom: safe.bottom,
    keyboardOpen: vp.keyboardOpen,
  };
}

const SHORT_LANDSCAPE_MAX_HEIGHT_PX = SHORT_VIEWPORT_MAX_PX;

function computeAvailableHeight(
  metrics: SheetViewportMetrics,
  bottomPad: number | undefined,
  allowLandscapeExpand: boolean,
): number {
  const isShortLandscape = metrics.vpHeight <= SHORT_LANDSCAPE_MAX_HEIGHT_PX;
  let effectiveBottom = bottomPad ?? 12 + metrics.safeBottom;
  if (metrics.keyboardOpen) {
    effectiveBottom = 12;
  } else if (isShortLandscape && allowLandscapeExpand) {
    effectiveBottom = 12 + metrics.safeBottom;
  }
  const raw = metrics.vpHeight - metrics.safeTop - effectiveBottom - 12;
  return Math.max(MIN_AVAIL_HEIGHT_PX, Math.round(raw));
}

const SHORT_LANDSCAPE_MEDIUM_RATIO = 0.85;
const MIN_FLING_COLLAPSE_PX = 90;
const MIN_FLING_STEP_PX = 24;

function stepDownDetent(current: SheetDetent): SheetDetent | null {
  if (current === "expanded") return "medium";
  if (current === "medium") return "compact";
  return null;
}

function resolveDetentHeights(
  availHeight: number,
  vpHeight: number,
): Readonly<Record<SheetDetent, number>> {
  const isShortLandscape = vpHeight <= SHORT_LANDSCAPE_MAX_HEIGHT_PX;
  const compact = Math.min(
    availHeight,
    Math.max(MIN_COMPACT_HEIGHT_PX, Math.round(availHeight * COMPACT_RATIO)),
  );
  const mediumRatio = isShortLandscape
    ? SHORT_LANDSCAPE_MEDIUM_RATIO
    : MEDIUM_RATIO;
  const medium = Math.min(
    availHeight,
    Math.max(compact, Math.round(availHeight * mediumRatio)),
  );
  const expanded = Math.min(
    availHeight,
    Math.max(medium, Math.round(vpHeight * EXPANDED_RATIO)),
  );
  return { compact, medium, expanded };
}

function snapToNearestDetent(
  height: number,
  heights: Readonly<Record<SheetDetent, number>>,
): SheetDetent {
  const candidates: readonly SheetDetent[] = ["compact", "medium", "expanded"];
  let best: SheetDetent = "medium";
  let bestDist = Number.POSITIVE_INFINITY;
  for (const detent of candidates) {
    const dist = Math.abs(height - heights[detent]);
    if (dist < bestDist) {
      bestDist = dist;
      best = detent;
    }
  }
  return best;
}

export function resolveDragRelease(params: {
  readonly detent: SheetDetent;
  readonly finalHeight: number;
  readonly collapseTravel: number;
  readonly collapseVelocity: number;
  readonly detentHeights: Readonly<Record<SheetDetent, number>>;
}): SheetDetent | "collapse" {
  const fastCollapse = params.collapseVelocity > COLLAPSE_VELOCITY_PX_MS;
  const draggedBelowCollapse =
    params.collapseTravel > 0 && params.finalHeight < COLLAPSE_HEIGHT_PX;
  const flungToCollapse =
    fastCollapse &&
    (params.collapseTravel >= MIN_FLING_COLLAPSE_PX ||
      (params.detent === "compact" &&
        params.collapseTravel >= MIN_FLING_STEP_PX));
  if (draggedBelowCollapse || flungToCollapse) return "collapse";
  if (fastCollapse && params.collapseTravel >= MIN_FLING_STEP_PX) {
    const stepped = stepDownDetent(params.detent);
    if (stepped) return stepped;
  }
  return snapToNearestDetent(params.finalHeight, params.detentHeights);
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

function buildSheetStyle(params: {
  enabled: boolean;
  dragHeight: number | null;
  targetHeight: number;
  explicitHeight: boolean;
  maxViewportHeight: string;
}): CSSProperties | undefined {
  if (!params.enabled) return undefined;
  if (params.dragHeight !== null) {
    const cap = `min(${params.dragHeight}px, ${params.maxViewportHeight})`;
    return {
      height: cap,
      maxHeight: cap,
    };
  }
  if (params.explicitHeight) {
    const cap = `min(${params.targetHeight}px, ${params.maxViewportHeight})`;
    return {
      height: cap,
      maxHeight: cap,
    };
  }
  return {
    maxHeight: `min(${params.targetHeight}px, ${params.maxViewportHeight})`,
  };
}

function resolveSheetStyle(params: {
  metrics: SheetViewportMetrics;
  dragHeight: number | null;
  targetHeight: number;
  availHeight: number;
  explicitHeight: boolean;
  stored: boolean;
}): CSSProperties | undefined {
  const { metrics } = params;
  // When keyboard is open, `.ov-stage` already tracks live `--vv-h` and bounds
  // the surface via `max-height: 100%`. Returning undefined avoids fighting it.
  if (!metrics.enabled || metrics.keyboardOpen) return undefined;
  const cap = `${Math.max(MIN_AVAIL_HEIGHT_PX, Math.round(params.availHeight))}px`;
  if (!params.stored && !params.explicitHeight && params.dragHeight === null) {
    return {
      maxHeight: `min(${Math.round(params.availHeight * 0.92)}px, 100%)`,
    };
  }
  return buildSheetStyle({
    enabled: metrics.enabled,
    dragHeight: params.dragHeight,
    targetHeight: params.targetHeight,
    explicitHeight: params.explicitHeight,
    maxViewportHeight: `min(${cap}, 100%)`,
  });
}

export function useSheetResize(options: SheetResizeOptions): SheetResizeState {
  const edge = options.edge ?? "top";
  const dir = edge === "bottom" ? 1 : -1;
  const [initial] = useState(() => readStoredDetent(options.key));
  const [detent, setDetent] = useState<SheetDetent>(initial.detent);
  const [explicitHeight, setExplicitHeight] = useState(false);
  const [metrics, setMetrics] =
    useState<SheetViewportMetrics>(readSheetMetrics);
  const [dragHeight, setDragHeight] = useState<number | null>(null);
  const dragRef = useRef<ActiveSheetDrag | null>(null);
  const suppressClickUntilRef = useRef(0);
  const onCollapseRef = useRef(options.onCollapse);

  useEffect(() => {
    onCollapseRef.current = options.onCollapse;
  }, [options.onCollapse]);

  useEffect(() => {
    const sync = (): void => {
      const next = readSheetMetrics();
      setMetrics((prev) =>
        prev.enabled === next.enabled &&
        prev.vpHeight === next.vpHeight &&
        prev.safeTop === next.safeTop &&
        prev.safeBottom === next.safeBottom &&
        prev.keyboardOpen === next.keyboardOpen
          ? prev
          : next,
      );
      if (!next.enabled) {
        dragRef.current = null;
        setDragHeight(null);
      }
    };
    const onBlur = (): void => {
      dragRef.current = null;
      setDragHeight(null);
    };
    const unsubscribe = subscribeVisualViewport(sync);
    window.addEventListener("blur", onBlur);
    return (): void => {
      unsubscribe();
      window.removeEventListener("blur", onBlur);
    };
  }, []);

  const dragging = dragHeight !== null;
  const availHeight = computeAvailableHeight(
    metrics,
    options.bottomPad,
    detent === "expanded" || dragging,
  );
  const maxExpandAvail = computeAvailableHeight(
    metrics,
    options.bottomPad,
    true,
  );
  const detentHeights = resolveDetentHeights(maxExpandAvail, metrics.vpHeight);
  const targetHeight =
    detent === "expanded"
      ? detentHeights.expanded
      : resolveDetentHeights(availHeight, metrics.vpHeight)[detent];

  const commitDetent = (next: SheetDetent): void => {
    setDetent(next);
    setExplicitHeight(true);
    writeStoredRatio(options.key, DETENT_RATIOS[next]);
  };

  const cycleDetent = (): void => {
    commitDetent(nextCycleDetent(detent));
  };

  const onPointerDown = (event: ReactPointerEvent<HTMLElement>): void => {
    if (!metrics.enabled || event.button !== 0 || !event.isPrimary) return;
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
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== event.pointerId) return;
    const deltaY = event.clientY - drag.startY;
    if (!drag.moved && Math.abs(deltaY) < TAP_SLOP_PX) return;
    drag.moved = true;
    const now = event.timeStamp || performance.now();
    const dt = now - drag.lastTime;
    if (dt > 0) {
      const instant = (event.clientY - drag.lastY) / dt;
      drag.velocityY = dt < 80 ? instant * 0.7 + drag.velocityY * 0.3 : instant;
    }
    drag.lastY = event.clientY;
    drag.lastTime = now;
    const raw = drag.startHeight + deltaY * dir;
    const clamped = Math.max(
      MIN_DRAG_PREVIEW_PX,
      Math.min(maxExpandAvail, Math.round(raw)),
    );
    setDragHeight(clamped);
  };

  const onPointerUp = (event: ReactPointerEvent<HTMLElement>): void => {
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== event.pointerId) return;
    dragRef.current = null;
    releaseCaptureSafely(event.currentTarget, event.pointerId);
    setDragHeight(null);
    if (!drag.moved) {
      // Let native `onClick` cycle the detent once (avoids WebKit 0ms timer double-cycle).
      return;
    }
    suppressClickUntilRef.current = performance.now() + 400;
    const collapseTravel = (event.clientY - drag.startY) * -dir;
    const outcome = resolveDragRelease({
      detent,
      finalHeight: drag.startHeight - collapseTravel,
      collapseTravel,
      collapseVelocity: drag.velocityY * -dir,
      detentHeights,
    });
    if (outcome === "collapse") onCollapseRef.current();
    else commitDetent(outcome);
  };

  const onPointerCancel = (event?: ReactPointerEvent<HTMLElement>): void => {
    const drag = dragRef.current;
    if (event && drag && drag.pointerId !== event.pointerId) return;
    if (event && drag) {
      releaseCaptureSafely(event.currentTarget, drag.pointerId);
    }
    dragRef.current = null;
    setDragHeight(null);
  };

  const onClick = (): void => {
    if (!metrics.enabled) return;
    if (performance.now() < suppressClickUntilRef.current) {
      suppressClickUntilRef.current = 0;
      return;
    }
    cycleDetent();
  };

  const style = resolveSheetStyle({
    metrics,
    dragHeight,
    targetHeight,
    availHeight,
    explicitHeight,
    stored: initial.stored,
  });

  return {
    enabled: metrics.enabled,
    dragging,
    detent,
    ratio: DETENT_RATIOS[detent],
    style,
    hasExplicitHeight: explicitHeight || dragging,
    grabber: {
      enabled: metrics.enabled,
      dragging,
      detent,
      edge,
      onPointerDown,
      onPointerMove,
      onPointerUp,
      onPointerCancel,
      onClick,
    },
  };
}
