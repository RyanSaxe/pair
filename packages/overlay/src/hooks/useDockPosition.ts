/**
 * Draggable 8-place snap dock state (defaulting to vertical center-right `mr`
 * on desktop and bottom-center `bc` on mobile), safe-area inset measurement,
 * touch/desktop dock sizing, persisted side-rail vertical position
 * (`useDockRailY`) with DOM translate sync, localStorage persistence per
 * artifact, manual fold toggle, and global capture-phase keyboard shortcuts
 * (Escape, H, C, S, G, B, U/Shift+U, ,, Cmd/Ctrl+,, Cmd/Ctrl+K, Cmd/Ctrl+Enter,
 * and host dockAction shortcuts).
 */
import type { RefObject } from "react";
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import type { DockActionConfig } from "@ryansaxe/pair-protocol/overlay-types";
import { isShortLandscapeTouchViewport } from "../viewport.ts";

export type DockPlace = "br" | "bc" | "bl" | "tr" | "tc" | "tl" | "ml" | "mr";

export interface DockCoord {
  x: number;
  y: number;
}

export interface SafeInsets {
  top: number;
  right: number;
  bottom: number;
  left: number;
}

export const ZERO_INSETS: SafeInsets = { top: 0, right: 0, bottom: 0, left: 0 };

export const DEFAULT_DESKTOP_PLACE: DockPlace = "mr";
export const DEFAULT_MOBILE_PLACE: DockPlace = "bc";
const MOBILE_BREAKPOINT_PX = 640;

export function defaultDockPlace(
  viewportWidth?: number,
  viewportHeight?: number,
): DockPlace {
  const width =
    viewportWidth ??
    (typeof window === "undefined"
      ? MOBILE_BREAKPOINT_PX + 1
      : window.innerWidth);
  if (width <= MOBILE_BREAKPOINT_PX) return DEFAULT_MOBILE_PLACE;
  if (isShortLandscapeTouchViewport(viewportHeight)) {
    return DEFAULT_MOBILE_PLACE;
  }
  return DEFAULT_DESKTOP_PLACE;
}

export function resolveEffectiveDockPlace(
  place: DockPlace,
  viewportHeight?: number,
): DockPlace {
  if (
    (place === "ml" || place === "mr") &&
    isShortLandscapeTouchViewport(viewportHeight)
  ) {
    return DEFAULT_MOBILE_PLACE;
  }
  return place;
}
const DESKTOP_FOLDED_SIZE = { w: 32, h: 32 };
const DESKTOP_RAIL_SIZE = { w: 42, h: 226 };
const DESKTOP_BAR_SIZE = { w: 280, h: 42 };
const TOUCH_FOLDED_SIZE = { w: 48, h: 48 };
const TOUCH_RAIL_SIZE = { w: 54, h: 298 };
const TOUCH_BAR_SIZE = { w: 344, h: 54 };
const NARROW_TOUCH_BAR_SIZE = { w: 210, h: 42 };

const PLACES: readonly DockPlace[] = [
  "tl",
  "tc",
  "tr",
  "ml",
  "mr",
  "bl",
  "bc",
  "br",
];

export function dockEdgeMargin(vw?: number): number {
  const width = vw ?? window.innerWidth;
  if (width <= 360) return 6;
  if (width <= 480 || isShortLandscapeTouchViewport()) return 8;
  return 14;
}

export function dockSide(
  place: DockPlace,
): "top" | "bottom" | "left" | "right" {
  if (place.startsWith("t")) return "top";
  if (place === "ml") return "left";
  if (place === "mr") return "right";
  return "bottom";
}

export function estimateDockSize(
  place: DockPlace,
  folded: boolean,
  compact = false,
): { w: number; h: number } {
  if (folded) return compact ? TOUCH_FOLDED_SIZE : DESKTOP_FOLDED_SIZE;
  const isRail = place === "ml" || place === "mr";
  if (compact) {
    if (isRail) return TOUCH_RAIL_SIZE;
    if (typeof window !== "undefined" && window.innerWidth <= 360) {
      return NARROW_TOUCH_BAR_SIZE;
    }
    return TOUCH_BAR_SIZE;
  }
  return isRail ? DESKTOP_RAIL_SIZE : DESKTOP_BAR_SIZE;
}

