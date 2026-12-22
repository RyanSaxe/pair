/** Popover and Send drawer placement across desktop and mobile. */
import type { CSSProperties } from "react";
import type { Anchor } from "@ryansaxe/pair-protocol/overlay-types";
import type { PopoverTarget } from "./actions.ts";
import {
  clipRectToAncestors,
  isAnchorVisibleInDom,
  isRangeInsideMath,
  multiCellTableRects,
  resolveAnchorRect,
  resolveTextAnchor,
  unionDomRects,
} from "./anchors.ts";
import { OVERLAY_HOST_ID } from "./chromeIgnore.ts";
import {
  computeFreeDockAnchoredStyle,
  readLiveDockMetrics,
} from "./dockAnchorLayout.ts";
import { splitCodeViewRanges } from "./highlights.ts";
import type { BoxRect } from "./hooks/useCommentMode.ts";
import {
  dockEdgeMargin,
  dockSide,
  readSafeInsets,
  type DockPlace,
  type SafeInsets,
} from "./hooks/useDockPosition.ts";
import type { SurfaceSize } from "./hooks/useResizableSurface.ts";
import { anchorMatchesRoute } from "./route.ts";
import { readViewportSize, readVisualViewport } from "./viewport.ts";

export type DesktopPlacementSide = "above" | "below";

