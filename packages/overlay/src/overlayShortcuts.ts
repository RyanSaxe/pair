/**
 * Pure keyboard shortcut dispatchers, editable-context guards, host-popup
 * visibility checks, and half-page Ctrl+D/U scrolling for the overlay.
 */
import type { DockActionConfig } from "@ryansaxe/pair-protocol/overlay-types";
import type { OverlaySurface } from "./store/overlayStore.ts";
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
const HOST_POPUP_SELECTOR =
  '[role="listbox"], [role="option"], [role="menu"], [role="menuitem"], [role="menuitemcheckbox"], [role="menuitemradio"], [role="combobox"], [role="tree"], [role="treeitem"], [data-radix-popper-content-wrapper]';
const OVERLAY_SCROLL_PANE_SELECTOR =
  ".cw-scroll, .thread, .settings-pane, .comments-body, .outline-body, .send-body, .hm-body";
const SCROLLABLE_OVERFLOW_Y = new Set(["auto", "scroll", "overlay"]);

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

export function isEditableNode(el: unknown): boolean {
  if (!(el instanceof HTMLElement)) return false;
  if (el instanceof HTMLInputElement) return !NON_TEXT_INPUT_TYPES.has(el.type);
  return (
    el.tagName === "TEXTAREA" ||
    el.tagName === "SELECT" ||
    el.isContentEditable ||
    el.closest('[contenteditable]:not([contenteditable="false"])') !== null
  );
}

export function isEditableKeyboardContext(
  event: KeyboardEvent,
  hostElement: HTMLElement,
): boolean {
  return (
    isEditableNode(event.composedPath()[0]) ||
    isEditableNode(document.activeElement) ||
    isEditableNode(hostElement.shadowRoot?.activeElement)
  );
}

function isInsideOverlayComposer(
  event: KeyboardEvent,
  hostElement: HTMLElement,
): boolean {
  const shadow = hostElement.shadowRoot;
  if (!shadow) return false;
  const first = event.composedPath()[0];
  let candidate: HTMLElement | null = null;
  if (first instanceof HTMLElement && shadow.contains(first)) candidate = first;
  else if (shadow.activeElement instanceof HTMLElement) {
    candidate = shadow.activeElement;
  }
  return Boolean(
    candidate && isEditableNode(candidate) && candidate.closest(".composer"),
  );
}

function isHiddenPopup(popup: Element): boolean {
  if (
    popup.hasAttribute("hidden") ||
    popup.getAttribute("aria-hidden") === "true" ||
    popup.getAttribute("data-state") === "closed"
  ) {
    return true;
  }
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
  if (isHiddenPopup(popup)) return false;
  const rect = popup.getBoundingClientRect();
  return rect.width > 0 && rect.height > 0;
}

function isHostPopupOpen(
  event: KeyboardEvent,
  hostElement: HTMLElement,
): boolean {
  const first = event.composedPath()[0];
  if (first instanceof Element && first.closest(HOST_POPUP_SELECTOR)) {
    return true;
  }
  if (document.activeElement?.closest(HOST_POPUP_SELECTOR)) return true;
  return Array.from(
    document.querySelectorAll('[role="listbox"], [role="menu"]'),
  ).some((popup) => isVisibleHostPopup(popup, hostElement));
}