export function readSafeInsets(): SafeInsets {
  if (typeof document === "undefined" || !document.body) return ZERO_INSETS;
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
  return insets;
}

export interface PlaceCoordOptions extends SafeInsets {
  railY?: number | null;
  folded?: boolean;
  compact?: boolean;
  expandedRailHeight?: number;
}

function resolveSideRailY(
  place: DockPlace,
  bounds: { sizeH: number; ty: number; by: number; vh: number; edge: number },
  safe: PlaceCoordOptions,
): number {
  const isSideRail = place === "ml" || place === "mr";
  const expandedH = isSideRail
    ? (safe.expandedRailHeight ??
      estimateDockSize(place, false, safe.compact ?? false).h)
    : bounds.sizeH;
  const railMaxY = isSideRail
    ? Math.max(bounds.ty, bounds.vh - expandedH - bounds.edge - safe.bottom)
    : bounds.by;
  const maxY = Math.min(bounds.by, railMaxY);
  if (typeof safe.railY === "number" && Number.isFinite(safe.railY)) {
    return Math.max(bounds.ty, Math.min(maxY, Math.round(safe.railY)));
  }
  const anchorH = isSideRail && safe.folded ? expandedH : bounds.sizeH;
  return Math.max(
    bounds.ty,
    Math.min(maxY, Math.round((bounds.vh - anchorH) / 2)),
  );
}

export function computePlaceCoord(
  place: DockPlace,
  size: { w: number; h: number },
  safe: PlaceCoordOptions = ZERO_INSETS,
): DockCoord {
  const vw = window.innerWidth;
  const vh = window.innerHeight;
  const edge = dockEdgeMargin(vw);
  const lx = edge + safe.left;
  const ty = edge + safe.top;
  const rx = Math.max(lx, vw - size.w - edge - safe.right);
  const by = Math.max(ty, vh - size.h - edge - safe.bottom);
  const cx = Math.max(lx, Math.min(rx, Math.round((vw - size.w) / 2)));
  const sideY = resolveSideRailY(
    place,
    { sizeH: size.h, ty, by, vh, edge },
    safe,
  );
  const coords: Record<DockPlace, DockCoord> = {
    tl: { x: lx, y: ty },
    tc: { x: cx, y: ty },
    tr: { x: rx, y: ty },
    ml: { x: lx, y: sideY },
    mr: { x: rx, y: sideY },
    bl: { x: lx, y: by },
    bc: { x: cx, y: by },
    br: { x: rx, y: by },
  };
  return coords[place];
}

export function findNearestPlace(
  center: { x: number; y: number },
  options: { folded?: boolean; compact?: boolean; safe?: SafeInsets } = {},
): DockPlace {
  const folded = options.folded ?? false;
  const compact = options.compact ?? false;
  const safe = options.safe ?? ZERO_INSETS;
  let best: DockPlace = defaultDockPlace();
  let bestDist = Infinity;
  const allowRails = !isShortLandscapeTouchViewport();
  for (const candidate of PLACES) {
    if (!allowRails && (candidate === "ml" || candidate === "mr")) continue;
    const candSize = estimateDockSize(candidate, folded, compact);
    const coord = computePlaceCoord(candidate, candSize, safe);
    const dist = Math.hypot(
      center.x - (coord.x + candSize.w / 2),
      center.y - (coord.y + candSize.h / 2),
    );
    if (dist < bestDist) {
      bestDist = dist;
      best = candidate;
    }
  }
  return best;
}

interface StoredDock {
  place: DockPlace;
  folded: boolean;
  railY: number | null;
}

const activeDockSession: { artifactId: string | null } = { artifactId: null };

function parseStoredRailY(parsed: object, place: DockPlace): number | null {
  if (place !== "ml" && place !== "mr") return null;
  const raw = "railY" in parsed ? parsed.railY : undefined;
  return typeof raw === "number" && Number.isFinite(raw)
    ? Math.round(raw)
    : null;
}

