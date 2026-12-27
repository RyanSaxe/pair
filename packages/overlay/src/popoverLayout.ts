import type { Anchor } from "@ryansaxe/pair-protocol/overlay-types";
import {
  clipRectToAncestors,
  hasArea,
  toPlainRect,
  unionDomRects,
  nodeToElement,
} from "./anchorPrimitives.ts";
import {
  isAnchorVisibleInDom,
  resolveAnchorRect,
  resolveTextAnchor,
  isRangeInsideMath,
  multiCellTableRects,
} from "./anchors.ts";
import { splitCodeViewRanges } from "./highlights.ts";
import { anchorMatchesRoute } from "./route.ts";
import type { PopoverTarget } from "./store/anchorReveal.ts";
import type { BoxRect } from "./targeting/domTarget.ts";
import type { CSSProperties } from "react";
import {
  computeDesktopDockPanelStyle,
  fitFixedPanelSize,
  readLiveDockMetrics,
  type LiveDockMetrics,
} from "./dock/dockAnchor.ts";
import {
  edgeOfSlot,
  type DockSlot,
  type SafeInsets,
} from "./dock/dockGeometry.ts";
import type { SurfaceSize } from "./hooks/surfaceInteraction.ts";
import { readViewportSize, readVisualViewport } from "./viewport.ts";

const isNonEmptyRect = (rect: BoxRect | null): rect is BoxRect =>
  rect !== null && (rect.width > 0 || rect.height > 0);

const anchorOfTarget = (target: PopoverTarget): Anchor => {
  if (target.kind === "new") return target.anchor;
  return target.kind === "note" ? target.note.anchor : target.thread.anchor;
};

const isOffRouteAnchor = (
  anchor: Anchor,
  currentRoute?: string,
  artifactId?: string,
): boolean =>
  currentRoute !== undefined &&
  !anchorMatchesRoute(anchor, currentRoute, artifactId);

function clipSingleBox(containerEl: Element | null, raw: DOMRect): BoxRect[] {
  if (raw.width <= 0 || raw.height <= 0) return [];
  const clipped = clipRectToAncestors(containerEl, raw, true);
  return hasArea(clipped) ? [toPlainRect(clipped)] : [];
}

function mergeSameLineRects(rects: readonly BoxRect[]): BoxRect[] {
  if (rects.length < 2) return [...rects];
  const sorted = rects.toSorted((a, b) =>
    Math.abs(a.top - b.top) <= 4 ? a.left - b.left : a.top - b.top,
  );
  const merged: BoxRect[] = [];
  for (const rect of sorted) {
    const prev = merged.at(-1);
    const prevRight = prev ? prev.left + prev.width : 0;
    const prevBottom = prev ? prev.top + prev.height : 0;
    const rectBottom = rect.top + rect.height;
    if (
      !prev ||
      Math.abs(prev.top - rect.top) > 4 ||
      Math.abs(prevBottom - rectBottom) > 6 ||
      rect.left > prevRight + 4
    ) {
      merged.push(rect);
      continue;
    }
    const left = Math.min(prev.left, rect.left);
    const top = Math.min(prev.top, rect.top);
    merged[merged.length - 1] = {
      left,
      top,
      width: Math.max(prevRight, rect.left + rect.width) - left,
      height: Math.max(prevBottom, rectBottom) - top,
    };
  }
  return merged;
}

function clipRangeLineRects(range: Range): BoxRect[] {
  const containerEl = nodeToElement(range.commonAncestorContainer);
  if (isRangeInsideMath(range)) {
    return clipSingleBox(
      containerEl,
      unionDomRects(Array.from(range.getClientRects())) ??
        range.getBoundingClientRect(),
    );
  }
  const tableBoxes = multiCellTableRects(range);
  if (tableBoxes) return tableBoxes;
  const lines = splitCodeViewRanges(range)
    .flatMap((sub) => Array.from(sub.getClientRects()))
    .filter((r) => r.width > 0 && r.height > 0)
    .map((r) => clipRectToAncestors(containerEl, r, true))
    .filter(hasArea)
    .map(toPlainRect);
  return lines.length > 0
    ? mergeSameLineRects(lines)
    : clipSingleBox(containerEl, range.getBoundingClientRect());
}

