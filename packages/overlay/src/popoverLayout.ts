import type { CSSProperties } from "react";
import { isAnchorVisibleInDom, resolveAnchorRect } from "./anchors.ts";
import {
  dockEdgeMargin,
  edgeOfSlot,
  type DockCoord,
  type DockSize,
  type DockSlot,
  type SafeInsets,
} from "./dock/dockGeometry.ts";
import { anchorMatchesRoute } from "./route.ts";
import {
  anchorOfPopoverTarget,
  readLiveDockMetrics,
  readTopConsoleClearance,
  type LiveDockMetrics,
  type PopoverTarget,
} from "./store/anchorReveal.ts";
import type { BoxRect } from "./targeting/domTarget.ts";
import {
  clampEdge,
  readSafeInsets,
  readViewportSize,
  readVisualViewport,
  viewportSafeBounds,
} from "./viewport.ts";

export interface SurfaceSize {
  readonly width?: number;
  readonly height?: number;
}

const PANEL_GAP = 12;
const PANEL_MIN_W = 240;
const PANEL_MIN_H = 180;
const PANEL_DEFAULT_MAX_H = 520;
const HIDDEN_SAFE_BOTTOM = 112;
const VIEWPORT_PAD = 12;
const MIN_TRIMMED_CARD_H = 180;

interface PanelInput {
  readonly dock: LiveDockMetrics;
  readonly width: number;
  readonly safe: SafeInsets;
  readonly viewport: DockSize;
  readonly maxHeightCap: number;
}

const px = (value: number): string => `${Math.round(value)}px`;

const panelMaxHeight = (cap: number, room: number): string =>
  px(Math.min(cap, Math.max(PANEL_MIN_H, room)));

const chooseSecondarySide = (
  primary: number,
  secondary: number,
  needed: number,
): boolean =>
  primary >= needed === secondary >= needed
    ? secondary > primary
    : secondary >= needed;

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

