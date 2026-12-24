/**
 * Unified pointer, selection, outside-dismiss, and page-goes-first lifecycle
 * hook driving `PointerStore` (`targeting/pointerMachine.ts`).
 *
 * Replaces `useCommentMode.ts` and the pointer/selection listeners of
 * `useSelectionAndHighlights.ts` with one coordinated event pipeline and a
 * single click-reaction MutationObserver (`attributeOldValue: true`).
 */
import type { PointerEvent as ReactPointerEvent } from "react";
import { useEffect, useRef } from "react";
import type { Anchor } from "@ryansaxe/pair-protocol/overlay-types";
import type { PaintedRange } from "../highlights.ts";
import { ensureWindowGuard, isIgnoredElement } from "../lib/dom.ts";
import { findScrollContainer } from "../store/reviewHelpers.ts";
import {
  buildElementAnchor,
  buildRegionAnchor,
  computeDragBox,
  hasActiveTextSelection,
  isAriaWidgetOrPopup,
  isExcludedHostTarget,
  isInteractiveCustomControl,
  isMeaningfulMutation,
  isNativeInteractive,
  pickClickTarget,
  pickHoverBlock,
  readCurrentSelection,
  rectFromTarget,
  resolveTargetUnderPoint,
  type BoxRect,
  type SelectionDraft,
} from "../targeting/domTarget.ts";
import {
  usePointerPhase,
  type PointerPoint,
  type PointerStore,
} from "../targeting/pointerMachine.ts";
import { isCoarsePointer } from "../viewport.ts";

export interface PickElementMeta {
  readonly captureCrop: boolean;
}

export interface ShieldPointerHandlers {
  readonly onPointerDown: (event: ReactPointerEvent<HTMLDivElement>) => void;
  readonly onPointerMove: (event: ReactPointerEvent<HTMLDivElement>) => void;
  readonly onPointerUp: (event: ReactPointerEvent<HTMLDivElement>) => void;
  readonly onPointerCancel: () => void;
}

export interface PointerLifecycleOptions {
  readonly store: PointerStore;
  readonly hostElement: HTMLElement;
  readonly ignoreSelectors?: readonly string[];
  readonly commentEnabled: boolean;
  readonly pickMode: boolean;
  readonly captureMode: boolean;
  readonly allowShiftCapture?: boolean;
  readonly selectionDisabled: boolean;
  readonly dismissOutsideEnabled: boolean;
  readonly guardClickUntilRef?: { current: number };
  readonly hitTestHighlight: (
    clientX: number,
    clientY: number,
  ) => PaintedRange | null;
  readonly onHitHighlight: (kind: "note" | "thread", id: string) => void;
  readonly onDismissOutside: () => void;
  readonly onSelectionCaptured?: () => void;
  readonly onPickElement: (
    anchor: Anchor,
    rect: BoxRect,
    meta: PickElementMeta,
  ) => void;
  readonly onPickRegion: (info: {
    anchor: Anchor;
    rect: BoxRect;
    mermaidSource?: string;
  }) => void;
  readonly onExitPick?: () => void;
  readonly onExitCapture?: () => void;
}

const HOVER_DWELL_MS = 95;
const WEBKIT_CLICK_FALLBACK_MS = 45;
const ALT_SUPPRESSED_EVENTS = new Set([
  "click",
  "pointerup",
  "mouseup",
  "mousedown",
]);
const WATCHED_TAP_EVENTS = [
  "pointerdown",
  "pointerup",
  "mousedown",
  "mouseup",
  "click",
] as const;

interface ScrollAnchorState {
  x: number;
  y: number;
  scrollY: number;
  scrollContainer: HTMLElement | null;
  containerScrollTop: number;
  scrolled: boolean;
}

interface TapSession extends ScrollAnchorState {
  hadSelection: boolean;
  startTarget: Element;
  reacted: boolean;
  clickHandled: boolean;
  activeEvent: string | null;
  microtaskOpen: boolean;
}

interface DismissDownState extends ScrollAnchorState {
  pointerType: string;
  wasDismissEnabled: boolean;
}

function captureScrollAnchor(
  event: PointerEvent,
  el: Element | null,
): ScrollAnchorState {
  const scrollContainer = findScrollContainer(el);
  return {
    x: event.clientX,
    y: event.clientY,
    scrollY: window.scrollY,
    scrollContainer,
    containerScrollTop: scrollContainer?.scrollTop ?? 0,
    scrolled: false,
  };
}