function readStoredDock(artifactId: string): StoredDock {
  activeDockSession.artifactId = artifactId;
  const fallback: StoredDock = {
    place: defaultDockPlace(),
    folded: false,
    railY: null,
  };
  try {
    const raw = window.localStorage.getItem(`pair-mcp:dock:${artifactId}`);
    if (!raw) return fallback;
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== "object" || parsed === null) {
      return fallback;
    }
    const rawPlace = "place" in parsed ? parsed.place : undefined;
    const place = PLACES.find((item) => item === rawPlace) ?? fallback.place;
    const folded = "folded" in parsed && parsed.folded === true;
    return { place, folded, railY: parseStoredRailY(parsed, place) };
  } catch {
    return fallback;
  }
}

function writeStoredDock(artifactId: string, data: StoredDock): void {
  try {
    const keepY =
      (data.place === "ml" || data.place === "mr") && data.railY !== null;
    const payload = keepY
      ? {
          place: data.place,
          folded: data.folded,
          railY: Math.round(data.railY ?? 0),
        }
      : { place: data.place, folded: data.folded };
    window.localStorage.setItem(
      `pair-mcp:dock:${artifactId}`,
      JSON.stringify(payload),
    );
  } catch {
    // Ignore restricted storage frames
  }
}

export function useDockRailY(
  place: DockPlace,
): [number | null, (next: number | null) => void] {
  const isRail = place === "ml" || place === "mr";
  const [railY, setRailYState] = useState<number | null>(() => {
    if (!isRail || !activeDockSession.artifactId) return null;
    return readStoredDock(activeDockSession.artifactId).railY;
  });

  const setRailY = useCallback((next: number | null): void => {
    const normalized =
      next !== null && Number.isFinite(next) ? Math.round(next) : null;
    setRailYState(normalized);
    const id = activeDockSession.artifactId;
    if (!id) return;
    const stored = readStoredDock(id);
    writeStoredDock(id, { ...stored, railY: normalized });
  }, []);

  return [isRail ? railY : null, setRailY];
}

export function useSyncDockTranslate(
  dockRef: RefObject<HTMLDivElement | null>,
  opts: {
    readonly coord: DockCoord;
    readonly dragging: boolean;
    readonly place?: DockPlace;
    readonly safeBottom?: number;
    readonly settling?: boolean;
    readonly animatingFold?: boolean;
  },
): void {
  const {
    coord,
    dragging,
    place,
    safeBottom = 0,
    settling = false,
    animatingFold = false,
  } = opts;
  useLayoutEffect(() => {
    const el = dockRef.current;
    if (!el || dragging) return;
    if (place && !settling && !animatingFold && dockSide(place) === "bottom") {
      const bottomOffset = dockEdgeMargin(window.innerWidth) + safeBottom;
      el.style.top = "auto";
      el.style.bottom = `${bottomOffset}px`;
      el.style.translate = `${coord.x}px 0px`;
      return;
    }
    el.style.top = "0px";
    el.style.bottom = "auto";
    el.style.translate = `${coord.x}px ${coord.y}px`;
  }, [
    animatingFold,
    coord.x,
    coord.y,
    dockRef,
    dragging,
    place,
    safeBottom,
    settling,
  ]);
}

const NON_TEXT_INPUT_TYPES = new Set([
  "checkbox",
  "radio",
  "button",
  "submit",
  "reset",
  "range",
  "color",
]);

