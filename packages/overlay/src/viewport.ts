/**
 * Single source of truth for browser visualViewport geometry and pointer
 * capability across the overlay. Drives CSS variables (`--vv-top`, `--vv-left`,
 * `--vv-w`, `--vv-h`, `--vv-kb`) and surface mode attributes on `.ov-root` via
 * one shared reference-counted listener set.
 */
import { useSyncExternalStore } from "react";
import { createFrameTask, createSingleTimer } from "./hooks/scheduling.ts";
import { probeSafeInsets, type SafeInsets, ZERO_INSETS } from "./safeInsets.ts";
import {
  isEditableElementFocused,
  measureVisualViewport,
  NARROW_VIEWPORT_MAX_PX,
  SSR_SNAPSHOT,
  type SurfaceMode,
  type VisualViewportSnapshot,
} from "./viewportMeasure.ts";

export {
  COMPACT_HEIGHT_MAX_PX,
  COMPACT_WIDTH_MAX_PX,
  isCoarsePointer,
  MEDIUM_WIDTH_MAX_PX,
  NARROW_VIEWPORT_MAX_PX,
  SHORT_VIEWPORT_MAX_PX,
  type SurfaceMode,
  type VisualViewportSnapshot,
  XS_VIEWPORT_MAX_PX,
} from "./viewportMeasure.ts";
export { type SafeInsets, ZERO_INSETS } from "./safeInsets.ts";

// lib/dom.ts imports this module, so its copy of the id cannot be used here.
const OVERLAY_HOST_ID = "__pair_overlay_host__";
const LANDSCAPE_MOBILE_MAX_HEIGHT_PX = 500;
const FOCUS_BLUR_GRACE_MS = 280;

type ViewportListener = (snapshot: VisualViewportSnapshot) => void;

type TapGeometry = Pick<
  VisualViewportSnapshot,
  "top" | "height" | "kb" | "keyboardOpen"
>;

const listeners = new Set<ViewportListener>();
let currentSnapshot: VisualViewportSnapshot | null = null;
let detachGlobal: (() => void) | null = null;
let blurGraceUntilMs = 0;
let tapGeometryLockUntilMs = 0;
let lockedTapGeometry: TapGeometry | null = null;

const isEditableFocusActive = (): boolean =>
  Date.now() < blurGraceUntilMs || isEditableElementFocused();

const measureWindow = (editableFocused: boolean): VisualViewportSnapshot =>
  measureVisualViewport(
    {
      innerWidth: window.innerWidth,
      innerHeight: window.innerHeight,
      visual: window.visualViewport,
    },
    editableFocused,
  );

function measure(): VisualViewportSnapshot {
  if (typeof window === "undefined") return SSR_SNAPSHOT;
  const next = measureWindow(isEditableFocusActive());
  return lockedTapGeometry !== null && Date.now() < tapGeometryLockUntilMs
    ? { ...next, ...lockedTapGeometry }
    : next;
}

const SNAPSHOT_FIELDS = [
  "top",
  "left",
  "width",
  "height",
  "layoutWidth",
  "layoutHeight",
  "kb",
  "keyboardOpen",
  "coarse",
] as const;

export function readVisualViewport(): VisualViewportSnapshot {
  const prev = currentSnapshot;
  const next = measure();
  if (prev && SNAPSHOT_FIELDS.every((field) => prev[field] === next[field])) {
    return prev;
  }
  currentSnapshot = next;
  return next;
}

function notifyIfChanged(): void {
  const prev = currentSnapshot;
  const next = readVisualViewport();
  if (next === prev) return;
  for (const listener of listeners) listener(next);
}

const syncFrame = createFrameTask(notifyIfChanged);
const settleEarlyTimer = createSingleTimer();
const settleTimer = createSingleTimer();
const tapUnlockFrame = createFrameTask(releaseTapGeometryLock);
const tapLockTimer = createSingleTimer();

function clearTapGeometryLock(): void {
  tapUnlockFrame.cancel();
  tapLockTimer.clear();
  tapGeometryLockUntilMs = 0;
  lockedTapGeometry = null;
}

function releaseTapGeometryLock(): void {
  clearTapGeometryLock();
  notifyIfChanged();
}

function isOverlayButtonPointerDown(event: PointerEvent): boolean {
  let hitButton = false;
  for (const node of event.composedPath()) {
    if (!(node instanceof Element)) continue;
    if (!hitButton && node.matches('button:not([disabled]), [role="button"]')) {
      hitButton = true;
    }
    if (node.id === OVERLAY_HOST_ID) return hitButton;
  }
  return false;
}

