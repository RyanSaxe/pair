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
const KEYBOARD_SINGLE_JUMP_PX = 80;
export const KEYBOARD_INSET_ANIM_MS = 280;

export type SurfaceMode = "floating" | "sheet";
export type KeyboardPhase = "closed" | "opening" | "open" | "closing";

export interface KeyboardState {
  readonly phase: KeyboardPhase;
  readonly inset: number;
  readonly transitionMs: number;
  readonly stepping: boolean;
}

export const INITIAL_KEYBOARD_STATE: KeyboardState = {
  phase: "closed",
  inset: 0,
  transitionMs: 0,
  stepping: false,
};

export type KeyboardAction =
  | {
      readonly type: "sample";
      readonly keyboardOpen: boolean;
      readonly rawInset: number;
    }
  | { readonly type: "settle" };

function settleKeyboardState(prev: KeyboardState): KeyboardState {
  if (prev.phase === "opening") {
    return {
      phase: "open",
      inset: prev.inset,
      transitionMs: 0,
      stepping: false,
    };
  }
  return prev.phase === "closing" ? INITIAL_KEYBOARD_STATE : prev;
}

function samplePositiveKeyboardInset(
  prev: KeyboardState,
  nextInset: number,
): KeyboardState {
  if (prev.inset === 0 && nextInset > KEYBOARD_SINGLE_JUMP_PX) {
    return {
      phase: "opening",
      inset: nextInset,
      transitionMs: KEYBOARD_INSET_ANIM_MS,
      stepping: false,
    };
  }
  return {
    phase: "open",
    inset: nextInset,
    transitionMs: 0,
    stepping: prev.stepping || prev.phase === "opening" || prev.inset === 0,
  };
}

function sampleKeyboardInset(
  prev: KeyboardState,
  nextInset: number,
): KeyboardState {
  if (nextInset === prev.inset) {
    return nextInset === 0 && prev.phase === "open"
      ? INITIAL_KEYBOARD_STATE
      : prev;
  }
  if (nextInset > 0) return samplePositiveKeyboardInset(prev, nextInset);
  const singleJumpClose =
    !prev.stepping &&
    prev.phase !== "closed" &&
    prev.inset > KEYBOARD_SINGLE_JUMP_PX;
  return singleJumpClose
    ? {
        phase: "closing",
        inset: 0,
        transitionMs: KEYBOARD_INSET_ANIM_MS,
        stepping: false,
      }
    : INITIAL_KEYBOARD_STATE;
}

export function reduceKeyboardState(
  prev: KeyboardState,
  action: KeyboardAction,
): KeyboardState {
  if (action.type === "settle") return settleKeyboardState(prev);
  const nextInset = action.keyboardOpen
    ? Math.max(0, Math.round(action.rawInset))
    : 0;
  return sampleKeyboardInset(prev, nextInset);
}

export interface VisualViewportSnapshot {
  readonly top: number;
  readonly left: number;
  readonly width: number;
  readonly height: number;
  readonly keyboardOpen: boolean;
  readonly keyboardPhase: KeyboardPhase;
  readonly keyboardInset: number;
  readonly keyboardTransitionMs: number;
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
  keyboardPhase: "closed",
  keyboardInset: 0,
  keyboardTransitionMs: 0,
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
  // Always report the real visualViewport offsetTop/offsetLeft so a live pan
  // is never zeroed out just because focus moved inside the shadow root.
  const keyboardOpen = isKeyboardViewportOpen({
    layoutHeight: layout.layoutHeight,
    height,
    rawTop,
    editableFocused,
    coarse,
  });
  return {
    ...layout,
    top: rawTop,
    left: Math.max(0, Math.round(vv.offsetLeft)),
    width,
    height,
    keyboardOpen,
  };
}

function measureVisualViewport(
  raw: RawViewport,
  editableFocused: boolean,
  kbState: KeyboardState,
): {
  readonly snapshot: VisualViewportSnapshot;
  readonly nextKb: KeyboardState;
} {
  const coarse = isCoarsePointer();
  const box = readVisualBox(raw, coarse, editableFocused);
  const narrow = box.width <= NARROW_VIEWPORT_MAX_PX;
  const rawInset = box.keyboardOpen
    ? Math.max(0, Math.round(box.layoutHeight - box.height))
    : 0;
  const nextKb = reduceKeyboardState(kbState, {
    type: "sample",
    keyboardOpen: box.keyboardOpen,
    rawInset,
  });
  return {
    nextKb,
    snapshot: {
      ...box,
      kb: Math.max(0, Math.round(box.layoutHeight - (box.top + box.height))),
      keyboardPhase: nextKb.phase,
      keyboardInset: nextKb.inset,
      keyboardTransitionMs: nextKb.transitionMs,
      coarse,
      narrow,
      // Base short-viewport density on layout height so opening a portrait soft
      // keyboard never collapses header/composer padding mid-interaction.
      short: box.layoutHeight <= SHORT_VIEWPORT_MAX_PX,
      surfaceMode: !coarse && !narrow ? "floating" : "sheet",
    },
  };
}

