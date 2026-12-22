/**
 * Generic 4-edge frame-seam tracking for centered host document frames.
 * When a host supplies `OverlayConfig.frameSelector` (and optional `frameEdges`),
 * this hook observes the matched element's edges at 1:1 frame cadence (handling
 * CSS width drags, viewport resizes, and late mounts) and determines with
 * hysteresis which edges have outer gutter space to fuse the dock onto.
 */
import { useEffect, useState } from "react";
import type { OverlayFrameEdge } from "@ryansaxe/pair-protocol/overlay-types";
import {
  dockEdgeMargin,
  type DockCoord,
  type SafeInsets,
} from "./useDockPosition.ts";

export type FrameSeamEdge = OverlayFrameEdge;

export const DEFAULT_FRAME_SEAM_EDGES: readonly FrameSeamEdge[] = [
  "right",
  "left",
  "top",
  "bottom",
];

export const FRAME_SEAM_ATTACH_GAP_PX = 14;
export const FRAME_SEAM_DETACH_GAP_PX = 2;
const FRAME_SEAM_DRAG_HIT_PX = 36;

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
  /** Edges allowed by host config that currently have enough gutter room. */
  readonly availableEdges: readonly FrameSeamEdge[];
  /** True when the right seam (or any preferred edge) has room. */
  readonly available: boolean;
  /** Active fused edge when attached, or null when unattached. */
  readonly attachedEdge: FrameSeamEdge | null;
  /** True when the dock is actively fused onto a frame edge. */
  readonly attached: boolean;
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

/** Backwards-compatible right-edge helper. */
export function resolveFrameSeamAttached(opts: {
  readonly wasAttached: boolean;
  readonly snapshot: Pick<
    FrameSeamSnapshot,
    "right" | "width" | "rightSpace"
  > | null;
  readonly railWidth: number;
}): boolean {
  if (!opts.snapshot) return false;
  const threshold = opts.wasAttached
    ? opts.railWidth + FRAME_SEAM_DETACH_GAP_PX
    : opts.railWidth + FRAME_SEAM_ATTACH_GAP_PX;
  return opts.snapshot.rightSpace >= threshold;
}

function clampCoordRange(val: number, min: number, max: number): number {
  return Math.max(min, Math.min(Math.max(min, max), val));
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
      x: clampCoordRange(rawX, opts.safe.left, maxX),
      y: clampCoordRange(frameMidY, minY, maxY),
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
    x: clampCoordRange(frameMidX, minX, maxX),
    y: clampCoordRange(rawY, opts.safe.top, maxY),
  };
}

/** Backwards-compatible right-seam coordinate helper. */
export function computeFrameSeamCoord(opts: {
  readonly frameRight: number;
  readonly size: { readonly w: number; readonly h: number };
  readonly viewport: { readonly w: number; readonly h: number };
  readonly safe: SafeInsets;
}): DockCoord {
  const edge = dockEdgeMargin(opts.viewport.w);
  const bottomFlush = Math.max(0, opts.safe.domBottom ?? 0);
  const minY = Math.max(edge + opts.safe.top, opts.safe.top + 14);
  const maxY = Math.max(
    minY,
    opts.viewport.h - opts.size.h - Math.max(edge, bottomFlush + 12),
  );
  const y = Math.round((opts.viewport.h - opts.size.h) / 2);
  const maxX = Math.max(0, opts.viewport.w - opts.size.w - opts.safe.right);
  const x = Math.max(0, Math.min(maxX, Math.round(opts.frameRight) - 1));
  return { x, y: Math.max(minY, Math.min(maxY, y)) };
}

