/**
 * Live `.dock`-rect anchoring for desktop General Note (`g`) and Send
 * (`Cmd+Enter`) popovers so they never overlap a free-placed dock while
 * staying clamped inside the viewport's safe rectangle.
 */
import type { CSSProperties, RefObject } from "react";
import {
  useSurfaceInteraction,
  type SurfaceKey,
} from "./hooks/surfaceInteraction.ts";
import { OVERLAY_HOST_ID } from "./lib/dom.ts";
import {
  dockEdgeMargin,
  edgeOfSlot,
  orientationOfSlot,
  readSafeInsets,
  type DockSlot,
  type SafeInsets,
} from "./state/dockModel.ts";
import { readViewportSize, readVisualViewport } from "./viewport.ts";

interface LiveDockMetrics {
  readonly rect: { left: number; top: number; width: number; height: number };
  readonly isVertical: boolean;
}

interface FreeDockAnchorOptions {
  readonly dock: LiveDockMetrics;
  readonly width: number;
  readonly safe: SafeInsets;
  readonly viewport: { readonly w: number; readonly h: number };
  readonly maxHeightCap?: number;
}

const GAP = 12;
const MIN_W = 240;
const MIN_H = 180;
const DEFAULT_MAX_H = 520;

const clamp = (val: number, min: number, max: number): number =>
  max < min ? min : Math.max(min, Math.min(max, val));

