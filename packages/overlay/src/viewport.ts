/**
 * Single source of truth for browser visualViewport geometry and pointer
 * capability across the overlay. Drives CSS variables (`--vv-top`, `--vv-left`,
 * `--vv-w`, `--vv-h`, `--vv-kb`) and surface mode attributes on `.ov-root` via
 * one shared reference-counted listener set.
 */
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useState,
  type RefObject,
} from "react";
import { OVERLAY_HOST_ID } from "./chromeIgnore.ts";

export const XS_VIEWPORT_MAX_PX = 380;
export const NARROW_VIEWPORT_MAX_PX = 640;
export const COMPACT_WIDTH_MAX_PX = 768;
export const MEDIUM_WIDTH_MAX_PX = 840;
export const SHORT_VIEWPORT_MAX_PX = 460;
export const COMPACT_HEIGHT_MAX_PX = 620;
export const LANDSCAPE_MOBILE_MAX_HEIGHT_PX = 500;
const KEYBOARD_OPEN_DELTA_PX = 100;
const FOCUS_BLUR_GRACE_MS = 280;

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

const NON_TEXT_INPUT_TYPES = new Set([
  "button",
  "checkbox",
  "color",
  "file",
  "hidden",
  "image",
  "radio",
  "range",
  "reset",
  "submit",
]);

function deepActiveElement(): Element | null {
  if (typeof document === "undefined") return null;
  let active: Element | null = document.activeElement;
  while (active?.shadowRoot?.activeElement) {
    active = active.shadowRoot.activeElement;
  }
  return active;
}

function isEditableElementFocused(): boolean {
  const active = deepActiveElement();
  if (!active) return false;
  if (active.tagName === "TEXTAREA") return true;
  if (active.tagName === "INPUT") {
    const type = (active.getAttribute("type") ?? "text").toLowerCase();
    return !NON_TEXT_INPUT_TYPES.has(type);
  }
  return active instanceof HTMLElement && active.isContentEditable;
}

function isKeyboardViewportOpen(raw: {
  readonly layoutHeight: number;
  readonly height: number;
  readonly rawTop: number;
  readonly editableFocused: boolean;
  readonly coarse: boolean;
}): boolean {
  const delta = raw.layoutHeight - raw.height;
  if (delta > KEYBOARD_OPEN_DELTA_PX) return true;
  if (!raw.editableFocused || !raw.coarse) return false;
  return raw.rawTop > 0 || delta > 40;
}

function normalizeVisualViewportOffsets(raw: {
  readonly layoutWidth: number;
  readonly layoutHeight: number;
  readonly width: number;
  readonly height: number;
  readonly offsetTop: number;
  readonly offsetLeft: number;
  readonly scale?: number;
  readonly editableFocused?: boolean;
  readonly coarse?: boolean;
}): {
  readonly top: number;
  readonly left: number;
  readonly keyboardOpen: boolean;
} {
  const zoomed = (raw.scale ?? 1) > 1.01;
  const rawTop = Math.max(0, Math.round(raw.offsetTop));
  const rawLeft = Math.max(0, Math.round(raw.offsetLeft));
  const editableFocused = raw.editableFocused ?? false;
  // iOS Chrome (WKWebView) often shrinks `window.innerHeight` alongside
  // `visualViewport.height` while shifting `visualViewport.offsetTop` down to
  // keep the focused textarea above the keyboard. Never zero out `offsetTop`
  // while an editable input is focused or a keyboard delta is active.
  const keyboardOpen = isKeyboardViewportOpen({
    layoutHeight: raw.layoutHeight,
    height: raw.height,
    rawTop,
    editableFocused,
    coarse: raw.coarse ?? false,
  });
  if (!zoomed && !keyboardOpen && !editableFocused) {
    return { top: 0, left: 0, keyboardOpen: false };
  }
  return { top: rawTop, left: rawLeft, keyboardOpen };
}