function verticalEdgeDragDistance(opts: {
  readonly edge: "left" | "right";
  readonly pointerX: number;
  readonly pointerY: number;
  readonly snapshot: FrameSeamSnapshot;
  readonly viewport: { readonly w: number; readonly h: number };
  readonly railWidth: number;
}): number | null {
  const { edge, pointerX, pointerY, snapshot, viewport, railWidth } = opts;
  const vis = visibleVerticalSlice(snapshot, viewport.h);
  const inBand =
    vis.height > 0 &&
    pointerY >= vis.top + vis.height * 0.12 &&
    pointerY <= vis.bottom - vis.height * 0.12;
  if (!inBand) return null;
  const center =
    edge === "right"
      ? snapshot.right + railWidth / 2
      : snapshot.left - railWidth / 2;
  const dist = Math.abs(pointerX - center);
  const wallDist = edge === "right" ? viewport.w - pointerX : pointerX;
  return dist <= FRAME_SEAM_DRAG_HIT_PX && dist < wallDist ? dist : null;
}

function horizontalEdgeDragDistance(opts: {
  readonly edge: "top" | "bottom";
  readonly pointerX: number;
  readonly pointerY: number;
  readonly snapshot: FrameSeamSnapshot;
  readonly viewport: { readonly w: number; readonly h: number };
  readonly barHeight: number;
}): number | null {
  const { edge, pointerX, pointerY, snapshot, viewport, barHeight } = opts;
  const inBand =
    pointerX >= snapshot.left + snapshot.width * 0.12 &&
    pointerX <= snapshot.right - snapshot.width * 0.12;
  if (!inBand) return null;
  const center =
    edge === "bottom"
      ? snapshot.bottom + barHeight / 2
      : snapshot.top - barHeight / 2;
  const dist = Math.abs(pointerY - center);
  const wallDist = edge === "bottom" ? viewport.h - pointerY : pointerY;
  return dist <= FRAME_SEAM_DRAG_HIT_PX && dist < wallDist ? dist : null;
}

function edgeDragDistance(opts: {
  readonly edge: FrameSeamEdge;
  readonly pointerX: number;
  readonly pointerY: number;
  readonly snapshot: FrameSeamSnapshot;
  readonly viewport: { readonly w: number; readonly h: number };
  readonly railWidth: number;
  readonly barHeight: number;
}): number | null {
  if (opts.edge === "right" || opts.edge === "left") {
    return verticalEdgeDragDistance({ ...opts, edge: opts.edge });
  }
  return horizontalEdgeDragDistance({ ...opts, edge: opts.edge });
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
    const dist = edgeDragDistance({ ...opts, edge });
    if (dist !== null && dist < bestDist) {
      bestDist = dist;
      bestEdge = edge;
    }
  }
  return bestEdge;
}

/** Backwards-compatible right-edge pointer check. */
export function isPointerNearFrameSeam(opts: {
  readonly pointerX: number;
  readonly pointerY: number;
  readonly frameRight: number;
  readonly viewport: { readonly w: number; readonly h: number };
  readonly railWidth: number;
}): boolean {
  const seamCenterX = opts.frameRight + opts.railWidth / 2;
  const distToSeam = Math.abs(opts.pointerX - seamCenterX);
  const distToRightWall = Math.abs(opts.viewport.w - opts.pointerX);
  const withinVerticalBand =
    opts.pointerY >= opts.viewport.h * 0.12 &&
    opts.pointerY <= opts.viewport.h * 0.88;
  return (
    withinVerticalBand &&
    distToSeam <= FRAME_SEAM_DRAG_HIT_PX &&
    distToSeam < distToRightWall
  );
}

function queryFrameElement(selector: string | undefined): HTMLElement | null {
  if (!selector || typeof document === "undefined") return null;
  try {
    const el = document.querySelector(selector);
    return el instanceof HTMLElement ? el : null;
  } catch {
    return null;
  }
}

function readOpaqueSurfaceBg(el: HTMLElement): string | null {
  if (typeof window === "undefined") return null;
  const bg = window.getComputedStyle(el).backgroundColor;
  if (!bg || bg === "transparent" || bg === "rgba(0, 0, 0, 0)") return null;
  return bg;
}

