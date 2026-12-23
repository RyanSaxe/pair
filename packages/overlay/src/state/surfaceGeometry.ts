/**
 * Pure geometry, viewport clamping, storage, and mobile sheet detent release
 * math for interactive overlay surfaces.
 */
import type { CSSProperties } from "react";
import {
  readStorageJson,
  readStorageString,
  removeStorageKey,
  writeStorageJson,
  writeStorageString,
} from "./storage.ts";
import {
  readSafeInsets,
  readViewportSize,
  SHORT_VIEWPORT_MAX_PX,
  ZERO_INSETS,
  type SafeInsets,
  type VisualViewportSnapshot,
} from "../viewport.ts";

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

export interface DraggedBox {
  readonly size: SurfaceSize;
  readonly left: number;
  readonly top: number;
}

export interface ActiveResize {
  readonly pointerId: number;
  readonly edge: ResizeEdge;
  readonly surface: HTMLElement;
  readonly startX: number;
  readonly startY: number;
  readonly startRect: DOMRect;
  readonly startSize: SurfaceSize | null;
  next: DraggedBox | null;
}

export interface ActiveHeaderDrag {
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

export interface SheetDragPreview {
  readonly height: number;
  readonly offset: number;
}

export interface ActiveSheetDrag {
  readonly pointerId: number;
  readonly startY: number;
  readonly startHeight: number;
  lastY: number;
  lastTime: number;
  velocityY: number;
  moved: boolean;
}

export interface DragReleaseParams {
  readonly detent: SheetDetent;
  readonly finalHeight: number;
  readonly collapseTravel: number;
  readonly collapseVelocity: number;
  readonly detentHeights: Readonly<Record<SheetDetent, number>>;
  readonly tall?: boolean;
}

interface AxisLimits {
  readonly min: number;
  readonly max: number;
}
export interface SurfaceLimits {
  readonly width: AxisLimits;
  readonly height: AxisLimits;
  readonly viewportPad: number;
}

export const SURFACE_LIMITS: Readonly<Record<SurfaceKey, SurfaceLimits>> = {
  popover: {
    width: { min: 280, max: 900 },
    height: { min: 120, max: 900 },
    viewportPad: 12,
  },
  thread: {
    width: { min: 300, max: 1000 },
    height: { min: 240, max: 1100 },
    viewportPad: 12,
  },
  sheet: {
    width: { min: 600, max: 1600 },
    height: { min: 360, max: 1200 },
    viewportPad: 16,
  },
  send: {
    width: { min: 300, max: 720 },
    height: { min: 240, max: 900 },
    viewportPad: 12,
  },
  settings: {
    width: { min: 460, max: 1000 },
    height: { min: 360, max: 900 },
    viewportPad: 16,
  },
  "host-modal": {
    width: { min: 400, max: 960 },
    height: { min: 320, max: 900 },
    viewportPad: 16,
  },
  outline: {
    width: { min: 260, max: 560 },
    height: { min: 200, max: 760 },
    viewportPad: 12,
  },
  comments: {
    width: { min: 280, max: 520 },
    height: { min: 180, max: 720 },
    viewportPad: 12,
  },
};

export const NO_OFFSET: SurfaceOffset = { x: 0, y: 0 };
export const DRAG_THRESHOLD_PX = 4;
export const TAP_SLOP_PX = 6;

const VIEWPORT_PAD_PX = 12;
const FIT_RATIO = 0.62;
const SHORT_FIT_RATIO = 0.88;
const EXPANDED_RATIO = 0.92;
const MIN_AVAIL_HEIGHT_PX = 160;
const COLLAPSE_HEIGHT_PX = 160;
const DISMISS_TRAVEL_PX = 110;
const COLLAPSE_VELOCITY_PX_MS = 0.6;
const MIN_FLING_COLLAPSE_PX = 90;
const MIN_FLING_STEP_PX = 24;

export const DETENT_RATIOS: Readonly<Record<SheetDetent, number>> = {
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
  ".seg",
  ".cw-seg",
  ".cw-q",
  ".cw-menu",
].join(", ");

export function isInteractiveHeaderTarget(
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
  const resize = opts.resize ?? NO_OFFSET;
  const drag = opts.drag ?? NO_OFFSET;
  const x = resize.x + drag.x;
  const y = resize.y + drag.y;
  if (x === 0 && y === 0) return opts.base;
  return opts.base === "0 -50%"
    ? `${x}px calc(-50% + ${y}px)`
    : `${x}px ${y}px`;
}

function positiveNum(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) && value > 0
    ? value
    : undefined;
}