function didAnchorScroll(state: ScrollAnchorState | null): boolean {
  if (!state) return false;
  if (state.scrolled || Math.abs(window.scrollY - state.scrollY) >= 4) {
    return true;
  }
  return Boolean(
    state.scrollContainer &&
    Math.abs(state.scrollContainer.scrollTop - state.containerScrollTop) >= 4,
  );
}

function isHoverCapable(pointerType: string): boolean {
  if (pointerType === "touch") return false;
  return !(
    typeof window.matchMedia === "function" &&
    window.matchMedia("(hover: none)").matches
  );
}

function isStationaryOutsideDismiss(
  start: DismissDownState | null,
  point: PointerPoint,
): boolean {
  if (!start?.wasDismissEnabled) return false;
  if (
    start.pointerType !== "mouse" &&
    start.pointerType !== "touch" &&
    start.pointerType !== "pen"
  ) {
    return false;
  }
  return (
    Math.hypot(point.x - start.x, point.y - start.y) < 8 &&
    !didAnchorScroll(start)
  );
}

function markReacted(target: Element, reacted: WeakSet<Element>): void {
  reacted.add(target);
  const block = pickClickTarget(target);
  if (block) reacted.add(block);
}

function isStaticInteractiveHit(hit: Element): boolean {
  return (
    isNativeInteractive(hit) ||
    isAriaWidgetOrPopup(hit) ||
    isInteractiveCustomControl(hit, pickClickTarget(hit))
  );
}

interface RuntimeContext {
  readonly optsRef: { current: PointerLifecycleOptions };
  readonly store: PointerStore;
  readonly hostElement: HTMLElement;
  readonly reacted: WeakSet<Element>;
  readonly suppressAltUntilRef: { current: number };
}

function clearTimeoutNullable(id: number | null): null {
  if (id !== null) window.clearTimeout(id);
  return null;
}

function isTargetIgnoredNode(
  target: EventTarget | null,
  selectors?: readonly string[],
): boolean {
  return target instanceof Node && isIgnoredElement(target, selectors);
}

