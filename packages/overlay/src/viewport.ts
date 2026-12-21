/**
 * Single source of truth for browser visualViewport geometry and pointer
 * capability across the overlay. Drives CSS variables (`--vv-top`, `--vv-left`,
 * `--vv-w`, `--vv-h`, `--vv-kb`) and surface mode attributes on `.ov-root` via
 * one shared reference-counted listener set.
 */
import { useEffect, useState, type RefObject } from "react";

export const NARROW_VIEWPORT_MAX_PX = 640;
export const SHORT_VIEWPORT_MAX_PX = 460;
export const LANDSCAPE_MOBILE_MAX_HEIGHT_PX = 500;
const KEYBOARD_OPEN_DELTA_PX = 100;

export type SurfaceMode = "floating" | "sheet";

export interface VisualBox {
  readonly top: number;
  readonly left: number;
  readonly width: number;
  readonly height: number;
  readonly keyboardOpen: boolean;
}

export interface VisualViewportSnapshot extends VisualBox {
  readonly layoutWidth: number;
  readonly layoutHeight: number;
  readonly kb: number;
  readonly coarse: boolean;
  readonly narrow: boolean;
  readonly short: boolean;
  readonly surfaceMode: SurfaceMode;
}

const SSR_SNAPSHOT: VisualViewportSnapshot = {
  top: 0,
  left: 0,
  width: 1280,
  height: 800,
  layoutWidth: 1280,
  layoutHeight: 800,
  kb: 0,
  keyboardOpen: false,
  coarse: false,
  narrow: false,
  short: false,
  surfaceMode: "floating",
};

export function isCoarsePointer(): boolean {
  return (
    typeof window !== "undefined" &&
    typeof window.matchMedia === "function" &&
    window.matchMedia("(pointer: coarse)").matches
  );
}

export function normalizeVisualViewportOffsets(raw: {
  readonly layoutWidth: number;
  readonly layoutHeight: number;
  readonly width: number;
  readonly height: number;
  readonly offsetTop: number;
  readonly offsetLeft: number;
  readonly scale?: number;
}): {
  readonly top: number;
  readonly left: number;
  readonly keyboardOpen: boolean;
} {
  const keyboardOpen = raw.layoutHeight - raw.height > KEYBOARD_OPEN_DELTA_PX;
  const zoomed = (raw.scale ?? 1) > 1.01;
  if (!zoomed && !keyboardOpen) {
    return { top: 0, left: 0, keyboardOpen };
  }
  const rawTop = Math.max(0, Math.round(raw.offsetTop));
  const rawLeft = Math.max(0, Math.round(raw.offsetLeft));
  if (zoomed) {
    return { top: rawTop, left: rawLeft, keyboardOpen };
  }
  const maxTop = Math.max(0, raw.layoutHeight - raw.height);
  const maxLeft = Math.max(0, raw.layoutWidth - raw.width);
  return {
    top: Math.min(rawTop, maxTop),
    left: Math.min(rawLeft, maxLeft),
    keyboardOpen,
  };
}

function readRawVisualMetrics(): {
  layoutWidth: number;
  layoutHeight: number;
  top: number;
  left: number;
  width: number;
  height: number;
  keyboardOpen: boolean;
} {
  const layoutWidth = Math.max(1, Math.round(window.innerWidth));
  const layoutHeight = Math.max(1, Math.round(window.innerHeight));
  const vv = window.visualViewport;
  if (!vv) {
    return {
      layoutWidth,
      layoutHeight,
      top: 0,
      left: 0,
      width: layoutWidth,
      height: layoutHeight,
      keyboardOpen: false,
    };
  }
  const width = Math.max(1, Math.round(vv.width));
  const height = Math.max(1, Math.round(vv.height));
  const { top, left, keyboardOpen } = normalizeVisualViewportOffsets({
    layoutWidth,
    layoutHeight,
    width,
    height,
    offsetTop: vv.offsetTop,
    offsetLeft: vv.offsetLeft,
    scale: vv.scale,
  });
  return {
    layoutWidth,
    layoutHeight,
    top,
    left,
    width,
    height,
    keyboardOpen,
  };
}

