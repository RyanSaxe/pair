import { useSyncExternalStore } from "react";
import { prefersReducedMotion } from "./hooks/surfaceMotion.ts";
import {
  createFrameTask,
  createSingleTimer,
} from "./hooks/useDomPrimitives.ts";
import {
  INITIAL_KEYBOARD_STATE,
  reduceKeyboardState,
  type KeyboardPhase,
  type KeyboardState,
} from "./keyboardState.ts";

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

export const clampRange = (value: number, min: number, max: number): number =>
  Math.round(Math.min(max, Math.max(min, value)));

export const clampEdge = (raw: number, min: number, max: number): number =>
  clampRange(raw, min, Math.max(min, max));

export function viewportSafeBounds(
  viewport: { readonly w: number; readonly h: number },
  safe: SafeInsets,
  edge: number,
) {
  const left = edge + safe.left;
  const top = edge + safe.top;
  return {
    left,
    top,
    right: Math.max(left, viewport.w - edge - safe.right),
    bottom: Math.max(top, viewport.h - edge - safe.bottom),
  };
}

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

export const XS_VIEWPORT_MAX_PX = 380;
export const NARROW_VIEWPORT_MAX_PX = 640;
export const COMPACT_WIDTH_MAX_PX = 768;
export const MEDIUM_WIDTH_MAX_PX = 840;
const SHORT_VIEWPORT_MAX_PX = 460;
export const COMPACT_HEIGHT_MAX_PX = 620;
export const COMPARE_MIN_VIEWPORT_WIDTH = 900;
const KEYBOARD_OPEN_DELTA_PX = 100;
const UNFOCUSED_KEYBOARD_DELTA_PX = 180;
const OVERLAY_HOST_ID = "__pair_overlay_host__";
const LANDSCAPE_MOBILE_MAX_HEIGHT_PX = 500;
const TAP_GEOMETRY_LOCK_MS = 280;
const TAP_POST_UP_LOCK_MS = 160;
const TOUCH_TAP_SLOP_PX = 16;

export type SurfaceMode = "floating" | "sheet";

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

export const isCoarsePointer = (): boolean =>
  typeof window !== "undefined" &&
  typeof window.matchMedia === "function" &&
  window.matchMedia("(pointer: coarse)").matches;

const NON_TEXT_INPUT_TYPES = new Set(
  "button checkbox color file hidden image radio range reset submit".split(" "),
);

function deepActiveElement(): Element | null {
  let active: Element | null = document.activeElement;
  while (active?.shadowRoot?.activeElement) {
    active = active.shadowRoot.activeElement;
  }
  return active;
}

function isEditableElementFocused(): boolean {
  const active = deepActiveElement();
  return (
    isFocusableTextInput(active ?? undefined) ||
    (active instanceof HTMLElement && active.isContentEditable)
  );
}

function readLayoutDimensions(coarse: boolean) {
  const rawW = Math.max(1, Math.round(window.innerWidth));
  const rawH = Math.max(1, Math.round(window.innerHeight));
  if (coarse) return { layoutWidth: rawW, layoutHeight: rawH };
  const { clientWidth: cw, clientHeight: ch } = document.documentElement;
  return {
    layoutWidth: cw > 0 ? Math.min(rawW, cw) : rawW,
    layoutHeight: ch > 0 ? Math.min(rawH, ch) : rawH,
  };
}

function readVisualBox(coarse: boolean, editableFocused: boolean) {
  const layout = readLayoutDimensions(coarse);
  const vv = window.visualViewport;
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
  const vvW = Math.max(1, Math.round(vv.width));
  const width =
    !coarse && vv.scale <= 1.01 ? Math.min(vvW, layout.layoutWidth) : vvW;
  const height = Math.max(1, Math.round(vv.height));
  const top = Math.max(0, Math.round(vv.offsetTop));
  const delta = layout.layoutHeight - height;
  // Require delta or offsetTop > 100px while focused (so iPadOS's 69px floating shortcut bar after Hide Keyboard never flips keyboardOpen true),
  // and > 180px when unfocused so Chrome for iOS toolbar expand/collapse (~110-140px) during scroll never hides bottom chrome.
  const keyboardOpen = editableFocused
    ? delta > KEYBOARD_OPEN_DELTA_PX || (coarse && top > KEYBOARD_OPEN_DELTA_PX)
    : delta > UNFOCUSED_KEYBOARD_DELTA_PX;
  return {
    ...layout,
    top,
    left: Math.max(0, Math.round(vv.offsetLeft)),
    width,
    height,
    keyboardOpen,
  };
}

