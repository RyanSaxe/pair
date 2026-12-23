/**
 * Single canonical Dock placement model (`DockSlot` + `FrameSeamEdge` + `folded`).
 * Owns all 12 perimeter viewport edge slots, 4-edge frame-seam geometry,
 * orientation/edge derivation, dock size estimates, and per-artifact fold state.
 */
import { useCallback, useEffect, useRef, useState } from "react";
import type {
  OverlayCompactSlot,
  OverlayDockSlot,
  OverlayFrameEdge,
  OverlayStatusSlot,
} from "@ryansaxe/pair-protocol/overlay-types";
import {
  isCoarsePointer,
  isShortLandscapeTouchViewport,
  readLayoutViewportSize,
  readVisualViewport,
} from "../viewport.ts";
import { readStorageJson, writeStorageJson } from "./storage.ts";

export type DockSlot = OverlayDockSlot;
export type StatusSlot = OverlayStatusSlot;
export type CompactSlot = OverlayCompactSlot;
export type FrameSeamEdge = OverlayFrameEdge;
export type DockEdge = "top" | "right" | "left" | "bottom";
export type DockEdgeFlush = DockEdge | "none";
export type DockOrientation = "vertical" | "horizontal";

export interface DockCoord {
  x: number;
  y: number;
}

export interface SafeInsets {
  top: number;
  right: number;
  bottom: number;
  left: number;
  /** Host-page fixed/sticky bottom bar height (excludes hardware safe-area inset). */
  domBottom?: number;
}

export const ZERO_INSETS: SafeInsets = {
  top: 0,
  right: 0,
  bottom: 0,
  left: 0,
  domBottom: 0,
};

export interface DockSlotMeta {
  readonly id: DockSlot;
  readonly edge: DockEdge;
  readonly label: string;
  readonly shortLabel: string;
  readonly orientation: DockOrientation;
}

export interface FrameSeamSnapshot {
  readonly left: number;
  readonly right: number;
  readonly top: number;
  readonly bottom: number;
  readonly width: number;
  readonly height: number;
  readonly leftSpace: number;
  readonly rightSpace: number;
  readonly topSpace: number;
  readonly bottomSpace: number;
  readonly surfaceBg: string | null;
  readonly surfaceBorder?: string | null;
}

export interface FrameSeamState {
  readonly snapshot: FrameSeamSnapshot | null;
  readonly availableEdges: readonly FrameSeamEdge[];
  readonly available: boolean;
  readonly attachedEdge: FrameSeamEdge | null;
  readonly attached: boolean;
}

export interface FrameSeamSnapTarget {
  readonly snapshot: FrameSeamSnapshot;
  readonly availableEdges: readonly FrameSeamEdge[];
  readonly railWidth: number;
  readonly barHeight: number;
}

export interface DockPlacement {
  readonly slot: DockSlot;
  readonly seamEdge: FrameSeamEdge | null;
  readonly edge: DockEdge;
  readonly orientation: DockOrientation;
  readonly slotKey: string;
}

export const DOCK_SLOTS: readonly DockSlot[] = [
  "tl",
  "tc",
  "tr",
  "lt",
  "lm",
  "lb",
  "rt",
  "rm",
  "rb",
  "bl",
  "bc",
  "br",
];

export const STATUS_SLOTS: readonly StatusSlot[] = [
  "tl",
  "tc",
  "tr",
  "bl",
  "bc",
  "br",
];

export const DEFAULT_FRAME_SEAM_EDGES: readonly FrameSeamEdge[] = [
  "right",
  "left",
  "top",
  "bottom",
];

export const FRAME_SEAM_ATTACH_GAP_PX = 14;
export const FRAME_SEAM_DETACH_GAP_PX = 2;
const FRAME_SEAM_DRAG_HIT_PX = 36;
const MOBILE_BREAKPOINT_PX = 640;
const VERTICAL_DOCK_MIN_TOUCH_HEIGHT_PX = 420;
const TOP_SLOT_CLEARANCE_PX = 56;
const BOTTOM_SLOT_RAIL_PAD_PX = 20;

