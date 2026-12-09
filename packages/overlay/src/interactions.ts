import type { Anchor } from "@pair/protocol";
import {
  OVERLAY_HOST_SELECTOR,
  buildElementAnchor,
  buildTextAnchor,
} from "./anchors.ts";
import { createEl } from "./dom-utils.ts";
import type { OverlayState } from "./state.ts";

export interface KeydownActions {
  readonly isCapturingRegion: () => boolean;
  readonly abortRegionCapture: () => void;
  readonly closeModal: () => void;
  readonly toggleSearch: () => void;
  readonly submitSend: () => void;
  readonly toggleComment: () => void;
  readonly startScreenshot: () => void;
  readonly jumpUnread: (direction: "next" | "prev") => void;
}

export interface HostInteractionOptions {
  readonly doc: Document;
  readonly layer: HTMLElement;
  readonly getState: () => OverlayState;
  readonly isCapturingRegion: () => boolean;
  readonly onAnchorSelected: (anchor: Anchor) => void;
  readonly onShiftDragStart: (point: { x: number; y: number }) => void;
}

const INTERACTIVE_SELECTOR =
  'a, button, input, select, textarea, label, summary, [role="button"], [contenteditable="true"]';

export function isEditableEventTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  const tag = target.tagName.toUpperCase();
  if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return true;
  return target.isContentEditable;
}

export function isInteractiveHostElement(el: Element): boolean {
  if (el.closest(OVERLAY_HOST_SELECTOR)) return true;
  if (el.closest(INTERACTIVE_SELECTOR)) return true;
  return false;
}

