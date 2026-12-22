import { useEffect, useRef } from "react";
import type { OverlaySurface } from "./state/surface.ts";
import type { UnreadJumpScope } from "./state/threadCycle.ts";
import { readLayoutViewportSize } from "./viewport.ts";

const NON_TEXT_INPUT_TYPES = new Set([
  "checkbox",
  "radio",
  "button",
  "submit",
  "reset",
  "range",
  "color",
]);

const HOST_POPUP_SELECTOR = [
  '[role="listbox"]',
  '[role="option"]',
  '[role="menu"]',
  '[role="menuitem"]',
  '[role="combobox"]',
  '[role="tree"]',
  "[data-radix-popper-content-wrapper]",
].join(", ");

const OVERLAY_SCROLL_PANE_SELECTOR =
  ".cw-scroll, .thread, .settings-pane, .comments-body, .outline-body, .send-body, .hm-body";

function isEditableNode(el: unknown): boolean {
  if (!(el instanceof HTMLElement)) return false;
  if (el instanceof HTMLInputElement) {
    return !NON_TEXT_INPUT_TYPES.has(el.type);
  }
  if (el.tagName === "TEXTAREA" || el.tagName === "SELECT") return true;
  if (el.isContentEditable) return true;
  return (
    el.closest('[contenteditable]:not([contenteditable="false"])') !== null
  );
}

export function isEditableKeyboardContext(
  event: KeyboardEvent,
  hostElement: HTMLElement,
): boolean {
  if (isEditableNode(event.composedPath()[0])) return true;
  if (isEditableNode(document.activeElement)) return true;
  return isEditableNode(hostElement.shadowRoot?.activeElement);
}

function isInsideOverlayComposer(
  event: KeyboardEvent,
  hostElement: HTMLElement,
): boolean {
  const shadow = hostElement.shadowRoot;
  if (!shadow) return false;
  const first = event.composedPath()[0];
  const active = shadow.activeElement;
  let candidate: HTMLElement | null = null;
  if (first instanceof HTMLElement && shadow.contains(first)) {
    candidate = first;
  } else if (active instanceof HTMLElement) {
    candidate = active;
  }
  if (!candidate || !isEditableNode(candidate)) return false;
  return candidate.closest(".composer") !== null;
}

function isVisibleHostPopup(popup: Element, hostElement: HTMLElement): boolean {
  if (popup === hostElement || hostElement.contains(popup)) return false;
  if (
    popup.hasAttribute("hidden") ||
    popup.getAttribute("data-state") === "closed"
  ) {
    return false;
  }
  const rect = popup.getBoundingClientRect();
  return rect.width > 0 && rect.height > 0;
}

function isHostPopupOpen(
  event: KeyboardEvent,
  hostElement: HTMLElement,
): boolean {
  const first = event.composedPath()[0];
  if (first instanceof Element && first.closest(HOST_POPUP_SELECTOR) !== null) {
    return true;
  }
  if (
    document.activeElement?.closest(HOST_POPUP_SELECTOR) !== null &&
    document.activeElement !== null
  ) {
    return true;
  }
  const popups = document.querySelectorAll('[role="listbox"], [role="menu"]');
  return Array.from(popups).some((popup) =>
    isVisibleHostPopup(popup, hostElement),
  );
}

function isCycleAllowedSurface(surface: OverlaySurface): boolean {
  return surface.kind === "idle" || surface.kind === "popover";
}

function handleSearchModifierKey(
  event: KeyboardEvent,
  opts: {
    surface: OverlaySurface;
    hostElement: HTMLElement;
    onToggleSheet: () => void;
  },
): boolean {
  if (event.altKey || event.key.toLowerCase() !== "k") return false;
  if (!event.metaKey && !event.ctrlKey) return false;
  if (event.ctrlKey && !event.metaKey) {
    if (opts.surface.kind === "sheet") return false;
    if (isEditableKeyboardContext(event, opts.hostElement)) return false;
  }
  event.preventDefault();
  event.stopPropagation();
  opts.onToggleSheet();
  return true;
}

function handleCycleShortcut(
  event: KeyboardEvent,
  opts: {
    surface: OverlaySurface;
    onCycleUnread: (scope: UnreadJumpScope) => void;
  },
): boolean {
  const lower = event.key.toLowerCase();
  if (lower !== "u" || !isCycleAllowedSurface(opts.surface)) {
    return false;
  }
  event.preventDefault();
  event.stopPropagation();
  opts.onCycleUnread(event.shiftKey ? "target" : "global");
  return true;
}

function handleIdleSingleKeyShortcut(
  event: KeyboardEvent,
  opts: {
    surface: OverlaySurface;
    onToggleSheet: () => void;
    onToggleFolded: () => void;
    onToggleShortcuts?: () => void;
  },
): void {
  if (event.key === "?" && opts.onToggleShortcuts) {
    if (opts.surface.kind === "idle" || opts.surface.kind === "settings") {
      event.preventDefault();
      event.stopPropagation();
      opts.onToggleShortcuts();
    }
    return;
  }
  if (opts.surface.kind !== "idle") return;
  const lower = event.key.toLowerCase();
  if (lower === "h" && event.shiftKey) {
    event.preventDefault();
    event.stopPropagation();
    opts.onToggleFolded();
  } else if (event.key === "/" && !event.shiftKey) {
    event.preventDefault();
    event.stopPropagation();
    opts.onToggleSheet();
  }
}