export function isTargetAnchorHidden(
  target: PopoverTarget,
  currentRoute?: string,
  artifactId?: string,
): boolean {
  const anchor = anchorOfTarget(target);
  if (anchor.kind === "page") return false;
  return (
    isOffRouteAnchor(anchor, currentRoute, artifactId) ||
    !isAnchorVisibleInDom(anchor)
  );
}

export function resolveTargetLineRects(
  target: PopoverTarget,
  currentRoute?: string,
  artifactId?: string,
): BoxRect[] {
  const anchor = anchorOfTarget(target);
  if (
    anchor.kind === "page" ||
    isOffRouteAnchor(anchor, currentRoute, artifactId) ||
    !isAnchorVisibleInDom(anchor)
  ) {
    return [];
  }
  if (anchor.kind === "text") {
    const range = resolveTextAnchor(anchor);
    return range ? clipRangeLineRects(range) : [];
  }
  const rect = resolveAnchorRect(anchor);
  return isNonEmptyRect(rect) ? [toPlainRect(rect)] : [];
}

function resolveTargetRect(
  target: PopoverTarget,
  currentRoute?: string,
  artifactId?: string,
): BoxRect | null {
  const anchor = anchorOfTarget(target);
  if (
    anchor.kind === "page" ||
    isOffRouteAnchor(anchor, currentRoute, artifactId)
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

interface PopoverMeta {
  mode: "note" | "ask";
  anchor: Anchor;
  title: string;
  placeholder: string;
  submitLabel: string;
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

const HIDDEN_SAFE_BOTTOM = 112;

const VIEWPORT_PAD = 12;

export function readTopConsoleClearance(): number {
  if (typeof document === "undefined") return VIEWPORT_PAD;
  const raw =
    document.documentElement.style.getPropertyValue("--pair-status-top");
  const px = Number.parseFloat(raw);
  return Number.isFinite(px) && px > 0
    ? Math.max(VIEWPORT_PAD, Math.ceil(px) + 8)
    : VIEWPORT_PAD;
}

function minCardHeight(target: PopoverTarget, size?: SurfaceSize): number {
  if (size?.height) return size.height;
  return Math.min(
    target.kind === "thread" ? 380 : 220,
    Math.max(180, readViewportSize().height - 96),
  );
}

function sideDockClearance(
  dockSlot: DockSlot,
  side: "left" | "right",
  dockFolded: boolean,
): number {
  if (edgeOfSlot(dockSlot) !== side) return 12;
  return dockFolded ? 56 : 68;
}

export function popoverMeta(target: PopoverTarget): PopoverMeta {
  if (target.kind === "new") {
    const isAsk = target.mode === "ask";
    return {
      mode: target.mode,
      anchor: target.anchor,
      title: isAsk ? "Ask" : "Note",
      placeholder: isAsk ? "Ask the agent…" : "Write a note…",
      submitLabel: isAsk ? "Ask" : "Add note",
    };
  }
  if (target.kind === "thread") {
    return {
      mode: "ask",
      anchor: target.thread.anchor,
      title: `Thread ${target.number}`,
      placeholder: "Reply…",
      submitLabel: "Reply",
    };
  }
  return {
    mode: "note",
    anchor: target.note.anchor,
    title: target.note.draft
      ? `Draft ${target.number}`
      : `Note ${target.number}`,
    placeholder: "Edit note…",
    submitLabel: "Save",
  };
}

function verticalSpaceAround(
  rect: BoxRect,
  topClear = readTopConsoleClearance(),
): { above: number; below: number } {
  const maxBottom = Math.max(220, readViewportSize().height - 76);
  return {
    above: Math.max(0, rect.top - (topClear + 10)),
    below: Math.max(0, maxBottom - (rect.top + rect.height + 10)),
  };
}

const MIN_TRIMMED_CARD_H = 180;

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
  if (preferred + minH <= maxBottom) {
    return Math.max(topClear, preferred);
  }
  if (maxBottom - preferred >= Math.min(minH, MIN_TRIMMED_CARD_H)) {
    return Math.max(topClear, preferred);
  }
  const pinBelow = Math.max(topClear, rawRect.top + 36);
  if (
    anchorOfTarget(target).kind !== "text" &&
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

function clampSurfaceHeight(
  height: number | undefined,
  maxVpHeight: number,
): number | undefined {
  return height === undefined ? undefined : Math.min(height, maxVpHeight);
}

function resolveAnchoredMaxHeight(
  available: number,
  maxHCap: number,
  height: number | undefined,
): number {
  const defaultMaxH = Math.min(maxHCap, Math.max(160, Math.round(available)));
  return height === undefined ? defaultMaxH : Math.max(height, defaultMaxH);
}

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
  const minH = Math.min(minCardHeight(target, placement.size), maxVpHeight);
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
    const maxHeight = resolveAnchoredMaxHeight(
      rawRect.top - (topClear + 10),
      maxHCap,
      height,
    );
    const minBottomVp = Math.min(
      vp.height - bottomMargin,
      topClear + maxHeight,
    );
    const docBottomY = Math.round(
      Math.max(minBottomVp, rawRect.top - 10) + window.scrollY,
    );
    return {
      ...base,
      top: "auto",
      bottom: `${-docBottomY}px`,
      maxHeight: `${maxHeight}px`,
    };
  }
  const maxBottom = Math.max(220, vp.height - bottomMargin);
  const vpTop = resolveBelowTop(target, rawRect, { maxBottom, minH, topClear });
  const maxHeight = Math.min(
    maxHCap,
    Math.max(160, Math.round(maxBottom - vpTop)),
  );
  return {
    ...base,
    top: `${Math.round(vpTop + window.scrollY)}px`,
    bottom: "auto",
    maxHeight: `${maxHeight}px`,
  };
}

function buildPopoverStyle(
  target: PopoverTarget,
  placement: PopoverPlacement,
  rawRect: BoxRect | null,
): CSSProperties {
  if (readVisualViewport().surfaceMode === "sheet") return {};
  if (anchorOfTarget(target).kind === "page") {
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
  const liveDock = readLiveDockMetrics(input.dockSlot);
  const dockTag = liveDock
    ? `${Math.round(liveDock.left)},${Math.round(liveDock.right)},${liveDock.isVertical ? 1 : 0}`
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

function isLockedCurrent(
  prev: LockedDesktopLayout,
  anchorRect: BoxRect,
  fingerprint: string,
): boolean {
  return (
    prev.fingerprint === fingerprint &&
    Math.abs(prev.anchorDocLeft - (anchorRect.left + window.scrollX)) <= 2 &&
    Math.abs(prev.anchorDocTop - (anchorRect.top + window.scrollY)) <= 2 &&
    Math.abs(prev.anchorHeight - anchorRect.height) <= 2
  );
}

function resolveNextSide(
  input: LockedLayoutInput,
  prev: LockedDesktopLayout | null,
  anchorRect: BoxRect,
): DesktopPlacementSide {
  if (prev?.idKey === input.idKey) {
    const space = verticalSpaceAround(anchorRect);
    const shouldFlip =
      prev.side === "above" &&
      space.above < minCardHeight(input.target, input.size) &&
      space.below > space.above;
    if (!shouldFlip) return prev.side;
  }
  return pickDesktopSide(input.target, anchorRect, input.size);
}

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
  const side = resolveNextSide(input, prev, anchorRect);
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
