/**
 * Anchors desktop panels to the live dock: beside a rail, or above or below a
 * bar, sized to the room that leaves.
 */
import type { CSSProperties } from "react";
import { OVERLAY_HOST_ID } from "../lib/dom.ts";
import {
  readSafeInsets,
  readViewportSize,
  readVisualViewport,
  type SafeInsets,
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
} from "./selectionPlacement.ts";

const PANEL_GAP = 12;
const PANEL_MIN_W = 240;
const PANEL_MIN_H = 180;
const PANEL_DEFAULT_MAX_H = 520;

interface LiveDockMetrics {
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

function readLiveDockMetrics(dockSlot: DockSlot): LiveDockMetrics | null {
  if (typeof document === "undefined") return null;
  const dock = document
    .getElementById(OVERLAY_HOST_ID)
    ?.shadowRoot?.querySelector(".dock");
  if (!(dock instanceof HTMLElement)) return null;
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
    isVertical:
      dock.classList.contains("rail") ||
      rect.height > rect.width * 1.2 ||
      (rect.width <= rect.height * 1.2 &&
        orientationOfSlot(dockSlot) === "vertical"),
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
