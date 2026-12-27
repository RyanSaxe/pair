import { useSyncExternalStore, type CSSProperties } from "react";
import {
  hasScrollableOverflow,
  isDocumentEdge,
  OVERLAY_HOST_ID,
  pageAncestors,
  subscribeHostMutations,
} from "../lib/dom.ts";
import { createListenerSet } from "../state/storeUtils.ts";
import {
  readLayoutViewportSize,
  readSafeInsets,
  ZERO_INSETS,
  type SafeInsets,
  readViewportSize,
  readVisualViewport,
} from "../viewport.ts";
import {
  clampRound,
  dockEdgeMargin,
  edgeOfSlot,
  orientationOfSlot,
  type DockSize,
  type DockSlot,
} from "./dockSlots.ts";

export {
  computeSelectionBarPosition,
  type SelectionBarRect,
} from "./dockSlots.ts";

type Edge = "top" | "right" | "bottom" | "left";
interface VpSize {
  readonly width: number;
  readonly height: number;
}

const LOCKED = new Set(["hidden", "clip"]);

function isInsideScrollablePane(el: Element): boolean {
  for (const cur of pageAncestors(el.parentElement)) {
    if (hasScrollableOverflow(window.getComputedStyle(cur))) return true;
  }
  return false;
}

function isInLockedGrid(el: Element, vp: VpSize): boolean {
  const parent = el.parentElement;
  if (!parent || parent === document.documentElement) return false;
  const pcs = window.getComputedStyle(parent);
  if (!pcs.display.includes("grid") && !pcs.display.includes("flex")) {
    return false;
  }
  if (!LOCKED.has(pcs.overflowY) && !LOCKED.has(pcs.overflow)) return false;
  const r = parent.getBoundingClientRect();
  return (
    r.height >= vp.height * 0.9 &&
    r.height <= vp.height + 4 &&
    r.width >= vp.width * 0.9
  );
}

function qualifiesAsEdgeBar(
  el: Element,
  cs: CSSStyleDeclaration,
  vp: VpSize,
): boolean {
  if (
    cs.display === "none" ||
    cs.visibility === "hidden" ||
    cs.visibility === "collapse" ||
    cs.opacity === "0" ||
    hasScrollableOverflow(cs)
  ) {
    return false;
  }
  if (cs.position === "fixed") return true;
  if (isInsideScrollablePane(el)) return false;
  return cs.position === "sticky" || isInLockedGrid(el, vp);
}

function readEdgeGeom(r: DOMRect, edge: Edge, vp: VpSize) {
  return edge === "top" || edge === "bottom"
    ? {
        span: r.width,
        thick: r.height,
        maxSpan: vp.width,
        maxThick: vp.height * 0.35,
        start: r.top,
        end: r.bottom,
        limit: vp.height,
      }
    : {
        span: r.height,
        thick: r.width,
        maxSpan: vp.height,
        maxThick: Math.min(96, vp.width * 0.35),
        start: r.left,
        end: r.right,
        limit: vp.width,
      };
}

function computeEdgeInset(
  r: DOMRect,
  edge: Edge,
  ctx: { readonly vp: VpSize; readonly tol: number },
): number {
  const g = readEdgeGeom(r, edge, ctx.vp);
  if (g.span < g.maxSpan * 0.6 || g.thick <= 0 || g.thick > g.maxThick) {
    return 0;
  }
  if (edge === "top" || edge === "left") {
    return g.start <= ctx.tol && g.end > 0 ? Math.min(96, Math.ceil(g.end)) : 0;
  }
  return g.end >= g.limit - ctx.tol && g.start < g.limit
    ? Math.min(96, Math.ceil(g.limit - g.start))
    : 0;
}

function measureEdgeInset(
  el: Element,
  ctx: {
    readonly edge: Edge;
    readonly vp: VpSize;
    readonly host: Element | null;
    readonly envInset: number;
  },
): number {
  if (
    el.getRootNode() !== document ||
    isDocumentEdge(el) ||
    el.id === OVERLAY_HOST_ID ||
    (ctx.host && (el === ctx.host || ctx.host.contains(el)))
  ) {
    return 0;
  }
  if (!qualifiesAsEdgeBar(el, window.getComputedStyle(el), ctx.vp)) return 0;
  return computeEdgeInset(el.getBoundingClientRect(), ctx.edge, {
    vp: ctx.vp,
    tol: 8 + ctx.envInset,
  });
}

