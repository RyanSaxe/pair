/** Popover and Send drawer placement across desktop and mobile. */
import type { CSSProperties } from "react";
import type { Anchor } from "@ryansaxe/pair-protocol/overlay-types";
import type { PopoverTarget } from "./store/reviewHelpers.ts";
import {
  clipRectToAncestors,
  isAnchorVisibleInDom,
  isRangeInsideMath,
  multiCellTableRects,
  resolveAnchorRect,
  resolveTextAnchor,
  unionDomRects,
} from "./anchors.ts";
import {
  computeDesktopDockPanelStyle,
  fitFixedPanelSize,
  sendPopoverStyle,
} from "./dock/dockAnchor.ts";
import { splitCodeViewRanges } from "./highlights.ts";
import type { SurfaceSize } from "./hooks/surfaceInteraction.ts";
import type { BoxRect } from "./hooks/useCommentMode.ts";
import { anchorMatchesRoute } from "./route.ts";
import {
  edgeOfSlot,
  type DockSlot,
  type SafeInsets,
} from "./dock/dockGeometry.ts";
import { readViewportSize, readVisualViewport } from "./viewport.ts";

export { sendPopoverStyle };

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

export interface PopoverMeta {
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

function isNonEmptyRect(rect: BoxRect | null): rect is BoxRect {
  return rect !== null && (rect.width > 0 || rect.height > 0);
}

function anchorOfTarget(target: PopoverTarget): Anchor {
  if (target.kind === "new") return target.anchor;
  return target.kind === "note" ? target.note.anchor : target.thread.anchor;
}

function isOffRouteAnchor(
  anchor: Anchor,
  currentRoute?: string,
  artifactId?: string,
): boolean {
  return (
    currentRoute !== undefined &&
    !anchorMatchesRoute(anchor, currentRoute, artifactId)
  );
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

function toBoxRect(r: DOMRect): BoxRect {
  return { left: r.left, top: r.top, width: r.width, height: r.height };
}

function clipSingleBox(containerEl: Element | null, raw: DOMRect): BoxRect[] {
  if (raw.width <= 0 || raw.height <= 0) return [];
  const clipped = clipRectToAncestors(containerEl, raw, true);
  return clipped && clipped.width >= 1 && clipped.height >= 1
    ? [toBoxRect(clipped)]
    : [];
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
  const node = range.commonAncestorContainer;
  const containerEl = node instanceof Element ? node : node.parentElement;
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
    .filter((r): r is DOMRect => r !== null && r.width >= 1 && r.height >= 1)
    .map(toBoxRect);
  return lines.length > 0
    ? mergeSameLineRects(lines)
    : clipSingleBox(containerEl, range.getBoundingClientRect());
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
  return isNonEmptyRect(rect) ? [toBoxRect(rect)] : [];
}

function verticalSpaceAround(rect: BoxRect): { above: number; below: number } {
  const maxBottom = Math.max(220, readViewportSize().height - 76);
  return {
    above: Math.max(0, rect.top - 22),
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
  const minH = minCardHeight(target, size);
  const { above, below } = verticalSpaceAround(rawRect);
  return below >= estHeight || below >= above || above < minH
    ? "below"
    : "above";
}

function resolveBelowTop(
  target: PopoverTarget,
  rawRect: BoxRect,
  limits: { maxBottom: number; minH: number },
): number {
  const preferred = rawRect.top + rawRect.height + 10;
  if (preferred + limits.minH <= limits.maxBottom) {
    return Math.max(12, preferred);
  }
  const pinBelow = Math.max(12, rawRect.top + 36);
  if (
    anchorOfTarget(target).kind !== "text" &&
    rawRect.height > 120 &&
    pinBelow + limits.minH <= limits.maxBottom
  ) {
    return pinBelow;
  }
  return Math.max(12, limits.maxBottom - limits.minH);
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

function desktopAnchoredStyle(
  target: PopoverTarget,
  rawRect: BoxRect,
  placement: PopoverPlacement & { side: DesktopPlacementSide },
): CSSProperties {
  const dockSlot = placement.dockSlot ?? "rm";
  const dockFolded = placement.dockFolded ?? false;
  const leftMargin = sideDockClearance(dockSlot, "left", dockFolded);
  const rightMargin = sideDockClearance(dockSlot, "right", dockFolded);
  const vp = readViewportSize();
  const width = desktopPopoverWidth(target, placement);
  const clampedLeft = Math.min(
    Math.max(leftMargin, rawRect.left),
    Math.max(leftMargin, vp.width - width - rightMargin),
    Math.max(VIEWPORT_PAD, vp.width - width - VIEWPORT_PAD),
  );
  const height = placement.size?.height;
  const minH = minCardHeight(target, placement.size);
  const maxHCap = height ?? Math.max(180, vp.height - 96);
  const base: CSSProperties = {
    position: "absolute",
    left: `${Math.round(clampedLeft + window.scrollX)}px`,
    width: `${width}px`,
    ...(height === undefined ? {} : { height: `${height}px` }),
  };
  if (placement.side === "above") {
    const maxHeight = Math.min(
      maxHCap,
      Math.max(minH, Math.round(rawRect.top - 22)),
    );
    const minBottomVp = Math.min(
      vp.height - (height === undefined ? 76 : VIEWPORT_PAD),
      12 + maxHeight,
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
  const maxBottom = Math.max(220, vp.height - 76);
  const vpTop = resolveBelowTop(target, rawRect, { maxBottom, minH });
  return {
    ...base,
    top: `${Math.round(vpTop + window.scrollY)}px`,
    bottom: "auto",
    maxHeight: `${Math.min(maxHCap, Math.max(minH, Math.round(maxBottom - vpTop)))}px`,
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

function isLockedCurrent(
  locked: LockedDesktopLayout,
  anchorRect: BoxRect,
  fingerprint: string,
): boolean {
  return (
    locked.fingerprint === fingerprint &&
    Math.abs(locked.anchorDocLeft - (anchorRect.left + window.scrollX)) <= 2 &&
    Math.abs(locked.anchorDocTop - (anchorRect.top + window.scrollY)) <= 2 &&
    Math.abs(locked.anchorHeight - anchorRect.height) <= 2
  );
}

function buildDesktopFingerprint(input: LockedLayoutInput): string {
  const vp = readViewportSize();
  return [
    input.idKey,
    input.wide ? 1 : 0,
    input.dockSlot ?? "",
    input.dockFolded ? 1 : 0,
    vp.width,
    vp.height,
    input.size?.width ?? "",
    input.size?.height ?? "",
  ].join("|");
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