function fitFixedPanelSize(
  base: CSSProperties,
  size?: SurfaceSize,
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
  const railOffset = dockFolded ? 56 : 68;
  let horiz: CSSProperties;
  if (side === "right") {
    horiz = { left: "auto", right: `${railOffset + safe.right}px` };
  } else if (side === "left") {
    horiz = { left: `${railOffset + safe.left}px`, right: "auto" };
  } else if (dockSlot === "tc" || dockSlot === "bc") {
    horiz = {
      left: `${Math.round((vpW - Math.min(defaultWidth, vpW - 24)) / 2)}px`,
      right: "auto",
    };
  } else {
    horiz =
      dockSlot === "tl" || dockSlot === "bl"
        ? { left: `${edge + safe.left}px`, right: "auto" }
        : { left: "auto", right: `${edge + safe.right}px` };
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
  return fitFixedPanelSize(
    {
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
    },
    opts.size,
  );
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

// ── Anchored popover placement & metadata ──

type DesktopPlacementSide = "above" | "below";

interface PopoverPlacement {
  desktopSide?: DesktopPlacementSide;
  dockSlot?: DockSlot;
  dockFolded?: boolean;
  dockSafe?: SafeInsets;
  currentRoute?: string;
  artifactId?: string;
  wide?: boolean;
  size?: SurfaceSize;
}

export interface LockedDesktopLayout {
  idKey: string;
  fingerprint: string;
  anchorDocLeft: number;
  anchorDocTop: number;
  anchorHeight: number;
  side: DesktopPlacementSide;
  style: CSSProperties;
}

interface LockedLayoutInput extends PopoverPlacement {
  target: PopoverTarget;
  idKey: string;
  wide: boolean;
}

const isNonEmptyRect = (rect: BoxRect | null): rect is BoxRect =>
  rect !== null && (rect.width > 0 || rect.height > 0);

function resolveTargetRect(
  target: PopoverTarget,
  currentRoute?: string,
  artifactId?: string,
): BoxRect | null {
  const anchor = anchorOfPopoverTarget(target);
  if (
    anchor.kind === "page" ||
    (currentRoute !== undefined &&
      !anchorMatchesRoute(anchor, currentRoute, artifactId))
  ) {
    return null;
  }
  const live = resolveAnchorRect(anchor);
  if (isNonEmptyRect(live)) return live;
  return target.kind === "new" &&
    isAnchorVisibleInDom(anchor) &&
    isNonEmptyRect(target.rect)
    ? target.rect
    : null;
}

const minCardHeight = (target: PopoverTarget, size?: SurfaceSize): number =>
  size?.height ??
  Math.min(
    target.kind === "thread" ? 380 : 220,
    Math.max(180, readViewportSize().height - 96),
  );

function sideDockClearance(
  dockSlot: DockSlot,
  side: "left" | "right",
  dockFolded: boolean,
): number {
  if (edgeOfSlot(dockSlot) === side) return dockFolded ? 56 : 68;
  return 12;
}

function verticalSpaceAround(
  rect: BoxRect,
  topClear = readTopConsoleClearance(),
) {
  const maxBottom = Math.max(220, readViewportSize().height - 76);
  return {
    above: Math.max(0, rect.top - (topClear + 10)),
    below: Math.max(0, maxBottom - (rect.top + rect.height + 10)),
  };
}

function pickDesktopSide(
  target: PopoverTarget,
  rawRect: BoxRect,
  size?: SurfaceSize,
): DesktopPlacementSide {
  const estHeight =
    size?.height ??
    (target.kind === "thread"
      ? Math.min(460, 220 + target.thread.messages.length * 76)
      : 220);
  const { above, below } = verticalSpaceAround(rawRect);
  if (below >= estHeight) return "below";
  if (above >= estHeight) return "above";
  return above > below && above >= MIN_TRIMMED_CARD_H ? "above" : "below";
}

function desktopPopoverWidth(
  target: PopoverTarget,
  placement: PopoverPlacement,
): number {
  if (placement.size?.width) return placement.size.width;
  const maxW = Math.max(260, readViewportSize().width - 24);
  if (target.kind === "thread") {
    return Math.min(placement.wide ? 540 : 460, maxW);
  }
  return Math.min(376, maxW);
}

function resolveBelowTop(
  target: PopoverTarget,
  rawRect: BoxRect,
  limits: { maxBottom: number; minH: number; topClear: number },
): number {
  const { maxBottom, minH, topClear } = limits;
  const preferred = rawRect.top + rawRect.height + 10;
  if (
    preferred + minH <= maxBottom ||
    maxBottom - preferred >= Math.min(minH, MIN_TRIMMED_CARD_H)
  ) {
    return Math.max(topClear, preferred);
  }
  const pinBelow = Math.max(topClear, rawRect.top + 36);
  if (
    anchorOfPopoverTarget(target).kind !== "text" &&
    rawRect.height > 120 &&
    pinBelow + Math.min(minH, MIN_TRIMMED_CARD_H) <= maxBottom
  ) {
    return pinBelow;
  }
  return Math.max(topClear, maxBottom - minH);
}

function clampHorizontalWithDock(
  rawRect: BoxRect,
  width: number,
  ctx: {
    readonly vpWidth: number;
    readonly dockSlot: DockSlot;
    readonly dockFolded: boolean;
    readonly liveDock: LiveDockMetrics | null;
  },
): number {
  const { vpWidth, dockSlot, dockFolded, liveDock } = ctx;
  let leftMargin = sideDockClearance(dockSlot, "left", dockFolded);
  let rightLimit = vpWidth - sideDockClearance(dockSlot, "right", dockFolded);
  if (liveDock?.isVertical) {
    if (liveDock.left > vpWidth / 2) {
      const clearRight = liveDock.left - VIEWPORT_PAD;
      if (rawRect.left < liveDock.right && clearRight - leftMargin >= width) {
        rightLimit = Math.min(rightLimit, clearRight);
      }
    } else {
      const clearLeft = liveDock.right + VIEWPORT_PAD;
      if (rawRect.left >= liveDock.left && rightLimit - clearLeft >= width) {
        leftMargin = Math.max(leftMargin, clearLeft);
      }
    }
  }
  const maxLeft = Math.min(
    Math.max(leftMargin, rightLimit - width),
    Math.max(VIEWPORT_PAD, vpWidth - width - VIEWPORT_PAD),
  );
  return Math.min(Math.max(leftMargin, rawRect.left), maxLeft);
}

function resolveAboveStyle(opts: {
  readonly base: CSSProperties;
  readonly rawRect: BoxRect;
  readonly vpHeight: number;
  readonly topClear: number;
  readonly bottomMargin: number;
  readonly maxHCap: number;
  readonly height: number | undefined;
}): CSSProperties {
  const defaultMaxH = Math.min(
    opts.maxHCap,
    Math.max(160, Math.round(opts.rawRect.top - (opts.topClear + 10))),
  );
  const maxHeight =
    opts.height === undefined
      ? defaultMaxH
      : Math.max(opts.height, defaultMaxH);
  const docBottomY = Math.round(
    Math.max(
      Math.min(opts.vpHeight - opts.bottomMargin, opts.topClear + maxHeight),
      opts.rawRect.top - 10,
    ) + window.scrollY,
  );
  return {
    ...opts.base,
    top: "auto",
    bottom: `${-docBottomY}px`,
    maxHeight: `${maxHeight}px`,
  };
}

const clampSurfaceHeight = (
  height: number | undefined,
  maxVpHeight: number,
): number | undefined =>
  height === undefined ? undefined : Math.min(height, maxVpHeight);

function desktopAnchoredStyle(
  target: PopoverTarget,
  rawRect: BoxRect,
  placement: PopoverPlacement & { side: DesktopPlacementSide },
): CSSProperties {
  const dockSlot = placement.dockSlot ?? "rm";
  const dockFolded = placement.dockFolded ?? false;
  const vp = readViewportSize();
  const width = desktopPopoverWidth(target, placement);
  const clampedLeft = clampHorizontalWithDock(rawRect, width, {
    vpWidth: vp.width,
    dockSlot,
    dockFolded,
    liveDock: readLiveDockMetrics(dockSlot),
  });
  const topClear = Math.max(
    readTopConsoleClearance(),
    placement.dockSafe?.top ?? 0,
  );
  const maxVpHeight = Math.max(180, vp.height - topClear - VIEWPORT_PAD);
  const height = clampSurfaceHeight(placement.size?.height, maxVpHeight);
  const maxHCap =
    height ?? Math.max(180, vp.height - Math.max(96, topClear + 84));
  const base: CSSProperties = {
    position: "absolute",
    left: `${Math.round(clampedLeft + window.scrollX)}px`,
    width: `${width}px`,
    ...(height === undefined ? {} : { height: `${height}px` }),
  };
  const bottomMargin = height === undefined ? 76 : VIEWPORT_PAD;
  if (placement.side === "above") {
    return resolveAboveStyle({
      base,
      rawRect,
      vpHeight: vp.height,
      topClear,
      bottomMargin,
      maxHCap,
      height,
    });
  }
  const minH = Math.min(minCardHeight(target, placement.size), maxVpHeight);
  const maxBottom = Math.max(220, vp.height - bottomMargin);
  const vpTop = resolveBelowTop(target, rawRect, { maxBottom, minH, topClear });
  return {
    ...base,
    top: `${Math.round(vpTop + window.scrollY)}px`,
    bottom: "auto",
    maxHeight: `${Math.min(maxHCap, Math.max(160, Math.round(maxBottom - vpTop)))}px`,
  };
}

function buildPopoverStyle(
  target: PopoverTarget,
  placement: PopoverPlacement,
  rawRect: BoxRect | null,
): CSSProperties {
  if (readVisualViewport().surfaceMode === "sheet") return {};
  if (anchorOfPopoverTarget(target).kind === "page") {
    return computeDesktopDockPanelStyle({
      dockSlot: placement.dockSlot ?? "rm",
      dockFolded: placement.dockFolded ?? false,
      dockSafe: placement.dockSafe,
      defaultWidth: desktopPopoverWidth(target, {
        ...placement,
        size: undefined,
      }),
      maxHeightCap: target.kind === "thread" ? 640 : 520,
      size: placement.size,
    });
  }
  if (!rawRect) {
    const vp = readViewportSize();
    const width = desktopPopoverWidth(target, placement);
    return fitFixedPanelSize(
      {
        position: "fixed",
        left: `${Math.round(Math.max(12, (vp.width - width) / 2))}px`,
        bottom: `${HIDDEN_SAFE_BOTTOM}px`,
        top: "auto",
        width: `${width}px`,
        maxHeight: `${Math.max(minCardHeight(target), vp.height - HIDDEN_SAFE_BOTTOM - 16)}px`,
      },
      placement.size,
    );
  }
  return desktopAnchoredStyle(target, rawRect, {
    ...placement,
    side:
      placement.desktopSide ?? pickDesktopSide(target, rawRect, placement.size),
  });
}

function buildDesktopFingerprint(input: LockedLayoutInput): string {
  const vp = readViewportSize();
  const dock = readLiveDockMetrics(input.dockSlot);
  const dockTag = dock
    ? `${Math.round(dock.left)},${Math.round(dock.right)},${dock.isVertical ? 1 : 0}`
    : "";
  return [
    input.idKey,
    input.target.kind,
    input.wide ? 1 : 0,
    input.dockSlot ?? "",
    input.dockFolded ? 1 : 0,
    dockTag,
    readTopConsoleClearance(),
    vp.width,
    vp.height,
    input.size?.width ?? "",
    input.size?.height ?? "",
  ].join("|");
}

const isLockedCurrent = (
  prev: LockedDesktopLayout,
  anchorRect: BoxRect,
  fingerprint: string,
): boolean =>
  prev.fingerprint === fingerprint &&
  Math.abs(prev.anchorDocLeft - (anchorRect.left + window.scrollX)) <= 2 &&
  Math.abs(prev.anchorDocTop - (anchorRect.top + window.scrollY)) <= 2 &&
  Math.abs(prev.anchorHeight - anchorRect.height) <= 2;

export function resolveLockedPopoverLayout(
  input: LockedLayoutInput,
  prev: LockedDesktopLayout | null,
): { style: CSSProperties; nextLocked: LockedDesktopLayout | null } {
  const anchorRect = resolveTargetRect(
    input.target,
    input.currentRoute,
    input.artifactId,
  );
  if (readVisualViewport().surfaceMode === "sheet" || !anchorRect) {
    return {
      style: buildPopoverStyle(input.target, input, anchorRect),
      nextLocked: null,
    };
  }
  const fingerprint = buildDesktopFingerprint(input);
  if (prev && isLockedCurrent(prev, anchorRect, fingerprint)) {
    return { style: prev.style, nextLocked: prev };
  }
  let side: DesktopPlacementSide;
  if (prev?.idKey === input.idKey) {
    const space = verticalSpaceAround(anchorRect);
    const shouldFlip =
      prev.side === "above" &&
      space.above < minCardHeight(input.target, input.size) &&
      space.below > space.above;
    side = shouldFlip
      ? pickDesktopSide(input.target, anchorRect, input.size)
      : prev.side;
  } else {
    side = pickDesktopSide(input.target, anchorRect, input.size);
  }
  const style = buildPopoverStyle(
    input.target,
    { ...input, desktopSide: side },
    anchorRect,
  );
  return {
    style,
    nextLocked: {
      idKey: input.idKey,
      fingerprint,
      anchorDocLeft: anchorRect.left + window.scrollX,
      anchorDocTop: anchorRect.top + window.scrollY,
      anchorHeight: anchorRect.height,
      side,
      style,
    },
  };
}
