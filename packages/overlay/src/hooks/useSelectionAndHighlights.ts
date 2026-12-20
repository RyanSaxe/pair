/**
 * Captures host-document text selections outside the overlay Shadow DOM via
 * selectionchange (preserving iOS handle expansion and clipping selection
 * rects to overflow ancestors with document coordinates), paints CSS Custom
 * Highlights, and dismisses desktop popovers only on stationary clicks outside
 * (never closing on touch scroll or drag).
 */
import { useEffect, useRef, useState } from "react";
import type { Note, Thread } from "@ryansaxe/pair-protocol/overlay-types";
import { findScrollContainer } from "../actions.ts";
import {
  captureTextAnchor,
  clipRectToAncestors,
  invalidateAnchorTextCache,
  type TextAnchor,
} from "../anchors.ts";
import { isIgnoredElement } from "../chromeIgnore.ts";
import {
  ensureHighlightStyles,
  hitTestPaintedRange,
  paintHighlights,
  type PaintedRange,
} from "../highlights.ts";
import { isCoarsePointer } from "../viewport.ts";

export interface SelectionRect {
  left: number;
  top: number;
  width: number;
  height: number;
  docLeft: number;
  docTop: number;
}

export interface SelectionDraft {
  anchor: TextAnchor;
  rect: SelectionRect;
  docRect: { left: number; top: number; width: number; height: number };
}

function isRangeIgnored(
  range: Range,
  hostElement: HTMLElement,
  ignoreSelectors?: readonly string[],
): boolean {
  if (hostElement.contains(range.commonAncestorContainer)) return true;
  return (
    isIgnoredElement(range.commonAncestorContainer, ignoreSelectors) ||
    isIgnoredElement(range.startContainer, ignoreSelectors) ||
    isIgnoredElement(range.endContainer, ignoreSelectors)
  );
}

function extractSelectionRange(
  hostElement: HTMLElement,
  ignoreSelectors?: readonly string[],
): Range | null {
  const sel = window.getSelection();
  if (!sel || sel.isCollapsed || sel.rangeCount === 0) return null;
  if (sel.toString().trim().length === 0) return null;
  const range = sel.getRangeAt(0);
  return isRangeIgnored(range, hostElement, ignoreSelectors) ? null : range;
}

function measureSelectionRect(range: Range): DOMRect | null {
  const rawRect = range.getBoundingClientRect();
  if (rawRect.width > 0 || rawRect.height > 0) return rawRect;
  const rects = Array.from(range.getClientRects()).filter(
    (r) => r.width > 0 || r.height > 0,
  );
  const first = rects[0];
  if (!first) return null;
  let { left, top, right, bottom } = first;
  for (const r of rects.slice(1)) {
    left = Math.min(left, r.left);
    top = Math.min(top, r.top);
    right = Math.max(right, r.right);
    bottom = Math.max(bottom, r.bottom);
  }
  return new DOMRect(left, top, right - left, bottom - top);
}

function clipSelectionRange(range: Range): DOMRect | null {
  const rawRect = measureSelectionRect(range);
  if (!rawRect) return null;
  const node = range.commonAncestorContainer;
  const containerEl = node instanceof Element ? node : node.parentElement;
  return clipRectToAncestors(containerEl, rawRect);
}

function readCurrentSelection(
  hostElement: HTMLElement,
  allowOffscreen: boolean,
  ignoreSelectors?: readonly string[],
): SelectionDraft | null {
  const range = extractSelectionRange(hostElement, ignoreSelectors);
  if (!range) return null;
  const anchor = captureTextAnchor(range);
  if (!anchor) return null;
  const rect = clipSelectionRange(range);
  if (!rect) return null;
  const offscreen = rect.bottom < 0 || rect.top > window.innerHeight;
  if (!allowOffscreen && offscreen) return null;
  const docRect = {
    left: rect.left + window.scrollX,
    top: rect.top + window.scrollY,
    width: rect.width,
    height: rect.height,
  };
  return {
    anchor,
    rect: {
      left: rect.left,
      top: rect.top,
      width: rect.width,
      height: rect.height,
      docLeft: docRect.left,
      docTop: docRect.top,
    },
    docRect,
  };
}

