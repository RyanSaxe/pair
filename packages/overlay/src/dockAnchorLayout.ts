/**
 * Live `.dock`-rect anchoring for desktop General Note (`g`) and Send
 * (`Cmd+Enter`) popovers so they never overlap a free-placed dock while
 * staying clamped inside the viewport's safe rectangle.
 */
import type { CSSProperties } from "react";
import { OVERLAY_HOST_ID } from "./chromeIgnore.ts";
import {
  dockEdgeMargin,
  edgeOfSlot,
  orientationOfSlot,
  readSafeInsets,
  type DockSlot,
  type SafeInsets,
} from "./state/dockModel.ts";
import { readViewportSize, readVisualViewport } from "./viewport.ts";

export interface LiveDockMetrics {
  readonly rect: {
    readonly left: number;
    readonly top: number;
    readonly width: number;
    readonly height: number;
  };
  readonly isVertical: boolean;
}

export interface FreeDockAnchorOptions {
  readonly dock: LiveDockMetrics;
  readonly width: number;
  readonly safe: SafeInsets;
  readonly viewport: { readonly w: number; readonly h: number };
  readonly extraClear?: number;
  readonly maxHeightCap?: number;
}

const DOCK_POPOVER_GAP = 12;
const MIN_POPOVER_WIDTH = 240;
const MIN_POPOVER_HEIGHT = 180;
const DEFAULT_MAX_HEIGHT = 520;

function clamp(val: number, min: number, max: number): number {
  if (max < min) return min;
  return Math.max(min, Math.min(max, val));
}

function chooseSideBySpace(
  primarySpace: number,
  secondarySpace: number,
  needed: number,
): boolean {
  const primaryFits = primarySpace >= needed;
  const secondaryFits = secondarySpace >= needed;
  if (primaryFits && !secondaryFits) return false;
  if (secondaryFits && !primaryFits) return true;
  return secondarySpace > primarySpace;
}

function resolveDockIsVertical(
  dock: HTMLElement,
  rect: DOMRect,
  dockSlot: DockSlot,
): boolean {
  if (dock.classList.contains("rail")) return true;
  if (rect.height > rect.width * 1.2) return true;
  if (rect.width > rect.height * 1.2) return false;
  return orientationOfSlot(dockSlot) === "vertical";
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
    // Ignore unparseable transform strings in non-browser stubs
  }
  return { x: 0, y: 0 };
}

export function readLiveDockMetrics(
  dockSlot: DockSlot,
): LiveDockMetrics | null {
  if (typeof document === "undefined") return null;
  const dock = document
    .getElementById(OVERLAY_HOST_ID)
    ?.shadowRoot?.querySelector(".dock");
  if (!(dock instanceof HTMLElement)) return null;
  const rect = dock.getBoundingClientRect();
  if (rect.width <= 0 || rect.height <= 0) return null;
  // .dock uses CSS `translate` for its resting layout slot and `transform`
  // solely for transient hide/show slide transitions; subtract in-flight
  // transform offsets so panels opened mid-reveal anchor to the resting dock.
  const shift = readTransformTranslation(dock);
  return {
    rect: {
      left: rect.left - shift.x,
      top: rect.top - shift.y,
      width: rect.width,
      height: rect.height,
    },
    isVertical: resolveDockIsVertical(dock, rect, dockSlot),
  };
}

export function readHostBottomBarPx(): number {
  if (typeof document === "undefined") return 0;
  const host = document.getElementById(OVERLAY_HOST_ID);
  if (!host) return 0;
  const raw = Number.parseFloat(
    host.style.getPropertyValue("--pair-bar-b") || "0",
  );
  return Number.isFinite(raw) && raw > 0 ? Math.round(raw) : 0;
}