function measureVisualViewport(): VisualViewportSnapshot {
  if (typeof window === "undefined") return SSR_SNAPSHOT;
  const raw = readRawVisualMetrics();
  const kb = Math.max(0, Math.round(raw.layoutHeight - (raw.top + raw.height)));
  const coarse = isCoarsePointer();
  const narrow = raw.width <= NARROW_VIEWPORT_MAX_PX;
  const short = raw.height <= SHORT_VIEWPORT_MAX_PX;
  const surfaceMode: SurfaceMode = !coarse && !narrow ? "floating" : "sheet";
  return {
    ...raw,
    kb,
    coarse,
    narrow,
    short,
    surfaceMode,
  };
}

function snapshotKey(snap: VisualViewportSnapshot): string {
  return `${snap.top}:${snap.left}:${snap.width}:${snap.height}:${snap.layoutWidth}:${snap.layoutHeight}:${snap.kb}:${snap.keyboardOpen ? 1 : 0}:${snap.coarse ? 1 : 0}`;
}

type ViewportListener = (snapshot: VisualViewportSnapshot) => void;

const listeners = new Set<ViewportListener>();
let currentSnapshot: VisualViewportSnapshot | null = null;
let currentSnapshotKey = "";
let detachGlobal: (() => void) | null = null;
let rafId: number | null = null;
let settleTimerId: number | null = null;

function notifyIfChanged(): void {
  const next = measureVisualViewport();
  const key = snapshotKey(next);
  if (currentSnapshot && key === currentSnapshotKey) return;
  currentSnapshot = next;
  currentSnapshotKey = key;
  for (const listener of listeners) {
    listener(next);
  }
}

function scheduleSync(): void {
  if (typeof window === "undefined") return;
  if (rafId !== null) return;
  rafId = window.requestAnimationFrame(() => {
    rafId = null;
    notifyIfChanged();
  });
}

function scheduleKeyboardSettle(): void {
  scheduleSync();
  if (typeof window === "undefined") return;
  if (settleTimerId !== null) window.clearTimeout(settleTimerId);
  settleTimerId = window.setTimeout(() => {
    settleTimerId = null;
    notifyIfChanged();
  }, 350);
}

function attachGlobalListeners(): () => void {
  const vv = window.visualViewport;
  const coarseMql =
    typeof window.matchMedia === "function"
      ? window.matchMedia("(pointer: coarse)")
      : null;

  window.addEventListener("resize", notifyIfChanged, { passive: true });
  window.addEventListener("scroll", scheduleSync, { passive: true });
  window.addEventListener("orientationchange", scheduleSync, { passive: true });
  window.addEventListener("focusout", scheduleKeyboardSettle, true);
  vv?.addEventListener("resize", notifyIfChanged, { passive: true });
  vv?.addEventListener("scroll", notifyIfChanged, { passive: true });
  coarseMql?.addEventListener("change", notifyIfChanged);

  return (): void => {
    if (rafId !== null) {
      window.cancelAnimationFrame(rafId);
      rafId = null;
    }
    if (settleTimerId !== null) {
      window.clearTimeout(settleTimerId);
      settleTimerId = null;
    }
    window.removeEventListener("resize", notifyIfChanged);
    window.removeEventListener("scroll", scheduleSync);
    window.removeEventListener("orientationchange", scheduleSync);
    window.removeEventListener("focusout", scheduleKeyboardSettle, true);
    vv?.removeEventListener("resize", notifyIfChanged);
    vv?.removeEventListener("scroll", notifyIfChanged);
    coarseMql?.removeEventListener("change", notifyIfChanged);
  };
}

