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
const DESKTOP_BAR_SIZE = { w: 245, h: 42 };
const TOUCH_FOLDED_SIZE = { w: 48, h: 48 };
const TOUCH_RAIL_SIZE = { w: 54, h: 298 };
const TOUCH_BAR_SIZE = { w: 248, h: 52 };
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

function sameInsets(a: SafeInsets, b: SafeInsets): boolean {
  return (
    a.top === b.top &&
    a.right === b.right &&
    a.bottom === b.bottom &&
    a.left === b.left
  );
}

interface ViewportInsetsState {
  insets: SafeInsets;
  vw: number;
  vh: number;
}

function readViewportInsets(): ViewportInsetsState {
  return {
    insets: readSafeInsets(),
    vw: typeof window === "undefined" ? 0 : window.innerWidth,
    vh: typeof window === "undefined" ? 0 : window.innerHeight,
  };
}

export function useSafeInsets(): SafeInsets {
  const [state, setState] = useState<ViewportInsetsState>(() =>
    readViewportInsets(),
  );

  useEffect(() => {
    const update = (): void => {
      const next = readViewportInsets();
      setState((prev) =>
        sameInsets(prev.insets, next.insets) &&
        prev.vw === next.vw &&
        prev.vh === next.vh
          ? prev
          : next,
      );
    };
    update();
    window.addEventListener("resize", update);
    window.addEventListener("orientationchange", update);
    return (): void => {
      window.removeEventListener("resize", update);
      window.removeEventListener("orientationchange", update);
    };
  }, []);

  return state.insets;
}

export interface PlaceCoordOptions extends SafeInsets {
  railY?: number | null;
  folded?: boolean;
  compact?: boolean;
  expandedRailHeight?: number;
}

