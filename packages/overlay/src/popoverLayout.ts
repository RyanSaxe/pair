import type { CSSProperties } from "react";
import { isAnchorVisibleInDom, resolveAnchorRect } from "./anchors.ts";
import {
  edgeOfSlot,
  type DockSlot,
  type SafeInsets,
} from "./dock/dockGeometry.ts";
import {
  computeDesktopDockPanelStyle,
  fitFixedPanelSize,
  isWideCoarseTight,
  type SurfaceSize,
} from "./dockPanelLayout.ts";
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
  clampRange,
  readVisualViewport,
  type VisualViewportSnapshot,
} from "./viewport.ts";

const HIDDEN_SAFE_BOTTOM = 112;
const VIEWPORT_PAD = 12;
const MIN_TRIMMED_CARD_H = 180;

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
    Math.max(180, readVisualViewport().height - 96),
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
  const maxBottom = Math.max(220, readVisualViewport().height - 76);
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
  const vp = readVisualViewport();
  const maxW = Math.max(260, vp.width - 24);
  if (vp.coarse && !vp.narrow) {
    return Math.min(clampRange(Math.round(vp.width * 0.64), 480, 680), maxW);
  }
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

function anchoredHeightBudget(
  vp: VisualViewportSnapshot,
  topClear: number,
  requestedH: number | undefined,
) {
  const tightCoarse = isWideCoarseTight(vp);
  const edgePad = tightCoarse && vp.height <= 240 ? 8 : VIEWPORT_PAD;
  const minH = tightCoarse ? 120 : 180;
  const maxVpHeight = Math.max(
    minH,
    vp.height - Math.max(topClear - vp.top, 0) - edgePad,
  );
  const height = clampSurfaceHeight(requestedH, maxVpHeight);
  const pad = tightCoarse ? edgePad * 2 : Math.max(96, topClear + 84);
  return {
    maxVpHeight,
    height,
    maxHCap: height ?? Math.max(minH, vp.height - pad),
    bottomMargin: height === undefined && !tightCoarse ? 76 : edgePad,
  };
}

function desktopAnchoredStyle(
  target: PopoverTarget,
  rawRect: BoxRect,
  placement: PopoverPlacement & { side: DesktopPlacementSide },
): CSSProperties {
  const dockSlot = placement.dockSlot ?? "rm";
  const dockFolded = placement.dockFolded ?? false;
  const vp = readVisualViewport();
  const width = desktopPopoverWidth(target, placement);
  const clampedLeft = clampHorizontalWithDock(rawRect, width, {
    vpWidth: vp.width,
    dockSlot,
    dockFolded,
    liveDock: readLiveDockMetrics(dockSlot),
  });
  const topClear = Math.max(
    isWideCoarseTight(vp) ? vp.top + 8 : 0,
    readTopConsoleClearance(),
    placement.dockSafe?.top ?? 0,
  );
  const { maxVpHeight, height, maxHCap, bottomMargin } = anchoredHeightBudget(
    vp,
    topClear,
    placement.size?.height,
  );
  const base: CSSProperties = {
    position: "absolute",
    left: `${Math.round(clampedLeft + window.scrollX)}px`,
    width: `${width}px`,
    ...(height === undefined ? {} : { height: `${height}px` }),
  };
  if (placement.side === "above") {
    return resolveAboveStyle({
      base,
      rawRect,
      vpHeight: vp.top + vp.height,
      topClear,
      bottomMargin,
      maxHCap,
      height,
    });
  }
  const minH = Math.min(minCardHeight(target, placement.size), maxVpHeight);
  const maxBottom = Math.max(topClear + 120, vp.top + vp.height - bottomMargin);
  const vpTop = resolveBelowTop(target, rawRect, { maxBottom, minH, topClear });
  return {
    ...base,
    top: `${Math.round(vpTop + window.scrollY)}px`,
    bottom: "auto",
    maxHeight: `${Math.min(maxHCap, Math.max(120, Math.round(maxBottom - vpTop)))}px`,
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
    const vp = readVisualViewport();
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
  const vv = readVisualViewport();
  const dock = readLiveDockMetrics(input.dockSlot);
  const dockTag = dock
    ? `${Math.round(dock.left)},${Math.round(dock.right)},${Number(dock.isVertical)}`
    : "";
  return [
    input.idKey,
    input.target.kind,
    Number(input.wide),
    input.dockSlot ?? "",
    Number(Boolean(input.dockFolded)),
    dockTag,
    readTopConsoleClearance(),
    vv.width,
    vv.height,
    Number(vv.coarse),
    Number(vv.keyboardOpen),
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