export interface PopoverPlacement {
  desktopSide?: DesktopPlacementSide;
  dockPlace?: DockPlace;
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

const HIDDEN_SAFE_BOTTOM = 112;
const MIN_COMPOSER_CARD_HEIGHT = 220;
const MIN_THREAD_CARD_HEIGHT = 380;
const THREAD_MAX_HEIGHT = 640;
const VIEWPORT_PAD = 12;

function isNonEmptyRect(rect: BoxRect | null): rect is BoxRect {
  return rect !== null && (rect.width > 0 || rect.height > 0);
}

function estimatePopoverHeight(
  target: PopoverTarget,
  size?: SurfaceSize,
): number {
  if (size?.height) return size.height;
  return target.kind === "thread"
    ? Math.min(460, 220 + target.thread.messages.length * 76)
    : 220;
}

function minCardHeight(target: PopoverTarget, size?: SurfaceSize): number {
  if (size?.height) return size.height;
  const cap = Math.max(180, readViewportSize().height - 96);
  const desired =
    target.kind === "thread"
      ? MIN_THREAD_CARD_HEIGHT
      : MIN_COMPOSER_CARD_HEIGHT;
  return Math.min(desired, cap);
}

function fitInset(
  inset: CSSProperties["top"],
  extent: number | undefined,
  viewportExtent: number,
): CSSProperties["top"] {
  if (extent === undefined || inset === undefined || inset === "auto") {
    return inset;
  }
  const furthest = viewportExtent - VIEWPORT_PAD - extent;
  return `${Math.max(VIEWPORT_PAD, Math.min(Number.parseFloat(String(inset)), furthest))}px`;
}

/** Gives a viewport-fixed card its resized size and keeps it onscreen. */
function fitFixedStyle(
  style: CSSProperties,
  size: SurfaceSize | undefined,
): CSSProperties {
  if (!size) return style;
  const { width, height } = size;
  const vp = readViewportSize();
  const fitted = {
    ...style,
    left: fitInset(style.left, width, vp.width),
    right: fitInset(style.right, width, vp.width),
    top: fitInset(style.top, height, vp.height),
    bottom: fitInset(style.bottom, height, vp.height),
  };
  if (width !== undefined) fitted.width = `${width}px`;
  if (height !== undefined) {
    fitted.height = `${height}px`;
    fitted.maxHeight = `${height}px`;
  }
  return fitted;
}

function sideDockClearance(
  dockPlace: DockPlace,
  side: "ml" | "mr",
  dockFolded: boolean,
): number {
  if (dockPlace !== side) return 12;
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

function elementOfNode(node: Node): Element | null {
  return node instanceof Element ? node : node.parentElement;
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
    const sameBand =
      prev !== undefined &&
      Math.abs(prev.top - rect.top) <= 4 &&
      Math.abs(prevBottom - rectBottom) <= 6 &&
      rect.left <= prevRight + 4;
    if (!sameBand) {
      merged.push(rect);
      continue;
    }
    const left = Math.min(prev.left, rect.left);
    const top = Math.min(prev.top, rect.top);
    const right = Math.max(prevRight, rect.left + rect.width);
    const bottom = Math.max(prevBottom, rectBottom);
    merged[merged.length - 1] = {
      left,
      top,
      width: right - left,
      height: bottom - top,
    };
  }
  return merged;
}

function clipRangeLineRects(range: Range): BoxRect[] {
  const containerEl = elementOfNode(range.commonAncestorContainer);

  if (isRangeInsideMath(range)) {
    const union =
      unionDomRects(Array.from(range.getClientRects())) ??
      range.getBoundingClientRect();
    return clipSingleBox(containerEl, union);
  }

  const tableBoxes = multiCellTableRects(range);
  if (tableBoxes) return tableBoxes;

  const rawRects = splitCodeViewRanges(range).flatMap((sub) =>
    Array.from(sub.getClientRects()),
  );
  const lines = rawRects
    .filter((r) => r.width > 0 && r.height > 0)
    .map((r) => clipRectToAncestors(containerEl, r, true))
    .filter((r): r is DOMRect => r !== null && r.width >= 1 && r.height >= 1)
    .map(toBoxRect);
  if (lines.length > 0) return mergeSameLineRects(lines);
  return clipSingleBox(containerEl, range.getBoundingClientRect());
}

export function resolveAnchorLineRects(anchor: Anchor): BoxRect[] {
  if (anchor.kind === "text") {
    const range = resolveTextAnchor(anchor);
    return range ? clipRangeLineRects(range) : [];
  }
  const rect = resolveAnchorRect(anchor);
  return isNonEmptyRect(rect) ? [toBoxRect(rect)] : [];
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

export function resolveTargetRect(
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
  if (isOffRouteAnchor(anchor, currentRoute, artifactId)) return true;
  return !isAnchorVisibleInDom(anchor);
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
  return resolveAnchorLineRects(anchor);
}

function verticalSpaceAround(rect: BoxRect): { above: number; below: number } {
  const maxBottom = Math.max(220, readViewportSize().height - 76);
  return {
    above: Math.max(0, rect.top - 22),
    below: Math.max(0, maxBottom - (rect.top + rect.height + 10)),
  };
}

export function chooseDesktopSide(
  target: PopoverTarget,
  placement: Pick<
    PopoverPlacement,
    "currentRoute" | "artifactId" | "size"
  > = {},
): DesktopPlacementSide {
  const rawRect = resolveTargetRect(
    target,
    placement.currentRoute,
    placement.artifactId,
  );
  if (!rawRect) return "below";
  const estHeight = estimatePopoverHeight(target, placement.size);
  const minH = minCardHeight(target, placement.size);
  const { above, below } = verticalSpaceAround(rawRect);
  return below >= estHeight || below >= above || above < minH
    ? "below"
    : "above";
}

export function shouldFlipDesktopSide(
  target: PopoverTarget,
  lockedSide: DesktopPlacementSide,
  placement: Pick<
    PopoverPlacement,
    "currentRoute" | "artifactId" | "size"
  > = {},
): boolean {
  if (lockedSide !== "above") return false;
  const rawRect = resolveTargetRect(
    target,
    placement.currentRoute,
    placement.artifactId,
  );
  if (!rawRect) return false;
  const { above, below } = verticalSpaceAround(rawRect);
  return above < minCardHeight(target, placement.size) && below > above;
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
  const anchor = anchorOfTarget(target);
  const pinBelow = Math.max(12, rawRect.top + 36);
  if (
    anchor.kind !== "text" &&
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
  if (target.kind === "thread" && placement.wide) {
    return Math.min(540, maxW);
  }
  if (target.kind === "thread") {
    return Math.min(460, maxW);
  }
  return Math.min(376, maxW);
}

function desktopAnchoredStyle(
  target: PopoverTarget,
  rawRect: BoxRect,
  placement: PopoverPlacement & { side: DesktopPlacementSide },
): CSSProperties {
  const dockPlace = placement.dockPlace ?? "mr";
  const dockFolded = placement.dockFolded ?? false;
  const leftMargin = sideDockClearance(dockPlace, "ml", dockFolded);
  const rightMargin = sideDockClearance(dockPlace, "mr", dockFolded);
  const vp = readViewportSize();
  const width = desktopPopoverWidth(target, placement);
  const clampedLeft = Math.min(
    Math.max(leftMargin, rawRect.left),
    Math.max(leftMargin, vp.width - width - rightMargin),
    Math.max(VIEWPORT_PAD, vp.width - width - VIEWPORT_PAD),
  );
  const docLeft = Math.round(clampedLeft + window.scrollX);
  const height = placement.size?.height;
  const heightStyle = height === undefined ? {} : { height: `${height}px` };
  const minH = minCardHeight(target, placement.size);
  const maxHCap = height ?? Math.max(180, vp.height - 96);

  const base: CSSProperties = {
    position: "absolute",
    left: `${docLeft}px`,
    width: `${width}px`,
    ...heightStyle,
  };
  if (placement.side === "above") {
    const availAbove = Math.round(rawRect.top - 22);
    const maxHeight = Math.min(maxHCap, Math.max(minH, availAbove));
    const minBottomVp = Math.min(
      vp.height - (height === undefined ? 76 : VIEWPORT_PAD),
      12 + maxHeight,
    );
    const bottomVp = Math.max(minBottomVp, rawRect.top - 10);
    const docBottomY = Math.round(bottomVp + window.scrollY);
    return {
      ...base,
      top: "auto",
      bottom: `${-docBottomY}px`,
      maxHeight: `${maxHeight}px`,
    };
  }

  const maxBottom = Math.max(220, vp.height - 76);
  const vpTop = resolveBelowTop(target, rawRect, { maxBottom, minH });
  const docTop = Math.round(vpTop + window.scrollY);
  const maxHeight = Math.min(
    maxHCap,
    Math.max(minH, Math.round(maxBottom - vpTop)),
  );
  return {
    ...base,
    top: `${docTop}px`,
    bottom: "auto",
    maxHeight: `${maxHeight}px`,
  };
}

function readLiveDockRect(): DOMRect | null {
  if (typeof document === "undefined") return null;
  const dock = document
    .getElementById(OVERLAY_HOST_ID)
    ?.shadowRoot?.querySelector(".dock");
  if (!(dock instanceof HTMLElement)) return null;
  const rect = dock.getBoundingClientRect();
  return rect.width > 0 && rect.height > 0 ? rect : null;
}

function sideRailVerticalPos(opts: {
  safe: SafeInsets;
  edge: number;
  clear: number;
}): CSSProperties {
  const vh = readViewportSize().height;
  const minTop = opts.edge + opts.safe.top;
  const minBottom = opts.edge + opts.safe.bottom + opts.clear;
  const minHeadroom = Math.min(360, Math.max(180, vh - minTop - minBottom));
  const maxBottom = Math.max(minBottom, vh - minTop - minHeadroom);
  const dockRect = readLiveDockRect();
  const rawBottom = dockRect ? Math.round(vh - dockRect.bottom) : minBottom;
  const bottom = Math.max(minBottom, Math.min(maxBottom, rawBottom));
  const maxHeight = Math.min(
    THREAD_MAX_HEIGHT,
    Math.max(180, vh - bottom - minTop),
  );
  return { top: "auto", bottom: `${bottom}px`, maxHeight: `${maxHeight}px` };
}

function dockAnchoredVerticalPos(opts: {
  side: "top" | "bottom" | "left" | "right";
  safe: SafeInsets;
  edge: number;
  extraClear?: number;
}): CSSProperties {
  const clear = opts.extraClear ?? 0;
  if (opts.side === "top") {
    return {
      top: `${opts.edge + opts.safe.top + 52 + clear}px`,
      bottom: "auto",
    };
  }
  if (opts.side === "left" || opts.side === "right") {
    return sideRailVerticalPos({ safe: opts.safe, edge: opts.edge, clear });
  }
  return {
    top: "auto",
    bottom: `${opts.edge + opts.safe.bottom + 52 + clear}px`,
  };
}

function pageDockAnchoredStyle(
  target: PopoverTarget,
  placement: PopoverPlacement,
): CSSProperties {
  const safe = placement.dockSafe ?? readSafeInsets();
  const vp = readViewportSize();
  const edge = dockEdgeMargin(vp.width);
  const dockPlace = placement.dockPlace ?? "mr";
  const width = desktopPopoverWidth(target, placement);
  const liveDock = readLiveDockMetrics(dockPlace);
  const maxHeightCap = target.kind === "thread" ? THREAD_MAX_HEIGHT : 520;
  if (liveDock) {
    return computeFreeDockAnchoredStyle({
      dock: liveDock,
      width,
      safe,
      viewport: { w: vp.width, h: vp.height },
      extraClear: 0,
      maxHeightCap,
    });
  }
  const side = dockSide(dockPlace);
  return {
    position: "fixed",
    width: `${width}px`,
    maxHeight: `min(${maxHeightCap}px, calc(var(--vv-h, 100dvh) - 104px))`,
    ...sendHorizontalPos({ dockPlace, width, safe, edge }),
    ...dockAnchoredVerticalPos({ side, safe, edge, extraClear: 0 }),
  };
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

export interface LockedLayoutInput {
  target: PopoverTarget;
  idKey: string;
  wide: boolean;
  dockPlace?: DockPlace;
  dockFolded?: boolean;
  dockSafe?: SafeInsets;
  currentRoute?: string;
  artifactId?: string;
  size?: SurfaceSize;
}

function buildDesktopFingerprint(input: LockedLayoutInput): string {
  const vp = readViewportSize();
  return [
    input.idKey,
    input.wide ? 1 : 0,
    input.dockPlace ?? "",
    input.dockFolded ? 1 : 0,
    vp.width,
    vp.height,
    input.size?.width ?? "",
    input.size?.height ?? "",
  ].join("|");
}

function isLockedAnchorCurrent(
  locked: LockedDesktopLayout,
  anchorRect: BoxRect,
  fingerprint: string,
): boolean {
  if (locked.fingerprint !== fingerprint) return false;
  return (
    Math.abs(locked.anchorDocLeft - (anchorRect.left + window.scrollX)) <= 2 &&
    Math.abs(locked.anchorDocTop - (anchorRect.top + window.scrollY)) <= 2 &&
    Math.abs(locked.anchorHeight - anchorRect.height) <= 2
  );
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
    return { style: popoverStyle(input.target, input), nextLocked: null };
  }
  const fingerprint = buildDesktopFingerprint(input);
  if (prev && isLockedAnchorCurrent(prev, anchorRect, fingerprint)) {
    return { style: prev.style, nextLocked: prev };
  }
  const side =
    prev?.idKey === input.idKey &&
    !shouldFlipDesktopSide(input.target, prev.side, input)
      ? prev.side
      : chooseDesktopSide(input.target, input);
  const style = popoverStyle(input.target, { ...input, desktopSide: side });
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

export function popoverStyle(
  target: PopoverTarget,
  placement: PopoverPlacement,
): CSSProperties {
  const rawRect = resolveTargetRect(
    target,
    placement.currentRoute,
    placement.artifactId,
  );
  if (readVisualViewport().surfaceMode === "sheet") {
    return {};
  }
  if (anchorOfTarget(target).kind === "page") {
    return fitFixedStyle(
      pageDockAnchoredStyle(target, placement),
      placement.size,
    );
  }
  if (!rawRect) {
    const vp = readViewportSize();
    const width = desktopPopoverWidth(target, placement);
    const left = Math.round(Math.max(12, (vp.width - width) / 2));
    const maxHeight = Math.max(
      minCardHeight(target),
      vp.height - HIDDEN_SAFE_BOTTOM - 16,
    );
    return fitFixedStyle(
      {
        position: "fixed",
        left: `${left}px`,
        bottom: `${HIDDEN_SAFE_BOTTOM}px`,
        top: "auto",
        width: `${width}px`,
        maxHeight: `${maxHeight}px`,
      },
      placement.size,
    );
  }
  const side = placement.desktopSide ?? chooseDesktopSide(target, placement);
  return desktopAnchoredStyle(target, rawRect, { ...placement, side });
}

function sendHorizontalPos(opts: {
  dockPlace: DockPlace;
  width: number;
  safe: SafeInsets;
  edge: number;
}): CSSProperties {
  const { dockPlace, width, safe, edge } = opts;
  if (dockPlace === "tc" || dockPlace === "bc") {
    return {
      left: `${Math.round((readViewportSize().width - width) / 2)}px`,
      right: "auto",
    };
  }
  if (dockPlace === "tl" || dockPlace === "bl" || dockPlace === "ml") {
    const rail = dockPlace === "ml" ? 54 : 0;
    return { left: `${edge + safe.left + rail}px`, right: "auto" };
  }
  const rail = dockPlace === "mr" ? 54 : 0;
  return { left: "auto", right: `${edge + safe.right + rail}px` };
}

export function sendPopoverStyle(options: {
  dockPlace: DockPlace;
  dockFolded: boolean;
  dockSafe?: SafeInsets;
  size?: SurfaceSize;
}): CSSProperties {
  const vp = readVisualViewport();
  if (vp.surfaceMode === "sheet") return {};
  const safe = options.dockSafe ?? readSafeInsets();
  const edge = dockEdgeMargin(vp.width);
  const width = options.size?.width ?? Math.min(360, vp.width - 24);
  const liveDock = readLiveDockMetrics(options.dockPlace);
  if (liveDock) {
    return fitFixedStyle(
      computeFreeDockAnchoredStyle({
        dock: liveDock,
        width,
        safe,
        viewport: { w: vp.width, h: vp.height },
      }),
      options.size,
    );
  }
  const side = dockSide(options.dockPlace);
  return fitFixedStyle(
    {
      position: "fixed",
      width: `${width}px`,
      maxHeight: "min(520px, calc(var(--vv-h, 100dvh) - 96px))",
      ...sendHorizontalPos({ dockPlace: options.dockPlace, width, safe, edge }),
      ...dockAnchoredVerticalPos({ side, safe, edge }),
    },
    options.size,
  );
}