const DESKTOP_FOLDED_RAIL_SIZE = { w: 27, h: 48 };
const DESKTOP_FOLDED_BAR_SIZE = { w: 80, h: 26 };
const DESKTOP_RAIL_SIZE = { w: 44, h: 382 };
const DESKTOP_BAR_SIZE = { w: 344, h: 40 };
const TOUCH_FOLDED_SIZE = { w: 96, h: 28 };
const TOUCH_RAIL_SIZE = { w: 54, h: 312 };
const TOUCH_BAR_SIZE = { w: 368, h: 44 };

function slotMeta(opts: {
  id: DockSlot;
  edge: DockEdge;
  label: string;
  shortLabel: string;
}): DockSlotMeta {
  return {
    ...opts,
    orientation:
      opts.edge === "left" || opts.edge === "right" ? "vertical" : "horizontal",
  };
}

export const DOCK_SLOT_META: Readonly<Record<DockSlot, DockSlotMeta>> = {
  tl: slotMeta({
    id: "tl",
    edge: "top",
    label: "Top · Left",
    shortLabel: "Top left",
  }),
  tc: slotMeta({
    id: "tc",
    edge: "top",
    label: "Top · Center",
    shortLabel: "Top center",
  }),
  tr: slotMeta({
    id: "tr",
    edge: "top",
    label: "Top · Right",
    shortLabel: "Top right",
  }),
  lt: slotMeta({
    id: "lt",
    edge: "left",
    label: "Left · Top",
    shortLabel: "Left top",
  }),
  lm: slotMeta({
    id: "lm",
    edge: "left",
    label: "Left · Middle",
    shortLabel: "Left middle",
  }),
  lb: slotMeta({
    id: "lb",
    edge: "left",
    label: "Left · Bottom",
    shortLabel: "Left bottom",
  }),
  rt: slotMeta({
    id: "rt",
    edge: "right",
    label: "Right · Top",
    shortLabel: "Right top",
  }),
  rm: slotMeta({
    id: "rm",
    edge: "right",
    label: "Right · Middle",
    shortLabel: "Right middle",
  }),
  rb: slotMeta({
    id: "rb",
    edge: "right",
    label: "Right · Bottom",
    shortLabel: "Right bottom",
  }),
  bl: slotMeta({
    id: "bl",
    edge: "bottom",
    label: "Bottom · Left",
    shortLabel: "Bottom left",
  }),
  bc: slotMeta({
    id: "bc",
    edge: "bottom",
    label: "Bottom · Center",
    shortLabel: "Bottom center",
  }),
  br: slotMeta({
    id: "br",
    edge: "bottom",
    label: "Bottom · Right",
    shortLabel: "Bottom right",
  }),
};

export function isDockSlot(raw: unknown): raw is DockSlot {
  return typeof raw === "string" && raw in DOCK_SLOT_META;
}

export function isStatusSlot(raw: unknown): raw is StatusSlot {
  return (
    raw === "tl" ||
    raw === "tc" ||
    raw === "tr" ||
    raw === "bl" ||
    raw === "bc" ||
    raw === "br"
  );
}

export function isCompactSlot(raw: unknown): raw is CompactSlot {
  return raw === "tc" || raw === "bc";
}

export function edgeOfSlot(slot: DockSlot): DockEdge {
  return DOCK_SLOT_META[slot].edge;
}

export function orientationOfSlot(slot: DockSlot): DockOrientation {
  return DOCK_SLOT_META[slot].orientation;
}

export function slotToFrameSeamEdge(
  slot: DockSlot,
  explicit: boolean,
): FrameSeamEdge | null {
  if (!explicit) return "right";
  if (slot === "rm") return "right";
  if (slot === "lm") return "left";
  if (slot === "tc") return "top";
  if (slot === "bc") return "bottom";
  return null;
}

export function frameSeamEdgeToSlot(edge: FrameSeamEdge): DockSlot {
  if (edge === "left") return "lm";
  if (edge === "top") return "tc";
  if (edge === "bottom") return "bc";
  return "rm";
}

export function frameSeamEdgeToFlush(edge: FrameSeamEdge): DockEdgeFlush {
  if (edge === "right") return "left";
  if (edge === "left") return "right";
  if (edge === "top") return "bottom";
  return "top";
}

export function frameSeamEdgeToOrientation(
  edge: FrameSeamEdge,
): DockOrientation {
  return edge === "left" || edge === "right" ? "vertical" : "horizontal";
}