function consumeKey(event: KeyboardEvent, action: () => void): boolean {
  event.preventDefault();
  event.stopPropagation();
  action();
  return true;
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
  if (event.key !== "Escape" || !opts.onEscape?.()) return false;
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

function handleSheetModifier(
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
  if (handleSheetModifier(event, opts, sheetOpen)) return true;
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

function findMatchingDockAction(
  event: KeyboardEvent,
  dockActions: readonly DockActionConfig[] | undefined,
): DockActionConfig | null {
  for (const action of dockActions ?? []) {
    const key = action.shortcut?.trim();
    if (!key) continue;
    const match = /^[a-z]$/i.test(key)
      ? !event.shiftKey && event.key.toLowerCase() === key.toLowerCase()
      : event.key === key;
    if (match) return action;
  }
  return null;
}

function resolveIdleSingleKeyAction(
  event: KeyboardEvent,
  opts: OverlayShortcutHandlers,
): (() => void) | null {
  const lower = event.key.toLowerCase();
  if (event.shiftKey) {
    if (lower === "h") return opts.onToggleFolded;
    if (lower === "o") return opts.onToggleOrientation ?? null;
    if (lower === "w") return () => emitConsoleShortcut("toggle_tuck");
    return null;
  }
  const map: Record<string, (() => void) | undefined> = {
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
  return map[lower] ?? null;
}

function handleIdleSingleKeyShortcut(
  event: KeyboardEvent,
  opts: OverlayShortcutHandlers,
): void {
  if (event.key === "?" && opts.onToggleShortcuts) {
    if (opts.surface.kind === "idle" || opts.surface.kind === "settings") {
      consumeKey(event, opts.onToggleShortcuts);
    }
    return;
  }
  if (opts.surface.kind !== "idle") return;
  const fn = resolveIdleSingleKeyAction(event, opts);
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
  return (
    Array.from(panes).find(
      (p) => p.clientHeight > 0 && p.scrollHeight > p.clientHeight + 2,
    ) ?? null
  );
}

function isHostScrollCandidate(
  el: HTMLElement,
  hostElement: HTMLElement,
  bounds: { minW: number; minH: number },
): boolean {
  if (el === hostElement || hostElement.contains(el)) return false;
  if (
    el.clientWidth < bounds.minW ||
    el.clientHeight < bounds.minH ||
    el.scrollHeight <= el.clientHeight + 2
  ) {
    return false;
  }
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
    if (!isHostScrollCandidate(el, hostElement, bounds)) continue;
    const area = el.clientWidth * el.clientHeight;
    if (area > bestArea) {
      bestArea = area;
      best = el;
    }
  }
  return best;
}

function halfPageDir(event: KeyboardEvent): -1 | 0 | 1 {
  if (!event.ctrlKey || event.metaKey || event.altKey || event.shiftKey) {
    return 0;
  }
  const lower = event.key.toLowerCase();
  if (lower === "d") return 1;
  return lower === "u" ? -1 : 0;
}

function scrollHalfPage(target: HTMLElement | null, dir: 1 | -1): void {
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
  const dir = halfPageDir(event);
  if (dir === 0) return false;
  const inComposer = isInsideOverlayComposer(event, opts.hostElement);
  if (!inComposer && isEditableKeyboardContext(event, opts.hostElement)) {
    return false;
  }
  event.preventDefault();
  event.stopPropagation();
  const overlayTarget = findActiveScrollTarget(opts.surface, opts.hostElement);
  if (inComposer && !overlayTarget) return true;
  scrollHalfPage(
    overlayTarget ?? findPrimaryHostScrollContainer(opts.hostElement),
    dir,
  );
  return true;
}

export function handleOverlayCaptureKey(
  event: KeyboardEvent,
  opts: OverlayShortcutHandlers,
): void {
  if (event.isComposing) return;
  if (handleEscapeKey(event, opts)) return;
  if (handleModifierShortcut(event, opts)) return;
  handleHalfPageScrollShortcut(event, opts);
}

function handleSurfaceShortcut(
  event: KeyboardEvent,
  opts: OverlayShortcutHandlers,
): boolean {
  const lower = event.key.toLowerCase();
  if (
    opts.onToggleOutline &&
    !event.shiftKey &&
    lower === "o" &&
    (opts.surface.kind === "idle" || opts.surface.kind === "outline")
  ) {
    return consumeKey(event, opts.onToggleOutline);
  }
  if (
    lower === "u" &&
    (opts.surface.kind === "idle" || opts.surface.kind === "popover")
  ) {
    return consumeKey(event, () =>
      opts.onCycleUnread(event.shiftKey ? "target" : "global"),
    );
  }
  return false;
}

export function handleOverlayShortcutKey(
  event: KeyboardEvent,
  opts: OverlayShortcutHandlers,
): void {
  if (
    event.isComposing ||
    event.defaultPrevented ||
    event.metaKey ||
    event.ctrlKey ||
    event.altKey
  ) {
    return;
  }
  if (
    isEditableKeyboardContext(event, opts.hostElement) ||
    isHostPopupOpen(event, opts.hostElement)
  ) {
    return;
  }
  if (handleSurfaceShortcut(event, opts)) return;
  handleIdleSingleKeyShortcut(event, opts);
}