function attachSelectionAndDismissListeners(ctx: RuntimeContext): () => void {
  const { optsRef, store, hostElement } = ctx;
  let upTimer: number | null = null;
  let selTimer: number | null = null;
  let hostPointerDownAt = 0;
  let downState: DismissDownState | null = null;

  const clearSelection = (): void => {
    selTimer = clearTimeoutNullable(selTimer);
    store.dispatch({ type: "selection_clear" });
  };

  const syncSelectionNow = (): SelectionDraft | null => {
    const opts = optsRef.current;
    const captureAllowed = !opts.pickMode && !opts.captureMode;
    if (opts.selectionDisabled || !captureAllowed) {
      store.dispatch({ type: "selection_clear" });
      return null;
    }
    const draft = readCurrentSelection(
      hostElement,
      isCoarsePointer(),
      opts.ignoreSelectors,
    );
    if (draft) {
      store.dispatch({ type: "selection_set", draft });
      opts.onSelectionCaptured?.();
    } else {
      store.dispatch({ type: "selection_clear" });
    }
    return draft;
  };

  const onSelectionChange = (): void => {
    const opts = optsRef.current;
    const captureAllowed = !opts.pickMode && !opts.captureMode;
    if (!captureAllowed || !hasActiveTextSelection()) {
      if (captureAllowed && performance.now() - hostPointerDownAt < 180) {
        selTimer = clearTimeoutNullable(selTimer);
        selTimer = window.setTimeout(() => {
          selTimer = null;
          if (!hasActiveTextSelection()) clearSelection();
        }, 180);
        return;
      }
      clearSelection();
      return;
    }
    selTimer = clearTimeoutNullable(selTimer);
    selTimer = window.setTimeout(() => {
      selTimer = null;
      syncSelectionNow();
    }, 60);
  };

  const onPointerDown = (event: PointerEvent): void => {
    const opts = optsRef.current;
    if (opts.selectionDisabled && !opts.dismissOutsideEnabled) return;
    if (event.composedPath().includes(hostElement)) {
      hostPointerDownAt = performance.now();
      downState = null;
      return;
    }
    const ignored =
      event.target instanceof Node &&
      isIgnoredElement(event.target, opts.ignoreSelectors);
    if (!opts.dismissOutsideEnabled && ignored) {
      downState = null;
      return;
    }
    const el = event.target instanceof Element ? event.target : null;
    downState = {
      ...captureScrollAnchor(event, el),
      pointerType: event.pointerType,
      wasDismissEnabled: opts.dismissOutsideEnabled,
    };
  };

  const onPointerUpDeferred = (info: {
    start: DismissDownState | null;
    point: PointerPoint;
    ignored: boolean;
  }): void => {
    const opts = optsRef.current;
    const captureAllowed = !opts.pickMode && !opts.captureMode;
    if (!opts.selectionDisabled && !info.ignored) {
      if (syncSelectionNow()) return;
      if (captureAllowed) {
        const hit = opts.hitTestHighlight(info.point.x, info.point.y);
        if (hit) {
          opts.onHitHighlight(hit.itemType, hit.itemId);
          return;
        }
      }
    }
    if (
      opts.dismissOutsideEnabled &&
      isStationaryOutsideDismiss(info.start, info.point)
    ) {
      opts.onDismissOutside();
    }
  };

  const onPointerUp = (event: PointerEvent): void => {
    const opts = optsRef.current;
    if (
      (opts.selectionDisabled && !opts.dismissOutsideEnabled) ||
      event.composedPath().includes(hostElement)
    ) {
      return;
    }
    const ignored = isTargetIgnoredNode(event.target, opts.ignoreSelectors);
    if (!opts.dismissOutsideEnabled && ignored) return;
    const start = downState;
    downState = null;
    if (start?.pointerType === "touch" && didAnchorScroll(start)) {
      if (!hasActiveTextSelection()) clearSelection();
      return;
    }
    const info = {
      start,
      point: { x: event.clientX, y: event.clientY },
      ignored,
    };
    upTimer = clearTimeoutNullable(upTimer);
    upTimer = window.setTimeout(() => {
      upTimer = null;
      onPointerUpDeferred(info);
    }, 0);
  };

  const onPointerCancel = (): void => {
    downState = null;
  };

  const onScroll = (event: Event): void => {
    if (event.composedPath().includes(hostElement)) return;
    if (downState) downState.scrolled = true;
    if (!isCoarsePointer()) return;
    if (!hasActiveTextSelection() || downState?.pointerType === "touch") {
      clearSelection();
    }
  };

  const onResize = (): void => {
    if (store.getState().kind !== "selecting" || isCoarsePointer()) return;
    syncSelectionNow();
  };

  document.addEventListener("selectionchange", onSelectionChange);
  document.addEventListener("pointerdown", onPointerDown, true);
  document.addEventListener("pointerup", onPointerUp, true);
  document.addEventListener("pointercancel", onPointerCancel, true);
  document.addEventListener("scroll", onScroll, {
    capture: true,
    passive: true,
  });
  window.addEventListener("resize", onResize, { passive: true });
  return (): void => {
    upTimer = clearTimeoutNullable(upTimer);
    selTimer = clearTimeoutNullable(selTimer);
    document.removeEventListener("selectionchange", onSelectionChange);
    document.removeEventListener("pointerdown", onPointerDown, true);
    document.removeEventListener("pointerup", onPointerUp, true);
    document.removeEventListener("pointercancel", onPointerCancel, true);
    document.removeEventListener("scroll", onScroll, true);
    window.removeEventListener("resize", onResize);
  };
}

