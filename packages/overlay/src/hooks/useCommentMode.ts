/**
 * Comment and universal region-capture interaction hook:
 * - Comment ON: interactive controls pass through on normal clicks (with
 *   pointer cursor) and can be pinned with Alt/Option+Click; selectable text
 *   shows an I-beam cursor and supports drag, double-click, and triple-click
 *   selection; non-text blocks show a calm opacity-only settled hover outline
 *   (no flying morphs) and pin on click.
 * - Universal region capture: triggered anywhere on the page (over text, code,
 *   UI, charts, or diagrams) via captureMode (dock button / S) or Shift+Drag.
 */
import { useEffect, useRef, useState } from "react";
import type { Anchor } from "@ryansaxe/pair-protocol/overlay-types";
import { clipRectToAncestors, computeStableSelector } from "../anchors.ts";
import {
  buildRegionAnchor,
  COMMENT_MODE_CSS,
  hasActiveTextSelection,
  isExcludedHostTarget,
  isInteractiveControl,
  labelForElement,
  pickClickTarget,
  pickHoverBlock,
  resolveClickTarget,
  type BoxRect,
} from "./commentTargeting.ts";

export type { BoxRect };

const HOVER_DWELL_MS = 95;
const STYLE_ELEMENT_ID = "__pair_comment_mode_style__";

function ensureCommentStyleElement(): () => void {
  let styleEl = document.getElementById(STYLE_ELEMENT_ID);
  const created = styleEl === null;
  if (!styleEl) {
    styleEl = document.createElement("style");
    styleEl.id = STYLE_ELEMENT_ID;
    styleEl.textContent = COMMENT_MODE_CSS;
    (document.head ?? document.documentElement).append(styleEl);
  }
  return (): void => {
    if (created) styleEl.remove();
  };
}

function clearTimerRef(ref: { current: number | null }): void {
  if (ref.current !== null) {
    window.clearTimeout(ref.current);
    ref.current = null;
  }
}

function setRootFlag(name: string, active: boolean): void {
  if (active) document.documentElement.setAttribute(name, "true");
  else document.documentElement.removeAttribute(name);
}