function sampleEdgePoint(edge: Edge, vp: VpSize, frac: number) {
  if (edge === "top") return { x: Math.round(vp.width * frac), y: 4 };
  if (edge === "bottom") {
    return { x: Math.round(vp.width * frac), y: Math.max(0, vp.height - 4) };
  }
  if (edge === "left") return { x: 4, y: Math.round(vp.height * frac) };
  return { x: Math.max(0, vp.width - 4), y: Math.round(vp.height * frac) };
}

function collectEdgeInset(edge: Edge, vp: VpSize, envInset: number): number {
  const host = document.getElementById(OVERLAY_HOST_ID);
  const seen = new Set<Element>();
  let maxInset = 0;
  for (let i = 1; i <= 9; i += 1) {
    const pt = sampleEdgePoint(edge, vp, i / 10);
    for (const hit of document.elementsFromPoint(pt.x, pt.y)) {
      for (const cur of pageAncestors(hit)) {
        if (seen.has(cur)) break;
        seen.add(cur);
        maxInset = Math.max(
          maxInset,
          measureEdgeInset(cur, { edge, vp, host, envInset }),
        );
      }
    }
  }
  return maxInset;
}

function syncHostBarInset(domBottom: number, envBottom: number): void {
  if (typeof document === "undefined") return;
  document
    .getElementById(OVERLAY_HOST_ID)
    ?.style.setProperty(
      "--pair-bar-b",
      `${Math.max(0, domBottom - envBottom)}px`,
    );
}

export function measureSafeRect(): SafeInsets {
  if (typeof window === "undefined" || typeof document === "undefined") {
    return ZERO_INSETS;
  }
  const env = readSafeInsets();
  const vp = readLayoutViewportSize();
  if (
    typeof document.elementsFromPoint !== "function" ||
    vp.width <= 0 ||
    vp.height <= 0
  ) {
    syncHostBarInset(0, env.bottom);
    return { ...env, domBottom: 0 };
  }
  const domBottom = collectEdgeInset("bottom", vp, env.bottom);
  syncHostBarInset(domBottom, env.bottom);
  return {
    top: Math.max(env.top, collectEdgeInset("top", vp, env.top)),
    right: Math.max(env.right, collectEdgeInset("right", vp, env.right)),
    bottom: Math.max(env.bottom, domBottom),
    left: Math.max(env.left, collectEdgeInset("left", vp, env.left)),
    domBottom,
  };
}

const sameSafeInsets = (a: SafeInsets, b: SafeInsets): boolean =>
  a.top === b.top &&
  a.right === b.right &&
  a.bottom === b.bottom &&
  a.left === b.left &&
  (a.domBottom ?? 0) === (b.domBottom ?? 0);

let snapshot: SafeInsets = ZERO_INSETS;
let initialized = false;
let teardownObservers: (() => void) | null = null;
const subscribers = createListenerSet();

function refreshSafeRect(notify: boolean): void {
  const next = measureSafeRect();
  initialized = true;
  if (sameSafeInsets(snapshot, next)) return;
  snapshot = next;
  if (notify) subscribers.emit();
}

const updateSafeRect = (): void => {
  refreshSafeRect(true);
};

function attachSafeRectObservers(): () => void {
  let scrollTimer: number | null = null;
  let mutationTimer: number | null = null;
  const onScroll = (): void => {
    if (scrollTimer !== null) window.clearTimeout(scrollTimer);
    scrollTimer = window.setTimeout(() => {
      scrollTimer = null;
      updateSafeRect();
    }, 300);
  };
  const unsubMutations = subscribeHostMutations(
    () => {
      if (mutationTimer !== null) return;
      mutationTimer = window.setTimeout(() => {
        mutationTimer = null;
        updateSafeRect();
      }, 80);
    },
    {
      scope: "body",
      types: ["childList", "attributes"],
      attributes: ["class", "style", "hidden"],
    },
  );
  const rafId = window.requestAnimationFrame(updateSafeRect);
  window.addEventListener("load", updateSafeRect);
  window.addEventListener("resize", updateSafeRect);
  window.addEventListener("orientationchange", updateSafeRect);
  window.addEventListener("scroll", onScroll, { capture: true, passive: true });
  return (): void => {
    unsubMutations();
    window.cancelAnimationFrame(rafId);
    if (scrollTimer !== null) window.clearTimeout(scrollTimer);
    if (mutationTimer !== null) window.clearTimeout(mutationTimer);
    window.removeEventListener("load", updateSafeRect);
    window.removeEventListener("resize", updateSafeRect);
    window.removeEventListener("orientationchange", updateSafeRect);
    window.removeEventListener("scroll", onScroll, true);
  };
}

