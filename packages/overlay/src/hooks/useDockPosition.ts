/**
 * Free-placement floating dock state (defaulting to vertical center-right on
 * desktop and horizontal bottom-center on mobile), safe-area inset measurement,
 * touch/desktop dock sizing, Vertical/Horizontal orientation sync, localStorage
 * persistence per artifact, manual fold toggle, and host popup overlap sensing.
 */
import type { RefObject } from "react";
import { useCallback, useEffect, useRef, useState } from "react";
import { isVisibleHostPopup } from "../overlayShortcuts.ts";
import {
  readStorageJson,
  readStorageString,
  writeStorageJson,
  writeStorageString,
} from "../state/storage.ts";
import {
  isCoarsePointer,
  isShortLandscapeTouchViewport,
  readLayoutViewportSize,
  readVisualViewport,
} from "../viewport.ts";

export type DockPlace = "br" | "bc" | "bl" | "tr" | "tc" | "tl" | "ml" | "mr";

export type DockOrientation = "vertical" | "horizontal";

export interface DockCoord {
  x: number;
  y: number;
}

export interface SafeInsets {
  top: number;
  right: number;
  bottom: number;
  left: number;
  /** Host-page fixed/sticky bottom bar height (excludes hardware safe-area inset). */
  domBottom?: number;
}

export const ZERO_INSETS: SafeInsets = {
  top: 0,
  right: 0,
  bottom: 0,
  left: 0,
  domBottom: 0,
};

export const DEFAULT_DESKTOP_PLACE: DockPlace = "bc";
export const DEFAULT_MOBILE_PLACE: DockPlace = "bc";
const MOBILE_BREAKPOINT_PX = 640;
const DOCK_ORIENTATION_EVENT = "pair-overlay:dock-orientation-changed";
const GLOBAL_DOCK_ORIENTATION_KEY = "pair-mcp:dock:orientation";

const VERTICAL_DOCK_MIN_TOUCH_HEIGHT_PX = 420;

function isTooShortForVerticalTouchRail(viewportHeight?: number): boolean {
  if (typeof window === "undefined") return false;
  if (!isCoarsePointer()) return false;
  const vv = readVisualViewport();
  const baseH = viewportHeight ?? vv.height;
  const h = vv.keyboardOpen ? Math.max(baseH, vv.layoutHeight) : baseH;
  return h <= VERTICAL_DOCK_MIN_TOUCH_HEIGHT_PX;
}

export function isCoarseOrNarrowHorizontalOnly(
  viewportWidth?: number,
  viewportHeight?: number,
): boolean {
  const width =
    viewportWidth ??
    (typeof window === "undefined"
      ? MOBILE_BREAKPOINT_PX + 1
      : readVisualViewport().width);
  return (
    width <= MOBILE_BREAKPOINT_PX ||
    isTooShortForVerticalTouchRail(viewportHeight)
  );
}

export function defaultDockPlace(
  viewportWidth?: number,
  viewportHeight?: number,
): DockPlace {
  return isCoarseOrNarrowHorizontalOnly(viewportWidth, viewportHeight)
    ? DEFAULT_MOBILE_PLACE
    : DEFAULT_DESKTOP_PLACE;
}

export function defaultDockOrientation(
  viewportWidth?: number,
  viewportHeight?: number,
): DockOrientation {
  return defaultDockPlace(viewportWidth, viewportHeight) === "mr"
    ? "vertical"
    : "horizontal";
}

export function resolveEffectiveOrientation(
  orientation: DockOrientation,
  viewportHeight?: number,
  viewportWidth?: number,
): DockOrientation {
  if (orientation !== "vertical") return "horizontal";
  const width =
    viewportWidth ??
    (typeof window === "undefined"
      ? MOBILE_BREAKPOINT_PX + 1
      : readVisualViewport().width);
  if (
    width <= MOBILE_BREAKPOINT_PX ||
    isTooShortForVerticalTouchRail(viewportHeight)
  ) {
    return "horizontal";
  }
  return orientation;
}