export function readStoredSize(key: SurfaceKey): SurfaceSize | null {
  const raw = readStorageJson("local", `pair-overlay:size:${key}`);
  if (typeof raw !== "object" || raw === null) return null;
  const width = positiveNum(Reflect.get(raw, "width"));
  const height = positiveNum(Reflect.get(raw, "height"));
  return width || height ? { width, height } : null;
}

export function writeStoredSize(
  key: SurfaceKey,
  size: SurfaceSize | null,
): void {
  const storageKey = `pair-overlay:size:${key}`;
  if (size) writeStorageJson("local", storageKey, size);
  else removeStorageKey("local", storageKey);
}

export function readStoredDetent(key: SurfaceKey, tall: boolean): SheetDetent {
  if (tall) return "expanded";
  const raw = readStorageString("local", `pair-overlay:sheet-height:${key}`);
  if (raw === null) return "fit";
  const parsed = Number.parseFloat(raw);
  if (!Number.isFinite(parsed) || parsed <= 0 || parsed > 1) return "fit";
  return parsed >= 0.77 ? "expanded" : "fit";
}

export function writeStoredDetent(key: SurfaceKey, detent: SheetDetent): void {
  writeStorageString(
    "local",
    `pair-overlay:sheet-height:${key}`,
    String(DETENT_RATIOS[detent]),
  );
}

function clampExtent(value: number, limits: AxisLimits, room: number): number {
  return Math.round(
    Math.min(Math.min(limits.max, room), Math.max(limits.min, value)),
  );
}

export function clampSizeToViewport(
  size: SurfaceSize | null,
  limits: SurfaceLimits,
  vp: VisualViewportSnapshot,
): SurfaceSize | undefined {
  if (!size || vp.surfaceMode !== "floating") return undefined;
  const pad = limits.viewportPad * 2;
  return {
    width: size.width && clampExtent(size.width, limits.width, vp.width - pad),
    height:
      size.height && clampExtent(size.height, limits.height, vp.height - pad),
  };
}

function resizeAxis(
  span: { readonly start: number; readonly extent: number },
  move: { readonly delta: number; readonly dir: -1 | 0 | 1 },
  bounds: {
    readonly limits: AxisLimits;
    readonly viewport: number;
    readonly pad: number;
  },
): { readonly start: number; readonly extent: number } {
  if (move.dir === 0) return span;
  const end = span.start + span.extent;
  const room =
    move.dir === 1
      ? bounds.viewport - bounds.pad - span.start
      : end - bounds.pad;
  const next = clampExtent(
    span.extent + move.delta * move.dir,
    bounds.limits,
    Math.max(room, span.extent),
  );
  return { start: move.dir === 1 ? span.start : end - next, extent: next };
}

function axisDir(edge: ResizeEdge, neg: "w" | "n", pos: "e" | "s"): -1 | 0 | 1 {
  const fn = neg === "w" ? "endsWith" : "startsWith";
  if (edge[fn](neg)) return -1;
  return edge[fn](pos) ? 1 : 0;
}

export function resolveResizeDrag(
  drag: ActiveResize,
  pointer: { readonly clientX: number; readonly clientY: number },
  ctx: { readonly limits: SurfaceLimits; readonly vp: VisualViewportSnapshot },
): DraggedBox {
  const dirX = axisDir(drag.edge, "w", "e");
  const dirY = axisDir(drag.edge, "n", "s");
  const h = resizeAxis(
    { start: drag.startRect.left, extent: drag.startRect.width },
    { delta: pointer.clientX - drag.startX, dir: dirX },
    {
      limits: ctx.limits.width,
      viewport: ctx.vp.width,
      pad: ctx.limits.viewportPad,
    },
  );
  const v = resizeAxis(
    { start: drag.startRect.top, extent: drag.startRect.height },
    { delta: pointer.clientY - drag.startY, dir: dirY },
    {
      limits: ctx.limits.height,
      viewport: ctx.vp.height,
      pad: ctx.limits.viewportPad,
    },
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
    readonly viewport: number;
    readonly minSafe: number;
    readonly maxSafe: number;
    readonly centerOnOverflow: boolean;
  },
): number {
  const min = VIEWPORT_PAD_PX + bounds.minSafe;
  const max = bounds.viewport - VIEWPORT_PAD_PX - bounds.maxSafe - extent;
  if (max < min) {
    return bounds.centerOnOverflow
      ? Math.max(0, Math.round((bounds.viewport - extent) / 2))
      : min;
  }
  return Math.min(max, Math.max(min, desired));
}