function getSafeRectSnapshot(): SafeInsets {
  if (!initialized && typeof window !== "undefined") refreshSafeRect(false);
  return snapshot;
}

function subscribeSafeRect(listener: () => void): () => void {
  if (
    subscribers.size() === 0 &&
    typeof window !== "undefined" &&
    typeof document !== "undefined"
  ) {
    refreshSafeRect(false);
    teardownObservers = attachSafeRectObservers();
  }
  const unsubscribe = subscribers.subscribe(listener);
  return (): void => {
    unsubscribe();
    if (subscribers.size() === 0 && teardownObservers) {
      teardownObservers();
      teardownObservers = null;
      initialized = false;
    }
  };
}

const NOOP_SUBSCRIBE = (): (() => void) => () => undefined;
const getZeroInsets = (): SafeInsets => ZERO_INSETS;

export function useSafeRect(enabled = true): SafeInsets {
  return useSyncExternalStore(
    enabled ? subscribeSafeRect : NOOP_SUBSCRIBE,
    enabled ? getSafeRectSnapshot : getZeroInsets,
    getZeroInsets,
  );
}

const PANEL_GAP = 12;
const PANEL_MIN_W = 240;
const PANEL_MIN_H = 180;
const PANEL_DEFAULT_MAX_H = 520;

export interface LiveDockMetrics {
  readonly left: number;
  readonly top: number;
  readonly right: number;
  readonly bottom: number;
  readonly isVertical: boolean;
}

interface PanelInput {
  readonly dock: LiveDockMetrics;
  readonly width: number;
  readonly safe: SafeInsets;
  readonly viewport: DockSize;
  readonly maxHeightCap: number;
}

/** The part of the viewport a panel may cover, as absolute positions. */
function panelBounds({ safe, viewport }: PanelInput) {
  const edge = dockEdgeMargin(viewport.w);
  const left = edge + safe.left;
  const top = edge + safe.top;
  return {
    left,
    top,
    right: Math.max(left, viewport.w - edge - safe.right),
    bottom: Math.max(top, viewport.h - edge - safe.bottom),
  };
}

const px = (value: number): string => `${Math.round(value)}px`;

/** Room left for the panel, never below its minimum or above its cap. */
const panelMaxHeight = (cap: number, room: number): string =>
  px(Math.min(cap, Math.max(PANEL_MIN_H, room)));

function chooseSecondarySide(
  primary: number,
  secondary: number,
  needed: number,
): boolean {
  const pFits = primary >= needed;
  const sFits = secondary >= needed;
  return pFits === sFits ? secondary > primary : sFits;
}

function readTransformTranslation(el: HTMLElement): { x: number; y: number } {
  if (
    typeof getComputedStyle === "undefined" ||
    typeof DOMMatrixReadOnly === "undefined"
  ) {
    return { x: 0, y: 0 };
  }
  const raw = getComputedStyle(el).transform;
  if (!raw || raw === "none") return { x: 0, y: 0 };
  try {
    const m = new DOMMatrixReadOnly(raw);
    if (m.a === 1 && m.b === 0 && m.c === 0 && m.d === 1) {
      return { x: m.e, y: m.f };
    }
  } catch {
    // Ignore unparseable transforms in non-browser stubs.
  }
  return { x: 0, y: 0 };
}

function isLiveDockVertical(
  dock: HTMLElement,
  rect: DOMRect,
  dockSlot?: DockSlot,
): boolean {
  if (dock.classList.contains("rail") || rect.height > rect.width * 1.2) {
    return true;
  }
  return (
    dockSlot !== undefined &&
    rect.width <= rect.height * 1.2 &&
    orientationOfSlot(dockSlot) === "vertical"
  );
}