export function resolveEffectiveDockPlace(
  place: DockPlace,
  viewportHeight?: number,
  viewportWidth?: number,
): DockPlace {
  if (place !== "ml" && place !== "mr") return place;
  const width =
    viewportWidth ??
    (typeof window === "undefined"
      ? MOBILE_BREAKPOINT_PX + 1
      : readVisualViewport().width);
  if (
    width <= MOBILE_BREAKPOINT_PX ||
    isTooShortForVerticalTouchRail(viewportHeight)
  ) {
    return DEFAULT_MOBILE_PLACE;
  }
  return place;
}
const DESKTOP_FOLDED_RAIL_SIZE = { w: 27, h: 48 };
const DESKTOP_FOLDED_BAR_SIZE = { w: 80, h: 26 };
const DESKTOP_RAIL_SIZE = { w: 44, h: 382 };
const DESKTOP_BAR_SIZE = { w: 344, h: 40 };
const TOUCH_FOLDED_SIZE = { w: 96, h: 28 };
const TOUCH_RAIL_SIZE = { w: 54, h: 312 };
const TOUCH_BAR_SIZE = { w: 368, h: 44 };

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
  const width = vw ?? readLayoutViewportSize().width;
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

function estimateFoldedDockSize(
  isRail: boolean,
  compact: boolean,
): { w: number; h: number } {
  if (compact) return TOUCH_FOLDED_SIZE;
  return isRail ? DESKTOP_FOLDED_RAIL_SIZE : DESKTOP_FOLDED_BAR_SIZE;
}