function isTooShortForVerticalTouchRail(viewportHeight?: number): boolean {
  if (typeof window === "undefined" || !isCoarsePointer()) return false;
  const vv = readVisualViewport();
  const baseH = viewportHeight ?? vv.height;
  const h = vv.keyboardOpen ? Math.max(baseH, vv.layoutHeight) : baseH;
  return h <= VERTICAL_DOCK_MIN_TOUCH_HEIGHT_PX;
}

export function isCoarseOrNarrowHorizontalOnly(
  viewportWidth?: number,
  viewportHeight?: number,
): boolean {
  const width =
    viewportWidth ??
    (typeof window === "undefined"
      ? MOBILE_BREAKPOINT_PX + 1
      : readVisualViewport().width);
  return (
    width <= MOBILE_BREAKPOINT_PX ||
    isTooShortForVerticalTouchRail(viewportHeight)
  );
}

export function resolveEffectiveDockSlot(
  slot: DockSlot,
  viewportWidth?: number,
  viewportHeight?: number,
): DockSlot {
  if (!isCoarseOrNarrowHorizontalOnly(viewportWidth, viewportHeight)) {
    return slot;
  }
  return edgeOfSlot(slot) === "top" ? "tc" : "bc";
}

export function dockEdgeMargin(vw?: number): number {
  const width = vw ?? readLayoutViewportSize().width;
  if (width <= 360) return 6;
  if (width <= 480 || isShortLandscapeTouchViewport()) return 8;
  return 14;
}

function fullBleedBarWidth(): number | null {
  if (typeof window === "undefined") return null;
  const vpWidth = readLayoutViewportSize().width;
  return vpWidth <= MOBILE_BREAKPOINT_PX ? Math.round(vpWidth) : null;
}

export function estimateDockSize(
  orientation: DockOrientation,
  folded: boolean,
  compact = false,
): { w: number; h: number } {
  const isRail = orientation === "vertical";
  if (folded) {
    if (compact) return TOUCH_FOLDED_SIZE;
    return isRail ? DESKTOP_FOLDED_RAIL_SIZE : DESKTOP_FOLDED_BAR_SIZE;
  }
  const bleedW = isRail ? null : fullBleedBarWidth();
  if (bleedW !== null) return { w: bleedW, h: 48 };
  if (!compact) return isRail ? DESKTOP_RAIL_SIZE : DESKTOP_BAR_SIZE;
  return isRail ? TOUCH_RAIL_SIZE : TOUCH_BAR_SIZE;
}

export function readSafeInsets(): SafeInsets {
  if (typeof document === "undefined" || !document.body) return ZERO_INSETS;
  const probe = document.createElement("div");
  probe.setAttribute("data-pair-safe-probe", "true");
  probe.style.cssText =
    "position:fixed;top:0;left:0;width:0;height:0;visibility:hidden;pointer-events:none;" +
    "padding:env(safe-area-inset-top,0px) env(safe-area-inset-right,0px) " +
    "env(safe-area-inset-bottom,0px) env(safe-area-inset-left,0px);";
  document.body.append(probe);
  const cs = window.getComputedStyle(probe);
  const insets: SafeInsets = {
    top: Number.parseFloat(cs.paddingTop) || 0,
    right: Number.parseFloat(cs.paddingRight) || 0,
    bottom: Number.parseFloat(cs.paddingBottom) || 0,
    left: Number.parseFloat(cs.paddingLeft) || 0,
  };
  probe.remove();
  return insets;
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
  const vp = options.viewport ?? {
    w: readLayoutViewportSize().width,
    h: readLayoutViewportSize().height,
  };
  const edge = dockEdgeMargin(vp.w);
  const edgeX = options.flushX ? 0 : edge;
  const minX = edgeX + safe.left;
  const maxX = Math.max(minX, vp.w - size.w - edgeX - safe.right);
  const minY = edge + safe.top;
  const bottomFloor = edge + (safe.domBottom ?? safe.bottom);
  const maxY = Math.max(minY, vp.h - size.h - bottomFloor);
  return {
    x: Math.round(Math.max(minX, Math.min(maxX, coord.x))),
    y: Math.round(Math.max(minY, Math.min(maxY, coord.y))),
  };
}