function readLayoutDimensions(coarse: boolean): {
  readonly layoutWidth: number;
  readonly layoutHeight: number;
} {
  const rawW = Math.max(1, Math.round(window.innerWidth));
  const rawH = Math.max(1, Math.round(window.innerHeight));
  if (coarse || typeof document === "undefined") {
    return { layoutWidth: rawW, layoutHeight: rawH };
  }
  const clientW = document.documentElement?.clientWidth ?? 0;
  const clientH = document.documentElement?.clientHeight ?? 0;
  return {
    layoutWidth: clientW > 0 ? Math.min(rawW, clientW) : rawW,
    layoutHeight: clientH > 0 ? Math.min(rawH, clientH) : rawH,
  };
}

function readRawVisualMetrics(coarse: boolean): {
  layoutWidth: number;
  layoutHeight: number;
  top: number;
  left: number;
  width: number;
  height: number;
  keyboardOpen: boolean;
} {
  const { layoutWidth, layoutHeight } = readLayoutDimensions(coarse);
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
  const zoomed = (vv.scale ?? 1) > 1.01;
  const vvW = Math.max(1, Math.round(vv.width));
  const vvH = Math.max(1, Math.round(vv.height));
  const width = !coarse && !zoomed ? Math.min(vvW, layoutWidth) : vvW;
  const height = vvH;
  const { top, left, keyboardOpen } = normalizeVisualViewportOffsets({
    layoutWidth,
    layoutHeight,
    width,
    height,
    offsetTop: vv.offsetTop,
    offsetLeft: vv.offsetLeft,
    scale: vv.scale,
    editableFocused: isEditableFocusActive(),
    coarse,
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

function measureRawVisualViewport(): VisualViewportSnapshot {
  if (typeof window === "undefined") return SSR_SNAPSHOT;
  const coarse = isCoarsePointer();
  const raw = readRawVisualMetrics(coarse);
  const kb = Math.max(0, Math.round(raw.layoutHeight - (raw.top + raw.height)));
  const narrow = raw.width <= NARROW_VIEWPORT_MAX_PX;
  // Base short-viewport density on layout height so opening a portrait soft
  // keyboard never collapses header/composer padding mid-interaction.
  const short = raw.layoutHeight <= SHORT_VIEWPORT_MAX_PX;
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

function measureVisualViewport(): VisualViewportSnapshot {
  const next = measureRawVisualViewport();
  if (lockedTapGeometry !== null && Date.now() < tapGeometryLockUntilMs) {
    return {
      ...next,
      top: lockedTapGeometry.top,
      height: lockedTapGeometry.height,
      kb: lockedTapGeometry.kb,
      keyboardOpen: lockedTapGeometry.keyboardOpen,
    };
  }
  return next;
}

function snapshotKey(snap: VisualViewportSnapshot): string {
  return `${snap.top}:${snap.left}:${snap.width}:${snap.height}:${snap.layoutWidth}:${snap.layoutHeight}:${snap.kb}:${snap.keyboardOpen ? 1 : 0}:${snap.coarse ? 1 : 0}`;
}

type ViewportListener = (snapshot: VisualViewportSnapshot) => void;

interface LockedTapGeometry {
  readonly top: number;
  readonly height: number;
  readonly kb: number;
  readonly keyboardOpen: boolean;
}

const listeners = new Set<ViewportListener>();
let currentSnapshot: VisualViewportSnapshot | null = null;
let currentSnapshotKey = "";
let detachGlobal: (() => void) | null = null;
let rafId: number | null = null;
let settleEarlyTimerId: number | null = null;
let settleTimerId: number | null = null;
let blurGraceUntilMs = 0;
let tapGeometryLockUntilMs = 0;
let lockedTapGeometry: LockedTapGeometry | null = null;
let tapUnlockRafId: number | null = null;
let tapLockTimerId: number | null = null;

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

function clearTapGeometryTimers(): void {
  if (typeof window === "undefined") return;
  if (tapUnlockRafId !== null) {
    window.cancelAnimationFrame(tapUnlockRafId);
    tapUnlockRafId = null;
  }
  if (tapLockTimerId !== null) {
    window.clearTimeout(tapLockTimerId);
    tapLockTimerId = null;
  }
}

function releaseTapGeometryLock(): void {
  clearTapGeometryTimers();
  tapGeometryLockUntilMs = 0;
  lockedTapGeometry = null;
  notifyIfChanged();
}

function handleTapPointerDown(event: PointerEvent): void {
  if (!isEditableFocusActive() || !isOverlayButtonPointerDown(event)) return;
  const stable = currentSnapshot ?? measureRawVisualViewport();
  clearTapGeometryTimers();
  lockedTapGeometry = {
    top: stable.top,
    height: stable.height,
    kb: stable.kb,
    keyboardOpen: stable.keyboardOpen,
  };
  tapGeometryLockUntilMs = Date.now() + FOCUS_BLUR_GRACE_MS;
  if (typeof window !== "undefined") {
    tapLockTimerId = window.setTimeout(
      releaseTapGeometryLock,
      FOCUS_BLUR_GRACE_MS + 16,
    );
  }
}

function handleTapPointerEnd(): void {
  if (lockedTapGeometry === null || typeof window === "undefined") return;
  if (tapUnlockRafId !== null) return;
  tapUnlockRafId = window.requestAnimationFrame(() => {
    tapUnlockRafId = null;
    releaseTapGeometryLock();
  });
}

function isEditableFocusActive(): boolean {
  if (isEditableElementFocused()) return true;
  return Date.now() < blurGraceUntilMs;
}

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
  if (settleEarlyTimerId !== null) window.clearTimeout(settleEarlyTimerId);
  if (settleTimerId !== null) window.clearTimeout(settleTimerId);
  settleEarlyTimerId = window.setTimeout(() => {
    settleEarlyTimerId = null;
    notifyIfChanged();
  }, 120);
  settleTimerId = window.setTimeout(() => {
    settleTimerId = null;
    notifyIfChanged();
  }, 360);
}

function handleFocusIn(): void {
  blurGraceUntilMs = 0;
  scheduleKeyboardSettle();
}

function handleFocusOut(): void {
  // Hold the active-keyboard visualViewport offset briefly across pointerdown ->
  // blur -> click on mobile so tapping a row or tab while a search/composer
  // input is focused does not teleport the sheet out from under the tap.
  blurGraceUntilMs = Date.now() + FOCUS_BLUR_GRACE_MS;
  if (typeof window === "undefined") return;
  if (settleEarlyTimerId !== null) window.clearTimeout(settleEarlyTimerId);
  if (settleTimerId !== null) window.clearTimeout(settleTimerId);
  settleTimerId = window.setTimeout(() => {
    settleTimerId = null;
    blurGraceUntilMs = 0;
    notifyIfChanged();
  }, FOCUS_BLUR_GRACE_MS + 40);
}

function attachDocumentSync(): () => void {
  if (typeof document === "undefined") return () => undefined;
  document.addEventListener("visibilitychange", scheduleSync, {
    passive: true,
  });
  return (): void => {
    document.removeEventListener("visibilitychange", scheduleSync);
  };
}

function attachGlobalListeners(): () => void {
  const vv = window.visualViewport;
  const coarseMql =
    typeof window.matchMedia === "function"
      ? window.matchMedia("(pointer: coarse)")
      : null;
  const detachDoc = attachDocumentSync();

  window.addEventListener("resize", notifyIfChanged, { passive: true });
  window.addEventListener("scroll", scheduleSync, { passive: true });
  window.addEventListener("orientationchange", scheduleSync, { passive: true });
  window.addEventListener("focus", scheduleSync, { passive: true });
  window.addEventListener("focusin", handleFocusIn, true);
  window.addEventListener("focusout", handleFocusOut, true);
  window.addEventListener("pointerdown", handleTapPointerDown, {
    passive: true,
    capture: true,
  });
  window.addEventListener("pointerup", handleTapPointerEnd, {
    passive: true,
    capture: true,
  });
  window.addEventListener("pointercancel", handleTapPointerEnd, {
    passive: true,
    capture: true,
  });
  vv?.addEventListener("resize", notifyIfChanged, { passive: true });
  vv?.addEventListener("scroll", notifyIfChanged, { passive: true });
  coarseMql?.addEventListener("change", notifyIfChanged);

  return (): void => {
    blurGraceUntilMs = 0;
    clearTapGeometryTimers();
    tapGeometryLockUntilMs = 0;
    lockedTapGeometry = null;
    detachDoc();
    if (rafId !== null) {
      window.cancelAnimationFrame(rafId);
      rafId = null;
    }
    if (settleEarlyTimerId !== null) {
      window.clearTimeout(settleEarlyTimerId);
      settleEarlyTimerId = null;
    }
    if (settleTimerId !== null) {
      window.clearTimeout(settleTimerId);
      settleTimerId = null;
    }
    window.removeEventListener("resize", notifyIfChanged);
    window.removeEventListener("scroll", scheduleSync);
    window.removeEventListener("orientationchange", scheduleSync);
    window.removeEventListener("focus", scheduleSync);
    window.removeEventListener("focusin", handleFocusIn, true);
    window.removeEventListener("focusout", handleFocusOut, true);
    window.removeEventListener("pointerdown", handleTapPointerDown, true);
    window.removeEventListener("pointerup", handleTapPointerEnd, true);
    window.removeEventListener("pointercancel", handleTapPointerEnd, true);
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
  el.dataset.vvXs = snap.width <= XS_VIEWPORT_MAX_PX ? "true" : "false";
  el.dataset.vvNarrow = snap.narrow ? "true" : "false";
  el.dataset.vvCompactW = snap.width <= COMPACT_WIDTH_MAX_PX ? "true" : "false";
  el.dataset.vvMediumW = snap.width <= MEDIUM_WIDTH_MAX_PX ? "true" : "false";
  el.dataset.vvShort = snap.short ? "true" : "false";
  el.dataset.vvCompactH =
    snap.height <= COMPACT_HEIGHT_MAX_PX ? "true" : "false";
  el.dataset.vvKb = snap.keyboardOpen ? "true" : "false";
  el.dataset.surfaceMode = snap.surfaceMode;
}

/**
 * Keeps `.ov-root`'s CSS custom properties (`--vv-*`) and geometry mode data
 * attributes synchronized with the live visualViewport without triggering
 * React re-renders on every pan frame.
 */
export function useSyncVisualViewportVars<T extends HTMLElement>(
  rootRef: RefObject<T | null>,
): (el: T | null) => void {
  const bindRef = useCallback(
    (el: T | null): void => {
      rootRef.current = el;
      if (el) writeVisualViewportVars(el, readVisualViewport());
    },
    [rootRef],
  );
  useLayoutEffect(() => {
    const sync = (snap: VisualViewportSnapshot): void => {
      const el = rootRef.current;
      if (el) writeVisualViewportVars(el, snap);
    };
    sync(readVisualViewport());
    return subscribeVisualViewport(sync);
  }, [rootRef]);
  return bindRef;
}

export function readVisualBox(): VisualBox {
  return readVisualViewport();
}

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

let cachedSafeInsets: SafeInsets | null = null;
let cachedSafeInsetsKey = "";

export function readSafeInsets(): SafeInsets {
  if (typeof document === "undefined" || !document.body) return ZERO_INSETS;
  const vpKey = `${Math.round(window.innerWidth)}x${Math.round(window.innerHeight)}`;
  if (cachedSafeInsets && cachedSafeInsetsKey === vpKey) {
    return cachedSafeInsets;
  }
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
  cachedSafeInsets = insets;
  cachedSafeInsetsKey = vpKey;
  return insets;
}

export function capturePointer(el: Element | null, pointerId: number): boolean {
  if (!el) return false;
  try {
    el.setPointerCapture(pointerId);
    return true;
  } catch {
    return false;
  }
}

export function releasePointer(el: Element | null, pointerId: number): void {
  if (!el) return;
  try {
    if (el.hasPointerCapture(pointerId)) {
      el.releasePointerCapture(pointerId);
    }
  } catch {
    // Capture may already have been released by the browser
  }
}

export function isCompactViewport(
  breakpoint = NARROW_VIEWPORT_MAX_PX,
): boolean {
  if (typeof window === "undefined") return false;
  const vp = readVisualViewport();
  return vp.width <= breakpoint || vp.coarse;
}