function attachPassiveCommentListeners(ctx: RuntimeContext): () => void {
  const { optsRef, store, hostElement, reacted, suppressAltUntilRef } = ctx;
  let pendingHover: Element | null = null;
  let lastPointer: PointerPoint | null = null;
  let hoverTimer: number | null = null;
  let fallbackTimer: number | null = null;
  let tapSession: TapSession | null = null;

  const clearHover = (): void => {
    if (hoverTimer !== null) {
      window.clearTimeout(hoverTimer);
      hoverTimer = null;
    }
    pendingHover = null;
    store.dispatch({ type: "hover_clear" });
  };

  const observer = new MutationObserver((records) => {
    if (pendingHover && !pendingHover.isConnected) clearHover();
    if (
      !tapSession ||
      (tapSession.activeEvent === null && !tapSession.microtaskOpen)
    ) {
      return;
    }
    if (records.some((rec) => isMeaningfulMutation(rec, hostElement))) {
      tapSession.reacted = true;
      markReacted(tapSession.startTarget, reacted);
    }
  });
  observer.observe(document.documentElement, {
    childList: true,
    subtree: true,
    attributes: true,
    attributeOldValue: true,
    characterData: true,
    characterDataOldValue: true,
  });

  const scheduleHover = (target: Element): void => {
    if (pendingHover === target) return;
    clearHover();
    pendingHover = target;
    hoverTimer = window.setTimeout(() => {
      hoverTimer = null;
      if (pendingHover !== target || !target.isConnected) return;
      const rect = rectFromTarget(target);
      if (rect) store.dispatch({ type: "hover_set", rect });
      else store.dispatch({ type: "hover_clear" });
    }, HOVER_DWELL_MS);
  };

  const evaluateHover = (pt: PointerPoint, altKey: boolean): void => {
    const selectors = optsRef.current.ignoreSelectors;
    if (altKey) {
      const target = resolveTargetUnderPoint(pt, hostElement, selectors);
      if (target) scheduleHover(target);
      else clearHover();
      return;
    }
    const hit = document.elementFromPoint(pt.x, pt.y);
    if (!hit || isExcludedHostTarget(hit, hostElement, selectors)) {
      clearHover();
      return;
    }
    const block = pickHoverBlock(hit, reacted);
    if (block) scheduleHover(block);
    else clearHover();
  };

  const isTapBlocked = (
    session: TapSession,
    pt: PointerPoint,
    detail: number,
  ): boolean => {
    const opts = optsRef.current;
    if (!opts.commentEnabled || opts.pickMode || opts.captureMode) return true;
    if (session.hadSelection || detail >= 2 || didAnchorScroll(session)) {
      return true;
    }
    return (
      hasActiveTextSelection() || opts.hitTestHighlight(pt.x, pt.y) !== null
    );
  };

  const finalizeTap = (
    session: TapSession,
    pt: PointerPoint,
    detail: number,
  ): void => {
    if (tapSession === session) tapSession = null;
    if (fallbackTimer !== null) {
      window.clearTimeout(fallbackTimer);
      fallbackTimer = null;
    }
    window.setTimeout(() => {
      if (
        observer
          .takeRecords()
          .some((rec) => isMeaningfulMutation(rec, hostElement))
      ) {
        session.reacted = true;
      }
      session.microtaskOpen = false;
      if (session.activeEvent !== null) session.reacted = true;
      if (session.reacted) {
        clearHover();
        markReacted(session.startTarget, reacted);
        return;
      }
      if (isTapBlocked(session, pt, detail)) return;
      const opts = optsRef.current;
      const target = session.startTarget.isConnected
        ? pickClickTarget(session.startTarget)
        : null;
      if (
        !target ||
        isExcludedHostTarget(target, hostElement, opts.ignoreSelectors) ||
        isInteractiveCustomControl(session.startTarget, target)
      ) {
        return;
      }
      const picked = buildElementAnchor(target);
      clearHover();
      opts.onPickElement(picked.anchor, picked.rect, {
        captureCrop: picked.captureCrop,
      });
    }, 0);
  };

  const handleAltPick = (event: PointerEvent): boolean => {
    const opts = optsRef.current;
    if (!event.altKey || !opts.commentEnabled) return false;
    const target = resolveTargetUnderPoint(
      { x: event.clientX, y: event.clientY },
      hostElement,
      opts.ignoreSelectors,
    );
    if (!target) return false;
    event.preventDefault();
    event.stopPropagation();
    event.stopImmediatePropagation();
    suppressAltUntilRef.current = performance.now() + 350;
    clearHover();
    const picked = buildElementAnchor(target);
    opts.onPickElement(picked.anchor, picked.rect, {
      captureCrop: picked.captureCrop,
    });
    return true;
  };

  const startTapSession = (event: PointerEvent): void => {
    const opts = optsRef.current;
    observer.takeRecords();
    const hit =
      event.target instanceof Element
        ? event.target
        : document.elementFromPoint(event.clientX, event.clientY);
    if (
      !hit ||
      isExcludedHostTarget(hit, hostElement, opts.ignoreSelectors) ||
      isStaticInteractiveHit(hit)
    ) {
      tapSession = null;
      return;
    }
    tapSession = {
      ...captureScrollAnchor(event, hit),
      hadSelection: hasActiveTextSelection(),
      startTarget: hit,
      reacted: false,
      clickHandled: false,
      activeEvent: "pointerdown",
      microtaskOpen: false,
    };
  };

  const handleCapturePointerDown = (event: PointerEvent): void => {
    suppressAltUntilRef.current = 0;
    clearHover();
    const opts = optsRef.current;
    const guarded = Boolean(
      opts.guardClickUntilRef &&
      performance.now() < opts.guardClickUntilRef.current,
    );
    if (event.button !== 0 || guarded) {
      tapSession = null;
      return;
    }
    if (opts.allowShiftCapture !== false && event.shiftKey) {
      event.preventDefault();
      store.dispatch({
        type: "drag_start",
        source: "shift",
        origin: { x: event.clientX, y: event.clientY },
      });
      return;
    }
    if (handleAltPick(event) || !opts.commentEnabled) return;
    startTapSession(event);
  };

  const onCaptureEvent = (event: Event): void => {
    if (event.composedPath().includes(hostElement)) return;
    if (
      ALT_SUPPRESSED_EVENTS.has(event.type) &&
      performance.now() <= suppressAltUntilRef.current
    ) {
      event.preventDefault();
      event.stopPropagation();
      event.stopImmediatePropagation();
      if (event.type === "click") suppressAltUntilRef.current = 0;
      return;
    }
    if (event.type === "pointerdown" && event instanceof PointerEvent) {
      handleCapturePointerDown(event);
      return;
    }
    if (!tapSession) return;
    observer.takeRecords();
    if (tapSession.activeEvent !== null) {
      tapSession.reacted = true;
      markReacted(tapSession.startTarget, reacted);
    }
    tapSession.activeEvent = event.type;
  };

  const handleBubblePointerUp = (
    session: TapSession,
    event: PointerEvent,
  ): void => {
    const dist = Math.hypot(
      event.clientX - session.x,
      event.clientY - session.y,
    );
    if (dist >= 6 || didAnchorScroll(session)) {
      tapSession = null;
      return;
    }
    const pt = { x: event.clientX, y: event.clientY };
    const detail = event.detail;
    fallbackTimer = clearTimeoutNullable(fallbackTimer);
    fallbackTimer = window.setTimeout(() => {
      fallbackTimer = null;
      if (!session.clickHandled && tapSession === session) {
        finalizeTap(session, pt, detail);
      }
    }, WEBKIT_CLICK_FALLBACK_MS);
  };

  const onBubbleEvent = (event: Event): void => {
    if (event.composedPath().includes(hostElement) || !tapSession) return;
    const session = tapSession;
    if (session.activeEvent === event.type) session.activeEvent = null;
    const hasMut = (): boolean =>
      observer
        .takeRecords()
        .some((rec) => isMeaningfulMutation(rec, hostElement));
    if (event.defaultPrevented || hasMut()) session.reacted = true;
    session.microtaskOpen = true;
    void Promise.resolve().then(() => {
      if (hasMut()) {
        session.reacted = true;
        markReacted(session.startTarget, reacted);
      }
      session.microtaskOpen = false;
    });
    if (event.type === "pointerup" && event instanceof PointerEvent) {
      handleBubblePointerUp(session, event);
    } else if (event.type === "click" && event instanceof MouseEvent) {
      session.clickHandled = true;
      finalizeTap(
        session,
        { x: event.clientX, y: event.clientY },
        event.detail,
      );
    }
  };

  const onGotPointerCapture = (event: Event): void => {
    if (event.composedPath().includes(hostElement)) return;
    if (
      event instanceof PointerEvent &&
      event.pointerType === "touch" &&
      !(event.target instanceof HTMLCanvasElement)
    ) {
      return;
    }
    if (tapSession) tapSession.reacted = true;
  };

  const onPointerMove = (event: PointerEvent): void => {
    const phase = store.getState();
    if (phase.kind === "dragging" && phase.source === "shift") {
      store.dispatch({
        type: "drag_move",
        point: { x: event.clientX, y: event.clientY },
        threshold: 8,
      });
      return;
    }
    if (
      !optsRef.current.commentEnabled ||
      !isHoverCapable(event.pointerType) ||
      event.buttons !== 0 ||
      tapSession !== null
    ) {
      clearHover();
      return;
    }
    if (event.composedPath().includes(hostElement)) {
      lastPointer = null;
      clearHover();
      return;
    }
    lastPointer = { x: event.clientX, y: event.clientY };
    evaluateHover(lastPointer, event.altKey);
  };

  const onShiftPointerUp = (event: PointerEvent): void => {
    const phase = store.getState();
    if (phase.kind !== "dragging" || phase.source !== "shift") return;
    store.dispatch({ type: "drag_end" });
    const dist = Math.hypot(
      event.clientX - phase.origin.x,
      event.clientY - phase.origin.y,
    );
    if (dist < 10) return;
    const rect = computeDragBox(phase.origin, {
      x: event.clientX,
      y: event.clientY,
    });
    const region = buildRegionAnchor(
      rect,
      hostElement,
      optsRef.current.ignoreSelectors,
    );
    optsRef.current.onPickRegion({
      anchor: region.anchor,
      rect,
      mermaidSource: region.mermaidSource,
    });
  };

  const onKeyModifier = (event: KeyboardEvent): void => {
    const phase = store.getState();
    if (
      event.key === "Escape" &&
      phase.kind === "dragging" &&
      phase.source === "shift"
    ) {
      store.dispatch({ type: "drag_end" });
      return;
    }
    if (event.key === "Alt" && lastPointer) {
      evaluateHover(lastPointer, event.altKey);
    }
  };

  const onCancel = (): void => {
    tapSession = null;
    if (store.getState().kind === "dragging") {
      store.dispatch({ type: "drag_end" });
    }
    clearHover();
  };

  const onScroll = (event: Event): void => {
    clearHover();
    if (!event.composedPath().includes(hostElement) && tapSession) {
      tapSession.scrolled = true;
    }
  };

  for (const type of WATCHED_TAP_EVENTS) {
    window.addEventListener(type, onCaptureEvent, true);
    window.addEventListener(type, onBubbleEvent, false);
  }
  window.addEventListener("gotpointercapture", onGotPointerCapture, true);
  document.addEventListener("pointermove", onPointerMove, true);
  document.addEventListener("pointerup", onShiftPointerUp, true);
  document.addEventListener("pointercancel", onCancel, true);
  document.addEventListener("pointerleave", clearHover);
  window.addEventListener("keydown", onKeyModifier, true);
  window.addEventListener("keyup", onKeyModifier, true);
  window.addEventListener("blur", clearHover);
  document.addEventListener("scroll", onScroll, {
    capture: true,
    passive: true,
  });

  return (): void => {
    observer.disconnect();
    pendingHover = null;
    if (hoverTimer !== null) window.clearTimeout(hoverTimer);
    if (fallbackTimer !== null) window.clearTimeout(fallbackTimer);
    for (const type of WATCHED_TAP_EVENTS) {
      window.removeEventListener(type, onCaptureEvent, true);
      window.removeEventListener(type, onBubbleEvent, false);
    }
    window.removeEventListener("gotpointercapture", onGotPointerCapture, true);
    document.removeEventListener("pointermove", onPointerMove, true);
    document.removeEventListener("pointerup", onShiftPointerUp, true);
    document.removeEventListener("pointercancel", onCancel, true);
    document.removeEventListener("pointerleave", clearHover);
    window.removeEventListener("keydown", onKeyModifier, true);
    window.removeEventListener("keyup", onKeyModifier, true);
    window.removeEventListener("blur", clearHover);
    document.removeEventListener("scroll", onScroll, true);
  };
}