// lib/dom.ts imports this module, so its copy of the id cannot be used here.
const OVERLAY_HOST_ID = "__pair_overlay_host__";
const LANDSCAPE_MOBILE_MAX_HEIGHT_PX = 500;
const TAP_GEOMETRY_LOCK_MS = 280;
const TAP_POST_UP_LOCK_MS = 160;

type ViewportListener = (snapshot: VisualViewportSnapshot) => void;

type TapGeometry = Pick<
  VisualViewportSnapshot,
  | "top"
  | "height"
  | "kb"
  | "keyboardOpen"
  | "keyboardPhase"
  | "keyboardInset"
  | "keyboardTransitionMs"
>;

const listeners = new Set<ViewportListener>();
let currentSnapshot: VisualViewportSnapshot | null = null;
let keyboardState: KeyboardState = INITIAL_KEYBOARD_STATE;
let detachGlobal: (() => void) | null = null;
let tapGeometryLockUntilMs = 0;
let lockedTapGeometry: TapGeometry | null = null;

function readRawWindow(): RawViewport {
  return {
    innerWidth: window.innerWidth,
    innerHeight: window.innerHeight,
    visual: window.visualViewport,
  };
}

function measureWithState(kbState: KeyboardState): {
  readonly snapshot: VisualViewportSnapshot;
  readonly nextKb: KeyboardState;
} {
  if (typeof window === "undefined") {
    return { snapshot: SSR_SNAPSHOT, nextKb: INITIAL_KEYBOARD_STATE };
  }
  const { snapshot: base, nextKb } = measureVisualViewport(
    readRawWindow(),
    isEditableElementFocused(),
    kbState,
  );
  const snapshot =
    lockedTapGeometry !== null && Date.now() < tapGeometryLockUntilMs
      ? { ...base, ...lockedTapGeometry }
      : base;
  return { snapshot, nextKb };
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
  "keyboardPhase",
  "keyboardInset",
  "keyboardTransitionMs",
  "coarse",
] as const;

function snapshotsEqual(
  prev: VisualViewportSnapshot | null,
  next: VisualViewportSnapshot,
): boolean {
  return (
    prev !== null &&
    SNAPSHOT_FIELDS.every((field) => prev[field] === next[field])
  );
}

/** Pure snapshot read: never mutates `currentSnapshot` or consumes pending changes. */
export function readVisualViewport(): VisualViewportSnapshot {
  if (typeof window === "undefined") return SSR_SNAPSHOT;
  if (currentSnapshot !== null && detachGlobal !== null) {
    return currentSnapshot;
  }
  return measureWithState(keyboardState).snapshot;
}

const keyboardSettleTimer = createSingleTimer();

function scheduleKeyboardSettle(nextKb: KeyboardState): void {
  if (nextKb.phase === "opening" || nextKb.phase === "closing") {
    keyboardSettleTimer.start(settleKeyboardPhase, nextKb.transitionMs);
  } else {
    keyboardSettleTimer.clear();
  }
}

function emitSnapshot(next: VisualViewportSnapshot): void {
  if (snapshotsEqual(currentSnapshot, next)) return;
  currentSnapshot = next;
  for (const listener of listeners) listener(next);
}

function settleKeyboardPhase(): void {
  const nextKb = reduceKeyboardState(keyboardState, { type: "settle" });
  if (nextKb === keyboardState) return;
  keyboardState = nextKb;
  if (!currentSnapshot) return;
  emitSnapshot({
    ...currentSnapshot,
    keyboardPhase: nextKb.phase,
    keyboardInset: nextKb.inset,
    keyboardTransitionMs: nextKb.transitionMs,
  });
}