function measureVisualViewport(kbState: KeyboardState, prevTop: number | null) {
  const coarse = isCoarsePointer();
  const box = readVisualBox(coarse, isEditableElementFocused());
  const narrow = box.width <= NARROW_VIEWPORT_MAX_PX;
  const rawInset = box.keyboardOpen
    ? Math.max(0, Math.round(box.layoutHeight - box.height))
    : 0;
  const topShifted = prevTop !== null && prevTop !== box.top;
  const nextKb = reduceKeyboardState(kbState, {
    type: "sample",
    keyboardOpen: box.keyboardOpen,
    rawInset,
    reducedMotion: prefersReducedMotion(),
    instant: topShifted,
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
      short: box.layoutHeight <= SHORT_VIEWPORT_MAX_PX,
      surfaceMode: narrow ? ("sheet" as const) : ("floating" as const),
    },
  };
}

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
let touchDownPos: { readonly x: number; readonly y: number } | null = null;
let activeTouchInput = false;
let openKeyboardField: HTMLInputElement | HTMLTextAreaElement | null = null;
let dismissedField: HTMLInputElement | HTMLTextAreaElement | null = null;

function focusedOverlayTextInput() {
  const active = deepActiveElement();
  const root = document.getElementById(OVERLAY_HOST_ID)?.shadowRoot;
  return active &&
    root &&
    isFocusableTextInput(active) &&
    active.getRootNode() === root
    ? active
    : null;
}

function syncFocusDismissalState(): void {
  const active = focusedOverlayTextInput();
  if (
    dismissedField &&
    (!dismissedField.isConnected || active !== dismissedField)
  ) {
    dismissedField = null;
  }
  if (
    openKeyboardField &&
    (!openKeyboardField.isConnected || active !== openKeyboardField)
  ) {
    openKeyboardField = keyboardState.inset > 0 ? active : null;
  }
}

function updateDismissedFieldOnTransition(
  prevInset: number,
  nextInset: number,
): void {
  const active = focusedOverlayTextInput();
  if (nextInset > 0) {
    openKeyboardField = active;
    dismissedField = null;
  } else if (prevInset > 0 && nextInset === 0) {
    dismissedField =
      active && (openKeyboardField === null || active === openKeyboardField)
        ? active
        : null;
    openKeyboardField = null;
  }
}

function measureWithState(kbState: KeyboardState) {
  if (typeof window === "undefined") {
    return { snapshot: SSR_SNAPSHOT, nextKb: INITIAL_KEYBOARD_STATE };
  }
  const { snapshot: base, nextKb } = measureVisualViewport(
    kbState,
    currentSnapshot?.top ?? null,
  );
  const snapshot =
    lockedTapGeometry !== null && Date.now() < tapGeometryLockUntilMs
      ? { ...base, ...lockedTapGeometry }
      : base;
  return { snapshot, nextKb };
}

const snapshotKey = (s: VisualViewportSnapshot): string =>
  `${s.top}:${s.left}:${s.width}:${s.height}:${s.layoutWidth}:${s.layoutHeight}:${s.kb}:${s.keyboardOpen}:${s.keyboardPhase}:${s.keyboardInset}:${s.keyboardTransitionMs}:${s.coarse}`;

export function readVisualViewport(): VisualViewportSnapshot {
  if (typeof window === "undefined") return SSR_SNAPSHOT;
  if (currentSnapshot !== null && detachGlobal !== null) return currentSnapshot;
  return measureWithState(keyboardState).snapshot;
}

const keyboardSettleTimer = createSingleTimer();

function emitSnapshot(next: VisualViewportSnapshot): void {
  if (
    currentSnapshot !== null &&
    snapshotKey(currentSnapshot) === snapshotKey(next)
  ) {
    return;
  }
  currentSnapshot = next;
  for (const listener of listeners) listener(next);
}

/** Nudges WebKit to resync touch hit-test boxes on `.composer-footer` after keyboard settle. */
function syncCoarseComposerHitTest(): void {
  if (!isCoarsePointer()) return;
  const footer = document
    .getElementById(OVERLAY_HOST_ID)
    ?.shadowRoot?.querySelector<HTMLElement>(".composer-footer");
  if (!footer) return;
  footer.style.transform = "translateZ(0)";
  footer.getBoundingClientRect();
  footer.style.transform = "";
}