function isHoverCapable(event: PointerEvent): boolean {
  if (event.pointerType === "touch") return false;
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

interface PointerStart {
  x: number;
  y: number;
  scrollY: number;
  hadSelection: boolean;
  allowRegionDrag: boolean;
  labelPassThrough: boolean;
  altKey: boolean;
  overText: boolean;
  clickDetail: number;
  target: Element | null;
}

function isStationaryElementClick(
  start: PointerStart,
  event: PointerEvent,
  dist: number,
): boolean {
  if (start.hadSelection || dist >= 6) return false;
  if (Math.abs(window.scrollY - start.scrollY) >= 4) return false;
  return start.clickDetail < 2 && event.detail < 2;
}

function createPointerStart(
  event: PointerEvent,
  hit: Element,
  allowRegionDrag: boolean,
): PointerStart | null {
  if (allowRegionDrag) {
    return {
      x: event.clientX,
      y: event.clientY,
      scrollY: window.scrollY,
      hadSelection: false,
      allowRegionDrag: true,
      labelPassThrough: false,
      altKey: event.altKey,
      overText: false,
      clickDetail: event.detail,
      target: null,
    };
  }
  if (isInteractiveControl(hit) && !event.altKey) {
    if (hit.closest("label") === null) return null;
    return {
      x: event.clientX,
      y: event.clientY,
      scrollY: window.scrollY,
      hadSelection: hasActiveTextSelection(),
      allowRegionDrag: false,
      labelPassThrough: true,
      altKey: false,
      overText: true,
      clickDetail: event.detail,
      target: null,
    };
  }
  const target = pickClickTarget(hit);
  if (!target) return null;
  return {
    x: event.clientX,
    y: event.clientY,
    scrollY: window.scrollY,
    hadSelection: hasActiveTextSelection(),
    allowRegionDrag: false,
    labelPassThrough: false,
    altKey: event.altKey,
    overText: false,
    clickDetail: event.detail,
    target,
  };
}

function buildElementAnchor(target: Element): {
  anchor: Anchor;
  rect: BoxRect;
} {
  const raw = target.getBoundingClientRect();
  const r = clipRectToAncestors(target, raw) ?? raw;
  return {
    anchor: {
      kind: "element",
      selector: computeStableSelector(target),
      label: labelForElement(target),
      scrollY: Math.max(0, Math.round(window.scrollY)),
    },
    rect: { left: r.left, top: r.top, width: r.width, height: r.height },
  };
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

export function useCommentMode(options: {
  enabled: boolean;
  captureMode: boolean;
  allowShiftCapture?: boolean;
  hostElement: HTMLElement;
  ignoreSelectors?: readonly string[];
  guardClickUntilRef?: { current: number };
  hasHighlightAt?: (clientX: number, clientY: number) => boolean;
  onPickElement: (anchor: Anchor, rect: BoxRect) => void;
  onPickRegion: (info: {
    anchor: Anchor;
    rect: BoxRect;
    mermaidSource?: string;
  }) => void;
  onExitCapture?: () => void;
}): {
  hoverRect: BoxRect | null;
  dragRect: BoxRect | null;
} {
  const {
    enabled,
    captureMode,
    allowShiftCapture = enabled,
    hostElement,
    ignoreSelectors,
    guardClickUntilRef,
    hasHighlightAt,
    onPickElement,
    onPickRegion,
    onExitCapture,
  } = options;
  const active = enabled || captureMode || allowShiftCapture;
  const [hoverRect, setHoverRect] = useHoverRectState(enabled && !captureMode);
  const [dragRect, setDragRect] = useState<BoxRect | null>(null);
  const pendingTargetRef = useRef<Element | null>(null);
  const cursorTargetRef = useRef<Element | null>(null);
  const lastPointerRef = useRef<{ x: number; y: number } | null>(null);
  const hoverTimerRef = useRef<number | null>(null);
  const dragStartRef = useRef<PointerStart | null>(null);
  const suppressClickUntilRef = useRef(0);
  const tapTimerRef = useRef<number | null>(null);
  const flagsRef = useRef({
    enabled,
    captureMode,
    allowShiftCapture,
    ignoreSelectors,
  });
  const callbacksRef = useRef({
    onPickElement,
    onPickRegion,
    hasHighlightAt,
    onExitCapture,
    guardClickUntilRef,
  });

  useEffect(() => {
    flagsRef.current = {
      enabled,
      captureMode,
      allowShiftCapture,
      ignoreSelectors,
    };
    callbacksRef.current = {
      onPickElement,
      onPickRegion,
      hasHighlightAt,
      onExitCapture,
      guardClickUntilRef,
    };
    setRootFlag("data-pair-comment-mode", enabled);
    setRootFlag("data-pair-capture-mode", captureMode);
    if (!enabled || captureMode) {
      setRootFlag("data-pair-comment-alt", false);
      clearTimerRef(hoverTimerRef);
      pendingTargetRef.current = null;
      cursorTargetRef.current?.removeAttribute("data-pair-comment-target");
      cursorTargetRef.current = null;
    }
  }, [
    enabled,
    captureMode,
    allowShiftCapture,
    ignoreSelectors,
    guardClickUntilRef,
    onPickElement,
    onPickRegion,
    hasHighlightAt,
    onExitCapture,
  ]);

  useEffect(() => {
    if (!active) {
      pendingTargetRef.current = null;
      cursorTargetRef.current?.removeAttribute("data-pair-comment-target");
      cursorTargetRef.current = null;
      lastPointerRef.current = null;
      dragStartRef.current = null;
      suppressClickUntilRef.current = 0;
      clearTimerRef(hoverTimerRef);
      clearTimerRef(tapTimerRef);
      setRootFlag("data-pair-comment-mode", false);
      setRootFlag("data-pair-capture-mode", false);
      setRootFlag("data-pair-comment-alt", false);
      return undefined;
    }

    const detachStyle = ensureCommentStyleElement();
    setRootFlag("data-pair-comment-mode", flagsRef.current.enabled);
    setRootFlag("data-pair-capture-mode", flagsRef.current.captureMode);

    const setCursorTarget = (next: Element | null): void => {
      const prev = cursorTargetRef.current;
      if (prev === next) return;
      prev?.removeAttribute("data-pair-comment-target");
      cursorTargetRef.current = next;
      next?.setAttribute("data-pair-comment-target", "true");
    };

    const clearHover = (): void => {
      clearTimerRef(hoverTimerRef);
      pendingTargetRef.current = null;
      setCursorTarget(null);
      setHoverRect(null);
    };

    const scheduleHoverRect = (target: Element): void => {
      setCursorTarget(target);
      if (pendingTargetRef.current === target) return;
      clearTimerRef(hoverTimerRef);
      pendingTargetRef.current = target;
      setHoverRect(null);
      hoverTimerRef.current = window.setTimeout(() => {
        hoverTimerRef.current = null;
        if (
          !flagsRef.current.enabled ||
          flagsRef.current.captureMode ||
          pendingTargetRef.current !== target ||
          !target.isConnected
        ) {
          return;
        }
        const clipped = clipRectToAncestors(
          target,
          target.getBoundingClientRect(),
        );
        if (clipped) {
          setHoverRect({
            left: clipped.left,
            top: clipped.top,
            width: clipped.width,
            height: clipped.height,
          });
        }
      }, HOVER_DWELL_MS);
    };

    const evaluateHoverPoint = (
      x: number,
      y: number,
      altKey: boolean,
    ): void => {
      const hit = document.elementFromPoint(x, y);
      if (
        !hit ||
        isExcludedHostTarget(hit, hostElement, flagsRef.current.ignoreSelectors)
      ) {
        clearHover();
        return;
      }
      setRootFlag("data-pair-comment-alt", altKey);
      const target = pickHoverBlock(hit, altKey);
      if (!target) {
        clearHover();
        return;
      }
      scheduleHoverRect(target);
    };

    const updateHoverState = (event: PointerEvent): void => {
      if (event.composedPath().includes(hostElement)) {
        lastPointerRef.current = null;
        clearHover();
        return;
      }
      lastPointerRef.current = { x: event.clientX, y: event.clientY };
      evaluateHoverPoint(event.clientX, event.clientY, event.altKey);
    };

    const onPointerMove = (event: PointerEvent): void => {
      const start = dragStartRef.current;
      if (start) {
        const width = Math.abs(event.clientX - start.x);
        const height = Math.abs(event.clientY - start.y);
        if (width >= 4 || height >= 4) clearHover();
        if (start.allowRegionDrag && (width >= 8 || height >= 8)) {
          setDragRect({
            left: Math.min(start.x, event.clientX),
            top: Math.min(start.y, event.clientY),
            width,
            height,
          });
        }
        return;
      }
      if (!flagsRef.current.enabled || flagsRef.current.captureMode) {
        clearHover();
        return;
      }
      if (isHoverCapable(event)) updateHoverState(event);
    };

    const startRegionCapture = (
      event: PointerEvent,
      hit: Element | null,
    ): void => {
      if (hit && (hit === hostElement || hostElement.contains(hit))) {
        return;
      }
      event.preventDefault();
      clearHover();
      dragStartRef.current = createPointerStart(
        event,
        hit ?? document.body,
        true,
      );
    };

    const isClickGuarded = (): boolean => {
      const guard = callbacksRef.current.guardClickUntilRef;
      return Boolean(guard && performance.now() < guard.current);
    };

    const shouldStartCapture = (event: PointerEvent): boolean =>
      flagsRef.current.captureMode ||
      (flagsRef.current.allowShiftCapture && event.shiftKey);

    const onPointerDown = (event: PointerEvent): void => {
      if (isClickGuarded()) {
        clearHover();
        return;
      }
      if (event.button !== 0) return;
      if (event.composedPath().includes(hostElement)) return;
      clearTimerRef(hoverTimerRef);
      clearTimerRef(tapTimerRef);
      const hit = resolvePointerHit(event);
      if (shouldStartCapture(event)) {
        startRegionCapture(event, hit);
        return;
      }
      if (
        !flagsRef.current.enabled ||
        !hit ||
        isExcludedHostTarget(hit, hostElement, flagsRef.current.ignoreSelectors)
      ) {
        clearHover();
        return;
      }
      const nextStart = createPointerStart(event, hit, false);
      dragStartRef.current = nextStart;
      if (!nextStart) clearHover();
    };

    const finishRegionDrag = (
      start: PointerStart,
      event: PointerEvent,
      dist: number,
    ): void => {
      setDragRect(null);
      if (dist < 10) {
        if (flagsRef.current.captureMode) {
          suppressClickUntilRef.current = performance.now() + 250;
        }
        return;
      }
      const rect: BoxRect = {
        left: Math.min(start.x, event.clientX),
        top: Math.min(start.y, event.clientY),
        width: Math.max(24, Math.abs(event.clientX - start.x)),
        height: Math.max(24, Math.abs(event.clientY - start.y)),
      };
      suppressClickUntilRef.current = performance.now() + 250;
      callbacksRef.current.onExitCapture?.();
      const region = buildRegionAnchor(
        rect,
        hostElement,
        flagsRef.current.ignoreSelectors,
      );
      callbacksRef.current.onPickRegion({
        anchor: region.anchor,
        rect,
        mermaidSource: region.mermaidSource,
      });
    };

    const handleLabelPassThroughUp = (
      start: PointerStart,
      event: PointerEvent,
      dist: number,
    ): void => {
      const selected =
        start.clickDetail >= 2 ||
        event.detail >= 2 ||
        (dist >= 6 && hasActiveTextSelection());
      if (selected) suppressClickUntilRef.current = performance.now() + 250;
    };

    const onPointerUp = (event: PointerEvent): void => {
      const start = dragStartRef.current;
      dragStartRef.current = null;
      if (isClickGuarded()) {
        clearHover();
        return;
      }
      if (!start) return;
      const dist = Math.hypot(event.clientX - start.x, event.clientY - start.y);
      if (start.allowRegionDrag) {
        finishRegionDrag(start, event, dist);
        return;
      }
      setDragRect(null);
      if (start.labelPassThrough) {
        clearHover();
        handleLabelPassThroughUp(start, event, dist);
        return;
      }
      if (!isStationaryElementClick(start, event, dist)) {
        clearHover();
        return;
      }
      suppressClickUntilRef.current = performance.now() + 250;
      const cx = event.clientX;
      const cy = event.clientY;
      tapTimerRef.current = window.setTimeout(() => {
        tapTimerRef.current = null;
        if (
          !flagsRef.current.enabled ||
          hasActiveTextSelection() ||
          callbacksRef.current.hasHighlightAt?.(cx, cy)
        ) {
          clearHover();
          return;
        }
        const selectors = flagsRef.current.ignoreSelectors;
        const target = start.target?.isConnected
          ? start.target
          : resolveClickTarget({ x: cx, y: cy }, hostElement, selectors);
        if (!target || isExcludedHostTarget(target, hostElement, selectors)) {
          clearHover();
          return;
        }
        const picked = buildElementAnchor(target);
        clearHover();
        callbacksRef.current.onPickElement(picked.anchor, picked.rect);
      }, 0);
    };

    const onTouchMove = (event: TouchEvent): void => {
      if (!flagsRef.current.captureMode) return;
      if (event.composedPath().includes(hostElement)) return;
      event.preventDefault();
    };

    const onClickCapture = (event: MouseEvent): void => {
      if (event.composedPath().includes(hostElement)) return;
      if (performance.now() > suppressClickUntilRef.current) return;
      event.preventDefault();
      event.stopPropagation();
      event.stopImmediatePropagation();
      const activeEl = document.activeElement;
      if (
        activeEl instanceof HTMLElement &&
        activeEl !== document.body &&
        !hostElement.contains(activeEl)
      ) {
        activeEl.blur();
      }
    };

    const onKeyModifier = (event: KeyboardEvent): void => {
      if (event.key === "Escape" && dragStartRef.current?.allowRegionDrag) {
        dragStartRef.current = null;
        setDragRect(null);
        suppressClickUntilRef.current = performance.now() + 250;
        callbacksRef.current.onExitCapture?.();
        event.preventDefault();
        event.stopPropagation();
        return;
      }
      if (flagsRef.current.enabled && !flagsRef.current.captureMode) {
        setRootFlag("data-pair-comment-alt", event.altKey);
        if (event.key === "Alt" && lastPointerRef.current) {
          evaluateHoverPoint(
            lastPointerRef.current.x,
            lastPointerRef.current.y,
            event.altKey,
          );
        }
      }
    };

    const onBlur = (): void => {
      setRootFlag("data-pair-comment-alt", false);
      clearHover();
    };

    const onPointerCancel = (): void => {
      dragStartRef.current = null;
      setDragRect(null);
      clearHover();
    };

    document.addEventListener("pointermove", onPointerMove, true);
    document.addEventListener("pointerdown", onPointerDown, true);
    document.addEventListener("pointerup", onPointerUp, true);
    document.addEventListener("click", onClickCapture, true);
    document.addEventListener("pointercancel", onPointerCancel, true);
    document.addEventListener("pointerleave", clearHover);
    document.addEventListener("touchstart", clearHover, { passive: true });
    document.addEventListener("touchmove", onTouchMove, { passive: false });
    window.addEventListener("keydown", onKeyModifier, true);
    window.addEventListener("keyup", onKeyModifier, true);
    window.addEventListener("blur", onBlur);
    window.addEventListener("scroll", clearHover, {
      capture: true,
      passive: true,
    });
    return (): void => {
      detachStyle();
      setCursorTarget(null);
      lastPointerRef.current = null;
      clearTimerRef(hoverTimerRef);
      clearTimerRef(tapTimerRef);
      setRootFlag("data-pair-comment-mode", false);
      setRootFlag("data-pair-capture-mode", false);
      setRootFlag("data-pair-comment-alt", false);
      document.removeEventListener("pointermove", onPointerMove, true);
      document.removeEventListener("pointerdown", onPointerDown, true);
      document.removeEventListener("pointerup", onPointerUp, true);
      document.removeEventListener("click", onClickCapture, true);
      document.removeEventListener("pointercancel", onPointerCancel, true);
      document.removeEventListener("pointerleave", clearHover);
      document.removeEventListener("touchstart", clearHover);
      document.removeEventListener("touchmove", onTouchMove);
      window.removeEventListener("keydown", onKeyModifier, true);
      window.removeEventListener("keyup", onKeyModifier, true);
      window.removeEventListener("blur", onBlur);
      window.removeEventListener("scroll", clearHover, true);
    };
  }, [active, hostElement, setHoverRect]);

  return {
    hoverRect,
    dragRect: active ? dragRect : null,
  };
}