function commitViewportChange(): void {
  const { snapshot, nextKb } = measureWithState(keyboardState);
  if (lockedTapGeometry === null || Date.now() >= tapGeometryLockUntilMs) {
    if (nextKb !== keyboardState) {
      keyboardState = nextKb;
      scheduleKeyboardSettle(nextKb);
    }
  }
  emitSnapshot(snapshot);
}

const syncFrame = createFrameTask(commitViewportChange);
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
  commitViewportChange();
}

export function lockTapGeometry(): void {
  if (typeof window === "undefined") return;
  const snap = currentSnapshot ?? readVisualViewport();
  tapUnlockFrame.cancel();
  lockedTapGeometry = {
    top: snap.top,
    height: snap.height,
    kb: snap.kb,
    keyboardOpen: snap.keyboardOpen,
    keyboardPhase: snap.keyboardPhase,
    keyboardInset: snap.keyboardInset,
    keyboardTransitionMs: snap.keyboardTransitionMs,
  };
  tapGeometryLockUntilMs = Date.now() + TAP_GEOMETRY_LOCK_MS;
  tapLockTimer.start(releaseTapGeometryLock, TAP_GEOMETRY_LOCK_MS + 16);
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

function isFocusableOverlayTextField(
  target: EventTarget | undefined,
): target is HTMLInputElement | HTMLTextAreaElement {
  if (target instanceof HTMLTextAreaElement) return !target.disabled;
  if (!(target instanceof HTMLInputElement) || target.disabled) return false;
  return !NON_TEXT_INPUT_TYPES.has((target.type || "text").toLowerCase());
}

/** Focuses a tapped overlay input with `preventScroll` so WebKit skips viewport pan. */
function focusTappedOverlayInput(event: PointerEvent): void {
  if (event.type !== "pointerup" || event.pointerType !== "touch") return;
  const path = event.composedPath();
  const target = path[0];
  if (!isFocusableOverlayTextField(target)) return;
  const inOverlay = path.some(
    (node) => node instanceof Element && node.id === OVERLAY_HOST_ID,
  );
  if (!inOverlay || deepActiveElement() === target) return;
  target.focus({ preventScroll: true });
}

function handleTapPointerDown(event: PointerEvent): void {
  if (!isEditableElementFocused() || !isOverlayButtonPointerDown(event)) return;
  lockTapGeometry();
}

function handleTapPointerEnd(event: PointerEvent): void {
  focusTappedOverlayInput(event);
  if (lockedTapGeometry === null) return;
  tapLockTimer.start(releaseTapGeometryLock, TAP_POST_UP_LOCK_MS);
}

function handleTapClick(): void {
  if (lockedTapGeometry !== null) tapUnlockFrame.schedule();
}

function attachGlobalListeners(): () => void {
  const abort = new AbortController();
  const passive = { passive: true, signal: abort.signal };
  const capture = { passive: true, capture: true, signal: abort.signal };
  const vv = window.visualViewport;
  document.addEventListener("visibilitychange", syncFrame.schedule, passive);
  window.addEventListener("pageshow", syncFrame.schedule, passive);
  window.addEventListener("resize", commitViewportChange, passive);
  for (const type of ["scroll", "orientationchange", "focus"]) {
    window.addEventListener(type, syncFrame.schedule, passive);
  }
  window.addEventListener("focusin", syncFrame.schedule, capture);
  window.addEventListener("focusout", syncFrame.schedule, capture);
  window.addEventListener("pointerdown", handleTapPointerDown, capture);
  window.addEventListener("pointerup", handleTapPointerEnd, capture);
  window.addEventListener("pointercancel", handleTapPointerEnd, capture);
  window.addEventListener("click", handleTapClick, capture);
  vv?.addEventListener("resize", commitViewportChange, passive);
  vv?.addEventListener("scroll", commitViewportChange, passive);
  window
    .matchMedia("(pointer: coarse)")
    .addEventListener("change", commitViewportChange, passive);

  return (): void => {
    abort.abort();
    clearTapGeometryLock();
    keyboardSettleTimer.clear();
    syncFrame.cancel();
    currentSnapshot = null;
    keyboardState = INITIAL_KEYBOARD_STATE;
  };
}

export function subscribeVisualViewport(
  listener: ViewportListener,
): () => void {
  if (typeof window === "undefined") return () => {};
  listeners.add(listener);
  if (detachGlobal === null) {
    const initial = measureWithState(INITIAL_KEYBOARD_STATE);
    keyboardState = initial.nextKb;
    currentSnapshot = initial.snapshot;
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
