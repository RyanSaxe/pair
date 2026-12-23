import { useEffect, useRef } from "react";
import type { DockActionConfig } from "@ryansaxe/pair-protocol/overlay-types";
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
  '[role="menuitemcheckbox"]',
  '[role="menuitemradio"]',
  '[role="combobox"]',
  '[role="tree"]',
  '[role="treeitem"]',
  "[data-radix-popper-content-wrapper]",
].join(", ");

const OVERLAY_SCROLL_PANE_SELECTOR =
  ".cw-scroll, .thread, .settings-pane, .comments-body, .outline-body, .send-body, .hm-body";

export function isEditableNode(el: unknown): boolean {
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

function isHiddenPopupNode(popup: Element): boolean {
  return (
    popup.hasAttribute("hidden") ||
    popup.getAttribute("aria-hidden") === "true" ||
    popup.getAttribute("data-state") === "closed"
  );
}

function isHiddenPopupStyle(popup: Element): boolean {
  const cs = window.getComputedStyle(popup);
  return (
    cs.display === "none" || cs.visibility === "hidden" || cs.opacity === "0"
  );
}

export function isVisibleHostPopup(
  popup: Element,
  hostElement?: HTMLElement,
): boolean {
  if (hostElement && (popup === hostElement || hostElement.contains(popup))) {
    return false;
  }
  if (isHiddenPopupNode(popup) || isHiddenPopupStyle(popup)) return false;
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

export interface OverlayShortcutHandlers {
  readonly surface: OverlaySurface;
  readonly hostElement: HTMLElement;
  readonly dockActions?: readonly DockActionConfig[];
  readonly onTriggerDockAction?: (action: DockActionConfig) => void;
  readonly onEscape?: () => boolean;
  readonly onToggleSheet: () => void;
  readonly onToggleFolded: () => void;
  readonly onToggleOrientation?: () => void;
  readonly onToggleShortcuts?: () => void;
  readonly onToggleComment?: () => void;
  readonly onToggleCapture?: () => void;
  readonly onToggleOutline?: () => void;
  readonly onToggleComments?: () => void;
  readonly onToggleSwitcher?: () => void;
  readonly onToggleBell?: () => void;
  readonly onToggleSettings?: () => void;
  readonly onSendHotkey?: () => void;
  readonly onOpenGeneral?: () => void;
  readonly onCycleUnread: (scope: UnreadJumpScope) => void;
}

function consumeKey(event: KeyboardEvent, action: () => void): boolean {
  event.preventDefault();
  event.stopPropagation();
  action();
  return true;
}

function matchesDockActionShortcut(
  event: KeyboardEvent,
  shortcut: string,
): boolean {
  const key = shortcut.trim();
  if (!key) return false;
  if (/^[a-z]$/i.test(key)) {
    return !event.shiftKey && event.key.toLowerCase() === key.toLowerCase();
  }
  return event.key === key;
}

function findMatchingDockAction(
  event: KeyboardEvent,
  dockActions: readonly DockActionConfig[] | undefined,
): DockActionConfig | null {
  if (!dockActions || dockActions.length === 0) return null;
  for (const action of dockActions) {
    if (action.shortcut && matchesDockActionShortcut(event, action.shortcut)) {
      return action;
    }
  }
  return null;
}

function emitConsoleShortcut(action: "toggle_drawer" | "toggle_tuck"): void {
  window.dispatchEvent(
    new CustomEvent("pair-overlay:console-shortcut", { detail: { action } }),
  );
}

function handleEscapeKey(
  event: KeyboardEvent,
  opts: OverlayShortcutHandlers,
): boolean {
  if (event.key !== "Escape" || !opts.onEscape) return false;
  if (!opts.onEscape()) return false;
  event.preventDefault();
  event.stopPropagation();
  if (
    document.activeElement instanceof HTMLElement &&
    document.activeElement !== opts.hostElement
  ) {
    document.activeElement.blur();
  }
  return true;
}

function handleSheetToggleModifier(
  event: KeyboardEvent,
  opts: OverlayShortcutHandlers,
  sheetOpen: boolean,
): boolean {
  if (event.altKey || event.key.toLowerCase() !== "k") return false;
  const ctrlOnly = event.ctrlKey && !event.metaKey;
  if (
    ctrlOnly &&
    (sheetOpen || isEditableKeyboardContext(event, opts.hostElement))
  ) {
    return false;
  }
  return consumeKey(event, opts.onToggleSheet);
}

function handleSendModifier(
  event: KeyboardEvent,
  opts: OverlayShortcutHandlers,
  sheetOpen: boolean,
): boolean {
  if (event.key !== "Enter" || sheetOpen || !opts.onSendHotkey) return false;
  if (isEditableKeyboardContext(event, opts.hostElement)) return false;
  return consumeKey(event, opts.onSendHotkey);
}

function handleModifierShortcut(
  event: KeyboardEvent,
  opts: OverlayShortcutHandlers,
): boolean {
  if (!event.metaKey && !event.ctrlKey) return false;
  const sheetOpen = opts.surface.kind === "sheet";
  if (handleSheetToggleModifier(event, opts, sheetOpen)) return true;
  if (
    !event.altKey &&
    !event.shiftKey &&
    event.key === "," &&
    opts.onToggleSettings
  ) {
    return consumeKey(event, opts.onToggleSettings);
  }
  return handleSendModifier(event, opts, sheetOpen);
}

function handleCycleShortcut(
  event: KeyboardEvent,
  opts: OverlayShortcutHandlers,
): boolean {
  if (event.key.toLowerCase() !== "u" || !isCycleAllowedSurface(opts.surface)) {
    return false;
  }
  return consumeKey(event, () =>
    opts.onCycleUnread(event.shiftKey ? "target" : "global"),
  );
}

function handleOutlineShortcut(
  event: KeyboardEvent,
  opts: OverlayShortcutHandlers,
): boolean {
  if (
    !opts.onToggleOutline ||
    event.shiftKey ||
    event.key.toLowerCase() !== "o"
  ) {
    return false;
  }
  if (opts.surface.kind !== "idle" && opts.surface.kind !== "outline") {
    return false;
  }
  return consumeKey(event, opts.onToggleOutline);
}

function handleShiftIdleShortcut(
  event: KeyboardEvent,
  opts: OverlayShortcutHandlers,
): boolean {
  if (!event.shiftKey) return false;
  const lower = event.key.toLowerCase();
  if (lower === "h") return consumeKey(event, opts.onToggleFolded);
  if (lower === "o" && opts.onToggleOrientation) {
    return consumeKey(event, opts.onToggleOrientation);
  }
  if (lower === "w") {
    return consumeKey(event, () => emitConsoleShortcut("toggle_tuck"));
  }
  return false;
}

function lookupPlainIdleAction(
  key: string,
  opts: OverlayShortcutHandlers,
): (() => void) | undefined {
  const actions: Record<string, (() => void) | undefined> = {
    h: opts.onToggleFolded,
    w: () => emitConsoleShortcut("toggle_drawer"),
    j: opts.onToggleSwitcher,
    c: opts.onToggleComment,
    s: opts.onToggleCapture,
    m: opts.onToggleComments,
    g: opts.onOpenGeneral,
    b: opts.onToggleBell,
    "/": opts.onToggleSheet,
    ",": opts.onToggleSettings,
  };
  return actions[key];
}

function handleHelpShortcut(
  event: KeyboardEvent,
  opts: OverlayShortcutHandlers,
): boolean {
  if (event.key !== "?" || !opts.onToggleShortcuts) return false;
  if (opts.surface.kind === "idle" || opts.surface.kind === "settings") {
    consumeKey(event, opts.onToggleShortcuts);
  }
  return true;
}

function handleIdleSingleKeyShortcut(
  event: KeyboardEvent,
  opts: OverlayShortcutHandlers,
): void {
  if (handleHelpShortcut(event, opts)) return;
  if (opts.surface.kind !== "idle") return;
  if (handleShiftIdleShortcut(event, opts)) return;
  const fn = event.shiftKey
    ? undefined
    : lookupPlainIdleAction(event.key.toLowerCase(), opts);
  if (fn) {
    consumeKey(event, fn);
    return;
  }
  const matched = findMatchingDockAction(event, opts.dockActions);
  if (matched && opts.onTriggerDockAction) {
    consumeKey(event, () => opts.onTriggerDockAction?.(matched));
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
  opts: OverlayShortcutHandlers,
): void {
  if (event.isComposing || event.defaultPrevented) return;
  if (event.metaKey || event.ctrlKey || event.altKey) return;
  if (
    isEditableKeyboardContext(event, opts.hostElement) ||
    isHostPopupOpen(event, opts.hostElement)
  ) {
    return;
  }
  if (handleOutlineShortcut(event, opts)) return;
  if (handleCycleShortcut(event, opts)) return;
  handleIdleSingleKeyShortcut(event, opts);
}

export function useOverlayShortcuts(opts: OverlayShortcutHandlers): void {
  const ref = useRef(opts);
  useEffect(() => {
    ref.current = opts;
  });
  useEffect(() => {
    const onCapture = (event: KeyboardEvent): void => {
      if (event.isComposing) return;
      if (handleEscapeKey(event, ref.current)) return;
      if (handleModifierShortcut(event, ref.current)) return;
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
