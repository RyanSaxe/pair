/**
 * Page-goes-first everyday commenting + one-shot Pick element & Screenshot
 * top-layer shields:
 * - Default (no mode to toggle): every tap goes to the page first. We observe
 *   capture->bubble MutationObserver.takeRecords(), defaultPrevented,
 *   stopPropagation, gotpointercapture, and native HTML interactive tags, and
 *   open the composer only when the page ignored the tap. Elements that react
 *   are remembered in a WeakSet so desktop hover outlines stop showing on them.
 * - One-shot Pick element (`pickMode`, or Option+Click on desktop): pair goes
 *   first behind a top-layer shield so the page receives zero events; tapping
 *   any control, disabled button, or open Radix option targets it cleanly.
 * - Screenshot (`captureMode`, or Shift+Drag): region marquee on the same
 *   top-layer shield without altering host page styles.
 */
import type { PointerEvent as ReactPointerEvent } from "react";
import { useEffect, useRef, useState } from "react";
import type { Anchor } from "@ryansaxe/pair-protocol/overlay-types";
import { findScrollContainer } from "../actions.ts";
import { clipRectToAncestors, computeStableSelector } from "../anchors.ts";
import { ensureWindowGuard } from "../windowGuard.ts";
import {
  buildRegionAnchor,
  hasActiveTextSelection,
  isAriaWidgetOrPopup,
  isEphemeralPopupElement,
  isExcludedHostTarget,
  isInteractiveCustomControl,
  isMeaningfulMutation,
  isNativeInteractive,
  labelForElement,
  pickClickTarget,
  pickHoverBlock,
  resolveTargetUnderPoint,
  type BoxRect,
} from "./commentTargeting.ts";

export type { BoxRect };

export interface PickElementMeta {
  readonly captureCrop: boolean;
}