function computeVerticalDockStyle(opts: FreeDockAnchorOptions): CSSProperties {
  const { dock, safe, viewport } = opts;
  const { w: vw, h: vh } = viewport;
  const edge = dockEdgeMargin(vw);
  const extraClear = opts.extraClear ?? 0;
  const maxHeightCap = opts.maxHeightCap ?? DEFAULT_MAX_HEIGHT;
  const minLeft = edge + safe.left;
  const minRight = edge + safe.right;
  const maxRightEdge = Math.max(minLeft, vw - minRight);
  const dockRight = dock.rect.left + dock.rect.width;
  const spaceLeft = dock.rect.left - DOCK_POPOVER_GAP - minLeft;
  const spaceRight = maxRightEdge - (dockRight + DOCK_POPOVER_GAP);
  const requestedW = Math.min(
    opts.width,
    Math.max(MIN_POPOVER_WIDTH, maxRightEdge - minLeft),
  );
  const placeRight = chooseSideBySpace(spaceLeft, spaceRight, requestedW);
  const chosenSpace = placeRight ? spaceRight : spaceLeft;
  const finalW =
    chosenSpace >= MIN_POPOVER_WIDTH
      ? Math.min(requestedW, Math.floor(chosenSpace))
      : requestedW;

  const horiz: CSSProperties = placeRight
    ? {
        left: `${Math.round(clamp(dockRight + DOCK_POPOVER_GAP, minLeft, maxRightEdge - finalW))}px`,
        right: "auto",
      }
    : {
        left: "auto",
        right: `${Math.round(clamp(vw - (dock.rect.left - DOCK_POPOVER_GAP), minRight, vw - minLeft - finalW))}px`,
      };

  const minTop = edge + safe.top;
  const minBottom = edge + safe.bottom + extraClear;
  const minHeadroom = Math.min(
    360,
    Math.max(MIN_POPOVER_HEIGHT, vh - minTop - minBottom),
  );
  const maxBottom = Math.max(minBottom, vh - minTop - minHeadroom);
  const dockBottom = dock.rect.top + dock.rect.height;
  const bottom = Math.round(clamp(vh - dockBottom, minBottom, maxBottom));
  const maxHeight = Math.min(
    maxHeightCap,
    Math.max(MIN_POPOVER_HEIGHT, vh - bottom - minTop),
  );

  return {
    position: "fixed",
    width: `${Math.round(finalW)}px`,
    top: "auto",
    bottom: `${bottom}px`,
    maxHeight: `${Math.round(maxHeight)}px`,
    ...horiz,
  };
}

function computeHorizontalDockStyle(
  opts: FreeDockAnchorOptions,
): CSSProperties {
  const { dock, safe, viewport } = opts;
  const { w: vw, h: vh } = viewport;
  const edge = dockEdgeMargin(vw);
  const extraClear = opts.extraClear ?? 0;
  const maxHeightCap = opts.maxHeightCap ?? DEFAULT_MAX_HEIGHT;
  const minLeft = edge + safe.left;
  const maxRightEdge = Math.max(minLeft, vw - edge - safe.right);
  const minTop = edge + safe.top;
  const maxBottomEdge = Math.max(minTop, vh - edge - safe.bottom);
  const finalW = Math.min(
    opts.width,
    Math.max(MIN_POPOVER_WIDTH, maxRightEdge - minLeft),
  );
  const dockCenterX = dock.rect.left + dock.rect.width / 2;
  const left = Math.round(
    clamp(dockCenterX - finalW / 2, minLeft, maxRightEdge - finalW),
  );

  const dockBottom = dock.rect.top + dock.rect.height;
  const spaceAbove = dock.rect.top - DOCK_POPOVER_GAP - extraClear - minTop;
  const spaceBelow =
    maxBottomEdge - (dockBottom + DOCK_POPOVER_GAP + extraClear);
  const placeBelow = chooseSideBySpace(
    spaceAbove,
    spaceBelow,
    Math.min(360, maxHeightCap),
  );

  if (placeBelow) {
    const top = Math.round(
      clamp(
        dockBottom + DOCK_POPOVER_GAP + extraClear,
        minTop,
        Math.max(minTop, maxBottomEdge - MIN_POPOVER_HEIGHT),
      ),
    );
    const maxHeight = Math.min(
      maxHeightCap,
      Math.max(MIN_POPOVER_HEIGHT, maxBottomEdge - top),
    );
    return {
      position: "fixed",
      left: `${left}px`,
      right: "auto",
      top: `${top}px`,
      bottom: "auto",
      width: `${Math.round(finalW)}px`,
      maxHeight: `${Math.round(maxHeight)}px`,
    };
  }

  const minBottom = edge + safe.bottom;
  const bottom = Math.round(
    clamp(
      vh - dock.rect.top + DOCK_POPOVER_GAP + extraClear,
      minBottom,
      Math.max(minBottom, vh - minTop - MIN_POPOVER_HEIGHT),
    ),
  );
  const maxHeight = Math.min(
    maxHeightCap,
    Math.max(MIN_POPOVER_HEIGHT, vh - bottom - minTop),
  );
  return {
    position: "fixed",
    left: `${left}px`,
    right: "auto",
    top: "auto",
    bottom: `${bottom}px`,
    width: `${Math.round(finalW)}px`,
    maxHeight: `${Math.round(maxHeight)}px`,
  };
}