export function readLiveDockMetrics(
  dockSlot?: DockSlot,
): LiveDockMetrics | null {
  if (typeof document === "undefined") return null;
  const dock = document
    .getElementById(OVERLAY_HOST_ID)
    ?.shadowRoot?.querySelector(".dock");
  if (!(dock instanceof HTMLElement) || dock.dataset.dockHidden === "true") {
    return null;
  }
  const rect = dock.getBoundingClientRect();
  if (rect.width <= 0 || rect.height <= 0) return null;
  const shift = readTransformTranslation(dock);
  const left = rect.left - shift.x;
  const top = rect.top - shift.y;
  return {
    left,
    top,
    right: left + rect.width,
    bottom: top + rect.height,
    isVertical: isLiveDockVertical(dock, rect, dockSlot),
  };
}

/** Beside a rail, growing up from the rail's bottom edge. */
function besideRailStyle(input: PanelInput): CSSProperties {
  const { dock, viewport, maxHeightCap } = input;
  const bounds = panelBounds(input);
  const spaceLeft = dock.left - PANEL_GAP - bounds.left;
  const spaceRight = bounds.right - (dock.right + PANEL_GAP);
  const wanted = Math.min(
    input.width,
    Math.max(PANEL_MIN_W, bounds.right - bounds.left),
  );
  const placeRight = chooseSecondarySide(spaceLeft, spaceRight, wanted);
  const space = placeRight ? spaceRight : spaceLeft;
  const width =
    space >= PANEL_MIN_W ? Math.min(wanted, Math.floor(space)) : wanted;
  const minBottom = viewport.h - bounds.bottom;
  const headroom = Math.min(
    360,
    Math.max(PANEL_MIN_H, bounds.bottom - bounds.top),
  );
  const bottom = clampRound(
    viewport.h - dock.bottom,
    minBottom,
    viewport.h - bounds.top - headroom,
  );
  const left = clampRound(
    dock.right + PANEL_GAP,
    bounds.left,
    bounds.right - width,
  );
  const right = clampRound(
    viewport.w - (dock.left - PANEL_GAP),
    viewport.w - bounds.right,
    viewport.w - bounds.left - width,
  );
  return {
    position: "fixed",
    width: px(width),
    top: "auto",
    bottom: px(bottom),
    maxHeight: panelMaxHeight(maxHeightCap, viewport.h - bottom - bounds.top),
    left: placeRight ? px(left) : "auto",
    right: placeRight ? "auto" : px(right),
  };
}

/** Centered above or below a horizontal bar, on the side with more room. */
function overBarStyle(input: PanelInput): CSSProperties {
  const { dock, viewport, maxHeightCap } = input;
  const bounds = panelBounds(input);
  const width = Math.min(
    input.width,
    Math.max(PANEL_MIN_W, bounds.right - bounds.left),
  );
  const centered = (dock.left + dock.right - width) / 2;
  const base: CSSProperties = {
    position: "fixed",
    left: px(clampRound(centered, bounds.left, bounds.right - width)),
    right: "auto",
    width: px(width),
  };
  const placeBelow = chooseSecondarySide(
    dock.top - PANEL_GAP - bounds.top,
    bounds.bottom - (dock.bottom + PANEL_GAP),
    Math.min(360, maxHeightCap),
  );
  if (placeBelow) {
    const top = clampRound(
      dock.bottom + PANEL_GAP,
      bounds.top,
      bounds.bottom - PANEL_MIN_H,
    );
    return {
      ...base,
      top: px(top),
      bottom: "auto",
      maxHeight: panelMaxHeight(maxHeightCap, bounds.bottom - top),
    };
  }
  const bottom = clampRound(
    viewport.h - dock.top + PANEL_GAP,
    viewport.h - bounds.bottom,
    viewport.h - bounds.top - PANEL_MIN_H,
  );
  return {
    ...base,
    top: "auto",
    bottom: px(bottom),
    maxHeight: panelMaxHeight(maxHeightCap, viewport.h - bottom - bounds.top),
  };
}

function fitInset(
  inset: CSSProperties["top"],
  extent: number | undefined,
  viewportExtent: number,
): CSSProperties["top"] {
  if (extent === undefined || inset === undefined || inset === "auto") {
    return inset;
  }
  return `${Math.max(12, Math.min(Number.parseFloat(String(inset)), viewportExtent - 12 - extent))}px`;
}