function settleKeyboardPhase(): void {
  const prevInset = keyboardState.inset;
  const settled = reduceKeyboardState(keyboardState, { type: "settle" });
  const box = readVisualBox(isCoarsePointer(), isEditableElementFocused());
  const liveInset = box.keyboardOpen
    ? Math.max(0, Math.round(box.layoutHeight - box.height))
    : 0;
  const nextKb: KeyboardState =
    liveInset === 0
      ? INITIAL_KEYBOARD_STATE
      : { phase: "open", inset: liveInset, transitionMs: 0 };
  if (
    nextKb.phase === keyboardState.phase &&
    nextKb.inset === keyboardState.inset &&
    nextKb.transitionMs === keyboardState.transitionMs &&
    settled === keyboardState
  ) {
    if (nextKb.phase === "open") syncCoarseComposerHitTest();
    return;
  }
  keyboardState = nextKb;
  updateDismissedFieldOnTransition(prevInset, nextKb.inset);
  syncFocusDismissalState();
  const { snapshot } = measureWithState(keyboardState);
  emitSnapshot(snapshot);
  if (nextKb.phase === "open") syncCoarseComposerHitTest();
}

function commitViewportChange(): void {
  const prevInset = keyboardState.inset;
  const { snapshot, nextKb } = measureWithState(keyboardState);
  if (
    (lockedTapGeometry === null || Date.now() >= tapGeometryLockUntilMs) &&
    nextKb !== keyboardState
  ) {
    keyboardState = nextKb;
    updateDismissedFieldOnTransition(prevInset, nextKb.inset);
    if (nextKb.phase === "opening" || nextKb.phase === "closing") {
      keyboardSettleTimer.start(settleKeyboardPhase, nextKb.transitionMs);
    } else {
      keyboardSettleTimer.clear();
    }
  }
  syncFocusDismissalState();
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

function isOverlayControlPointerDown(event: PointerEvent): boolean {
  const path = event.composedPath();
  const first = path[0];
  let hitControl =
    first instanceof Element && first.matches('.ov-stage[data-scrim="true"]');
  for (const node of path) {
    if (!(node instanceof Element)) continue;
    if (
      !hitControl &&
      node.matches('button:not([disabled]), [role="button"]')
    ) {
      hitControl = true;
    }
    if (node.id === OVERLAY_HOST_ID) return hitControl;
  }
  return false;
}

function isFocusableTextInput(
  target: EventTarget | undefined,
): target is HTMLInputElement | HTMLTextAreaElement {
  if (target instanceof HTMLTextAreaElement) return !target.disabled;
  return (
    target instanceof HTMLInputElement &&
    !target.disabled &&
    !NON_TEXT_INPUT_TYPES.has((target.type || "text").toLowerCase())
  );
}

const OVERLAY_TEXT_FIELD_SELECTOR =
  'textarea:not([disabled]), input:not([disabled]):not([type="hidden"]):not([type="file"]):not([type="checkbox"]):not([type="radio"]):not([type="button"]):not([type="submit"]):not([type="reset"])';

function findTappedOverlayTextInput(
  path: readonly EventTarget[],
): HTMLInputElement | HTMLTextAreaElement | null {
  if (!path.some((n) => n instanceof Element && n.id === OVERLAY_HOST_ID)) {
    return null;
  }
  const first = path[0];
  if (isFocusableTextInput(first)) return first;
  let firstEl: Element | null = null;
  if (first instanceof Element) firstEl = first;
  else if (first instanceof Node) firstEl = first.parentElement;
  if (!firstEl) return null;
  if (
    firstEl.closest(
      "button, a, label, select, [role='button'], .composer-atts-shelf, .composer-bar-atts",
    )
  ) {
    return null;
  }
  const composer = firstEl.closest(".composer, .composer-wrap, .cw-reply");
  const field =
    composer?.querySelector(OVERLAY_TEXT_FIELD_SELECTOR) ?? undefined;
  return isFocusableTextInput(field) ? field : null;
}

/** Focuses a tapped overlay input with `preventScroll` before iOS Safari's native pan runs. */
function handleTouchStart(event: TouchEvent): void {
  const touch = event.touches.length === 1 ? event.touches[0] : undefined;
  activeTouchInput = touch !== undefined;
  touchDownPos = touch ? { x: touch.clientX, y: touch.clientY } : null;
}

/** Focuses an unfocused or keyboard-dismissed overlay input with `preventScroll` before iOS's native pan runs. */
function tryFocusTappedInput(event: Event, preventDefault: boolean): void {
  syncFocusDismissalState();
  const target = findTappedOverlayTextInput(event.composedPath());
  if (!target) return;
  if (deepActiveElement() === target && dismissedField !== target) return;
  if (preventDefault && event.cancelable) event.preventDefault();
  // Calling focus({ preventScroll: true }) on a still-focused field whose keyboard was
  // dismissed routes through WebKit's elementDidRefocus without blur() or native scroll.
  target.focus({ preventScroll: true });
}

const isWithinTapSlop = (
  x: number,
  y: number,
  start: { readonly x: number; readonly y: number } | null,
): boolean =>
  !start || Math.hypot(x - start.x, y - start.y) < TOUCH_TAP_SLOP_PX;

function handleTouchEnd(event: TouchEvent): void {
  const start = touchDownPos;
  touchDownPos = null;
  activeTouchInput = false;
  const touch = event.changedTouches[0];
  if (touch && start && isWithinTapSlop(touch.clientX, touch.clientY, start)) {
    tryFocusTappedInput(event, true);
  }
}

function handlePointerEnd(event: PointerEvent): void {
  if (!activeTouchInput) {
    const start = touchDownPos;
    touchDownPos = null;
    if (
      event.type === "pointerup" &&
      event.pointerType === "touch" &&
      start !== null &&
      isWithinTapSlop(event.clientX, event.clientY, start)
    ) {
      tryFocusTappedInput(event, false);
    }
  }
  if (lockedTapGeometry !== null) {
    tapLockTimer.start(releaseTapGeometryLock, TAP_POST_UP_LOCK_MS);
  }
}

function resetTouchInput(): void {
  activeTouchInput = false;
  touchDownPos = null;
}

function handlePointerDown(e: PointerEvent): void {
  if (e.pointerType === "touch" && touchDownPos === null) {
    touchDownPos = { x: e.clientX, y: e.clientY };
  }
  if (isEditableElementFocused() && isOverlayControlPointerDown(e)) {
    lockTapGeometry();
  }
}

const handleGlobalClick = (): void => {
  if (lockedTapGeometry !== null) tapUnlockFrame.schedule();
};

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
  const onFocusBoundary = (): void => {
    syncFocusDismissalState();
    syncFrame.schedule();
  };
  window.addEventListener("focusin", onFocusBoundary, capture);
  window.addEventListener("focusout", onFocusBoundary, capture);
  window.addEventListener("touchstart", handleTouchStart, capture);
  const opts = { capture: true, passive: false, signal: abort.signal };
  window.addEventListener("touchend", handleTouchEnd, opts);
  window.addEventListener("touchcancel", resetTouchInput, capture);
  window.addEventListener("pointerdown", handlePointerDown, capture);
  window.addEventListener("pointerup", handlePointerEnd, capture);
  window.addEventListener("pointercancel", handlePointerEnd, capture);
  window.addEventListener("click", handleGlobalClick, capture);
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
    openKeyboardField = null;
    dismissedField = null;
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

export const useVisualViewport = (): VisualViewportSnapshot =>
  useSyncExternalStore(
    subscribeVisualViewport,
    readVisualViewport,
    readVisualViewport,
  );

export const useVisualViewportSelect = <T>(
  select: (snapshot: VisualViewportSnapshot) => T,
): T =>
  useSyncExternalStore(
    subscribeVisualViewport,
    () => select(readVisualViewport()),
    () => select(readVisualViewport()),
  );

export const selectViewportWidth = (snap: VisualViewportSnapshot): number =>
  snap.width;
export const useSurfaceMode = (): SurfaceMode =>
  useVisualViewportSelect((snap) => snap.surfaceMode);

export const readViewportSize = () => {
  const { width, height } = readVisualViewport();
  return { width, height } as const;
};
export const readLayoutViewportSize = () => {
  const { layoutWidth: width, layoutHeight: height } = readVisualViewport();
  return { width, height } as const;
};
export const readClassicScrollbarWidth = (docEl: Element): number =>
  typeof window === "undefined"
    ? 0
    : Math.max(0, window.innerWidth - docEl.clientWidth);
export const isShortLandscapeTouchViewport = (
  viewportHeight?: number,
): boolean => {
  if (typeof window === "undefined") return false;
  const vp = readVisualViewport();
  return (
    (viewportHeight ?? vp.height) <= LANDSCAPE_MOBILE_MAX_HEIGHT_PX && vp.coarse
  );
};
export const isCompactViewport = (
  breakpoint = NARROW_VIEWPORT_MAX_PX,
): boolean => {
  if (typeof window === "undefined") return false;
  const vp = readVisualViewport();
  return vp.width <= breakpoint || vp.coarse;
};