function findActiveScrollTarget(
  surface: OverlaySurface,
  hostElement: HTMLElement,
): HTMLElement | null {
  if (surface.kind === "idle") return null;
  const panes =
    hostElement.shadowRoot?.querySelectorAll<HTMLElement>(
      OVERLAY_SCROLL_PANE_SELECTOR,
    ) ?? [];
  for (const pane of panes) {
    if (pane.clientHeight > 0 && pane.scrollHeight > pane.clientHeight + 2) {
      return pane;
    }
  }
  return null;
}

function halfPageScrollDirection(event: KeyboardEvent): 1 | -1 | 0 {
  if (!event.ctrlKey || event.metaKey || event.altKey || event.shiftKey) {
    return 0;
  }
  const lower = event.key.toLowerCase();
  if (lower === "d") return 1;
  if (lower === "u") return -1;
  return 0;
}

const SCROLLABLE_OVERFLOW_Y = new Set(["auto", "scroll", "overlay"]);

function isScrollableHostCandidate(
  el: HTMLElement,
  hostElement: HTMLElement,
  bounds: { readonly minW: number; readonly minH: number },
): boolean {
  if (el === hostElement || hostElement.contains(el)) return false;
  if (el.clientWidth < bounds.minW || el.clientHeight < bounds.minH) {
    return false;
  }
  if (el.scrollHeight <= el.clientHeight + 2) return false;
  return SCROLLABLE_OVERFLOW_Y.has(window.getComputedStyle(el).overflowY);
}

function findPrimaryHostScrollContainer(
  hostElement: HTMLElement,
): HTMLElement | null {
  const docEl = document.scrollingElement;
  if (docEl && docEl.scrollHeight > docEl.clientHeight + 2) return null;
  const vp = readLayoutViewportSize();
  const bounds = {
    minW: Math.max(240, vp.width * 0.4),
    minH: Math.max(200, vp.height * 0.4),
  };
  let best: HTMLElement | null = null;
  let bestArea = 0;
  for (const el of Array.from(document.querySelectorAll<HTMLElement>("*"))) {
    if (!isScrollableHostCandidate(el, hostElement, bounds)) continue;
    const area = el.clientWidth * el.clientHeight;
    if (area > bestArea) {
      bestArea = area;
      best = el;
    }
  }
  return best;
}

function scrollHalfPageTarget(target: HTMLElement | null, dir: 1 | -1): void {
  const behavior: ScrollBehavior = window.matchMedia(
    "(prefers-reduced-motion: reduce)",
  ).matches
    ? "auto"
    : "smooth";
  const delta = Math.round(
    (target?.clientHeight ?? readLayoutViewportSize().height) * 0.5,
  );
  (target ?? window).scrollBy({ top: delta * dir, behavior });
}

export function handleHalfPageScrollShortcut(
  event: KeyboardEvent,
  opts: { surface: OverlaySurface; hostElement: HTMLElement },
): boolean {
  const dir = halfPageScrollDirection(event);
  if (dir === 0) return false;
  const inComposer = isInsideOverlayComposer(event, opts.hostElement);
  if (!inComposer && isEditableKeyboardContext(event, opts.hostElement)) {
    return false;
  }
  event.preventDefault();
  event.stopPropagation();
  const overlayTarget = findActiveScrollTarget(opts.surface, opts.hostElement);
  if (inComposer && !overlayTarget) return true;
  const target =
    overlayTarget ?? findPrimaryHostScrollContainer(opts.hostElement);
  scrollHalfPageTarget(target, dir);
  return true;
}

export function handleOverlayShortcutKey(
  event: KeyboardEvent,
  opts: {
    surface: OverlaySurface;
    hostElement: HTMLElement;
    onToggleSheet: () => void;
    onToggleFolded: () => void;
    onToggleShortcuts?: () => void;
    onCycleUnread: (scope: UnreadJumpScope) => void;
  },
): void {
  if (event.isComposing || event.defaultPrevented) return;
  if (event.metaKey || event.ctrlKey || event.altKey) return;
  if (
    isEditableKeyboardContext(event, opts.hostElement) ||
    isHostPopupOpen(event, opts.hostElement)
  ) {
    return;
  }
  if (handleCycleShortcut(event, opts)) return;
  handleIdleSingleKeyShortcut(event, opts);
}

export function useOverlayShortcuts(opts: {
  surface: OverlaySurface;
  hostElement: HTMLElement;
  onToggleSheet: () => void;
  onToggleFolded: () => void;
  onToggleShortcuts?: () => void;
  onCycleUnread: (scope: UnreadJumpScope) => void;
}): void {
  const ref = useRef(opts);
  useEffect(() => {
    ref.current = opts;
  });
  useEffect(() => {
    const onCapture = (event: KeyboardEvent): void => {
      if (event.isComposing) return;
      if (handleSearchModifierKey(event, ref.current)) return;
      handleHalfPageScrollShortcut(event, ref.current);
    };
    const onBubble = (event: KeyboardEvent): void => {
      handleOverlayShortcutKey(event, ref.current);
    };
    const shadow = ref.current.hostElement.shadowRoot;
    const onShadowBubble = (event: Event): void => {
      if (event instanceof KeyboardEvent) {
        handleOverlayShortcutKey(event, ref.current);
      }
    };
    document.addEventListener("keydown", onCapture, true);
    window.addEventListener("keydown", onBubble, false);
    shadow?.addEventListener("keydown", onShadowBubble, false);
    return (): void => {
      document.removeEventListener("keydown", onCapture, true);
      window.removeEventListener("keydown", onBubble, false);
      shadow?.removeEventListener("keydown", onShadowBubble, false);
    };
  }, [ref]);
}