function clampRange(val: number, min: number, max: number): number {
  return Math.max(min, Math.min(Math.max(min, max), val));
}

function computeHorizontalSlotCoord(opts: {
  readonly slot: DockSlot;
  readonly edge: "top" | "bottom";
  readonly size: { readonly w: number; readonly h: number };
  readonly viewport: { readonly w: number; readonly h: number };
  readonly safe: SafeInsets;
  readonly marginBase: number;
  readonly bottomFlush: number;
}): DockCoord {
  const { slot, edge, size, viewport, safe, marginBase, bottomFlush } = opts;
  const fullBleed = size.w >= viewport.w - safe.left - safe.right - 2;
  const margin = fullBleed ? 0 : marginBase;
  const minX = margin + safe.left;
  const maxX = Math.max(minX, viewport.w - size.w - margin - safe.right);
  let x = fullBleed ? safe.left : Math.round((viewport.w - size.w) / 2);
  if (!fullBleed) {
    if (slot === "bl" || slot === "tl") x = minX;
    else if (slot === "br" || slot === "tr") x = maxX;
  }
  const y =
    edge === "top"
      ? Math.max(0, safe.top)
      : Math.max(margin + safe.top, viewport.h - size.h - bottomFlush);
  return { x: Math.round(clampRange(x, minX, maxX)), y: Math.round(y) };
}

export function computeSlotCoord(input: {
  readonly slot: DockSlot;
  readonly size: { readonly w: number; readonly h: number };
  readonly viewport: { readonly w: number; readonly h: number };
  readonly safe?: SafeInsets;
}): DockCoord {
  const safe = input.safe ?? ZERO_INSETS;
  const { w: vw, h: vh } = input.viewport;
  const { w, h } = input.size;
  const marginBase = dockEdgeMargin(vw);
  const bottomFlush = Math.max(0, safe.domBottom ?? 0);
  const meta = DOCK_SLOT_META[input.slot];

  if (meta.edge === "bottom" || meta.edge === "top") {
    return computeHorizontalSlotCoord({
      slot: input.slot,
      edge: meta.edge,
      size: input.size,
      viewport: input.viewport,
      safe,
      marginBase,
      bottomFlush,
    });
  }

  const x = meta.edge === "right" ? vw - w - safe.right : safe.left;
  const minY = Math.max(marginBase + safe.top, safe.top + 14);
  const maxY = Math.max(minY, vh - h - Math.max(marginBase, bottomFlush + 12));
  let y = Math.round((vh - h) / 2);
  if (input.slot === "rt" || input.slot === "lt") {
    y = safe.top + TOP_SLOT_CLEARANCE_PX;
  } else if (input.slot === "rb" || input.slot === "lb") {
    y = vh - h - Math.max(BOTTOM_SLOT_RAIL_PAD_PX, bottomFlush + 16);
  }
  return {
    x: Math.round(Math.max(0, x)),
    y: Math.round(clampRange(y, minY, maxY)),
  };
}

const SLOT_ANCHOR_FACTORS: Readonly<
  Record<DockSlot, { readonly fx: number; readonly fy: number }>
> = {
  tl: { fx: 0.2, fy: 0 },
  tc: { fx: 0.5, fy: 0 },
  tr: { fx: 0.8, fy: 0 },
  lt: { fx: 0, fy: 0.2 },
  lm: { fx: 0, fy: 0.5 },
  lb: { fx: 0, fy: 0.8 },
  rt: { fx: 1, fy: 0.2 },
  rm: { fx: 1, fy: 0.5 },
  rb: { fx: 1, fy: 0.8 },
  bl: { fx: 0.2, fy: 1 },
  bc: { fx: 0.5, fy: 1 },
  br: { fx: 0.8, fy: 1 },
};

export function resolveNearestDockSlot(input: {
  readonly pointerX: number;
  readonly pointerY: number;
  readonly viewport: { readonly w: number; readonly h: number };
  readonly allowVertical: boolean;
}): DockSlot {
  const { pointerX, pointerY, viewport, allowVertical } = input;
  if (!allowVertical) return pointerY < viewport.h * 0.45 ? "tc" : "bc";
  let best: DockSlot = "rm";
  let bestDist = Number.POSITIVE_INFINITY;
  for (const slot of DOCK_SLOTS) {
    const { fx, fy } = SLOT_ANCHOR_FACTORS[slot];
    const dist = Math.hypot(
      pointerX - viewport.w * fx,
      pointerY - viewport.h * fy,
    );
    if (dist < bestDist) {
      bestDist = dist;
      best = slot;
    }
  }
  return best;
}