function handleShieldPointerUp(
  event: ReactPointerEvent<HTMLDivElement>,
  origin: PointerPoint,
  opts: PointerLifecycleOptions,
): void {
  const dist = Math.hypot(event.clientX - origin.x, event.clientY - origin.y);
  if (opts.captureMode) {
    opts.store.dispatch({ type: "drag_end" });
    if (dist < 10) return;
    const rect = computeDragBox(origin, { x: event.clientX, y: event.clientY });
    opts.onExitCapture?.();
    const region = buildRegionAnchor(
      rect,
      opts.hostElement,
      opts.ignoreSelectors,
    );
    opts.onPickRegion({
      anchor: region.anchor,
      rect,
      mermaidSource: region.mermaidSource,
    });
    return;
  }
  if (!opts.pickMode || dist >= 16) return;
  const target = resolveTargetUnderPoint(
    { x: event.clientX, y: event.clientY },
    opts.hostElement,
    opts.ignoreSelectors,
  );
  opts.store.dispatch({ type: "hover_clear" });
  if (!target) {
    opts.onExitPick?.();
    return;
  }
  const picked = buildElementAnchor(target);
  opts.onExitPick?.();
  opts.onPickElement(picked.anchor, picked.rect, {
    captureCrop: picked.captureCrop,
  });
}