export function estimateDockSize(
  place: DockPlace,
  folded: boolean,
  compact = false,
): { w: number; h: number } {
  const isRail = place === "ml" || place === "mr";
  if (folded) return estimateFoldedDockSize(isRail, compact);
  if (!isRail && typeof window !== "undefined") {
    const vpWidth = readLayoutViewportSize().width;
    if (vpWidth <= MOBILE_BREAKPOINT_PX) {
      return { w: Math.round(vpWidth), h: 48 };
    }
  }
  if (!compact) return isRail ? DESKTOP_RAIL_SIZE : DESKTOP_BAR_SIZE;
  if (isRail) return TOUCH_RAIL_SIZE;
  return TOUCH_BAR_SIZE;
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
  const { width: vw, height: vh } = readLayoutViewportSize();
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

export interface StoredDock {
  x: number | null;
  y: number | null;
  orientation: DockOrientation;
  folded: boolean;
  place: DockPlace;
}

const activeDockSession: { artifactId: string | null } = { artifactId: null };

function isDockOrientation(raw: unknown): raw is DockOrientation {
  return raw === "vertical" || raw === "horizontal";
}

function readGlobalOrientation(): DockOrientation | null {
  const raw = readStorageString("local", GLOBAL_DOCK_ORIENTATION_KEY);
  return isDockOrientation(raw) ? raw : null;
}

function writeGlobalOrientation(orientation: DockOrientation): void {
  writeStorageString("local", GLOBAL_DOCK_ORIENTATION_KEY, orientation);
}

function parseFiniteCoord(raw: unknown): number | null {
  return typeof raw === "number" && Number.isFinite(raw)
    ? Math.round(raw)
    : null;
}

function orientationFromPlace(place: DockPlace): DockOrientation {
  return place === "ml" || place === "mr" ? "vertical" : "horizontal";
}

function defaultStoredDock(): StoredDock {
  const globalOrientation = readGlobalOrientation();
  const orientation = globalOrientation ?? defaultDockOrientation();
  const place: DockPlace = orientation === "vertical" ? "mr" : "bc";
  return { x: null, y: null, orientation, folded: false, place };
}

function readStoredDock(artifactId: string): StoredDock {
  activeDockSession.artifactId = artifactId;
  const fallback = defaultStoredDock();
  const parsed = readStorageJson("local", `pair-mcp:dock:${artifactId}`);
  if (typeof parsed !== "object" || parsed === null) return fallback;
  const rawPlace = Reflect.get(parsed, "place");
  const place = PLACES.find((item) => item === rawPlace) ?? fallback.place;
  const rawOrientation = Reflect.get(parsed, "orientation");
  const orientation = isDockOrientation(rawOrientation)
    ? rawOrientation
    : orientationFromPlace(place);
  const folded = Reflect.get(parsed, "folded") === true;
  const x = parseFiniteCoord(Reflect.get(parsed, "x"));
  const y = parseFiniteCoord(Reflect.get(parsed, "y"));
  return { x, y, orientation, folded, place };
}

function writeStoredDock(artifactId: string, data: StoredDock): void {
  const payload: Record<string, unknown> = {
    orientation: data.orientation,
    folded: data.folded,
    place: data.place,
  };
  if (data.x !== null && Number.isFinite(data.x)) {
    payload.x = Math.round(data.x);
  }
  if (data.y !== null && Number.isFinite(data.y)) {
    payload.y = Math.round(data.y);
  }
  writeStorageJson("local", `pair-mcp:dock:${artifactId}`, payload);
}

export function readDockOrientation(): DockOrientation {
  const id = activeDockSession.artifactId;
  if (id) return readStoredDock(id).orientation;
  return readGlobalOrientation() ?? defaultDockOrientation();
}

export function setDockOrientation(next: DockOrientation): void {
  writeGlobalOrientation(next);
  const id = activeDockSession.artifactId;
  if (id) {
    const cur = readStoredDock(id);
    const place: DockPlace = next === "vertical" ? "mr" : "bc";
    writeStoredDock(id, { ...cur, orientation: next, place });
  }
  if (typeof window !== "undefined") {
    window.dispatchEvent(
      new CustomEvent(DOCK_ORIENTATION_EVENT, {
        detail: { orientation: next },
      }),
    );
  }
}

export function toggleDockOrientation(): DockOrientation {
  const next: DockOrientation =
    readDockOrientation() === "vertical" ? "horizontal" : "vertical";
  setDockOrientation(next);
  return next;
}

export function subscribeDockOrientation(
  onChange: (next: DockOrientation) => void,
): () => void {
  if (typeof window === "undefined") return () => undefined;
  const handler = (event: Event): void => {
    const detail: unknown = event instanceof CustomEvent ? event.detail : null;
    const raw: unknown =
      typeof detail === "object" && detail !== null
        ? Reflect.get(detail, "orientation")
        : undefined;
    if (isDockOrientation(raw)) onChange(raw);
  };
  window.addEventListener(DOCK_ORIENTATION_EVENT, handler);
  return (): void => {
    window.removeEventListener(DOCK_ORIENTATION_EVENT, handler);
  };
}

export function readActiveDockCoord(): DockCoord | null {
  const id = activeDockSession.artifactId;
  if (!id) return null;
  const stored = readStoredDock(id);
  return stored.x !== null && stored.y !== null
    ? { x: stored.x, y: stored.y }
    : null;
}

export function writeActiveDockLayout(next: {
  x: number;
  y: number;
  orientation: DockOrientation;
  place: DockPlace;
}): void {
  writeGlobalOrientation(next.orientation);
  const id = activeDockSession.artifactId;
  if (!id) return;
  const cur = readStoredDock(id);
  writeStoredDock(id, {
    ...cur,
    x: Math.round(next.x),
    y: Math.round(next.y),
    orientation: next.orientation,
    place: next.place,
  });
}

export function useDockPlace(artifactId: string): {
  place: DockPlace;
  folded: boolean;
  setPlace: (place: DockPlace) => void;
  toggleFolded: () => void;
} {
  const [stored] = useState(() => readStoredDock(artifactId));
  const [place, setPlaceState] = useState<DockPlace>(stored.place);
  const [folded, setFoldedState] = useState<boolean>(stored.folded);
  const stateRef = useRef({ artifactId, place, folded });

  useEffect(() => {
    activeDockSession.artifactId = artifactId;
    stateRef.current = { artifactId, place, folded };
  });

  useEffect(
    () =>
      subscribeDockOrientation((nextOrientation) => {
        const nextPlace: DockPlace =
          nextOrientation === "vertical" ? "mr" : "bc";
        setPlaceState(nextPlace);
        stateRef.current.place = nextPlace;
      }),
    [],
  );

  const setPlace = useCallback((next: DockPlace): void => {
    setPlaceState(next);
    stateRef.current.place = next;
    const storedCur = readStoredDock(stateRef.current.artifactId);
    writeStoredDock(stateRef.current.artifactId, {
      ...storedCur,
      place: next,
      folded: stateRef.current.folded,
    });
  }, []);

  const toggleFolded = useCallback((): void => {
    setFoldedState((prev) => {
      const next = !prev;
      stateRef.current.folded = next;
      const storedCur = readStoredDock(stateRef.current.artifactId);
      writeStoredDock(stateRef.current.artifactId, {
        ...storedCur,
        place: stateRef.current.place,
        folded: next,
      });
      return next;
    });
  }, []);

  return { place, folded, setPlace, toggleFolded };
}

const OVERLAP_POPUP_SELECTOR =
  '[role="listbox"], [role="menu"], [data-radix-popper-content-wrapper]';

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
      isVisibleHostPopup(popup, hostEl) &&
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