export function resolveFrameSeamEdgeSpace(
  snapshot: FrameSeamSnapshot,
  edge: FrameSeamEdge,
): number {
  if (edge === "left") return snapshot.leftSpace;
  if (edge === "right") return snapshot.rightSpace;
  if (edge === "top") return snapshot.topSpace;
  return snapshot.bottomSpace;
}

export function resolveFrameSeamEdgeAvailable(opts: {
  readonly edge: FrameSeamEdge;
  readonly wasAttached: boolean;
  readonly snapshot: FrameSeamSnapshot | null;
  readonly barThickness: number;
}): boolean {
  if (!opts.snapshot) return false;
  const gap = opts.wasAttached
    ? FRAME_SEAM_DETACH_GAP_PX
    : FRAME_SEAM_ATTACH_GAP_PX;
  return (
    resolveFrameSeamEdgeSpace(opts.snapshot, opts.edge) >=
    opts.barThickness + gap
  );
}

function visibleVerticalSlice(
  snapshot: Pick<FrameSeamSnapshot, "top" | "bottom">,
  viewportH: number,
): { readonly top: number; readonly bottom: number; readonly height: number } {
  const top = Math.max(0, snapshot.top);
  const bottom = Math.min(viewportH, snapshot.bottom);
  return { top, bottom, height: Math.max(0, bottom - top) };
}

export function computeFrameSeamCoordForEdge(opts: {
  readonly edge: FrameSeamEdge;
  readonly snapshot: FrameSeamSnapshot;
  readonly size: { readonly w: number; readonly h: number };
  readonly viewport: { readonly w: number; readonly h: number };
  readonly safe: SafeInsets;
}): DockCoord {
  const edgePad = dockEdgeMargin(opts.viewport.w);
  const bottomFlush = Math.max(0, opts.safe.domBottom ?? 0);
  if (opts.edge === "right" || opts.edge === "left") {
    const minY = Math.max(edgePad + opts.safe.top, opts.safe.top + 14);
    const maxY =
      opts.viewport.h - opts.size.h - Math.max(edgePad, bottomFlush + 12);
    const vis = visibleVerticalSlice(opts.snapshot, opts.viewport.h);
    const frameMidY = Math.round(
      vis.height > 0
        ? vis.top + (vis.height - opts.size.h) / 2
        : (opts.viewport.h - opts.size.h) / 2,
    );
    const rawX =
      opts.edge === "right"
        ? Math.round(opts.snapshot.right) - 1
        : Math.round(opts.snapshot.left) - opts.size.w + 1;
    const maxX = Math.max(0, opts.viewport.w - opts.size.w - opts.safe.right);
    return {
      x: clampRange(rawX, opts.safe.left, maxX),
      y: clampRange(frameMidY, minY, maxY),
    };
  }
  const minX = Math.max(edgePad + opts.safe.left, opts.safe.left + 12);
  const maxX =
    opts.viewport.w - opts.size.w - Math.max(edgePad, opts.safe.right);
  const frameMidX = Math.round(
    opts.snapshot.left + (opts.snapshot.width - opts.size.w) / 2,
  );
  const rawY =
    opts.edge === "bottom"
      ? Math.round(opts.snapshot.bottom) - 1
      : Math.round(opts.snapshot.top) - opts.size.h + 1;
  const maxY = Math.max(0, opts.viewport.h - opts.size.h - bottomFlush);
  return {
    x: clampRange(frameMidX, minX, maxX),
    y: clampRange(rawY, opts.safe.top, maxY),
  };
}

function withinDragBand(val: number, start: number, span: number): boolean {
  return span > 0 && val >= start + span * 0.12 && val <= start + span * 0.88;
}

function seamHitDist(
  pointer: number,
  center: number,
  wall: number,
): number | null {
  const dist = Math.abs(pointer - center);
  return dist <= FRAME_SEAM_DRAG_HIT_PX && dist < wall ? dist : null;
}