function handleShieldPointerMove(
  event: ReactPointerEvent<HTMLDivElement>,
  start: PointerPoint | null,
  opts: PointerLifecycleOptions,
): void {
  if (opts.captureMode) {
    if (start) {
      opts.store.dispatch({
        type: "drag_move",
        point: { x: event.clientX, y: event.clientY },
        threshold: 6,
      });
    }
    return;
  }
  if (!opts.pickMode || !isHoverCapable(event.pointerType)) return;
  const target = resolveTargetUnderPoint(
    { x: event.clientX, y: event.clientY },
    opts.hostElement,
    opts.ignoreSelectors,
  );
  const rect = target ? rectFromTarget(target) : null;
  if (rect) opts.store.dispatch({ type: "hover_set", rect });
  else opts.store.dispatch({ type: "hover_clear" });
}

function derivePointerModes(options: PointerLifecycleOptions) {
  const allowShiftCapture = options.allowShiftCapture ?? true;
  const shieldActive = options.pickMode || options.captureMode;
  const passiveActive = options.commentEnabled && !shieldActive;
  return {
    shieldActive,
    canHover:
      (options.commentEnabled || options.pickMode) && !options.captureMode,
    passiveOrShiftActive: passiveActive || allowShiftCapture,
  };
}

export function usePointerLifecycle(options: PointerLifecycleOptions): {
  readonly hoverRect: BoxRect | null;
  readonly dragRect: BoxRect | null;
  readonly selection: SelectionDraft | null;
  readonly clearSelection: () => void;
  readonly shieldHandlers: ShieldPointerHandlers;
} {
  const { store, hostElement } = options;
  const { shieldActive, canHover, passiveOrShiftActive } =
    derivePointerModes(options);

  const optsRef = useRef(options);
  const reactedRef = useRef(new WeakSet<Element>());
  const suppressAltUntilRef = useRef(0);
  const shieldStartRef = useRef<PointerPoint | null>(null);

  useEffect(() => {
    optsRef.current = options;
  });

  useEffect(() => {
    const guard = ensureWindowGuard(hostElement.id);
    guard.shieldActive = shieldActive;
    if (shieldActive || !canHover) store.dispatch({ type: "hover_clear" });
    return (): void => {
      guard.shieldActive = false;
    };
  }, [hostElement.id, shieldActive, canHover, store]);

  useEffect(
    () =>
      attachSelectionAndDismissListeners({
        optsRef,
        store,
        hostElement,
        reacted: reactedRef.current,
        suppressAltUntilRef,
      }),
    [hostElement, store],
  );

  useEffect(() => {
    if (!passiveOrShiftActive) return undefined;
    return attachPassiveCommentListeners({
      optsRef,
      store,
      hostElement,
      reacted: reactedRef.current,
      suppressAltUntilRef,
    });
  }, [passiveOrShiftActive, hostElement, store]);

  const phase = usePointerPhase(store);
  const shieldHandlers: ShieldPointerHandlers = {
    onPointerDown: (event) => {
      if (event.button !== 0) return;
      event.preventDefault();
      event.stopPropagation();
      const origin = { x: event.clientX, y: event.clientY };
      shieldStartRef.current = origin;
      if (optsRef.current.captureMode) {
        store.dispatch({ type: "drag_start", source: "capture", origin });
      }
    },
    onPointerMove: (event) => {
      event.stopPropagation();
      handleShieldPointerMove(event, shieldStartRef.current, optsRef.current);
    },
    onPointerUp: (event) => {
      event.preventDefault();
      event.stopPropagation();
      const origin = shieldStartRef.current;
      shieldStartRef.current = null;
      if (origin) handleShieldPointerUp(event, origin, optsRef.current);
    },
    onPointerCancel: () => {
      shieldStartRef.current = null;
      store.dispatch({ type: "reset" });
    },
  };
  return {
    hoverRect: canHover && phase.kind === "hover" ? phase.rect : null,
    dragRect: phase.kind === "dragging" ? phase.rect : null,
    selection: phase.kind === "selecting" ? phase.draft : null,
    clearSelection: () => store.dispatch({ type: "selection_clear" }),
    shieldHandlers,
  };
}