function isEditableEventTarget(event: KeyboardEvent): boolean {
  const first = event.composedPath()[0];
  if (!(first instanceof HTMLElement)) return false;
  if (first instanceof HTMLInputElement) {
    return !NON_TEXT_INPUT_TYPES.has(first.type);
  }
  return (
    first.tagName === "TEXTAREA" ||
    first.tagName === "SELECT" ||
    first.isContentEditable
  );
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

function isWorkbenchSheetOpen(hostElement?: HTMLElement): boolean {
  return Boolean(hostElement?.shadowRoot?.querySelector(".sheet.cw"));
}

function isSheetToggleShortcut(
  event: KeyboardEvent,
  sheetOpen: boolean,
): boolean {
  if (event.altKey || event.key.toLowerCase() !== "k") return false;
  return !(sheetOpen && event.ctrlKey && !event.metaKey);
}

function resolveModifierHandler(
  event: KeyboardEvent,
  handlers: {
    hostElement?: HTMLElement;
    onToggleSheet?: () => void;
    onToggleSettings?: () => void;
    onSendHotkey: () => void;
  },
): (() => void) | null {
  const sheetOpen = isWorkbenchSheetOpen(handlers.hostElement);
  if (isSheetToggleShortcut(event, sheetOpen)) {
    return handlers.onToggleSheet ?? null;
  }
  if (!event.altKey && !event.shiftKey && event.key === ",") {
    return handlers.onToggleSettings ?? null;
  }
  if (event.key === "Enter" && !sheetOpen && !isEditableEventTarget(event)) {
    return handlers.onSendHotkey;
  }
  return null;
}

function dispatchModifierKey(
  event: KeyboardEvent,
  handlers: {
    hostElement?: HTMLElement;
    onToggleSheet?: () => void;
    onToggleSettings?: () => void;
    onSendHotkey: () => void;
  },
): boolean {
  if (!event.metaKey && !event.ctrlKey) return false;
  const handler = resolveModifierHandler(event, handlers);
  if (!handler) return false;
  event.preventDefault();
  event.stopPropagation();
  handler();
  return true;
}

const POPUP_TYPEAHEAD_ROLE_SELECTOR = [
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

const OPEN_POPUP_SELECTOR = '[role="listbox"], [role="menu"]';
const OVERLAP_POPUP_SELECTOR =
  '[role="listbox"], [role="menu"], [data-radix-popper-content-wrapper]';

function isHiddenPopupAttributes(el: Element): boolean {
  return (
    el.hasAttribute("hidden") ||
    el.getAttribute("aria-hidden") === "true" ||
    el.getAttribute("data-state") === "closed"
  );
}

function isVisiblePopupElement(
  el: Element,
  hostElement?: HTMLElement,
): boolean {
  if (hostElement && (el === hostElement || hostElement.contains(el))) {
    return false;
  }
  if (isHiddenPopupAttributes(el)) return false;
  const cs = window.getComputedStyle(el);
  if (
    cs.display === "none" ||
    cs.visibility === "hidden" ||
    cs.opacity === "0"
  ) {
    return false;
  }
  const rect = el.getBoundingClientRect();
  return rect.width > 0 && rect.height > 0;
}

function hasVisibleOpenPopup(hostElement?: HTMLElement): boolean {
  if (typeof document === "undefined") return false;
  const popups = document.querySelectorAll(OPEN_POPUP_SELECTOR);
  for (const popup of Array.from(popups)) {
    if (isVisiblePopupElement(popup, hostElement)) return true;
  }
  return false;
}

function isPopupTypeaheadActive(
  event: KeyboardEvent,
  hostElement?: HTMLElement,
): boolean {
  const first = event.composedPath()[0];
  if (
    first instanceof Element &&
    first.closest(POPUP_TYPEAHEAD_ROLE_SELECTOR) !== null
  ) {
    return true;
  }
  const active =
    typeof document === "undefined" ? null : document.activeElement;
  if (active && active.closest(POPUP_TYPEAHEAD_ROLE_SELECTOR) !== null) {
    return true;
  }
  return hasVisibleOpenPopup(hostElement);
}

function dispatchCompareCycleKey(
  event: KeyboardEvent,
  handlers: {
    compareActive?: boolean;
    onCompareStep?: (delta: 1 | -1) => void;
  },
): boolean {
  if (!handlers.compareActive || !handlers.onCompareStep || event.shiftKey) {
    return false;
  }
  const lower = event.key.toLowerCase();
  if (lower !== "n" && lower !== "p") return false;
  event.preventDefault();
  event.stopPropagation();
  handlers.onCompareStep(lower === "n" ? 1 : -1);
  return true;
}

function dispatchCycleKey(
  event: KeyboardEvent,
  handlers: {
    compareActive?: boolean;
    onCompareStep?: (delta: 1 | -1) => void;
    onCycleThread?: (delta: 1 | -1) => void;
    onCycleUnread?: (delta: 1 | -1) => void;
  },
): boolean {
  if (dispatchCompareCycleKey(event, handlers)) return true;
  const lower = event.key.toLowerCase();
  const fn = lower === "u" ? handlers.onCycleUnread : handlers.onCycleThread;
  if ((lower !== "n" && lower !== "u") || !fn) return false;
  event.preventDefault();
  event.stopPropagation();
  fn(event.shiftKey ? -1 : 1);
  return true;
}

const OPEN_OVERLAY_SURFACE_SELECTOR =
  ".popover, .send-popover, .outline-popover, .sheet, .settings-modal";
const NON_OUTLINE_SURFACE_SELECTOR =
  ".popover, .send-popover, .sheet, .settings-modal";

function hasOpenOverlaySurface(hostElement?: HTMLElement): boolean {
  return Boolean(
    hostElement?.shadowRoot?.querySelector(OPEN_OVERLAY_SURFACE_SELECTOR),
  );
}

function hasNonOutlineOverlaySurface(hostElement?: HTMLElement): boolean {
  return Boolean(
    hostElement?.shadowRoot?.querySelector(NON_OUTLINE_SURFACE_SELECTOR),
  );
}

function dispatchOutlineHotkey(
  event: KeyboardEvent,
  handlers: {
    hostElement?: HTMLElement;
    onToggleOutline?: () => void;
  },
): boolean {
  if (
    !handlers.onToggleOutline ||
    event.metaKey ||
    event.ctrlKey ||
    event.altKey ||
    event.shiftKey ||
    event.key.toLowerCase() !== "o"
  ) {
    return false;
  }
  if (hasNonOutlineOverlaySurface(handlers.hostElement)) return false;
  if (
    isEditableEventTarget(event) ||
    isPopupTypeaheadActive(event, handlers.hostElement)
  ) {
    return false;
  }
  event.preventDefault();
  event.stopPropagation();
  handlers.onToggleOutline();
  return true;
}

function shouldIgnoreSingleKey(
  event: KeyboardEvent,
  hostElement?: HTMLElement,
): boolean {
  if (event.metaKey || event.ctrlKey || event.altKey) return true;
  if (hasOpenOverlaySurface(hostElement)) return true;
  return (
    isEditableEventTarget(event) || isPopupTypeaheadActive(event, hostElement)
  );
}

function dispatchSingleKey(
  event: KeyboardEvent,
  handlers: {
    hostElement?: HTMLElement;
    toggleFolded: () => void;
    onToggleComment: () => void;
    onToggleCapture?: () => void;
    onToggleOutline?: () => void;
    onToggleBell?: () => void;
    onToggleSheet?: () => void;
    onToggleSettings?: () => void;
    onOpenGeneral?: () => void;
    compareActive?: boolean;
    onCompareStep?: (delta: 1 | -1) => void;
    onCycleThread?: (delta: 1 | -1) => void;
    onCycleUnread?: (delta: 1 | -1) => void;
    dockActions?: readonly DockActionConfig[];
    onTriggerDockAction?: (action: DockActionConfig) => void;
  },
): void {
  if (dispatchOutlineHotkey(event, handlers)) return;
  if (shouldIgnoreSingleKey(event, handlers.hostElement)) return;
  if (dispatchCycleKey(event, handlers)) return;
  if (!event.shiftKey) {
    const keyMap: Record<string, (() => void) | undefined> = {
      h: handlers.toggleFolded,
      c: handlers.onToggleComment,
      s: handlers.onToggleCapture,
      g: handlers.onOpenGeneral,
      b: handlers.onToggleBell,
      "/": handlers.onToggleSheet,
      ",": handlers.onToggleSettings,
    };
    const fn = keyMap[event.key.toLowerCase()];
    if (fn) {
      event.preventDefault();
      event.stopPropagation();
      fn();
      return;
    }
  }
  const matchedAction = findMatchingDockAction(event, handlers.dockActions);
  if (matchedAction && handlers.onTriggerDockAction) {
    event.preventDefault();
    event.stopPropagation();
    handlers.onTriggerDockAction(matchedAction);
  }
}

export function useDockAndHotkeys(options: {
  artifactId: string;
  hostElement?: HTMLElement;
  dockActions?: readonly DockActionConfig[];
  onTriggerDockAction?: (action: DockActionConfig) => void;
  onEscape: () => boolean;
  onToggleComment: () => void;
  onToggleCapture?: () => void;
  onToggleOutline?: () => void;
  onToggleBell?: () => void;
  onToggleSettings?: () => void;
  onToggleSheet?: () => void;
  onSendHotkey: () => void;
  onOpenGeneral?: () => void;
  compareActive?: boolean;
  onCompareStep?: (delta: 1 | -1) => void;
  onCycleThread?: (delta: 1 | -1) => void;
  onCycleUnread?: (delta: 1 | -1) => void;
}): {
  place: DockPlace;
  folded: boolean;
  setPlace: (place: DockPlace) => void;
  toggleFolded: () => void;
} {
  const {
    artifactId,
    hostElement,
    dockActions,
    onTriggerDockAction,
    onEscape,
    onToggleComment,
    onToggleCapture,
    onToggleOutline,
    onToggleBell,
    onToggleSettings,
    onToggleSheet,
    onSendHotkey,
    onOpenGeneral,
    compareActive,
    onCompareStep,
    onCycleThread,
    onCycleUnread,
  } = options;
  const [stored] = useState(() => readStoredDock(artifactId));
  const [place, setPlaceState] = useState<DockPlace>(stored.place);
  const [folded, setFoldedState] = useState<boolean>(stored.folded);
  const stateRef = useRef({
    artifactId,
    hostElement,
    place,
    folded,
    dockActions,
    onTriggerDockAction,
    onEscape,
    onToggleComment,
    onToggleCapture,
    onToggleOutline,
    onToggleBell,
    onToggleSettings,
    onToggleSheet,
    onSendHotkey,
    onOpenGeneral,
    compareActive,
    onCompareStep,
    onCycleThread,
    onCycleUnread,
  });

  useEffect(() => {
    activeDockSession.artifactId = artifactId;
    stateRef.current = {
      artifactId,
      hostElement,
      place,
      folded,
      dockActions,
      onTriggerDockAction,
      onEscape,
      onToggleComment,
      onToggleCapture,
      onToggleOutline,
      onToggleBell,
      onToggleSettings,
      onToggleSheet,
      onSendHotkey,
      onOpenGeneral,
      compareActive,
      onCompareStep,
      onCycleThread,
      onCycleUnread,
    };
  }, [
    artifactId,
    hostElement,
    place,
    folded,
    dockActions,
    onTriggerDockAction,
    onEscape,
    onToggleComment,
    onToggleCapture,
    onToggleOutline,
    onToggleBell,
    onToggleSettings,
    onToggleSheet,
    onSendHotkey,
    onOpenGeneral,
    compareActive,
    onCompareStep,
    onCycleThread,
    onCycleUnread,
  ]);

  const setPlace = useCallback((next: DockPlace): void => {
    setPlaceState(next);
    stateRef.current.place = next;
    const currentRailY =
      next === "ml" || next === "mr"
        ? readStoredDock(stateRef.current.artifactId).railY
        : null;
    writeStoredDock(stateRef.current.artifactId, {
      place: next,
      folded: stateRef.current.folded,
      railY: currentRailY,
    });
  }, []);

  const toggleFolded = useCallback((): void => {
    setFoldedState((prev) => {
      const next = !prev;
      stateRef.current.folded = next;
      const currentRailY = readStoredDock(stateRef.current.artifactId).railY;
      writeStoredDock(stateRef.current.artifactId, {
        place: stateRef.current.place,
        folded: next,
        railY: currentRailY,
      });
      return next;
    });
  }, []);

  useEffect(() => {
    const dispatchOverlayKeys = (event: KeyboardEvent): void => {
      const cur = stateRef.current;
      if (
        dispatchModifierKey(event, {
          hostElement: cur.hostElement,
          onToggleSheet: cur.onToggleSheet,
          onToggleSettings: cur.onToggleSettings,
          onSendHotkey: cur.onSendHotkey,
        })
      ) {
        return;
      }
      dispatchSingleKey(event, {
        hostElement: cur.hostElement,
        toggleFolded,
        onToggleComment: cur.onToggleComment,
        onToggleCapture: cur.onToggleCapture,
        onToggleOutline: cur.onToggleOutline,
        onToggleBell: cur.onToggleBell,
        onToggleSheet: cur.onToggleSheet,
        onToggleSettings: cur.onToggleSettings,
        onOpenGeneral: cur.onOpenGeneral,
        compareActive: cur.compareActive,
        onCompareStep: cur.onCompareStep,
        onCycleThread: cur.onCycleThread,
        onCycleUnread: cur.onCycleUnread,
        dockActions: cur.dockActions,
        onTriggerDockAction: cur.onTriggerDockAction,
      });
    };

    const blurNonHostFocus = (host?: HTMLElement): void => {
      if (
        document.activeElement instanceof HTMLElement &&
        document.activeElement !== host
      ) {
        document.activeElement.blur();
      }
    };

    const onKeyDownCapture = (event: KeyboardEvent): void => {
      if (event.isComposing) return;
      const cur = stateRef.current;
      if (event.key === "Escape") {
        if (!cur.onEscape()) return;
        event.preventDefault();
        event.stopPropagation();
        blurNonHostFocus(cur.hostElement);
        return;
      }
      dispatchOverlayKeys(event);
    };

    document.addEventListener("keydown", onKeyDownCapture, true);
    return (): void => {
      document.removeEventListener("keydown", onKeyDownCapture, true);
    };
  }, [toggleFolded]);

  return { place, folded, setPlace, toggleFolded };
}

function rectsIntersect(a: DOMRect, b: DOMRect): boolean {
  return (
    a.width > 0 &&
    a.height > 0 &&
    b.width > 0 &&
    b.height > 0 &&
    a.left < b.right &&
    a.right > b.left &&
    a.top < b.bottom &&
    a.bottom > b.top
  );
}

function hasOverlappingHostPopup(dockEl: HTMLElement | null): boolean {
  if (!dockEl || typeof document === "undefined") return false;
  const dockRect = dockEl.getBoundingClientRect();
  if (dockRect.width <= 0 || dockRect.height <= 0) return false;
  const root = dockEl.getRootNode();
  const hostEl =
    root instanceof ShadowRoot && root.host instanceof HTMLElement
      ? root.host
      : undefined;
  const popups = document.querySelectorAll(OVERLAP_POPUP_SELECTOR);
  for (const popup of Array.from(popups)) {
    if (
      isVisiblePopupElement(popup, hostEl) &&
      rectsIntersect(dockRect, popup.getBoundingClientRect())
    ) {
      return true;
    }
  }
  return false;
}

export function useHostPopupOverlap(
  dockRef: RefObject<HTMLDivElement | null>,
  enabled: boolean,
): boolean {
  const [overlaps, setOverlaps] = useState(false);

  useEffect(() => {
    if (!enabled || typeof document === "undefined" || !document.body) {
      return undefined;
    }
    let rafId: number | null = null;
    const check = (): void => {
      rafId = null;
      const next = hasOverlappingHostPopup(dockRef.current);
      setOverlaps((prev) => (prev === next ? prev : next));
    };
    const schedule = (): void => {
      if (rafId !== null) return;
      rafId = window.requestAnimationFrame(check);
    };
    const observer =
      typeof MutationObserver === "undefined"
        ? null
        : new MutationObserver(schedule);
    observer?.observe(document.body, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ["style", "data-state", "hidden"],
    });
    schedule();
    window.addEventListener("resize", schedule, { passive: true });
    window.addEventListener("scroll", schedule, {
      capture: true,
      passive: true,
    });
    return (): void => {
      observer?.disconnect();
      if (rafId !== null) window.cancelAnimationFrame(rafId);
      window.removeEventListener("resize", schedule);
      window.removeEventListener("scroll", schedule, true);
    };
  }, [dockRef, enabled]);

  return enabled && overlaps;
}

export function useDockHostEffects(
  dockRef: RefObject<HTMLDivElement | null>,
  opts: {
    readonly commentMode: boolean;
    readonly captureMode?: boolean;
    readonly dragging: boolean;
  },
): {
  readonly popupOverlap: boolean;
  readonly overlapAttr: "true" | undefined;
} {
  const shieldActive = Boolean(opts.commentMode || opts.captureMode);
  const popupOverlap = useHostPopupOverlap(
    dockRef,
    !shieldActive && !opts.dragging,
  );
  useEffect(() => {
    if (!shieldActive) return;
    const el = dockRef.current;
    if (!el) return;
    const root = el.getRootNode();
    const focused =
      root instanceof ShadowRoot ? root.activeElement : document.activeElement;
    if (focused instanceof HTMLElement && el.contains(focused)) focused.blur();
  }, [dockRef, shieldActive]);
  return {
    popupOverlap,
    overlapAttr: popupOverlap ? "true" : undefined,
  };
}
