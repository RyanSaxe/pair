/**
 * Generic frame-seam tracking for centered host document frames.
 * When a host supplies `OverlayConfig.frameSelector`, this hook observes the
 * matched element's right edge at 1:1 frame cadence (handling CSS width drags,
 * viewport resizes, and late mounts) and decides with hysteresis whether a
 * vertical dock rail has room to clip its flat left edge onto the frame seam.
 */
import { useEffect, useState } from "react";
import {
  dockEdgeMargin,
  type DockCoord,
  type SafeInsets,
} from "./useDockPosition.ts";

export const FRAME_SEAM_ATTACH_GAP_PX = 12;
export const FRAME_SEAM_DETACH_GAP_PX = 4;
const FRAME_SEAM_DRAG_HIT_PX = 36;

export interface FrameSeamSnapshot {
  readonly right: number;
  readonly width: number;
  readonly rightSpace: number;
}

export interface FrameSeamState {
  readonly snapshot: FrameSeamSnapshot | null;
  /** True when the frame currently has room for a frame-seam rail. */
  readonly available: boolean;
  /** True when the dock should actively clip onto the frame's right seam. */
  readonly attached: boolean;
}

export function resolveFrameSeamAttached(opts: {
  readonly wasAttached: boolean;
  readonly snapshot: FrameSeamSnapshot | null;
  readonly railWidth: number;
}): boolean {
  if (!opts.snapshot) return false;
  const threshold = opts.wasAttached
    ? opts.railWidth + FRAME_SEAM_DETACH_GAP_PX
    : opts.railWidth + FRAME_SEAM_ATTACH_GAP_PX;
  return opts.snapshot.rightSpace >= threshold;
}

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
  return {
    x,
    y: Math.max(minY, Math.min(maxY, y)),
  };
}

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

function measureFrame(
  el: HTMLElement | null,
  viewportW: number,
): FrameSeamSnapshot | null {
  if (!el) return null;
  const rect = el.getBoundingClientRect();
  if (rect.width <= 0 || rect.height <= 0) return null;
  const right = Math.round(rect.right);
  return {
    right,
    width: Math.round(rect.width),
    rightSpace: Math.max(0, Math.round(viewportW - right)),
  };
}

function sameSnapshot(
  a: FrameSeamSnapshot | null,
  b: FrameSeamSnapshot | null,
): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  return (
    a.right === b.right && a.width === b.width && a.rightSpace === b.rightSpace
  );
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
    onSnapshot(measureFrame(el, window.innerWidth));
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
    attributeFilter: ["style", "data-page-full", "data-edge-drag"],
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

export function useFrameSeam(opts: {
  readonly frameSelector?: string;
  readonly observe: boolean;
  readonly enabled: boolean;
  readonly railWidth: number;
  readonly viewport: { readonly w: number; readonly h: number };
}): FrameSeamState {
  const { frameSelector, observe, enabled, railWidth, viewport } = opts;
  const [snapshot, setSnapshot] = useState<FrameSeamSnapshot | null>(() =>
    observe ? measureFrame(queryFrameElement(frameSelector), viewport.w) : null,
  );
  const [prevAttached, setPrevAttached] = useState<boolean>(() =>
    enabled && observe
      ? resolveFrameSeamAttached({
          wasAttached: false,
          snapshot: measureFrame(queryFrameElement(frameSelector), viewport.w),
          railWidth,
        })
      : false,
  );

  useEffect(() => {
    if (!frameSelector || !observe || typeof document === "undefined") {
      return undefined;
    }
    return subscribeFrameObservers(frameSelector, (nextSnap) => {
      setSnapshot((prev) => (sameSnapshot(prev, nextSnap) ? prev : nextSnap));
    });
  }, [frameSelector, observe]);

  const effectiveSnapshot = frameSelector && observe ? snapshot : null;
  const resolved = effectiveSnapshot
    ? {
        ...effectiveSnapshot,
        rightSpace: Math.max(
          0,
          Math.round(viewport.w - effectiveSnapshot.right),
        ),
      }
    : null;
  const available = resolveFrameSeamAttached({
    wasAttached: prevAttached,
    snapshot: resolved,
    railWidth,
  });
  const attached = enabled && available;
  if (attached !== prevAttached) {
    setPrevAttached(attached);
  }

  return {
    snapshot: resolved,
    available,
    attached,
  };
}