export interface ShieldPointerHandlers {
  readonly onPointerDown: (event: ReactPointerEvent<HTMLDivElement>) => void;
  readonly onPointerMove: (event: ReactPointerEvent<HTMLDivElement>) => void;
  readonly onPointerUp: (event: ReactPointerEvent<HTMLDivElement>) => void;
  readonly onPointerCancel: () => void;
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

interface TapSession {
  x: number;
  y: number;
  scrollY: number;
  scrollContainer: HTMLElement | null;
  containerScrollTop: number;
  scrolled: boolean;
  hadSelection: boolean;
  startTarget: Element;
  reacted: boolean;
  clickHandled: boolean;
  activeEvent: string | null;
}

function createTapSession(event: PointerEvent, hit: Element): TapSession {
  const scrollContainer = findScrollContainer(hit);
  return {
    x: event.clientX,
    y: event.clientY,
    scrollY: window.scrollY,
    scrollContainer,
    containerScrollTop: scrollContainer?.scrollTop ?? 0,
    scrolled: false,
    hadSelection: hasActiveTextSelection(),
    startTarget: hit,
    reacted: false,
    clickHandled: false,
    activeEvent: "pointerdown",
  };
}

function didTapSessionScroll(session: TapSession): boolean {
  if (session.scrolled) return true;
  if (Math.abs(window.scrollY - session.scrollY) >= 4) return true;
  if (
    session.scrollContainer &&
    Math.abs(session.scrollContainer.scrollTop - session.containerScrollTop) >=
      4
  ) {
    return true;
  }
  return false;
}

interface ShiftDragState {
  x: number;
  y: number;
}

function clearTimerRef(ref: { current: number | null }): void {
  if (ref.current !== null) {
    window.clearTimeout(ref.current);
    ref.current = null;
  }
}

function isHoverCapable(pointerType: string): boolean {
  if (pointerType === "touch") return false;
  return !(
    typeof window.matchMedia === "function" &&
    window.matchMedia("(hover: none)").matches
  );
}

function resolvePointerHit(event: PointerEvent): Element | null {
  return event.target instanceof Element
    ? event.target
    : document.elementFromPoint(event.clientX, event.clientY);
}

function buildElementAnchor(target: Element): {
  anchor: Anchor;
  rect: BoxRect;
  captureCrop: boolean;
} {
  const raw = target.getBoundingClientRect();
  const r = clipRectToAncestors(target, raw) ?? raw;
  const scrollContainer = findScrollContainer(target.parentElement);
  return {
    anchor: {
      kind: "element",
      selector: computeStableSelector(target),
      label: labelForElement(target),
      scrollY: Math.max(
        0,
        Math.round(scrollContainer?.scrollTop ?? window.scrollY),
      ),
    },
    rect: { left: r.left, top: r.top, width: r.width, height: r.height },
    captureCrop: isEphemeralPopupElement(target),
  };
}

function rectFromTarget(target: Element): BoxRect | null {
  const clipped = clipRectToAncestors(target, target.getBoundingClientRect());
  if (!clipped) return null;
  return {
    left: clipped.left,
    top: clipped.top,
    width: clipped.width,
    height: clipped.height,
  };
}

function markElementReacted(target: Element, reacted: WeakSet<Element>): void {
  reacted.add(target);
  const block = pickClickTarget(target);
  if (block) reacted.add(block);
}

function isStaticInteractiveHit(hit: Element): boolean {
  if (isNativeInteractive(hit) || isAriaWidgetOrPopup(hit)) return true;
  return isInteractiveCustomControl(hit, pickClickTarget(hit));
}

function hasMeaningfulMutation(
  observer: MutationObserver,
  hostElement: HTMLElement,
): boolean {
  return observer
    .takeRecords()
    .some((rec) => isMeaningfulMutation(rec, hostElement));
}

function useHoverRectState(
  canHover: boolean,
): [BoxRect | null, (next: BoxRect | null) => void] {
  const [hoverRect, setHoverRect] = useState<BoxRect | null>(null);
  const [prevCanHover, setPrevCanHover] = useState(canHover);
  if (prevCanHover !== canHover) {
    setPrevCanHover(canHover);
    if (hoverRect !== null) setHoverRect(null);
  }
  return [canHover ? hoverRect : null, setHoverRect];
}

function computeDragBox(
  start: { x: number; y: number },
  end: { x: number; y: number },
): BoxRect {
  return {
    left: Math.min(start.x, end.x),
    top: Math.min(start.y, end.y),
    width: Math.max(24, Math.abs(end.x - start.x)),
    height: Math.max(24, Math.abs(end.y - start.y)),
  };
}

export function useCommentMode(options: {
  enabled: boolean;
  pickMode: boolean;
  captureMode: boolean;
  allowShiftCapture?: boolean;
  hostElement: HTMLElement;
  ignoreSelectors?: readonly string[];
  guardClickUntilRef?: { current: number };
  hasHighlightAt?: (clientX: number, clientY: number) => boolean;
  onPickElement: (anchor: Anchor, rect: BoxRect, meta: PickElementMeta) => void;
  onPickRegion: (info: {
    anchor: Anchor;
    rect: BoxRect;
    mermaidSource?: string;
  }) => void;
  onExitPick?: () => void;
  onExitCapture?: () => void;
}): {
  hoverRect: BoxRect | null;
  dragRect: BoxRect | null;
  shieldHandlers: ShieldPointerHandlers;
} {
  const {
    enabled,
    pickMode,
    captureMode,
    allowShiftCapture = true,
    hostElement,
    ignoreSelectors,
    guardClickUntilRef,
    hasHighlightAt,
    onPickElement,
    onPickRegion,
    onExitPick,
    onExitCapture,
  } = options;
  const shieldActive = pickMode || captureMode;
  const passiveActive = enabled && !shieldActive;
  const canHover = (enabled || pickMode) && !captureMode;
  const [hoverRect, setHoverRect] = useHoverRectState(canHover);
  const [dragRect, setDragRect] = useState<BoxRect | null>(null);

  const reactedRef = useRef<WeakSet<Element>>(new WeakSet());
  const pendingHoverRef = useRef<Element | null>(null);
  const lastPointerRef = useRef<{ x: number; y: number } | null>(null);
  const hoverTimerRef = useRef<number | null>(null);
  const fallbackTimerRef = useRef<number | null>(null);
  const tapSessionRef = useRef<TapSession | null>(null);
  const shiftDragRef = useRef<ShiftDragState | null>(null);
  const shieldStartRef = useRef<{ x: number; y: number } | null>(null);
  const suppressAltClickUntilRef = useRef(0);

  const stateRef = useRef({
    enabled,
    pickMode,
    captureMode,
    allowShiftCapture,
    ignoreSelectors,
    guardClickUntilRef,
    hasHighlightAt,
    onPickElement,
    onPickRegion,
    onExitPick,
    onExitCapture,
  });

  useEffect(() => {
    stateRef.current = {
      enabled,
      pickMode,
      captureMode,
      allowShiftCapture,
      ignoreSelectors,
      guardClickUntilRef,
      hasHighlightAt,
      onPickElement,
      onPickRegion,
      onExitPick,
      onExitCapture,
    };
    const guard = ensureWindowGuard(hostElement.id);
    guard.shieldActive = shieldActive;
    if (shieldActive) {
      tapSessionRef.current = null;
      shiftDragRef.current = null;
      clearTimerRef(fallbackTimerRef);
      clearTimerRef(hoverTimerRef);
      pendingHoverRef.current = null;
    }
    return (): void => {
      guard.shieldActive = false;
    };
  }, [
    enabled,
    pickMode,
    captureMode,
    shieldActive,
    allowShiftCapture,
    hostElement.id,
    ignoreSelectors,
    guardClickUntilRef,
    hasHighlightAt,
    onPickElement,
    onPickRegion,
    onExitPick,
    onExitCapture,
  ]);

  // Passive page-goes-first observer + desktop hover & Alt+Click + Shift+Drag
  useEffect(() => {
    if (!passiveActive && !allowShiftCapture) return undefined;

    const clearHover = (): void => {
      clearTimerRef(hoverTimerRef);
      pendingHoverRef.current?.removeAttribute("data-pair-comment-target");
      pendingHoverRef.current = null;
      setHoverRect(null);
    };

    const observer = new MutationObserver((records) => {
      if (pendingHoverRef.current && !pendingHoverRef.current.isConnected) {
        clearHover();
      }
      const session = tapSessionRef.current;
      if (!session || session.activeEvent === null) return;
      if (records.some((rec) => isMeaningfulMutation(rec, hostElement))) {
        session.reacted = true;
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
      if (pendingHoverRef.current === target) return;
      clearTimerRef(hoverTimerRef);
      pendingHoverRef.current?.removeAttribute("data-pair-comment-target");
      pendingHoverRef.current = target;
      target.setAttribute("data-pair-comment-target", "true");
      setHoverRect(null);
      hoverTimerRef.current = window.setTimeout(() => {
        hoverTimerRef.current = null;
        if (pendingHoverRef.current !== target || !target.isConnected) return;
        setHoverRect(rectFromTarget(target));
      }, HOVER_DWELL_MS);
    };

    const evaluateHover = (x: number, y: number, altKey: boolean): void => {
      const selectors = stateRef.current.ignoreSelectors;
      if (altKey) {
        const anyTarget = resolveTargetUnderPoint(
          { x, y },
          hostElement,
          selectors,
        );
        if (anyTarget) scheduleHover(anyTarget);
        else clearHover();
        return;
      }
      const hit = document.elementFromPoint(x, y);
      if (!hit || isExcludedHostTarget(hit, hostElement, selectors)) {
        clearHover();
        return;
      }
      const block = pickHoverBlock(hit, reactedRef.current);
      if (block) scheduleHover(block);
      else clearHover();
    };

    const isGuarded = (): boolean => {
      const guard = stateRef.current.guardClickUntilRef;
      return Boolean(guard && performance.now() < guard.current);
    };

    const isTapBlockedByState = (
      session: TapSession,
      point: { x: number; y: number },
      detail: number,
    ): boolean => {
      const cur = stateRef.current;
      if (!cur.enabled || cur.pickMode || cur.captureMode) return true;
      if (session.hadSelection || detail >= 2) return true;
      if (didTapSessionScroll(session)) return true;
      return (
        hasActiveTextSelection() ||
        Boolean(cur.hasHighlightAt?.(point.x, point.y))
      );
    };

    const finalizeTap = (
      session: TapSession,
      point: { x: number; y: number },
      detail: number,
    ): void => {
      if (tapSessionRef.current === session) tapSessionRef.current = null;
      clearTimerRef(fallbackTimerRef);
      window.setTimeout(() => {
        if (session.activeEvent !== null) session.reacted = true;
        if (session.reacted) {
          clearHover();
          markElementReacted(session.startTarget, reactedRef.current);
          return;
        }
        if (isTapBlockedByState(session, point, detail)) return;
        const selectors = stateRef.current.ignoreSelectors;
        const target = session.startTarget.isConnected
          ? pickClickTarget(session.startTarget)
          : null;
        if (
          !target ||
          isExcludedHostTarget(target, hostElement, selectors) ||
          isInteractiveCustomControl(session.startTarget, target)
        ) {
          return;
        }
        const picked = buildElementAnchor(target);
        clearHover();
        stateRef.current.onPickElement(picked.anchor, picked.rect, {
          captureCrop: picked.captureCrop,
        });
      }, 0);
    };

    const handleAltPointerDown = (event: PointerEvent): boolean => {
      if (!event.altKey || !stateRef.current.enabled) return false;
      const target = resolveTargetUnderPoint(
        { x: event.clientX, y: event.clientY },
        hostElement,
        stateRef.current.ignoreSelectors,
      );
      if (!target) return false;
      event.preventDefault();
      event.stopPropagation();
      event.stopImmediatePropagation();
      suppressAltClickUntilRef.current = performance.now() + 350;
      clearHover();
      const picked = buildElementAnchor(target);
      stateRef.current.onPickElement(picked.anchor, picked.rect, {
        captureCrop: picked.captureCrop,
      });
      return true;
    };

    const beginWatchedEvent = (session: TapSession, type: string): void => {
      if (session.activeEvent !== null) {
        session.reacted = true;
        markElementReacted(session.startTarget, reactedRef.current);
      }
      session.activeEvent = type;
    };

    const handleCapturePointerDown = (event: PointerEvent): void => {
      suppressAltClickUntilRef.current = 0;
      clearHover();
      if (event.button !== 0 || isGuarded()) {
        tapSessionRef.current = null;
        return;
      }
      if (stateRef.current.allowShiftCapture && event.shiftKey) {
        event.preventDefault();
        clearHover();
        shiftDragRef.current = { x: event.clientX, y: event.clientY };
        return;
      }
      if (handleAltPointerDown(event) || !stateRef.current.enabled) return;
      observer.takeRecords();
      const hit = resolvePointerHit(event);
      if (
        !hit ||
        isExcludedHostTarget(
          hit,
          hostElement,
          stateRef.current.ignoreSelectors,
        ) ||
        isStaticInteractiveHit(hit)
      ) {
        tapSessionRef.current = null;
        return;
      }
      tapSessionRef.current = createTapSession(event, hit);
    };

    const onCaptureEvent = (event: Event): void => {
      if (event.composedPath().includes(hostElement)) return;
      if (
        ALT_SUPPRESSED_EVENTS.has(event.type) &&
        performance.now() <= suppressAltClickUntilRef.current
      ) {
        event.preventDefault();
        event.stopPropagation();
        event.stopImmediatePropagation();
        if (event.type === "click") suppressAltClickUntilRef.current = 0;
        return;
      }
      if (event.type === "pointerdown" && event instanceof PointerEvent) {
        handleCapturePointerDown(event);
        return;
      }
      const session = tapSessionRef.current;
      if (!session) return;
      observer.takeRecords();
      beginWatchedEvent(session, event.type);
    };

    const handleBubblePointerUp = (
      session: TapSession,
      event: PointerEvent,
    ): void => {
      const dist = Math.hypot(
        event.clientX - session.x,
        event.clientY - session.y,
      );
      if (dist >= 6 || didTapSessionScroll(session)) {
        tapSessionRef.current = null;
        return;
      }
      const pt = { x: event.clientX, y: event.clientY };
      const detail = event.detail;
      clearTimerRef(fallbackTimerRef);
      fallbackTimerRef.current = window.setTimeout(() => {
        fallbackTimerRef.current = null;
        if (!session.clickHandled && tapSessionRef.current === session) {
          finalizeTap(session, pt, detail);
        }
      }, WEBKIT_CLICK_FALLBACK_MS);
    };

    const onBubbleEvent = (event: Event): void => {
      if (event.composedPath().includes(hostElement)) return;
      const session = tapSessionRef.current;
      if (!session) return;
      if (session.activeEvent === event.type) session.activeEvent = null;
      if (
        event.defaultPrevented ||
        hasMeaningfulMutation(observer, hostElement)
      ) {
        session.reacted = true;
      }
      queueMicrotask(() => {
        if (hasMeaningfulMutation(observer, hostElement)) {
          session.reacted = true;
          markElementReacted(session.startTarget, reactedRef.current);
        }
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
      // WebKit/Safari fires implicit touch gotpointercapture on every tapped element.
      if (
        event instanceof PointerEvent &&
        event.pointerType === "touch" &&
        !(event.target instanceof HTMLCanvasElement)
      ) {
        return;
      }
      const session = tapSessionRef.current;
      if (session) session.reacted = true;
    };

    const onPointerMove = (event: PointerEvent): void => {
      const shiftStart = shiftDragRef.current;
      if (shiftStart) {
        const width = Math.abs(event.clientX - shiftStart.x);
        const height = Math.abs(event.clientY - shiftStart.y);
        if (width >= 8 || height >= 8) {
          setDragRect({
            left: Math.min(shiftStart.x, event.clientX),
            top: Math.min(shiftStart.y, event.clientY),
            width,
            height,
          });
        }
        return;
      }
      if (
        !stateRef.current.enabled ||
        !isHoverCapable(event.pointerType) ||
        event.buttons !== 0 ||
        tapSessionRef.current !== null
      ) {
        clearHover();
        return;
      }
      if (event.composedPath().includes(hostElement)) {
        lastPointerRef.current = null;
        clearHover();
        return;
      }
      lastPointerRef.current = { x: event.clientX, y: event.clientY };
      evaluateHover(event.clientX, event.clientY, event.altKey);
    };

    const onShiftPointerUp = (event: PointerEvent): void => {
      const start = shiftDragRef.current;
      if (!start) return;
      shiftDragRef.current = null;
      setDragRect(null);
      const dist = Math.hypot(event.clientX - start.x, event.clientY - start.y);
      if (dist < 10) return;
      const rect = computeDragBox(start, {
        x: event.clientX,
        y: event.clientY,
      });
      const region = buildRegionAnchor(
        rect,
        hostElement,
        stateRef.current.ignoreSelectors,
      );
      stateRef.current.onPickRegion({
        anchor: region.anchor,
        rect,
        mermaidSource: region.mermaidSource,
      });
    };

    const onKeyModifier = (event: KeyboardEvent): void => {
      if (event.key === "Escape" && shiftDragRef.current) {
        shiftDragRef.current = null;
        setDragRect(null);
        return;
      }
      if (event.key === "Alt" && lastPointerRef.current) {
        evaluateHover(
          lastPointerRef.current.x,
          lastPointerRef.current.y,
          event.altKey,
        );
      }
    };

    const onCancel = (): void => {
      tapSessionRef.current = null;
      shiftDragRef.current = null;
      setDragRect(null);
      clearHover();
    };

    const onDocumentScroll = (event: Event): void => {
      clearHover();
      if (event.composedPath().includes(hostElement)) return;
      const session = tapSessionRef.current;
      if (session) session.scrolled = true;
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
    document.addEventListener("scroll", onDocumentScroll, {
      capture: true,
      passive: true,
    });

    return (): void => {
      observer.disconnect();
      pendingHoverRef.current?.removeAttribute("data-pair-comment-target");
      pendingHoverRef.current = null;
      clearTimerRef(hoverTimerRef);
      clearTimerRef(fallbackTimerRef);
      for (const type of WATCHED_TAP_EVENTS) {
        window.removeEventListener(type, onCaptureEvent, true);
        window.removeEventListener(type, onBubbleEvent, false);
      }
      window.removeEventListener(
        "gotpointercapture",
        onGotPointerCapture,
        true,
      );
      document.removeEventListener("pointermove", onPointerMove, true);
      document.removeEventListener("pointerup", onShiftPointerUp, true);
      document.removeEventListener("pointercancel", onCancel, true);
      document.removeEventListener("pointerleave", clearHover);
      window.removeEventListener("keydown", onKeyModifier, true);
      window.removeEventListener("keyup", onKeyModifier, true);
      window.removeEventListener("blur", clearHover);
      document.removeEventListener("scroll", onDocumentScroll, true);
    };
  }, [passiveActive, allowShiftCapture, hostElement, setHoverRect]);

  const shieldHandlers: ShieldPointerHandlers = {
    onPointerDown: (event) => {
      if (event.button !== 0) return;
      event.preventDefault();
      event.stopPropagation();
      shieldStartRef.current = { x: event.clientX, y: event.clientY };
      if (stateRef.current.captureMode) {
        setHoverRect(null);
        setDragRect(null);
      }
    },
    onPointerMove: (event) => {
      event.stopPropagation();
      if (stateRef.current.captureMode) {
        const start = shieldStartRef.current;
        if (!start) return;
        const width = Math.abs(event.clientX - start.x);
        const height = Math.abs(event.clientY - start.y);
        if (width >= 6 || height >= 6) {
          setDragRect({
            left: Math.min(start.x, event.clientX),
            top: Math.min(start.y, event.clientY),
            width,
            height,
          });
        }
        return;
      }
      if (!stateRef.current.pickMode || !isHoverCapable(event.pointerType)) {
        return;
      }
      const target = resolveTargetUnderPoint(
        { x: event.clientX, y: event.clientY },
        hostElement,
        stateRef.current.ignoreSelectors,
      );
      setHoverRect(target ? rectFromTarget(target) : null);
    },
    onPointerUp: (event) => {
      event.preventDefault();
      event.stopPropagation();
      const start = shieldStartRef.current;
      shieldStartRef.current = null;
      if (!start) return;
      const dist = Math.hypot(event.clientX - start.x, event.clientY - start.y);
      if (stateRef.current.captureMode) {
        setDragRect(null);
        if (dist < 10) return;
        const rect = computeDragBox(start, {
          x: event.clientX,
          y: event.clientY,
        });
        stateRef.current.onExitCapture?.();
        const region = buildRegionAnchor(
          rect,
          hostElement,
          stateRef.current.ignoreSelectors,
        );
        stateRef.current.onPickRegion({
          anchor: region.anchor,
          rect,
          mermaidSource: region.mermaidSource,
        });
        return;
      }
      if (!stateRef.current.pickMode || dist >= 16) return;
      const target = resolveTargetUnderPoint(
        { x: event.clientX, y: event.clientY },
        hostElement,
        stateRef.current.ignoreSelectors,
      );
      setHoverRect(null);
      if (!target) {
        stateRef.current.onExitPick?.();
        return;
      }
      const picked = buildElementAnchor(target);
      stateRef.current.onExitPick?.();
      stateRef.current.onPickElement(picked.anchor, picked.rect, {
        captureCrop: picked.captureCrop,
      });
    },
    onPointerCancel: () => {
      shieldStartRef.current = null;
      setDragRect(null);
      setHoverRect(null);
    },
  };

  return {
    hoverRect,
    dragRect: captureMode || allowShiftCapture ? dragRect : null,
    shieldHandlers,
  };
}