export function readVisualViewport(): VisualViewportSnapshot {
  const next = measureVisualViewport();
  const key = snapshotKey(next);
  if (currentSnapshot && key === currentSnapshotKey) {
    return currentSnapshot;
  }
  currentSnapshot = next;
  currentSnapshotKey = key;
  return next;
}

export function subscribeVisualViewport(
  listener: ViewportListener,
): () => void {
  if (typeof window === "undefined") return () => {};
  listeners.add(listener);
  if (detachGlobal === null) {
    currentSnapshot = measureVisualViewport();
    currentSnapshotKey = snapshotKey(currentSnapshot);
    detachGlobal = attachGlobalListeners();
  }
  return (): void => {
    listeners.delete(listener);
    if (listeners.size === 0 && detachGlobal !== null) {
      detachGlobal();
      detachGlobal = null;
    }
  };
}

export function useVisualViewport(): VisualViewportSnapshot {
  const [snap, setSnap] = useState<VisualViewportSnapshot>(readVisualViewport);

  useEffect(() => {
    const apply = (next: VisualViewportSnapshot): void => {
      setSnap((prev) =>
        snapshotKey(prev) === snapshotKey(next) ? prev : next,
      );
    };
    apply(readVisualViewport());
    return subscribeVisualViewport(apply);
  }, []);

  return snap;
}

export function useVisualViewportSelect<T>(
  select: (snapshot: VisualViewportSnapshot) => T,
): T {
  const [value, setValue] = useState<T>(() => select(readVisualViewport()));

  useEffect(() => {
    const apply = (nextSnap: VisualViewportSnapshot): void => {
      const next = select(nextSnap);
      setValue((prev) => (Object.is(prev, next) ? prev : next));
    };
    apply(readVisualViewport());
    return subscribeVisualViewport(apply);
  }, [select]);

  return value;
}

function writeVisualViewportVars(
  el: HTMLElement,
  snap: VisualViewportSnapshot,
): void {
  el.style.setProperty("--vv-top", `${snap.top}px`);
  el.style.setProperty("--vv-left", `${snap.left}px`);
  el.style.setProperty("--vv-w", `${snap.width}px`);
  el.style.setProperty("--vv-h", `${snap.height}px`);
  el.style.setProperty("--vv-kb", `${snap.kb}px`);
  el.dataset.vvCoarse = snap.coarse ? "true" : "false";
  el.dataset.vvNarrow = snap.narrow ? "true" : "false";
  el.dataset.vvShort = snap.short ? "true" : "false";
  el.dataset.vvKb = snap.keyboardOpen ? "true" : "false";
  el.dataset.surfaceMode = snap.surfaceMode;
}

/**
 * Keeps `.ov-root`'s CSS custom properties (`--vv-*`) and geometry mode data
 * attributes synchronized with the live visualViewport without triggering
 * React re-renders on every pan frame.
 */
export function useSyncVisualViewportVars(
  rootRef: RefObject<HTMLElement | null>,
): void {
  useEffect(() => {
    const sync = (snap: VisualViewportSnapshot): void => {
      const el = rootRef.current;
      if (el) writeVisualViewportVars(el, snap);
    };
    sync(readVisualViewport());
    return subscribeVisualViewport(sync);
  }, [rootRef]);
}

export function readVisualBox(): VisualBox {
  return readVisualViewport();
}

export function isShortLandscapeTouchViewport(
  viewportHeight?: number,
): boolean {
  if (typeof window === "undefined") return false;
  const vp = readVisualViewport();
  const height = viewportHeight ?? vp.height;
  return height <= LANDSCAPE_MOBILE_MAX_HEIGHT_PX && vp.coarse;
}

export function isCompactViewport(
  breakpoint = NARROW_VIEWPORT_MAX_PX,
): boolean {
  if (typeof window === "undefined") return false;
  const vp = readVisualViewport();
  return vp.width <= breakpoint || vp.coarse;
}