function seamEdgeDragDist(
  edge: FrameSeamEdge,
  opts: {
    readonly pointerX: number;
    readonly pointerY: number;
    readonly snapshot: FrameSeamSnapshot;
    readonly viewport: { readonly w: number; readonly h: number };
    readonly railWidth: number;
    readonly barHeight: number;
  },
): number | null {
  const { pointerX, pointerY, snapshot, viewport, railWidth, barHeight } = opts;
  if (edge === "right" || edge === "left") {
    const vis = visibleVerticalSlice(snapshot, viewport.h);
    if (!withinDragBand(pointerY, vis.top, vis.height)) return null;
    const center =
      edge === "right"
        ? snapshot.right + railWidth / 2
        : snapshot.left - railWidth / 2;
    return seamHitDist(
      pointerX,
      center,
      edge === "right" ? viewport.w - pointerX : pointerX,
    );
  }
  if (!withinDragBand(pointerX, snapshot.left, snapshot.width)) return null;
  const center =
    edge === "bottom"
      ? snapshot.bottom + barHeight / 2
      : snapshot.top - barHeight / 2;
  return seamHitDist(
    pointerY,
    center,
    edge === "bottom" ? viewport.h - pointerY : pointerY,
  );
}

export function findNearestFrameSeamEdge(opts: {
  readonly pointerX: number;
  readonly pointerY: number;
  readonly snapshot: FrameSeamSnapshot;
  readonly availableEdges: readonly FrameSeamEdge[];
  readonly viewport: { readonly w: number; readonly h: number };
  readonly railWidth: number;
  readonly barHeight: number;
}): FrameSeamEdge | null {
  let bestEdge: FrameSeamEdge | null = null;
  let bestDist = Infinity;
  for (const edge of opts.availableEdges) {
    const dist = seamEdgeDragDist(edge, opts);
    if (dist !== null && dist < bestDist) {
      bestDist = dist;
      bestEdge = edge;
    }
  }
  return bestEdge;
}

export function resolveDockPlacement(opts: {
  readonly seamEdge: FrameSeamEdge | null;
  readonly effectiveSlot: DockSlot;
}): DockPlacement {
  if (opts.seamEdge) {
    return {
      slot: frameSeamEdgeToSlot(opts.seamEdge),
      seamEdge: opts.seamEdge,
      edge: opts.seamEdge,
      orientation: frameSeamEdgeToOrientation(opts.seamEdge),
      slotKey: `frame-seam-${opts.seamEdge}`,
    };
  }
  return {
    slot: opts.effectiveSlot,
    seamEdge: null,
    edge: edgeOfSlot(opts.effectiveSlot),
    orientation: orientationOfSlot(opts.effectiveSlot),
    slotKey: opts.effectiveSlot,
  };
}

export function resolveDockEdgeFlushState(opts: {
  readonly dragging: boolean;
  readonly seamEdge: FrameSeamEdge | null;
  readonly effectiveSlot: DockSlot;
}): DockEdgeFlush {
  if (opts.dragging) return "none";
  if (opts.seamEdge) return frameSeamEdgeToFlush(opts.seamEdge);
  return edgeOfSlot(opts.effectiveSlot);
}

export function resolveDockTargetCoord(opts: {
  readonly seamEdge: FrameSeamEdge | null;
  readonly seamSnapshot: FrameSeamSnapshot | null;
  readonly effectiveSlot: DockSlot;
  readonly size: { readonly w: number; readonly h: number };
  readonly viewport: { readonly w: number; readonly h: number };
  readonly safe: SafeInsets;
}): DockCoord {
  if (opts.seamEdge && opts.seamSnapshot) {
    return computeFrameSeamCoordForEdge({
      edge: opts.seamEdge,
      snapshot: opts.seamSnapshot,
      size: opts.size,
      viewport: opts.viewport,
      safe: opts.safe,
    });
  }
  return computeSlotCoord({
    slot: opts.effectiveSlot,
    size: opts.size,
    viewport: opts.viewport,
    safe: opts.safe,
  });
}

export interface DockTranslateOptions {
  readonly coord: DockCoord;
  readonly orientation: DockOrientation;
  readonly slot: DockSlot;
  readonly edgeFlush: DockEdgeFlush;
  readonly frameSeamAttached: boolean;
  readonly size: { readonly w: number; readonly h: number };
  readonly safe: SafeInsets;
  readonly viewport: { readonly w: number; readonly h: number };
}