function prefersReducedMotion(): boolean {
  if (typeof globalThis.matchMedia !== "function") return false;
  return globalThis.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

export function showJumpPulse(options: {
  doc: Document;
  layer: Element;
  target: Element;
}): void {
  const { doc, layer, target } = options;
  if (typeof target.scrollIntoView === "function") {
    target.scrollIntoView({
      behavior: prefersReducedMotion() ? "auto" : "smooth",
      block: "center",
    });
  }
  const paintRing = (): void => {
    const rect = target.getBoundingClientRect();
    if (rect.width <= 0 && rect.height <= 0) return;
    const ring = createEl(doc, "div", {
      className: "jump-ring",
      attrs: { "data-pair-jump-ring": "1" },
    });
    ring.style.left = `${Math.max(0, rect.left - 4)}px`;
    ring.style.top = `${Math.max(0, rect.top - 4)}px`;
    ring.style.width = `${rect.width + 8}px`;
    ring.style.height = `${rect.height + 8}px`;
    layer.append(ring);
    setTimeout(() => {
      ring.remove();
    }, 1250);
  };
  setTimeout(paintRing, prefersReducedMotion() ? 0 : 180);
}

function handleEscapeKey(
  evt: KeyboardEvent,
  state: OverlayState,
  actions: KeydownActions,
): boolean {
  if (actions.isCapturingRegion()) {
    evt.preventDefault();
    actions.abortRegionCapture();
    return true;
  }
  if (state.activeModal !== "none") {
    evt.preventDefault();
    actions.closeModal();
    return true;
  }
  return false;
}

function handleCommandShortcuts(
  evt: KeyboardEvent,
  state: OverlayState,
  actions: KeydownActions,
): boolean {
  if (evt.key === "Escape") {
    return handleEscapeKey(evt, state, actions);
  }
  const hasMod = evt.metaKey || evt.ctrlKey;
  if (!hasMod) return false;
  if (evt.key.toLowerCase() === "k") {
    evt.preventDefault();
    actions.toggleSearch();
    return true;
  }
  if (evt.key === "Enter" && state.activeModal === "send") {
    evt.preventDefault();
    actions.submitSend();
    return true;
  }
  return false;
}

function handleCommentModeKey(
  evt: KeyboardEvent,
  actions: KeydownActions,
): void {
  const lower = evt.key.toLowerCase();
  if (lower === "c") {
    evt.preventDefault();
    actions.toggleComment();
  } else if (lower === "s") {
    evt.preventDefault();
    actions.startScreenshot();
  } else if (lower === "u") {
    evt.preventDefault();
    actions.jumpUnread(evt.shiftKey ? "prev" : "next");
  }
}

export function handleOverlayKeydown(options: {
  evt: KeyboardEvent;
  state: OverlayState;
  actions: KeydownActions;
}): void {
  const { evt, state, actions } = options;
  if (evt.defaultPrevented) return;
  if (handleCommandShortcuts(evt, state, actions)) return;
  if (isEditableEventTarget(evt.target)) return;
  if (evt.metaKey || evt.ctrlKey || evt.altKey) return;

  if (!state.commentOn) {
    if (evt.key.toLowerCase() === "c") {
      evt.preventDefault();
      actions.toggleComment();
    }
    return;
  }
  handleCommentModeKey(evt, actions);
}

function isSelectionOutsideOverlay(sel: Selection): boolean {
  const anchorNode = sel.anchorNode;
  if (!anchorNode) return false;
  const el =
    anchorNode instanceof Element ? anchorNode : anchorNode.parentElement;
  if (!el) return false;
  return el.closest(OVERLAY_HOST_SELECTOR) === null;
}

export function attachHostInteractions(
  options: HostInteractionOptions,
): () => void {
  const {
    doc,
    layer,
    getState,
    isCapturingRegion,
    onAnchorSelected,
    onShiftDragStart,
  } = options;
  const hoverRing = createEl(doc, "div", { className: "hover-ring" });
  hoverRing.hidden = true;
  layer.append(hoverRing);

  const canAnnotateHost = (): boolean => {
    const state = getState();
    return (
      state.commentOn && state.activeModal === "none" && !isCapturingRegion()
    );
  };

  const onPointerDown = (evt: PointerEvent): void => {
    if (!canAnnotateHost() || !evt.shiftKey || evt.button !== 0) return;
    if (
      evt.target instanceof Element &&
      evt.target.closest(OVERLAY_HOST_SELECTOR)
    ) {
      return;
    }
    evt.preventDefault();
    hoverRing.hidden = true;
    onShiftDragStart({ x: evt.clientX, y: evt.clientY });
  };

  const onPointerMove = (evt: PointerEvent): void => {
    if (!canAnnotateHost()) {
      hoverRing.hidden = true;
      return;
    }
    const target = evt.target;
    if (!(target instanceof Element) || isInteractiveHostElement(target)) {
      hoverRing.hidden = true;
      return;
    }
    const rect = target.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) {
      hoverRing.hidden = true;
      return;
    }
    hoverRing.hidden = false;
    hoverRing.style.left = `${rect.left}px`;
    hoverRing.style.top = `${rect.top}px`;
    hoverRing.style.width = `${rect.width}px`;
    hoverRing.style.height = `${rect.height}px`;
  };

  const onMouseUp = (): void => {
    if (!canAnnotateHost()) return;
    const sel = doc.getSelection();
    if (!sel || sel.isCollapsed || sel.rangeCount === 0) return;
    if (!isSelectionOutsideOverlay(sel)) return;
    const range = sel.getRangeAt(0);
    const anchor = buildTextAnchor({
      range,
      route: globalThis.location?.pathname,
    });
    if (anchor.quote && anchor.quote.length > 0) {
      hoverRing.hidden = true;
      onAnchorSelected(anchor);
    }
  };

  const onClick = (evt: MouseEvent): void => {
    if (!canAnnotateHost() || evt.shiftKey) return;
    const sel = doc.getSelection();
    if (sel && !sel.isCollapsed) return;
    const target = evt.target;
    if (!(target instanceof Element) || isInteractiveHostElement(target)) {
      return;
    }
    const anchor = buildElementAnchor({
      element: target,
      route: globalThis.location?.pathname,
    });
    hoverRing.hidden = true;
    onAnchorSelected(anchor);
  };

  doc.addEventListener("pointerdown", onPointerDown, true);
  doc.addEventListener("pointermove", onPointerMove, true);
  doc.addEventListener("mouseup", onMouseUp, true);
  doc.addEventListener("click", onClick, true);

  return () => {
    hoverRing.remove();
    doc.removeEventListener("pointerdown", onPointerDown, true);
    doc.removeEventListener("pointermove", onPointerMove, true);
    doc.removeEventListener("mouseup", onMouseUp, true);
    doc.removeEventListener("click", onClick, true);
  };
}
