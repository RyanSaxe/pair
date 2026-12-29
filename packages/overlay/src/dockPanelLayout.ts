import type { CSSProperties } from "react";
import {
  dockEdgeMargin,
  edgeOfSlot,
  type DockCoord,
  type DockSize,
  type DockSlot,
  type SafeInsets,
} from "./dock/dockGeometry.ts";
import {
  readLiveDockMetrics,
  type LiveDockMetrics,
} from "./store/anchorReveal.ts";
import {
  clampEdge,
  readSafeInsets,
  readVisualViewport,
  viewportSafeBounds,
  type VisualViewportSnapshot,
} from "./viewport.ts";

export interface SurfaceSize {
  readonly width?: number;
  readonly height?: number;
}

const PANEL_GAP = 12;
const PANEL_MIN_W = 240;
const PANEL_MIN_H = 180;
const PANEL_DEFAULT_MAX_H = 520;
const px = (value: number): string => `${Math.round(value)}px`;
const panelMaxHeight = (cap: number, room: number): string =>
  px(Math.min(cap, Math.max(PANEL_MIN_H, room)));

export const isWideCoarseTight = (vv: VisualViewportSnapshot): boolean =>
  vv.coarse && !vv.narrow && (vv.keyboardOpen || vv.short);

const chooseSecondarySide = (
  primary: number,
  secondary: number,
  needed: number,
): boolean =>
  primary >= needed === secondary >= needed
    ? secondary > primary
    : secondary >= needed;

interface PanelInput {
  readonly dock: LiveDockMetrics;
  readonly width: number;
  readonly safe: SafeInsets;
  readonly viewport: DockSize;
  readonly maxHeightCap: number;
}

function besideRailStyle(input: PanelInput): CSSProperties {
  const { dock, viewport, maxHeightCap } = input;
  const b = viewportSafeBounds(
    viewport,
    input.safe,
    dockEdgeMargin(viewport.w),
  );
  const sL = dock.left - PANEL_GAP - b.left;
  const sR = b.right - (dock.right + PANEL_GAP);
  const wanted = Math.min(input.width, Math.max(PANEL_MIN_W, b.right - b.left));
  const placeRight = chooseSecondarySide(sL, sR, wanted);
  const space = placeRight ? sR : sL;
  const width =
    space >= PANEL_MIN_W ? Math.min(wanted, Math.floor(space)) : wanted;
  const headroom = Math.min(360, Math.max(PANEL_MIN_H, b.bottom - b.top));
  const bottom = clampEdge(
    viewport.h - dock.bottom,
    viewport.h - b.bottom,
    viewport.h - b.top - headroom,
  );
  return {
    position: "fixed",
    width: px(width),
    top: "auto",
    bottom: px(bottom),
    maxHeight: panelMaxHeight(maxHeightCap, viewport.h - bottom - b.top),
    left: placeRight
      ? px(clampEdge(dock.right + PANEL_GAP, b.left, b.right - width))
      : "auto",
    right: placeRight
      ? "auto"
      : px(
          clampEdge(
            viewport.w - (dock.left - PANEL_GAP),
            viewport.w - b.right,
            viewport.w - b.left - width,
          ),
        ),
  };
}