function readVisibleBorderColor(el: HTMLElement): string | null {
  if (typeof window === "undefined") return null;
  const style = window.getComputedStyle(el);
  const sides = [
    [style.borderRightWidth, style.borderRightColor],
    [style.borderLeftWidth, style.borderLeftColor],
    [style.borderTopWidth, style.borderTopColor],
    [style.borderBottomWidth, style.borderBottomColor],
  ] as const;
  for (const [width, color] of sides) {
    if (
      parseFloat(width) > 0 &&
      color &&
      color !== "transparent" &&
      color !== "rgba(0, 0, 0, 0)"
    ) {
      return color;
    }
  }
  return null;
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
    surfaceBg: readOpaqueSurfaceBg(el),
    surfaceBorder: readVisibleBorderColor(el),
  };
}

const SNAPSHOT_KEYS: ReadonlyArray<keyof FrameSeamSnapshot> = [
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
];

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
    const clientW = document.documentElement?.clientWidth ?? 0;
    const viewportW =
      clientW > 0 ? Math.min(window.innerWidth, clientW) : window.innerWidth;
    onSnapshot(measureFrame(el, viewportW, window.innerHeight));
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
  if (document.body) {
    bodyObserver?.observe(document.body, { childList: true });
  }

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

function recomputeSpaces(
  snap: FrameSeamSnapshot,
  viewport: { readonly w: number; readonly h: number },
): FrameSeamSnapshot {
  return {
    ...snap,
    leftSpace: Math.max(0, snap.left),
    rightSpace: Math.max(0, Math.round(viewport.w - snap.right)),
    topSpace: Math.max(0, snap.top),
    bottomSpace: Math.max(0, Math.round(viewport.h - snap.bottom)),
  };
}

function computeAvailableEdges(opts: {
  readonly snapshot: FrameSeamSnapshot | null;
  readonly frameEdges: readonly FrameSeamEdge[];
  readonly prevEdge: FrameSeamEdge | null;
  readonly railWidth: number;
  readonly barHeight: number;
}): readonly FrameSeamEdge[] {
  if (!opts.snapshot) return [];
  const out: FrameSeamEdge[] = [];
  for (const edge of opts.frameEdges) {
    const barThickness =
      edge === "left" || edge === "right" ? opts.railWidth : opts.barHeight;
    if (
      resolveFrameSeamEdgeAvailable({
        edge,
        wasAttached: opts.prevEdge === edge,
        snapshot: opts.snapshot,
        barThickness,
      })
    ) {
      out.push(edge);
    }
  }
  return out;
}

export function useFrameSeam(opts: {
  readonly frameSelector?: string;
  readonly frameEdges?: readonly FrameSeamEdge[];
  readonly preferredEdge: FrameSeamEdge | null;
  readonly observe: boolean;
  readonly enabled: boolean;
  readonly railWidth: number;
  readonly barHeight: number;
  readonly viewport: { readonly w: number; readonly h: number };
}): FrameSeamState {
  const {
    frameSelector,
    frameEdges = DEFAULT_FRAME_SEAM_EDGES,
    preferredEdge,
    observe,
    enabled,
    railWidth,
    barHeight,
    viewport,
  } = opts;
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

  const resolved =
    frameSelector && observe && snapshot
      ? recomputeSpaces(snapshot, viewport)
      : null;
  const availableEdges = computeAvailableEdges({
    snapshot: resolved,
    frameEdges,
    prevEdge,
    railWidth,
    barHeight,
  });
  const attachedEdge =
    enabled && preferredEdge && availableEdges.includes(preferredEdge)
      ? preferredEdge
      : null;
  if (attachedEdge !== prevEdge) {
    setPrevEdge(attachedEdge);
  }

  return {
    snapshot: resolved,
    availableEdges,
    available: availableEdges.length > 0,
    attachedEdge,
    attached: attachedEdge !== null,
  };
}