export function fitFixedPanelSize(
  base: CSSProperties,
  size?: { readonly width?: number; readonly height?: number },
): CSSProperties {
  if (!size) return base;
  const vp = readViewportSize();
  return {
    ...base,
    left: fitInset(base.left, size.width, vp.width),
    right: fitInset(base.right, size.width, vp.width),
    top: fitInset(base.top, size.height, vp.height),
    bottom: fitInset(base.bottom, size.height, vp.height),
    ...(size.width ? { width: `${size.width}px` } : {}),
    ...(size.height
      ? { height: `${size.height}px`, maxHeight: `${size.height}px` }
      : {}),
  };
}

function desktopFallbackHorizontal(
  dockSlot: DockSlot,
  dockFolded: boolean,
  ctx: {
    readonly defaultWidth: number;
    readonly safe: SafeInsets;
    readonly vpW: number;
  },
): CSSProperties {
  const railOffset = dockFolded ? 56 : 68;
  const side = edgeOfSlot(dockSlot);
  if (side === "right") {
    return { left: "auto", right: `${railOffset + ctx.safe.right}px` };
  }
  if (side === "left") {
    return { left: `${railOffset + ctx.safe.left}px`, right: "auto" };
  }
  if (dockSlot === "tc" || dockSlot === "bc") {
    const width = Math.min(ctx.defaultWidth, ctx.vpW - 24);
    return { left: `${Math.round((ctx.vpW - width) / 2)}px`, right: "auto" };
  }
  const edge = dockEdgeMargin(ctx.vpW);
  return dockSlot === "tl" || dockSlot === "bl"
    ? { left: `${edge + ctx.safe.left}px`, right: "auto" }
    : { left: "auto", right: `${edge + ctx.safe.right}px` };
}

export function computeDesktopDockPanelStyle(opts: {
  readonly dockSlot: DockSlot;
  readonly dockFolded: boolean;
  readonly defaultWidth: number;
  readonly maxHeightCap?: number;
  readonly dockSafe?: SafeInsets;
  readonly size?: { readonly width?: number; readonly height?: number };
}): CSSProperties {
  const safe = opts.dockSafe ?? readSafeInsets();
  const vp = readViewportSize();
  const width = opts.size?.width ?? Math.min(opts.defaultWidth, vp.width - 24);
  const cap = opts.maxHeightCap ?? PANEL_DEFAULT_MAX_H;
  const liveDock = readLiveDockMetrics(opts.dockSlot);
  if (liveDock) {
    const input = {
      dock: liveDock,
      width,
      safe,
      viewport: { w: vp.width, h: vp.height },
      maxHeightCap: cap,
    };
    return fitFixedPanelSize(
      liveDock.isVertical ? besideRailStyle(input) : overBarStyle(input),
      opts.size,
    );
  }
  const side = edgeOfSlot(opts.dockSlot);
  const horiz = desktopFallbackHorizontal(opts.dockSlot, opts.dockFolded, {
    defaultWidth: opts.defaultWidth,
    safe,
    vpW: vp.width,
  });
  const edge = dockEdgeMargin(vp.width);
  let vert: CSSProperties = {
    top: "auto",
    bottom: `${edge + safe.bottom + 54}px`,
  };
  if (side === "left" || side === "right") {
    vert = { top: "50%", bottom: "auto", translate: "0 -50%" };
  } else if (side === "top") {
    vert = { top: `${edge + safe.top + 54}px`, bottom: "auto" };
  }
  return fitFixedPanelSize(
    {
      position: "fixed",
      width: `${width}px`,
      maxHeight: `min(${cap}px, calc(var(--vv-h, 100dvh) - 96px))`,
      ...horiz,
      ...vert,
    },
    opts.size,
  );
}

export function sendPopoverStyle(options: {
  dockSlot: DockSlot;
  dockFolded: boolean;
  dockSafe?: SafeInsets;
  size?: { readonly width?: number; readonly height?: number };
}): CSSProperties {
  if (readVisualViewport().surfaceMode === "sheet") return {};
  return computeDesktopDockPanelStyle({ ...options, defaultWidth: 360 });
}