interface PointerDownState {
  x: number;
  y: number;
  scrollY: number;
  scrollContainer: HTMLElement | null;
  containerScrollTop: number;
  scrolled: boolean;
  pointerType: string;
  wasDismissEnabled: boolean;
}

function didPointerScroll(start: PointerDownState | null): boolean {
  if (!start) return false;
  if (start.scrolled) return true;
  if (Math.abs(window.scrollY - start.scrollY) >= 4) return true;
  if (
    start.scrollContainer &&
    Math.abs(start.scrollContainer.scrollTop - start.containerScrollTop) >= 4
  ) {
    return true;
  }
  return false;
}

function createPointerDownState(
  event: PointerEvent,
  wasDismissEnabled: boolean,
): PointerDownState {
  const targetEl = event.target instanceof Element ? event.target : null;
  const scrollContainer = findScrollContainer(targetEl);
  return {
    x: event.clientX,
    y: event.clientY,
    scrollY: window.scrollY,
    scrollContainer,
    containerScrollTop: scrollContainer?.scrollTop ?? 0,
    scrolled: false,
    pointerType: event.pointerType,
    wasDismissEnabled,
  };
}

function didTouchScroll(start: PointerDownState | null): boolean {
  return start?.pointerType === "touch" && didPointerScroll(start);
}

function isStationaryOutsideDismiss(
  start: PointerDownState | null,
  cx: number,
  cy: number,
): boolean {
  if (!start?.wasDismissEnabled) return false;
  if (
    start.pointerType !== "mouse" &&
    start.pointerType !== "touch" &&
    start.pointerType !== "pen"
  ) {
    return false;
  }
  return Math.hypot(cx - start.x, cy - start.y) < 8 && !didPointerScroll(start);
}