function chooseSecondarySide(
  primary: number,
  secondary: number,
  needed: number,
): boolean {
  const pFits = primary >= needed;
  const sFits = secondary >= needed;
  if (pFits !== sFits) return sFits;
  return secondary > primary;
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
  // .dock uses CSS `translate` for its resting layout slot and `transform`
  // solely for transient hide/show slide transitions; subtract in-flight
  // transform offsets so panels opened mid-reveal anchor to the resting dock.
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

function computeVerticalDockStyle(opts: FreeDockAnchorOptions): CSSProperties {
  const { dock, safe, viewport } = opts;
  const { w: vw, h: vh } = viewport;
  const edge = dockEdgeMargin(vw);
  const maxHeightCap = opts.maxHeightCap ?? DEFAULT_MAX_H;
  const minLeft = edge + safe.left;
  const minRight = edge + safe.right;
  const maxRightEdge = Math.max(minLeft, vw - minRight);
  const dockRight = dock.rect.left + dock.rect.width;
  const spaceLeft = dock.rect.left - GAP - minLeft;
  const spaceRight = maxRightEdge - (dockRight + GAP);
  const requestedW = Math.min(
    opts.width,
    Math.max(MIN_W, maxRightEdge - minLeft),
  );
  const placeRight = chooseSecondarySide(spaceLeft, spaceRight, requestedW);
  const chosenSpace = placeRight ? spaceRight : spaceLeft;
  const finalW =
    chosenSpace >= MIN_W
      ? Math.min(requestedW, Math.floor(chosenSpace))
      : requestedW;
  const horiz: CSSProperties = placeRight
    ? {
        left: `${Math.round(clamp(dockRight + GAP, minLeft, maxRightEdge - finalW))}px`,
        right: "auto",
      }
    : {
        left: "auto",
        right: `${Math.round(clamp(vw - (dock.rect.left - GAP), minRight, vw - minLeft - finalW))}px`,
      };
  const minTop = edge + safe.top;
  const minBottom = edge + safe.bottom;
  const minHeadroom = Math.min(360, Math.max(MIN_H, vh - minTop - minBottom));
  const bottom = Math.round(
    clamp(
      vh - (dock.rect.top + dock.rect.height),
      minBottom,
      Math.max(minBottom, vh - minTop - minHeadroom),
    ),
  );
  return {
    position: "fixed",
    width: `${Math.round(finalW)}px`,
    top: "auto",
    bottom: `${bottom}px`,
    maxHeight: `${Math.round(Math.min(maxHeightCap, Math.max(MIN_H, vh - bottom - minTop)))}px`,
    ...horiz,
  };
}

function computeHorizontalDockStyle(
  opts: FreeDockAnchorOptions,
): CSSProperties {
  const { dock, safe, viewport } = opts;
  const { w: vw, h: vh } = viewport;
  const edge = dockEdgeMargin(vw);
  const maxHeightCap = opts.maxHeightCap ?? DEFAULT_MAX_H;
  const minLeft = edge + safe.left;
  const maxRightEdge = Math.max(minLeft, vw - edge - safe.right);
  const minTop = edge + safe.top;
  const maxBottomEdge = Math.max(minTop, vh - edge - safe.bottom);
  const finalW = Math.min(opts.width, Math.max(MIN_W, maxRightEdge - minLeft));
  const left = Math.round(
    clamp(
      dock.rect.left + dock.rect.width / 2 - finalW / 2,
      minLeft,
      maxRightEdge - finalW,
    ),
  );
  const dockBottom = dock.rect.top + dock.rect.height;
  const placeBelow = chooseSecondarySide(
    dock.rect.top - GAP - minTop,
    maxBottomEdge - (dockBottom + GAP),
    Math.min(360, maxHeightCap),
  );
  const base: CSSProperties = {
    position: "fixed",
    left: `${left}px`,
    right: "auto",
    width: `${Math.round(finalW)}px`,
  };
  if (placeBelow) {
    const top = Math.round(
      clamp(dockBottom + GAP, minTop, Math.max(minTop, maxBottomEdge - MIN_H)),
    );
    return {
      ...base,
      top: `${top}px`,
      bottom: "auto",
      maxHeight: `${Math.round(Math.min(maxHeightCap, Math.max(MIN_H, maxBottomEdge - top)))}px`,
    };
  }
  const minBottom = edge + safe.bottom;
  const bottom = Math.round(
    clamp(
      vh - dock.rect.top + GAP,
      minBottom,
      Math.max(minBottom, vh - minTop - MIN_H),
    ),
  );
  return {
    ...base,
    top: "auto",
    bottom: `${bottom}px`,
    maxHeight: `${Math.round(Math.min(maxHeightCap, Math.max(MIN_H, vh - bottom - minTop)))}px`,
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
  ctx: { defaultWidth: number; safe: SafeInsets; vpW: number },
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
  const liveDock = readLiveDockMetrics(opts.dockSlot);
  if (liveDock) {
    const style = liveDock.isVertical
      ? computeVerticalDockStyle({
          dock: liveDock,
          width,
          safe,
          viewport: { w: vp.width, h: vp.height },
          maxHeightCap: opts.maxHeightCap,
        })
      : computeHorizontalDockStyle({
          dock: liveDock,
          width,
          safe,
          viewport: { w: vp.width, h: vp.height },
          maxHeightCap: opts.maxHeightCap,
        });
    return fitFixedPanelSize(style, opts.size);
  }
  const side = edgeOfSlot(opts.dockSlot);
  const horiz = desktopFallbackHorizontal(opts.dockSlot, opts.dockFolded, {
    defaultWidth: opts.defaultWidth,
    safe,
    vpW: vp.width,
  });
  const cap = opts.maxHeightCap ?? DEFAULT_MAX_H;
  const edge = dockEdgeMargin(vp.width);
  let vert: CSSProperties;
  if (side === "left" || side === "right") {
    vert = { top: "50%", bottom: "auto", translate: "0 -50%" };
  } else if (side === "top") {
    vert = { top: `${edge + safe.top + 54}px`, bottom: "auto" };
  } else {
    vert = { top: "auto", bottom: `${edge + safe.bottom + 54}px` };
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

export function useDockAnchoredSurface(opts: {
  readonly surfaceKey: SurfaceKey;
  readonly dialogRef: RefObject<HTMLElement | null>;
  readonly dockSlot: DockSlot;
  readonly dockFolded: boolean;
  readonly defaultWidth: number;
  readonly maxHeightCap?: number;
  readonly openBottomClearPx?: number;
  readonly clampTag: string;
  readonly onClose: () => void;
}) {
  const safe = readSafeInsets();
  let bottomClear = 0;
  if (edgeOfSlot(opts.dockSlot) === "bottom") {
    bottomClear = opts.dockFolded ? 56 : (opts.openBottomClearPx ?? 68);
  }
  const interaction = useSurfaceInteraction({
    key: opts.surfaceKey,
    surfaceRef: opts.dialogRef,
    clampTag: opts.clampTag,
    bottomPad: bottomClear + safe.bottom + 12,
    onCollapse: opts.onClose,
  });
  const { translate, ...floatingStyle } = computeDesktopDockPanelStyle({
    dockSlot: opts.dockSlot,
    dockFolded: opts.dockFolded,
    defaultWidth: opts.defaultWidth,
    maxHeightCap: opts.maxHeightCap,
    size: interaction.size,
  });
  return {
    interaction,
    floatingStyle,
    floatingBaseTranslate:
      typeof translate === "string" ? translate : undefined,
    bottomClear,
  };
}