function resolveSideRailY(
  place: DockPlace,
  bounds: { sizeH: number; ty: number; by: number; vh: number },
  safe: PlaceCoordOptions,
): number {
  if (typeof safe.railY === "number" && Number.isFinite(safe.railY)) {
    return Math.max(bounds.ty, Math.min(bounds.by, Math.round(safe.railY)));
  }
  const isSideRail = place === "ml" || place === "mr";
  const anchorH =
    isSideRail && safe.folded
      ? (safe.expandedRailHeight ??
        estimateDockSize(place, false, safe.compact ?? false).h)
      : bounds.sizeH;
  return Math.max(
    bounds.ty,
    Math.min(bounds.by, Math.round((bounds.vh - anchorH) / 2)),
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
  const sideY = resolveSideRailY(place, { sizeH: size.h, ty, by, vh }, safe);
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
  coord: DockCoord,
  dragging: boolean,
): void {
  useLayoutEffect(() => {
    const el = dockRef.current;
    if (el && !dragging) {
      el.style.translate = `${coord.x}px ${coord.y}px`;
    }
  }, [coord.x, coord.y, dockRef, dragging]);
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

function resolveModifierHandler(
  event: KeyboardEvent,
  handlers: {
    onToggleSheet?: () => void;
    onToggleSettings?: () => void;
    onSendHotkey: () => void;
  },
): (() => void) | null {
  if (!event.altKey && event.key.toLowerCase() === "k") {
    return handlers.onToggleSheet ?? null;
  }
  if (!event.altKey && !event.shiftKey && event.key === ",") {
    return handlers.onToggleSettings ?? null;
  }
  if (event.key === "Enter" && !isEditableEventTarget(event)) {
    return handlers.onSendHotkey;
  }
  return null;
}

function dispatchModifierKey(
  event: KeyboardEvent,
  handlers: {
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

function dispatchBubbleKey(
  event: KeyboardEvent,
  handlers: {
    onToggleComment: () => void;
    onToggleCapture?: () => void;
    onOpenGeneral?: () => void;
    onToggleBell?: () => void;
    onToggleSheet?: () => void;
    onToggleSettings?: () => void;
    onCycleUnread?: (delta: 1 | -1) => void;
    dockActions?: readonly DockActionConfig[];
    onTriggerDockAction?: (action: DockActionConfig) => void;
  },
): void {
  const lower = event.key.toLowerCase();
  if (lower === "u" && handlers.onCycleUnread) {
    event.preventDefault();
    handlers.onCycleUnread(event.shiftKey ? -1 : 1);
    return;
  }
  if (event.shiftKey) return;
  const map: Record<string, (() => void) | undefined> = {
    c: handlers.onToggleComment,
    s: handlers.onToggleCapture,
    g: handlers.onOpenGeneral,
    b: handlers.onToggleBell,
    "/": handlers.onToggleSheet,
    ",": handlers.onToggleSettings,
  };
  const fn = map[lower];
  if (fn) {
    event.preventDefault();
    fn();
    return;
  }
  const matchedAction = findMatchingDockAction(event, handlers.dockActions);
  if (matchedAction && handlers.onTriggerDockAction) {
    event.preventDefault();
    handlers.onTriggerDockAction(matchedAction);
  }
}

function dispatchCycleKey(
  event: KeyboardEvent,
  handlers: {
    onCycleThread?: (delta: 1 | -1) => void;
    onCycleUnread?: (delta: 1 | -1) => void;
  },
): boolean {
  const lower = event.key.toLowerCase();
  const fn = lower === "u" ? handlers.onCycleUnread : handlers.onCycleThread;
  if ((lower !== "n" && lower !== "u") || !fn) return false;
  event.preventDefault();
  event.stopPropagation();
  fn(event.shiftKey ? -1 : 1);
  return true;
}

function dispatchSingleKey(
  event: KeyboardEvent,
  handlers: {
    toggleFolded: () => void;
    onToggleComment: () => void;
    onToggleCapture?: () => void;
    onToggleBell?: () => void;
    onToggleSheet?: () => void;
    onToggleSettings?: () => void;
    onOpenGeneral?: () => void;
    onCycleThread?: (delta: 1 | -1) => void;
    onCycleUnread?: (delta: 1 | -1) => void;
    dockActions?: readonly DockActionConfig[];
    onTriggerDockAction?: (action: DockActionConfig) => void;
  },
): void {
  if (event.metaKey || event.ctrlKey || event.altKey) return;
  if (isEditableEventTarget(event)) return;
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
  hotkeysEnabled?: boolean;
  hasOpenSurface?: boolean;
  dockActions?: readonly DockActionConfig[];
  onTriggerDockAction?: (action: DockActionConfig) => void;
  onEscape: () => boolean;
  onToggleComment: () => void;
  onToggleCapture?: () => void;
  onToggleBell?: () => void;
  onToggleSettings?: () => void;
  onToggleSheet?: () => void;
  onSendHotkey: () => void;
  onOpenGeneral?: () => void;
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
    hotkeysEnabled = true,
    hasOpenSurface = false,
    dockActions,
    onTriggerDockAction,
    onEscape,
    onToggleComment,
    onToggleCapture,
    onToggleBell,
    onToggleSettings,
    onToggleSheet,
    onSendHotkey,
    onOpenGeneral,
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
    hotkeysEnabled,
    hasOpenSurface,
    dockActions,
    onTriggerDockAction,
    onEscape,
    onToggleComment,
    onToggleCapture,
    onToggleBell,
    onToggleSettings,
    onToggleSheet,
    onSendHotkey,
    onOpenGeneral,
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
      hotkeysEnabled,
      hasOpenSurface,
      dockActions,
      onTriggerDockAction,
      onEscape,
      onToggleComment,
      onToggleCapture,
      onToggleBell,
      onToggleSettings,
      onToggleSheet,
      onSendHotkey,
      onOpenGeneral,
      onCycleThread,
      onCycleUnread,
    };
  }, [
    artifactId,
    hostElement,
    place,
    folded,
    hotkeysEnabled,
    hasOpenSurface,
    dockActions,
    onTriggerDockAction,
    onEscape,
    onToggleComment,
    onToggleCapture,
    onToggleBell,
    onToggleSettings,
    onToggleSheet,
    onSendHotkey,
    onOpenGeneral,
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
          onToggleSheet: cur.onToggleSheet,
          onToggleSettings: cur.onToggleSettings,
          onSendHotkey: cur.onSendHotkey,
        })
      ) {
        return;
      }
      dispatchSingleKey(event, {
        toggleFolded,
        onToggleComment: cur.onToggleComment,
        onToggleCapture: cur.onToggleCapture,
        onToggleBell: cur.onToggleBell,
        onToggleSheet: cur.onToggleSheet,
        onToggleSettings: cur.onToggleSettings,
        onOpenGeneral: cur.onOpenGeneral,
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
        if (!cur.hotkeysEnabled && !cur.hasOpenSurface) return;
        if (!cur.onEscape()) return;
        event.preventDefault();
        event.stopPropagation();
        blurNonHostFocus(cur.hostElement);
        return;
      }
      const inOverlayHost =
        cur.hostElement !== undefined &&
        event.composedPath().includes(cur.hostElement);
      if (!cur.hotkeysEnabled && !inOverlayHost) return;
      dispatchOverlayKeys(event);
    };

    // When Comment mode is OFF, stay out of the host app's way: only listen in
    // bubble phase for unhandled `C`, `S`, `G`, `B`, `/`, `,`, or `U`/`Shift+U`.
    const onKeyDownBubble = (event: KeyboardEvent): void => {
      if (event.isComposing || event.defaultPrevented) return;
      if (stateRef.current.hotkeysEnabled || isEditableEventTarget(event)) {
        return;
      }
      if (event.metaKey || event.ctrlKey || event.altKey) return;
      dispatchBubbleKey(event, {
        onToggleComment: stateRef.current.onToggleComment,
        onToggleCapture: stateRef.current.onToggleCapture,
        onOpenGeneral: stateRef.current.onOpenGeneral,
        onToggleBell: stateRef.current.onToggleBell,
        onToggleSheet: stateRef.current.onToggleSheet,
        onToggleSettings: stateRef.current.onToggleSettings,
        onCycleUnread: stateRef.current.onCycleUnread,
        dockActions: stateRef.current.dockActions,
        onTriggerDockAction: stateRef.current.onTriggerDockAction,
      });
    };

    document.addEventListener("keydown", onKeyDownCapture, true);
    if (!hotkeysEnabled) {
      window.addEventListener("keydown", onKeyDownBubble, false);
    }
    return (): void => {
      document.removeEventListener("keydown", onKeyDownCapture, true);
      window.removeEventListener("keydown", onKeyDownBubble, false);
    };
  }, [toggleFolded, hotkeysEnabled]);

  return { place, folded, setPlace, toggleFolded };
}
