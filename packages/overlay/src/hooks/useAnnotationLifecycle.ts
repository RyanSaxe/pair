/**
 * External DOM/focus/positioning hooks for Popover, ThreadMessages,
 * CommentsDrawer, and EmojiPickerPopover so all annotation UI components stay
 * pure zero-effect views.
 */
import { useEffect, useLayoutEffect, useRef, type RefObject } from "react";
import type { Anchor } from "@ryansaxe/pair-protocol/overlay-types";
import { OVERLAY_HOST_ID } from "../lib/dom.ts";
import { scrollAnchorIfOffscreen } from "../store/reviewHelpers.ts";
import {
  isCoarsePointer,
  readVisualBox,
  subscribeVisualViewport,
} from "../viewport.ts";
import { applyDomSearchHighlights } from "../workbench/domHighlight.ts";

export function captureExternalFocus(): HTMLElement | null {
  if (typeof document === "undefined") return null;
  const active = document.activeElement;
  if (!(active instanceof HTMLElement) || !active.isConnected) return null;
  if (
    active === document.body ||
    active === document.documentElement ||
    active.id === OVERLAY_HOST_ID
  ) {
    return null;
  }
  return active;
}

function shouldRestoreExternalFocus(): boolean {
  if (typeof document === "undefined") return false;
  const cur = document.activeElement;
  return (
    cur === null ||
    cur === document.body ||
    cur === document.documentElement ||
    cur.id === OVERLAY_HOST_ID
  );
}

export function usePopoverLifecycle(opts: {
  readonly dialogRef: RefObject<HTMLDialogElement | null>;
  readonly suppressComposerFocus: boolean;
  readonly prevExternalFocus: HTMLElement | null;
  readonly anchorHidden: boolean;
  readonly anchor: Anchor;
}): void {
  const {
    dialogRef,
    suppressComposerFocus,
    prevExternalFocus,
    anchorHidden,
    anchor,
  } = opts;
  const prevHiddenRef = useRef(anchorHidden);

  useEffect(() => {
    if (suppressComposerFocus) {
      dialogRef.current?.focus({ preventScroll: true });
    }
  }, [suppressComposerFocus, dialogRef]);

  useEffect(() => {
    return (): void => {
      if (
        prevExternalFocus &&
        prevExternalFocus.isConnected &&
        shouldRestoreExternalFocus()
      ) {
        prevExternalFocus.focus({ preventScroll: true });
      }
    };
  }, [prevExternalFocus]);

  useEffect(() => {
    if (prevHiddenRef.current && !anchorHidden) {
      scrollAnchorIfOffscreen(anchor);
    }
    prevHiddenRef.current = anchorHidden;
  }, [anchorHidden, anchor]);
}

export function useThreadSearchHighlight(
  scrollRef: RefObject<HTMLDivElement | null>,
  highlightQuery: string,
  messageCount: number,
): void {
  useEffect(() => {
    const el = scrollRef.current;
    if (!el || !highlightQuery || messageCount === 0) return undefined;
    const handle = applyDomSearchHighlights(el, highlightQuery, 0);
    const active = handle.activeEl;
    let rafId = 0;
    let timerId = 0;
    const centerActive = (): void => {
      if (!active || !el.isConnected) return;
      const box = el.getBoundingClientRect();
      const hit = active.getBoundingClientRect();
      if (box.height <= 0) return;
      const delta = hit.top - box.top - box.height / 2 + hit.height / 2;
      el.scrollTop = Math.max(0, el.scrollTop + delta);
    };
    if (active) {
      rafId = window.requestAnimationFrame(centerActive);
      timerId = window.setTimeout(centerActive, 90);
    }
    return (): void => {
      if (rafId) window.cancelAnimationFrame(rafId);
      if (timerId) window.clearTimeout(timerId);
      handle.cleanup();
    };
  }, [scrollRef, highlightQuery, messageCount]);
}

export function useCommentsDrawerLifecycle(opts: {
  readonly inputRef: RefObject<HTMLInputElement | null>;
  readonly escapeHandlerRef?: RefObject<(() => boolean) | null>;
  readonly onEscape: () => boolean;
}): void {
  const { inputRef, escapeHandlerRef, onEscape } = opts;

  useEffect(() => {
    if (!isCoarsePointer()) inputRef.current?.focus({ preventScroll: true });
  }, [inputRef]);

  useEffect(() => {
    if (!escapeHandlerRef) return undefined;
    escapeHandlerRef.current = onEscape;
    return (): void => {
      if (escapeHandlerRef.current === onEscape) {
        escapeHandlerRef.current = null;
      }
    };
  }, [escapeHandlerRef, onEscape]);
}

function positionPickerDialog(
  panel: HTMLDialogElement,
  anchor: HTMLButtonElement,
): void {
  const box = readVisualBox();
  const rect = anchor.getBoundingClientRect();
  const maxH = Math.min(296, Math.max(160, box.height - 16));
  panel.style.maxHeight = `${maxH}px`;
  panel.style.maxWidth = `${Math.max(160, box.width - 16)}px`;
  const panelW = panel.offsetWidth;
  const panelH = Math.min(panel.offsetHeight, maxH);
  const left = Math.max(
    box.left + 8,
    Math.min(rect.right - panelW, box.left + box.width - 8 - panelW),
  );
  const spaceBelow = box.top + box.height - 8 - (rect.bottom + 6);
  const spaceAbove = rect.top - 6 - (box.top + 8);
  const openBelow = spaceBelow >= panelH || spaceBelow >= spaceAbove;
  const rawTop = openBelow ? rect.bottom + 6 : rect.top - panelH - 6;
  panel.style.left = `${left}px`;
  panel.style.top = `${Math.max(box.top + 8, Math.min(rawTop, box.top + box.height - 8 - panelH))}px`;
}

export function useEmojiPickerPosition(
  pickerRef: RefObject<HTMLDialogElement | null>,
  anchorRef: RefObject<HTMLButtonElement | null>,
): void {
  useLayoutEffect(() => {
    const panel = pickerRef.current;
    const anchor = anchorRef.current;
    if (!panel || !anchor) return undefined;
    try {
      if (typeof panel.showPopover === "function") panel.showPopover();
    } catch {
      // Fallback when Popover API is unavailable
    }
    const position = (): void => positionPickerDialog(panel, anchor);
    position();
    if (!isCoarsePointer()) {
      panel.querySelector("input")?.focus({ preventScroll: true });
    }
    const root = panel.getRootNode();
    const unsubVv = subscribeVisualViewport(position);
    root.addEventListener("scroll", position, true);
    window.addEventListener("scroll", position, {
      capture: true,
      passive: true,
    });
    return (): void => {
      unsubVv();
      root.removeEventListener("scroll", position, true);
      window.removeEventListener("scroll", position, true);
      try {
        if (
          typeof panel.hidePopover === "function" &&
          panel.matches(":popover-open")
        ) {
          panel.hidePopover();
        }
      } catch {
        // Ignore already-closed popover
      }
    };
  }, [pickerRef, anchorRef]);
}