function overBarStyle(input: PanelInput): CSSProperties {
  const { dock, viewport, maxHeightCap } = input;
  const b = viewportSafeBounds(
    viewport,
    input.safe,
    dockEdgeMargin(viewport.w),
  );
  const width = Math.min(input.width, Math.max(PANEL_MIN_W, b.right - b.left));
  const base: CSSProperties = {
    position: "fixed",
    left: px(
      clampEdge((dock.left + dock.right - width) / 2, b.left, b.right - width),
    ),
    right: "auto",
    width: px(width),
  };
  if (
    chooseSecondarySide(
      dock.top - PANEL_GAP - b.top,
      b.bottom - (dock.bottom + PANEL_GAP),
      Math.min(360, maxHeightCap),
    )
  ) {
    const top = clampEdge(
      dock.bottom + PANEL_GAP,
      b.top,
      b.bottom - PANEL_MIN_H,
    );
    return {
      ...base,
      top: px(top),
      bottom: "auto",
      maxHeight: panelMaxHeight(maxHeightCap, b.bottom - top),
    };
  }
  const bottom = clampEdge(
    viewport.h - dock.top + PANEL_GAP,
    viewport.h - b.bottom,
    viewport.h - b.top - PANEL_MIN_H,
  );
  return {
    ...base,
    top: "auto",
    bottom: px(bottom),
    maxHeight: panelMaxHeight(maxHeightCap, viewport.h - bottom - b.top),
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
  size?: SurfaceSize,
): CSSProperties {
  if (!size) return base;
  const vp = readVisualViewport();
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

function resolveFallbackVertical(
  side: "top" | "right" | "bottom" | "left",
  edge: number,
  safe: SafeInsets,
): CSSProperties {
  if (side === "left" || side === "right") {
    return { top: "50%", bottom: "auto", translate: "0 -50%" };
  }
  return side === "top"
    ? { top: `${edge + safe.top + 54}px`, bottom: "auto" }
    : { top: "auto", bottom: `${edge + safe.bottom + 54}px` };
}

function desktopFallbackPanelStyle(opts: {
  readonly dockSlot: DockSlot;
  readonly dockFolded: boolean;
  readonly defaultWidth: number;
  readonly safe: SafeInsets;
  readonly vpW: number;
}): CSSProperties {
  const { dockSlot, dockFolded, defaultWidth, safe, vpW } = opts;
  const edge = dockEdgeMargin(vpW);
  const side = edgeOfSlot(dockSlot);
  const rail = dockFolded ? 56 : 68;
  let horiz: CSSProperties;
  if (side === "right") {
    horiz = { left: "auto", right: `${rail + safe.right}px` };
  } else if (side === "left") {
    horiz = { left: `${rail + safe.left}px`, right: "auto" };
  } else if (dockSlot === "tc" || dockSlot === "bc") {
    horiz = {
      left: `${Math.round((vpW - Math.min(defaultWidth, vpW - 24)) / 2)}px`,
      right: "auto",
    };
  } else if (dockSlot === "tl" || dockSlot === "bl") {
    horiz = { left: `${edge + safe.left}px`, right: "auto" };
  } else {
    horiz = { left: "auto", right: `${edge + safe.right}px` };
  }
  return { ...horiz, ...resolveFallbackVertical(side, edge, safe) };
}

export function computeDesktopDockPanelStyle(opts: {
  readonly dockSlot: DockSlot;
  readonly dockFolded: boolean;
  readonly defaultWidth: number;
  readonly maxHeightCap?: number;
  readonly dockSafe?: SafeInsets;
  readonly size?: SurfaceSize;
}): CSSProperties {
  const safe = opts.dockSafe ?? readSafeInsets();
  const vp = readVisualViewport();
  const width = opts.size?.width ?? Math.min(opts.defaultWidth, vp.width - 24);
  if (isWideCoarseTight(vp)) {
    const pad = vp.height <= 240 ? 8 : 12;
    const left = px(Math.max(12, Math.round((vp.width - width) / 2)));
    const maxH = Math.max(120, vp.height - pad * 2);
    return fitFixedPanelSize(
      {
        position: "fixed",
        top: px(vp.top + pad),
        bottom: "auto",
        left,
        right: "auto",
        width: px(width),
        maxHeight: px(maxH),
      },
      opts.size,
    );
  }
  const cap = opts.maxHeightCap ?? PANEL_DEFAULT_MAX_H;
  const liveDock = readLiveDockMetrics(opts.dockSlot);
  const base: CSSProperties = liveDock
    ? (liveDock.isVertical ? besideRailStyle : overBarStyle)({
        dock: liveDock,
        width,
        safe,
        viewport: { w: vp.width, h: vp.height },
        maxHeightCap: cap,
      })
    : {
        position: "fixed",
        width: `${width}px`,
        maxHeight: `min(${cap}px, calc(var(--vv-h, 100dvh) - 96px))`,
        ...desktopFallbackPanelStyle({
          dockSlot: opts.dockSlot,
          dockFolded: opts.dockFolded,
          defaultWidth: opts.defaultWidth,
          safe,
          vpW: vp.width,
        }),
      };
  return fitFixedPanelSize(base, opts.size);
}

export function computeOverflowMenuPosition(input: {
  readonly slot: DockSlot;
  readonly coord: DockCoord;
  readonly dockSize: DockSize;
  readonly menuSize: DockSize;
  readonly viewport: DockSize;
  readonly safe: SafeInsets;
  readonly edge: number;
  readonly triggerTop?: number;
}): CSSProperties {
  const {
    slot,
    coord,
    dockSize,
    menuSize: m,
    viewport: vp,
    safe,
    edge,
  } = input;
  const [l, r, t, b] = [
    edge + safe.left,
    edge + safe.right,
    edge + safe.top,
    edge + safe.bottom,
  ];
  const side = edgeOfSlot(slot);
  if (side === "left" || side === "right") {
    const top = clampEdge(
      input.triggerTop === undefined ? coord.y : input.triggerTop - 6,
      t,
      vp.h - b - m.h,
    );
    return side === "left"
      ? { left: clampEdge(coord.x + dockSize.w + 8, l, vp.w - r - m.w), top }
      : { right: clampEdge(vp.w - coord.x + 8, r, vp.w - l - m.w), top };
  }
  const right = clampEdge(vp.w - (coord.x + dockSize.w), r, vp.w - l - m.w);
  return side === "top"
    ? { right, top: clampEdge(coord.y + dockSize.h + 8, t, vp.h - b - m.h) }
    : { right, bottom: clampEdge(vp.h - coord.y + 8, b, vp.h - t - m.h) };
}