export function computeFreeDockAnchoredStyle(
  opts: FreeDockAnchorOptions,
): CSSProperties {
  return opts.dock.isVertical
    ? computeVerticalDockStyle(opts)
    : computeHorizontalDockStyle(opts);
}

export interface DesktopDockPanelStyleOptions {
  readonly dockSlot: DockSlot;
  readonly dockFolded: boolean;
  readonly defaultWidth: number;
  readonly maxHeightCap?: number;
  readonly dockSafe?: SafeInsets;
  readonly size?: { readonly width?: number; readonly height?: number };
}

function fitInset(
  inset: CSSProperties["top"],
  extent: number | undefined,
  viewportExtent: number,
): CSSProperties["top"] {
  if (extent === undefined || inset === undefined || inset === "auto") {
    return inset;
  }
  const furthest = viewportExtent - 12 - extent;
  return `${Math.max(12, Math.min(Number.parseFloat(String(inset)), furthest))}px`;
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

function desktopFallbackHorizontal(opts: {
  readonly dockSlot: DockSlot;
  readonly dockFolded: boolean;
  readonly defaultWidth: number;
  readonly safe: SafeInsets;
}): CSSProperties {
  const { dockSlot, dockFolded, defaultWidth, safe } = opts;
  const vpW = readViewportSize().width;
  const edge = dockEdgeMargin(vpW);
  const railOffset = dockFolded ? 56 : 68;
  const side = edgeOfSlot(dockSlot);
  if (side === "right") {
    return { left: "auto", right: `${railOffset + safe.right}px` };
  }
  if (side === "left") {
    return { left: `${railOffset + safe.left}px`, right: "auto" };
  }
  if (dockSlot === "tc" || dockSlot === "bc") {
    const width = Math.min(defaultWidth, vpW - 24);
    return { left: `${Math.round((vpW - width) / 2)}px`, right: "auto" };
  }
  if (dockSlot === "tl" || dockSlot === "bl") {
    return { left: `${edge + safe.left}px`, right: "auto" };
  }
  return { left: "auto", right: `${edge + safe.right}px` };
}

export function computeDesktopDockPanelStyle(
  opts: DesktopDockPanelStyleOptions,
): CSSProperties {
  const safe = opts.dockSafe ?? readSafeInsets();
  const vp = readViewportSize();
  const width = opts.size?.width ?? Math.min(opts.defaultWidth, vp.width - 24);
  const liveDock = readLiveDockMetrics(opts.dockSlot);
  if (liveDock) {
    return fitFixedPanelSize(
      computeFreeDockAnchoredStyle({
        dock: liveDock,
        width,
        safe,
        viewport: { w: vp.width, h: vp.height },
        maxHeightCap: opts.maxHeightCap,
      }),
      opts.size,
    );
  }
  const edge = dockEdgeMargin(vp.width);
  const side = edgeOfSlot(opts.dockSlot);
  const horiz = desktopFallbackHorizontal({
    dockSlot: opts.dockSlot,
    dockFolded: opts.dockFolded,
    defaultWidth: opts.defaultWidth,
    safe,
  });
  const maxHeightCap = opts.maxHeightCap ?? DEFAULT_MAX_HEIGHT;
  if (side === "left" || side === "right") {
    return fitFixedPanelSize(
      {
        position: "fixed",
        width: `${width}px`,
        ...horiz,
        top: "50%",
        bottom: "auto",
        translate: "0 -50%",
        maxHeight: `min(${maxHeightCap}px, calc(var(--vv-h, 100dvh) - 96px))`,
      },
      opts.size,
    );
  }
  const vertical: CSSProperties =
    side === "top"
      ? { top: `${edge + safe.top + 54}px`, bottom: "auto" }
      : { top: "auto", bottom: `${edge + safe.bottom + 54}px` };
  return fitFixedPanelSize(
    {
      position: "fixed",
      width: `${width}px`,
      maxHeight: `min(${maxHeightCap}px, calc(var(--vv-h, 100dvh) - 96px))`,
      ...horiz,
      ...vertical,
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
  return computeDesktopDockPanelStyle({
    dockSlot: options.dockSlot,
    dockFolded: options.dockFolded,
    dockSafe: options.dockSafe,
    defaultWidth: 360,
    size: options.size,
  });
}