export function resolveHeaderDragOffset(
  drag: ActiveHeaderDrag,
  clientX: number,
  clientY: number,
): SurfaceOffset {
  const vp = readViewportSize();
  const left = clampAxisPos(
    drag.startRect.left + (clientX - drag.startX),
    drag.startRect.width,
    { viewport: vp.width, minSafe: 0, maxSafe: 0, centerOnOverflow: true },
  );
  const top = clampAxisPos(
    drag.startRect.top + (clientY - drag.startY),
    drag.startRect.height,
    { viewport: vp.height, minSafe: 0, maxSafe: 0, centerOnOverflow: false },
  );
  return {
    x: Math.round(drag.startOffset.x + (left - drag.startRect.left)),
    y: Math.round(drag.startOffset.y + (top - drag.startRect.top)),
  };
}

export function computeClampAdjustment(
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
      centerOnOverflow: true,
    }) - rect.left;
  const dy =
    clampAxisPos(rect.top, rect.height, {
      viewport: vp.height,
      minSafe: safe.top,
      maxSafe: safe.bottom,
      centerOnOverflow: false,
    }) - rect.top;
  return Math.abs(dx) < 1 && Math.abs(dy) < 1
    ? null
    : { x: Math.round(dx), y: Math.round(dy) };
}

function shouldCollapseSheet(params: DragReleaseParams): boolean {
  const isBase = Boolean(params.tall) || params.detent === "fit";
  if (params.collapseTravel > 0 && params.finalHeight < COLLAPSE_HEIGHT_PX) {
    return true;
  }
  if (isBase && params.collapseTravel >= DISMISS_TRAVEL_PX) return true;
  if (params.collapseVelocity <= COLLAPSE_VELOCITY_PX_MS) return false;
  return (
    params.collapseTravel >=
    (isBase ? MIN_FLING_STEP_PX : MIN_FLING_COLLAPSE_PX)
  );
}

export function resolveDragRelease(
  params: DragReleaseParams,
): SheetDetent | "collapse" {
  if (shouldCollapseSheet(params)) return "collapse";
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

export function resolveSheetGeometry(
  vp: VisualViewportSnapshot,
  bottomPad: number | undefined,
): {
  readonly availHeight: number;
  readonly detentHeights: Readonly<Record<SheetDetent, number>>;
} {
  const safe = readSafeInsets();
  const topPad = Math.max(8, safe.top);
  let effectiveBottom = 0;
  if (!vp.narrow) {
    effectiveBottom = vp.keyboardOpen ? 8 : (bottomPad ?? 10 + safe.bottom);
  }
  const availHeight = Math.max(
    MIN_AVAIL_HEIGHT_PX,
    Math.round(vp.height - topPad - effectiveBottom),
  );
  const fitRatio =
    vp.height <= SHORT_VIEWPORT_MAX_PX || vp.keyboardOpen
      ? SHORT_FIT_RATIO
      : FIT_RATIO;
  const fit = Math.min(
    availHeight,
    Math.max(MIN_AVAIL_HEIGHT_PX, Math.round(vp.height * fitRatio)),
  );
  const expanded = Math.min(
    availHeight,
    Math.max(fit, Math.round(vp.height * EXPANDED_RATIO)),
  );
  return { availHeight, detentHeights: { fit, expanded } };
}

export function buildSheetStyle(opts: {
  readonly enabled: boolean;
  readonly tall: boolean;
  readonly detent: SheetDetent;
  readonly drag: SheetDragPreview | null;
  readonly detentHeights: Readonly<Record<SheetDetent, number>>;
  readonly availHeight: number;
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
    const cap = `min(${opts.detentHeights.expanded}px, ${maxCap})`;
    return { height: cap, maxHeight: cap };
  }
  return { maxHeight: `min(${opts.detentHeights.fit}px, ${maxCap})` };
}