export function resolveDockAnchorOffsets(opts: DockTranslateOptions): {
  readonly rightOffset: number | undefined;
  readonly bottomOffset: number | undefined;
} {
  const rightOffset =
    !opts.frameSeamAttached &&
    opts.orientation === "vertical" &&
    opts.edgeFlush === "right"
      ? Math.max(0, Math.round(opts.safe.right))
      : undefined;

  let bottomOffset: number | undefined;
  if (
    !opts.frameSeamAttached &&
    opts.orientation === "horizontal" &&
    edgeOfSlot(opts.slot) === "bottom"
  ) {
    if (opts.edgeFlush === "bottom") {
      bottomOffset = Math.max(0, opts.safe.domBottom ?? 0);
    } else {
      const floor =
        dockEdgeMargin(opts.viewport.w) +
        (opts.safe.domBottom ?? opts.safe.bottom);
      bottomOffset = Math.max(
        floor,
        Math.round(opts.viewport.h - (opts.coord.y + opts.size.h)),
      );
    }
  }
  return { rightOffset, bottomOffset };
}

const EDGE_CLEARANCE_PROXIMITY_PX = 40;

export function resolveDockClearancePx(opts: {
  readonly orientation: DockOrientation;
  readonly coord: DockCoord;
  readonly size: { readonly w: number; readonly h: number };
  readonly expandedBarHeight?: number;
  readonly viewport: { readonly w: number; readonly h: number };
  readonly frameSeamAttached?: boolean;
}): {
  readonly rightPx: number;
  readonly leftPx: number;
  readonly topPx: number;
  readonly bottomPx: number;
} {
  let rightPx = 0;
  let leftPx = 0;
  let topPx = 0;
  let bottomPx = 0;
  if (opts.orientation === "vertical" && !opts.frameSeamAttached) {
    const rightGap = opts.viewport.w - (opts.coord.x + opts.size.w);
    if (rightGap <= EDGE_CLEARANCE_PROXIMITY_PX) {
      rightPx = Math.min(
        opts.size.w + 24,
        Math.max(opts.size.w + 8, Math.round(opts.viewport.w - opts.coord.x)),
      );
    } else if (opts.coord.x <= EDGE_CLEARANCE_PROXIMITY_PX) {
      leftPx = Math.min(
        opts.size.w + 24,
        Math.max(opts.size.w + 8, Math.round(opts.coord.x + opts.size.w)),
      );
    }
  } else if (opts.orientation === "horizontal") {
    const steadyH = Math.max(
      opts.size.h,
      opts.expandedBarHeight ?? opts.size.h,
    );
    const bottomGap = opts.viewport.h - (opts.coord.y + opts.size.h);
    if (bottomGap <= EDGE_CLEARANCE_PROXIMITY_PX) {
      bottomPx = Math.min(
        steadyH + 24,
        Math.max(0, Math.round(bottomGap + steadyH)),
      );
    } else if (opts.coord.y <= EDGE_CLEARANCE_PROXIMITY_PX) {
      topPx = Math.min(
        steadyH + 24,
        Math.max(0, Math.round(opts.coord.y + steadyH)),
      );
    }
  }
  return { rightPx, leftPx, topPx, bottomPx };
}

function readStoredFolded(artifactId: string): boolean {
  const parsed = readStorageJson("local", `pair-mcp:dock:${artifactId}`);
  return typeof parsed === "object" && parsed !== null
    ? Reflect.get(parsed, "folded") === true
    : false;
}

export function useDockFolded(artifactId: string): {
  readonly folded: boolean;
  readonly toggleFolded: () => void;
} {
  const [folded, setFolded] = useState<boolean>(() =>
    readStoredFolded(artifactId),
  );
  const idRef = useRef(artifactId);
  useEffect(() => {
    idRef.current = artifactId;
  });
  const toggleFolded = useCallback((): void => {
    setFolded((prev) => {
      const next = !prev;
      writeStorageJson("local", `pair-mcp:dock:${idRef.current}`, {
        folded: next,
      });
      return next;
    });
  }, []);
  return { folded, toggleFolded };
}