export function useSelectionAndHighlights(options: {
  hostElement: HTMLElement;
  ignoreSelectors?: readonly string[];
  notes: Note[];
  threads: Thread[];
  activeId: string | null;
  hoveredId?: string | null;
  pulsedId?: string | null;
  currentRoute?: string;
  artifactId?: string;
  dismissOutsideEnabled: boolean;
  disabled: boolean;
  captureEnabled?: boolean;
  onHitItem: (itemType: "note" | "thread", itemId: string) => void;
  onDismissOutside: () => void;
  onSelectionCaptured?: () => void;
}): {
  selection: SelectionDraft | null;
  clearSelection: () => void;
  hasHighlightAt: (clientX: number, clientY: number) => boolean;
} {
  const {
    hostElement,
    ignoreSelectors,
    notes,
    threads,
    activeId,
    hoveredId = null,
    pulsedId = null,
    currentRoute,
    artifactId,
    dismissOutsideEnabled,
    disabled,
    captureEnabled = true,
    onHitItem,
    onDismissOutside,
    onSelectionCaptured,
  } = options;
  const [selection, setSelection] = useState<SelectionDraft | null>(null);
  const paintedRef = useRef<PaintedRange[]>([]);
  const timerRef = useRef<number | null>(null);
  const selTimerRef = useRef<number | null>(null);
  const hostPointerDownAtRef = useRef(0);
  const downRef = useRef<PointerDownState | null>(null);
  const stateRef = useRef({
    disabled,
    captureEnabled,
    dismissOutsideEnabled,
    ignoreSelectors,
    onHitItem,
    onDismissOutside,
    onSelectionCaptured,
  });

  useEffect(() => {
    stateRef.current = {
      disabled,
      captureEnabled,
      dismissOutsideEnabled,
      ignoreSelectors,
      onHitItem,
      onDismissOutside,
      onSelectionCaptured,
    };
  }, [
    disabled,
    captureEnabled,
    dismissOutsideEnabled,
    ignoreSelectors,
    onHitItem,
    onDismissOutside,
    onSelectionCaptured,
  ]);

  useEffect(() => {
    ensureHighlightStyles();
    const repaint = (): void => {
      paintedRef.current = paintHighlights({
        notes,
        threads,
        activeId,
        hoveredId,
        pulsedId,
        currentRoute,
        artifactId,
      });
    };
    invalidateAnchorTextCache();
    repaint();
    if (notes.length === 0 && threads.length === 0) return undefined;

    let debounceTimer: number | null = null;
    const observer = new MutationObserver((records) => {
      const hasExternal = records.some(
        (rec) => !hostElement.contains(rec.target),
      );
      if (!hasExternal) return;
      invalidateAnchorTextCache();
      if (debounceTimer !== null) window.clearTimeout(debounceTimer);
      debounceTimer = window.setTimeout(() => {
        debounceTimer = null;
        repaint();
      }, 100);
    });
    observer.observe(document.body, {
      childList: true,
      subtree: true,
      characterData: true,
    });
    return (): void => {
      observer.disconnect();
      if (debounceTimer !== null) window.clearTimeout(debounceTimer);
    };
  }, [
    hostElement,
    notes,
    threads,
    activeId,
    hoveredId,
    pulsedId,
    currentRoute,
    artifactId,
  ]);

  useEffect(() => {
    const isTargetIgnored = (target: EventTarget | null): boolean =>
      target instanceof Node &&
      isIgnoredElement(target, stateRef.current.ignoreSelectors);

    const hasNonEmptySelection = (): boolean => {
      const sel = window.getSelection();
      return Boolean(
        sel &&
        !sel.isCollapsed &&
        sel.rangeCount > 0 &&
        sel.toString().trim().length > 0,
      );
    };

    const clearPendingSelection = (): void => {
      if (selTimerRef.current !== null) {
        window.clearTimeout(selTimerRef.current);
        selTimerRef.current = null;
      }
      setSelection((prev) => (prev ? null : prev));
    };

    const syncSelectionNow = (): SelectionDraft | null => {
      if (stateRef.current.disabled || !stateRef.current.captureEnabled) {
        setSelection((prev) => (prev ? null : prev));
        return null;
      }
      const draft = readCurrentSelection(
        hostElement,
        isCoarsePointer(),
        stateRef.current.ignoreSelectors,
      );
      setSelection((prev) => {
        if (!draft) return prev ? null : prev;
        return draft;
      });
      if (draft) stateRef.current.onSelectionCaptured?.();
      return draft;
    };

    const onSelectionChange = (): void => {
      if (!stateRef.current.captureEnabled || !hasNonEmptySelection()) {
        if (
          stateRef.current.captureEnabled &&
          performance.now() - hostPointerDownAtRef.current < 180
        ) {
          if (selTimerRef.current !== null) {
            window.clearTimeout(selTimerRef.current);
          }
          selTimerRef.current = window.setTimeout(() => {
            selTimerRef.current = null;
            if (!hasNonEmptySelection()) clearPendingSelection();
          }, 180);
          return;
        }
        clearPendingSelection();
        return;
      }
      if (selTimerRef.current !== null) {
        window.clearTimeout(selTimerRef.current);
      }
      selTimerRef.current = window.setTimeout(() => {
        selTimerRef.current = null;
        syncSelectionNow();
      }, 60);
    };

    const onPointerDown = (event: PointerEvent): void => {
      if (
        stateRef.current.disabled &&
        !stateRef.current.dismissOutsideEnabled
      ) {
        return;
      }
      if (event.composedPath().includes(hostElement)) {
        hostPointerDownAtRef.current = performance.now();
        downRef.current = null;
        return;
      }
      if (
        !stateRef.current.dismissOutsideEnabled &&
        isTargetIgnored(event.target)
      ) {
        downRef.current = null;
        return;
      }
      downRef.current = createPointerDownState(
        event,
        stateRef.current.dismissOutsideEnabled,
      );
    };

    const onPointerCancel = (): void => {
      downRef.current = null;
    };

    const onTouchScroll = (event: Event): void => {
      if (event.composedPath().includes(hostElement)) return;
      if (downRef.current) downRef.current.scrolled = true;
      if (!isCoarsePointer()) return;
      if (!hasNonEmptySelection()) {
        clearPendingSelection();
        return;
      }
      if (downRef.current?.pointerType === "touch") {
        clearPendingSelection();
      }
    };

    const handlePointerUpDeferred = (info: {
      start: typeof downRef.current;
      cx: number;
      cy: number;
      ignored: boolean;
    }): void => {
      if (!stateRef.current.disabled && !info.ignored) {
        if (syncSelectionNow()) return;
        if (stateRef.current.captureEnabled) {
          const hit = hitTestPaintedRange(paintedRef.current, info.cx, info.cy);
          if (hit) {
            stateRef.current.onHitItem(hit.itemType, hit.itemId);
            return;
          }
        }
      }
      if (
        stateRef.current.dismissOutsideEnabled &&
        isStationaryOutsideDismiss(info.start, info.cx, info.cy)
      ) {
        stateRef.current.onDismissOutside();
      }
    };

    const onPointerUp = (event: PointerEvent): void => {
      const dismissEnabled = stateRef.current.dismissOutsideEnabled;
      if (stateRef.current.disabled && !dismissEnabled) return;
      if (event.composedPath().includes(hostElement)) return;
      const ignored = isTargetIgnored(event.target);
      if (!dismissEnabled && ignored) return;
      const start = downRef.current;
      downRef.current = null;
      if (didTouchScroll(start)) {
        if (!hasNonEmptySelection()) clearPendingSelection();
        return;
      }
      const info = { start, cx: event.clientX, cy: event.clientY, ignored };
      if (timerRef.current !== null) window.clearTimeout(timerRef.current);
      // Defer 1 tick so clicking inside an existing selection collapses it first
      timerRef.current = window.setTimeout(() => {
        timerRef.current = null;
        handlePointerUpDeferred(info);
      }, 0);
    };

    document.addEventListener("selectionchange", onSelectionChange);
    document.addEventListener("pointerdown", onPointerDown, true);
    document.addEventListener("pointerup", onPointerUp, true);
    document.addEventListener("pointercancel", onPointerCancel, true);
    document.addEventListener("scroll", onTouchScroll, {
      capture: true,
      passive: true,
    });
    return (): void => {
      if (timerRef.current !== null) window.clearTimeout(timerRef.current);
      if (selTimerRef.current !== null) {
        window.clearTimeout(selTimerRef.current);
      }
      document.removeEventListener("selectionchange", onSelectionChange);
      document.removeEventListener("pointerdown", onPointerDown, true);
      document.removeEventListener("pointerup", onPointerUp, true);
      document.removeEventListener("pointercancel", onPointerCancel, true);
      document.removeEventListener("scroll", onTouchScroll, true);
    };
  }, [hostElement]);

  const hasSelection = selection !== null;

  useEffect(() => {
    if (!hasSelection || isCoarsePointer()) return undefined;
    const syncRect = (): void => {
      setSelection(
        readCurrentSelection(
          hostElement,
          true,
          stateRef.current.ignoreSelectors,
        ),
      );
    };
    window.addEventListener("resize", syncRect, { passive: true });
    return (): void => {
      window.removeEventListener("resize", syncRect);
    };
  }, [hasSelection, hostElement]);

  return {
    selection,
    clearSelection: (): void => setSelection(null),
    hasHighlightAt: (clientX: number, clientY: number): boolean =>
      hitTestPaintedRange(paintedRef.current, clientX, clientY) !== null,
  };
}