function handleTapPointerDown(event: PointerEvent): void {
  if (!isEditableFocusActive() || !isOverlayButtonPointerDown(event)) return;
  const { top, height, kb, keyboardOpen } =
    currentSnapshot ?? measureWindow(true);
  tapUnlockFrame.cancel();
  lockedTapGeometry = { top, height, kb, keyboardOpen };
  tapGeometryLockUntilMs = Date.now() + FOCUS_BLUR_GRACE_MS;
  tapLockTimer.start(releaseTapGeometryLock, FOCUS_BLUR_GRACE_MS + 16);
}

function handleTapPointerEnd(): void {
  if (lockedTapGeometry !== null) tapUnlockFrame.schedule();
}

function handleFocusIn(): void {
  blurGraceUntilMs = 0;
  syncFrame.schedule();
  settleEarlyTimer.start(notifyIfChanged, 120);
  settleTimer.start(notifyIfChanged, 360);
}

function handleFocusOut(): void {
  // Hold the active-keyboard visualViewport offset briefly across pointerdown ->
  // blur -> click on mobile so tapping a row or tab while a search/composer
  // input is focused does not teleport the sheet out from under the tap.
  blurGraceUntilMs = Date.now() + FOCUS_BLUR_GRACE_MS;
  settleEarlyTimer.clear();
  settleTimer.start(() => {
    blurGraceUntilMs = 0;
    notifyIfChanged();
  }, FOCUS_BLUR_GRACE_MS + 40);
}

function attachGlobalListeners(): () => void {
  const abort = new AbortController();
  const passive = { passive: true, signal: abort.signal };
  const capture = { passive: true, capture: true, signal: abort.signal };
  const vv = window.visualViewport;
  document.addEventListener("visibilitychange", syncFrame.schedule, passive);
  window.addEventListener("resize", notifyIfChanged, passive);
  for (const type of ["scroll", "orientationchange", "focus"]) {
    window.addEventListener(type, syncFrame.schedule, passive);
  }
  window.addEventListener("focusin", handleFocusIn, capture);
  window.addEventListener("focusout", handleFocusOut, capture);
  window.addEventListener("pointerdown", handleTapPointerDown, capture);
  window.addEventListener("pointerup", handleTapPointerEnd, capture);
  window.addEventListener("pointercancel", handleTapPointerEnd, capture);
  vv?.addEventListener("resize", notifyIfChanged, passive);
  vv?.addEventListener("scroll", notifyIfChanged, passive);
  window
    .matchMedia("(pointer: coarse)")
    .addEventListener("change", notifyIfChanged, passive);

  return (): void => {
    abort.abort();
    blurGraceUntilMs = 0;
    clearTapGeometryLock();
    syncFrame.cancel();
    settleEarlyTimer.clear();
    settleTimer.clear();
  };
}

export function subscribeVisualViewport(
  listener: ViewportListener,
): () => void {
  if (typeof window === "undefined") return () => {};
  listeners.add(listener);
  if (detachGlobal === null) {
    readVisualViewport();
    detachGlobal = attachGlobalListeners();
  }
  return (): void => {
    listeners.delete(listener);
    if (listeners.size === 0) {
      detachGlobal?.();
      detachGlobal = null;
    }
  };
}

export function useVisualViewport(): VisualViewportSnapshot {
  return useSyncExternalStore(
    subscribeVisualViewport,
    readVisualViewport,
    readVisualViewport,
  );
}

export function useVisualViewportSelect<T>(
  select: (snapshot: VisualViewportSnapshot) => T,
): T {
  return useSyncExternalStore(
    subscribeVisualViewport,
    () => select(readVisualViewport()),
    () => select(readVisualViewport()),
  );
}

/** Narrowest viewport where two revisions fit side by side. */
export const COMPARE_MIN_VIEWPORT_WIDTH = 900;

export const selectViewportWidth = (snap: VisualViewportSnapshot): number =>
  snap.width;

const selectSurfaceMode = (snap: VisualViewportSnapshot): SurfaceMode =>
  snap.surfaceMode;

export const useSurfaceMode = (): SurfaceMode =>
  useVisualViewportSelect(selectSurfaceMode);

export function readViewportSize(): {
  readonly width: number;
  readonly height: number;
} {
  const vp = readVisualViewport();
  return { width: vp.width, height: vp.height };
}

export function readLayoutViewportSize(): {
  readonly width: number;
  readonly height: number;
} {
  const vp = readVisualViewport();
  return { width: vp.layoutWidth, height: vp.layoutHeight };
}

export function readClassicScrollbarWidth(docEl: Element): number {
  if (typeof window === "undefined") return 0;
  return Math.max(0, window.innerWidth - docEl.clientWidth);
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

export function readSafeInsets(): SafeInsets {
  if (typeof document === "undefined" || !document.body) return ZERO_INSETS;
  return probeSafeInsets(
    `${Math.round(window.innerWidth)}x${Math.round(window.innerHeight)}`,
  );
}
