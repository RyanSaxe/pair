import { useSyncExternalStore } from "react";
import {
  createFrameTask,
  createSingleTimer,
} from "./hooks/useDomPrimitives.ts";

/** Hardware safe-area insets, probed once per window size. */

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

function probeSafeInsets(vpKey: string): SafeInsets {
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

/** Turns raw window sizes, read by `viewport.ts`, into one normalized snapshot. */

export const XS_VIEWPORT_MAX_PX = 380;

export const NARROW_VIEWPORT_MAX_PX = 640;

export const COMPACT_WIDTH_MAX_PX = 768;

export const MEDIUM_WIDTH_MAX_PX = 840;

export const SHORT_VIEWPORT_MAX_PX = 460;

export const COMPACT_HEIGHT_MAX_PX = 620;

const KEYBOARD_OPEN_DELTA_PX = 100;

export type SurfaceMode = "floating" | "sheet";

export interface VisualViewportSnapshot {
  readonly top: number;
  readonly left: number;
  readonly width: number;
  readonly height: number;
  readonly keyboardOpen: boolean;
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

/** The window's own numbers; `viewport.ts` is the only module that reads them. */
interface RawViewport {
  readonly innerWidth: number;
  readonly innerHeight: number;
  readonly visual: VisualViewport | null;
}

function readLayoutDimensions(
  raw: RawViewport,
  coarse: boolean,
): {
  readonly layoutWidth: number;
  readonly layoutHeight: number;
} {
  const rawW = Math.max(1, Math.round(raw.innerWidth));
  const rawH = Math.max(1, Math.round(raw.innerHeight));
  if (coarse) {
    return { layoutWidth: rawW, layoutHeight: rawH };
  }
  const { clientWidth: clientW, clientHeight: clientH } =
    document.documentElement;
  return {
    layoutWidth: clientW > 0 ? Math.min(rawW, clientW) : rawW,
    layoutHeight: clientH > 0 ? Math.min(rawH, clientH) : rawH,
  };
}

function readVisualBox(
  raw: RawViewport,
  coarse: boolean,
  editableFocused: boolean,
) {
  const layout = readLayoutDimensions(raw, coarse);
  const vv = raw.visual;
  if (!vv) {
    return {
      ...layout,
      top: 0,
      left: 0,
      width: layout.layoutWidth,
      height: layout.layoutHeight,
      keyboardOpen: false,
    };
  }
  const zoomed = vv.scale > 1.01;
  const vvW = Math.max(1, Math.round(vv.width));
  const width = !coarse && !zoomed ? Math.min(vvW, layout.layoutWidth) : vvW;
  const height = Math.max(1, Math.round(vv.height));
  const rawTop = Math.max(0, Math.round(vv.offsetTop));
  // iOS Chrome (WKWebView) often shrinks `window.innerHeight` alongside
  // `visualViewport.height` while shifting `visualViewport.offsetTop` down to
  // keep the focused textarea above the keyboard. Never zero out `offsetTop`
  // while an editable input is focused or a keyboard delta is active.
  const keyboardOpen = isKeyboardViewportOpen({
    layoutHeight: layout.layoutHeight,
    height,
    rawTop,
    editableFocused,
    coarse,
  });
  const offset = zoomed || keyboardOpen || editableFocused;
  return {
    ...layout,
    top: offset ? rawTop : 0,
    left: offset ? Math.max(0, Math.round(vv.offsetLeft)) : 0,
    width,
    height,
    keyboardOpen,
  };
}

function measureVisualViewport(
  raw: RawViewport,
  editableFocused: boolean,
): VisualViewportSnapshot {
  const coarse = isCoarsePointer();
  const box = readVisualBox(raw, coarse, editableFocused);
  const narrow = box.width <= NARROW_VIEWPORT_MAX_PX;
  return {
    ...box,
    kb: Math.max(0, Math.round(box.layoutHeight - (box.top + box.height))),
    coarse,
    narrow,
    // Base short-viewport density on layout height so opening a portrait soft
    // keyboard never collapses header/composer padding mid-interaction.
    short: box.layoutHeight <= SHORT_VIEWPORT_MAX_PX,
    surfaceMode: !coarse && !narrow ? "floating" : "sheet",
  };
}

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
const settleLateTimer = createSingleTimer();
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

export function lockTapGeometry(): void {
  if (typeof window === "undefined") return;
  const { top, height, kb, keyboardOpen } =
    currentSnapshot ?? measureWindow(true);
  tapUnlockFrame.cancel();
  lockedTapGeometry = { top, height, kb, keyboardOpen };
  tapGeometryLockUntilMs = Date.now() + FOCUS_BLUR_GRACE_MS;
  tapLockTimer.start(releaseTapGeometryLock, FOCUS_BLUR_GRACE_MS + 16);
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
  lockTapGeometry();
}

function handleTapPointerEnd(): void {
  if (lockedTapGeometry !== null) tapUnlockFrame.schedule();
}

function scheduleSettledSync(): void {
  syncFrame.schedule();
  settleEarlyTimer.start(notifyIfChanged, 120);
  settleTimer.start(notifyIfChanged, 350);
}

function handleFocusIn(): void {
  blurGraceUntilMs = 0;
  settleLateTimer.clear();
  scheduleSettledSync();
}

function handleFocusOut(): void {
  // Hold the active-keyboard visualViewport offset briefly across pointerdown ->
  // blur -> click on mobile so tapping a row or tab while a search/composer
  // input is focused does not teleport the sheet out from under the tap.
  blurGraceUntilMs = Date.now() + FOCUS_BLUR_GRACE_MS;
  settleEarlyTimer.start(notifyIfChanged, 120);
  settleTimer.start(() => {
    blurGraceUntilMs = 0;
    notifyIfChanged();
  }, 350);
  // iOS Chrome WKWebView sometimes settles visualViewport late without
  // firing a trailing resize event after dismissing the soft keyboard.
  settleLateTimer.start(() => {
    blurGraceUntilMs = 0;
    notifyIfChanged();
  }, 650);
}

function attachGlobalListeners(): () => void {
  const abort = new AbortController();
  const passive = { passive: true, signal: abort.signal };
  const capture = { passive: true, capture: true, signal: abort.signal };
  const vv = window.visualViewport;
  document.addEventListener("visibilitychange", scheduleSettledSync, passive);
  window.addEventListener("pageshow", scheduleSettledSync, passive);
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
    settleLateTimer.clear();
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
