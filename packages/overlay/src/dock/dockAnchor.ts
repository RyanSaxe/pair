/**
 * Desktop `.dock`-rect panel anchoring (`computeDesktopDockPanelStyle`,
 * `sendPopoverStyle`, `fitFixedPanelSize`) and selection bar / dock-aware
 * mobile selection pill placement.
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
  dockEdgeMargin,
  edgeOfSlot,
  orientationOfSlot,
  type DockCoord,
  type DockSize,
  type DockSlot,
} from "./dockGeometry.ts";

export interface SelectionBarRect {
  left: number;
  top: number;
  width: number;
  height: number;
  docLeft?: number;
  docTop?: number;
}

const PANEL_GAP = 12;
const PANEL_MIN_W = 240;
const PANEL_MIN_H = 180;
const PANEL_DEFAULT_MAX_H = 520;

interface LiveDockMetrics {
  readonly rect: { left: number; top: number; width: number; height: number };
  readonly isVertical: boolean;
}

const clampRound = (val: number, min: number, max: number): number =>
  Math.round(max < min ? min : Math.max(min, Math.min(max, val)));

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
  const isVertical =
    dock.classList.contains("rail") ||
    rect.height > rect.width * 1.2 ||
    (rect.width <= rect.height * 1.2 &&
      orientationOfSlot(dockSlot) === "vertical");
  return {
    rect: {
      left: rect.left - shift.x,
      top: rect.top - shift.y,
      width: rect.width,
      height: rect.height,
    },
    isVertical,
  };
}

function computeVerticalAnchoredStyle(opts: {
  readonly dock: LiveDockMetrics;
  readonly width: number;
  readonly safe: SafeInsets;
  readonly viewport: DockSize;
  readonly maxHeightCap: number;
}): CSSProperties {
  const { dock, safe, viewport, maxHeightCap } = opts;
  const edge = dockEdgeMargin(viewport.w);
  const minLeft = edge + safe.left;
  const minRight = edge + safe.right;
  const maxRightEdge = Math.max(minLeft, viewport.w - minRight);
  const dockRight = dock.rect.left + dock.rect.width;
  const spaceLeft = dock.rect.left - PANEL_GAP - minLeft;
  const spaceRight = maxRightEdge - (dockRight + PANEL_GAP);
  const requestedW = Math.min(
    opts.width,
    Math.max(PANEL_MIN_W, maxRightEdge - minLeft),
  );
  const placeRight = chooseSecondarySide(spaceLeft, spaceRight, requestedW);
  const chosenSpace = placeRight ? spaceRight : spaceLeft;
  const finalW =
    chosenSpace >= PANEL_MIN_W
      ? Math.min(requestedW, Math.floor(chosenSpace))
      : requestedW;
  const horiz: CSSProperties = placeRight
    ? {
        left: `${clampRound(dockRight + PANEL_GAP, minLeft, maxRightEdge - finalW)}px`,
        right: "auto",
      }
    : {
        left: "auto",
        right: `${clampRound(viewport.w - (dock.rect.left - PANEL_GAP), minRight, viewport.w - minLeft - finalW)}px`,
      };
  const minTop = edge + safe.top;
  const minBottom = edge + safe.bottom;
  const minHeadroom = Math.min(
    360,
    Math.max(PANEL_MIN_H, viewport.h - minTop - minBottom),
  );
  const bottom = clampRound(
    viewport.h - (dock.rect.top + dock.rect.height),
    minBottom,
    Math.max(minBottom, viewport.h - minTop - minHeadroom),
  );
  return {
    position: "fixed",
    width: `${Math.round(finalW)}px`,
    top: "auto",
    bottom: `${bottom}px`,
    maxHeight: `${Math.round(Math.min(maxHeightCap, Math.max(PANEL_MIN_H, viewport.h - bottom - minTop)))}px`,
    ...horiz,
  };
}

function computeHorizontalAnchoredStyle(opts: {
  readonly dock: LiveDockMetrics;
  readonly width: number;
  readonly safe: SafeInsets;
  readonly viewport: DockSize;
  readonly maxHeightCap: number;
}): CSSProperties {
  const { dock, safe, viewport, maxHeightCap } = opts;
  const edge = dockEdgeMargin(viewport.w);
  const minLeft = edge + safe.left;
  const maxRightEdge = Math.max(minLeft, viewport.w - edge - safe.right);
  const minTop = edge + safe.top;
  const maxBottomEdge = Math.max(minTop, viewport.h - edge - safe.bottom);
  const finalW = Math.min(
    opts.width,
    Math.max(PANEL_MIN_W, maxRightEdge - minLeft),
  );
  const base: CSSProperties = {
    position: "fixed",
    left: `${clampRound(dock.rect.left + dock.rect.width / 2 - finalW / 2, minLeft, maxRightEdge - finalW)}px`,
    right: "auto",
    width: `${Math.round(finalW)}px`,
  };
  const dockBottom = dock.rect.top + dock.rect.height;
  const placeBelow = chooseSecondarySide(
    dock.rect.top - PANEL_GAP - minTop,
    maxBottomEdge - (dockBottom + PANEL_GAP),
    Math.min(360, maxHeightCap),
  );
  if (placeBelow) {
    const top = clampRound(
      dockBottom + PANEL_GAP,
      minTop,
      Math.max(minTop, maxBottomEdge - PANEL_MIN_H),
    );
    return {
      ...base,
      top: `${top}px`,
      bottom: "auto",
      maxHeight: `${Math.round(Math.min(maxHeightCap, Math.max(PANEL_MIN_H, maxBottomEdge - top)))}px`,
    };
  }
  const minBottom = edge + safe.bottom;
  const bottom = clampRound(
    viewport.h - dock.rect.top + PANEL_GAP,
    minBottom,
    Math.max(minBottom, viewport.h - minTop - PANEL_MIN_H),
  );
  return {
    ...base,
    top: "auto",
    bottom: `${bottom}px`,
    maxHeight: `${Math.round(Math.min(maxHeightCap, Math.max(PANEL_MIN_H, viewport.h - bottom - minTop)))}px`,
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
    const anchorOpts = {
      dock: liveDock,
      width,
      safe,
      viewport: { w: vp.width, h: vp.height },
      maxHeightCap: cap,
    };
    return fitFixedPanelSize(
      liveDock.isVertical
        ? computeVerticalAnchoredStyle(anchorOpts)
        : computeHorizontalAnchoredStyle(anchorOpts),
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

// ── Selection bar & dock-aware selection pill placement ──

export function computeSelectionBarPosition(input: {
  rect: SelectionBarRect;
  scrollX: number;
  scrollY: number;
  docWidth: number;
  readOnlyNotes?: boolean;
}): { left: number; top: number; placement: "above" | "below" } {
  const { rect } = input;
  const docLeft = rect.docLeft ?? rect.left + input.scrollX;
  const docTop = rect.docTop ?? rect.top + input.scrollY;
  const halfW = input.readOnlyNotes ? 38 : 78;
  const maxRightPad = input.readOnlyNotes ? 96 : 172;
  const preferAbove = rect.top > 52 && docTop > 52;
  return {
    left: Math.min(
      Math.max(12, docLeft + rect.width / 2 - halfW),
      Math.max(12, input.docWidth - maxRightPad),
    ),
    top: Math.max(12, preferAbove ? docTop - 44 : docTop + rect.height + 8),
    placement: preferAbove ? "above" : "below",
  };
}

function horizontalSelectionPillAnchor(
  input: {
    readonly slot: DockSlot;
    readonly coord: DockCoord;
    readonly size: DockSize;
    readonly viewportWidth: number;
  },
  pads: { readonly left: number; readonly right: number },
  centered: CSSProperties,
): CSSProperties {
  if (input.slot === "br" || input.slot === "tr") {
    return {
      right: `${Math.max(pads.right, input.viewportWidth - (input.coord.x + input.size.w))}px`,
    };
  }
  if (input.slot === "bl" || input.slot === "tl") {
    return { left: `${Math.max(pads.left, input.coord.x)}px` };
  }
  return centered;
}

export function computeDockSelectionPillPlacement(input: {
  slot: DockSlot;
  folded: boolean;
  coord: DockCoord;
  size: DockSize;
  safe: SafeInsets;
  viewportWidth: number;
  viewportHeight: number;
  keyboardOpen?: boolean;
  kb?: number;
}): { style: CSSProperties; direction: "above" | "below" } {
  const edge = dockEdgeMargin(input.viewportWidth);
  const padL = edge + input.safe.left;
  const padR = edge + input.safe.right;
  const centered: CSSProperties = {
    left: `${padL}px`,
    right: `${padR}px`,
    width: "fit-content",
    marginInline: "auto",
    maxWidth: `min(460px, calc(100vw - ${padL + padR}px))`,
  };
  const kb = input.kb ?? 0;
  if (input.keyboardOpen && kb > 0) {
    return {
      style: { bottom: `${Math.round(kb + 12)}px`, ...centered },
      direction: "above",
    };
  }
  const aboveBottom = Math.max(
    edge + input.safe.bottom,
    input.viewportHeight - input.coord.y + 8,
  );
  const side = edgeOfSlot(input.slot);
  if (input.folded || side === "left" || side === "right") {
    const bottom =
      input.folded && input.slot === "bc"
        ? aboveBottom
        : edge + input.safe.bottom;
    return {
      style: { bottom: `${bottom}px`, ...centered },
      direction: "above",
    };
  }
  const horiz = horizontalSelectionPillAnchor(
    input,
    { left: padL, right: padR },
    centered,
  );
  return side === "top"
    ? {
        style: { top: `${input.coord.y + input.size.h + 8}px`, ...horiz },
        direction: "below",
      }
    : { style: { bottom: `${aboveBottom}px`, ...horiz }, direction: "above" };
}
