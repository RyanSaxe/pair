/**
 * Document-anchored desktop popover placement with scroll-invariant layout
 * locking (preferring below when space below exceeds space above, with
 * adaptive wide-thread sizing and guaranteed height clamping), visual-viewport
 * bottom-anchored compact/touch placement, dock-anchored SendPopover placement,
 * hidden-anchor fallback clearance, dark-ink minimized chip positioning, and
 * clean MathML / multi-cell table / per-line text target geometry.
 */
import type { CSSProperties } from "react";
import type { Anchor } from "@ryansaxe/pair-protocol/overlay-types";
import type { PopoverTarget } from "./actions.ts";
import {
  clipRectToAncestors,
  isAnchorVisibleInDom,
  resolveAnchorElement,
  resolveAnchorRect,
  resolveTextAnchor,
} from "./anchors.ts";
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
import { isCompactViewport, readVisualBox } from "./viewport.ts";

export type DesktopPlacementSide = "above" | "below";

export interface PopoverPlacement {
  mobilePlaceAtTop: boolean;
  desktopSide?: DesktopPlacementSide;
  dockPlace?: DockPlace;
  dockFolded?: boolean;
  hasStatusPill?: boolean;
  currentRoute?: string;
  wide?: boolean;
  size?: SurfaceSize;
  sheetExpanded?: boolean;
}

export interface MinimizedChipLayoutOptions {
  dockPlace?: DockPlace;
  dockFolded?: boolean;
  hasStatusPill?: boolean;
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
const MIN_THREAD_CARD_HEIGHT = 320;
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
  const cap = Math.max(180, window.innerHeight - 96);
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
  const fitted = {
    ...style,
    left: fitInset(style.left, width, window.innerWidth),
    right: fitInset(style.right, width, window.innerWidth),
    top: fitInset(style.top, height, window.innerHeight),
    bottom: fitInset(style.bottom, height, window.innerHeight),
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

function unionDomRects(rects: readonly DOMRect[]): DOMRect | null {
  let left = Number.POSITIVE_INFINITY;
  let top = Number.POSITIVE_INFINITY;
  let right = Number.NEGATIVE_INFINITY;
  let bottom = Number.NEGATIVE_INFINITY;
  for (const r of rects) {
    if (r.width <= 0 || r.height <= 0) continue;
    left = Math.min(left, r.left);
    top = Math.min(top, r.top);
    right = Math.max(right, r.right);
    bottom = Math.max(bottom, r.bottom);
  }
  if (!Number.isFinite(left) || right <= left || bottom <= top) return null;
  return new DOMRect(left, top, right - left, bottom - top);
}

function toBoxRect(r: DOMRect): BoxRect {
  return { left: r.left, top: r.top, width: r.width, height: r.height };
}

function isRangeInsideMath(range: Range): boolean {
  const startEl =
    range.startContainer instanceof Element
      ? range.startContainer
      : range.startContainer.parentElement;
  const endEl =
    range.endContainer instanceof Element
      ? range.endContainer
      : range.endContainer.parentElement;
  const sm = startEl?.closest("math, .pk-formula-stage, .pk-math");
  const em = endEl?.closest("math, .pk-formula-stage, .pk-math");
  return Boolean(sm && em && (sm === em || sm.contains(em) || em.contains(sm)));
}

function collectCellTextRects(cell: Element, range: Range): DOMRect[] {
  const walker = document.createTreeWalker(cell, NodeFilter.SHOW_TEXT);
  const subRects: DOMRect[] = [];
  let node = walker.nextNode();
  while (node) {
    if (
      node instanceof Text &&
      node.data.trim().length > 0 &&
      range.intersectsNode(node)
    ) {
      const s = node === range.startContainer ? range.startOffset : 0;
      const e =
        node === range.endContainer ? range.endOffset : node.data.length;
      if (e > s) {
        const sub = document.createRange();
        sub.setStart(node, s);
        sub.setEnd(node, e);
        subRects.push(...Array.from(sub.getClientRects()));
      }
    }
    node = walker.nextNode();
  }
  return subRects;
}

function measureCellSelectionBox(cell: Element, range: Range): BoxRect | null {
  const merged = unionDomRects(collectCellTextRects(cell, range));
  if (!merged) return null;
  const clipped = clipRectToAncestors(cell, merged, true);
  return clipped && clipped.width >= 1 && clipped.height >= 1
    ? toBoxRect(clipped)
    : null;
}

function multiCellTableRects(range: Range): BoxRect[] | null {
  const common =
    range.commonAncestorContainer instanceof Element
      ? range.commonAncestorContainer
      : range.commonAncestorContainer.parentElement;
  const table = common?.closest("table");
  if (!table) return null;
  const cells = Array.from(table.querySelectorAll("td, th")).filter((cell) =>
    range.intersectsNode(cell),
  );
  if (cells.length < 2) return null;
  const boxes: BoxRect[] = [];
  for (const cell of cells) {
    const box = measureCellSelectionBox(cell, range);
    if (box) boxes.push(box);
  }
  return boxes.length > 0 ? boxes : null;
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
  const node = range.commonAncestorContainer;
  const containerEl =
    node instanceof Element ? node : (node.parentElement ?? null);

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

export function resolveTargetRect(
  target: PopoverTarget,
  currentRoute?: string,
): BoxRect | null {
  const anchor = anchorOfTarget(target);
  if (anchor.kind === "page") return null;
  if (currentRoute !== undefined && !anchorMatchesRoute(anchor, currentRoute)) {
    return null;
  }
  if (target.kind === "new") {
    const live = resolveAnchorRect(target.anchor);
    if (isNonEmptyRect(live)) return live;
    return isNonEmptyRect(target.rect) ? target.rect : null;
  }
  const live = resolveAnchorRect(anchor);
  return isNonEmptyRect(live) ? live : null;
}

export function isTargetAnchorHidden(
  target: PopoverTarget,
  currentRoute?: string,
): boolean {
  if (target.kind === "new") return false;
  const anchor = anchorOfTarget(target);
  if (anchor.kind === "page") return false;
  if (currentRoute !== undefined && !anchorMatchesRoute(anchor, currentRoute)) {
    return true;
  }
  return !isAnchorVisibleInDom(anchor);
}

export function resolveTargetLineRects(target: PopoverTarget): BoxRect[] {
  const anchor = anchorOfTarget(target);
  if (anchor.kind === "text") {
    const range = resolveTextAnchor(anchor);
    if (range) return clipRangeLineRects(range);
  } else {
    const lines = resolveAnchorLineRects(anchor);
    if (lines.length > 0) return lines;
    // Element exists in DOM but scrolled out of view: hide cleanly instead of
    // teleporting back to a stale viewport rect from click time.
    if (resolveAnchorElement(anchor) !== null) return [];
  }
  return target.kind === "new" &&
    target.rect.width > 0 &&
    target.rect.height > 0
    ? [target.rect]
    : [];
}

export function chooseDesktopSide(
  target: PopoverTarget,
  placement: Pick<PopoverPlacement, "currentRoute" | "size"> = {},
): DesktopPlacementSide {
  const rawRect = resolveTargetRect(target, placement.currentRoute);
  if (!rawRect) return "below";
  const estHeight = estimatePopoverHeight(target, placement.size);
  const minH = minCardHeight(target, placement.size);
  const maxBottom = Math.max(220, window.innerHeight - 76);
  const spaceAbove = Math.max(0, rawRect.top - 22);
  const spaceBelow = Math.max(
    0,
    maxBottom - (rawRect.top + rawRect.height + 10),
  );
  if (
    spaceBelow >= estHeight ||
    spaceBelow >= spaceAbove ||
    spaceAbove < minH
  ) {
    return "below";
  }
  return "above";
}

export function shouldFlipDesktopSide(
  target: PopoverTarget,
  lockedSide: DesktopPlacementSide,
  placement: Pick<PopoverPlacement, "currentRoute" | "size"> = {},
): boolean {
  if (lockedSide !== "above") return false;
  const rawRect = resolveTargetRect(target, placement.currentRoute);
  if (!rawRect) return false;
  const maxBottom = Math.max(220, window.innerHeight - 76);
  const spaceAbove = Math.max(0, rawRect.top - 22);
  const spaceBelow = Math.max(
    0,
    maxBottom - (rawRect.top + rawRect.height + 10),
  );
  return (
    spaceAbove < minCardHeight(target, placement.size) &&
    spaceBelow > spaceAbove
  );
}

export function initialMobilePlaceAtTop(target: PopoverTarget): boolean {
  const rawRect = resolveTargetRect(target);
  if (!rawRect) return false;
  const vp = readVisualBox();
  return rawRect.top + rawRect.height / 2 > vp.top + vp.height * 0.55;
}

function bottomDockClearance(
  dockFolded: boolean | undefined,
  isShortLandscape: boolean,
): number {
  if (isShortLandscape) return dockFolded ? 50 : 54;
  return dockFolded ? 70 : 78;
}

function mobileBottomPad(
  placement: PopoverPlacement,
  anchorHidden: boolean,
  safe: SafeInsets,
): number {
  const isShortLandscape = readVisualBox().height <= 460 && isCompactViewport();
  if (isShortLandscape && placement.sheetExpanded) return 12 + safe.bottom;
  if (anchorHidden) {
    return (isShortLandscape ? 54 : HIDDEN_SAFE_BOTTOM) + safe.bottom;
  }
  const dockPlace = placement.dockPlace ?? "mr";
  if (dockSide(dockPlace) === "bottom") {
    return (
      bottomDockClearance(placement.dockFolded, isShortLandscape) + safe.bottom
    );
  }
  return (placement.hasStatusPill ? 58 : 18) + safe.bottom;
}

export function resolveMobilePopoverBottomPad(
  placement: PopoverPlacement,
  anchorHidden: boolean,
): number {
  return mobileBottomPad(placement, anchorHidden, readSafeInsets());
}

function mobilePopoverStyle(
  placement: PopoverPlacement,
  anchorHidden: boolean,
): CSSProperties {
  const vp = readVisualBox();
  const safe = readSafeInsets();
  const width =
    placement.size?.width ?? Math.min(420, Math.max(240, vp.width - 24));
  const left = Math.round(vp.left + (vp.width - width) / 2);
  const bottomPad = vp.keyboardOpen
    ? 12
    : mobileBottomPad(placement, anchorHidden, safe);
  const maxHeight = Math.max(
    180,
    Math.round(vp.height - bottomPad - 12 - safe.top),
  );
  if (placement.mobilePlaceAtTop) {
    return {
      position: "fixed",
      left: `${left}px`,
      top: `${Math.round(vp.top + 12 + safe.top)}px`,
      bottom: "auto",
      width: `${width}px`,
      maxHeight: `${maxHeight}px`,
    };
  }
  const bottom = Math.max(
    12,
    Math.round(window.innerHeight - (vp.top + vp.height) + bottomPad),
  );
  return {
    position: "fixed",
    left: `${left}px`,
    top: "auto",
    bottom: `${bottom}px`,
    width: `${width}px`,
    maxHeight: `${maxHeight}px`,
  };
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
  const maxW = Math.max(260, window.innerWidth - 24);
  if (target.kind === "thread" && placement.wide) {
    return Math.min(540, maxW);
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
  const width = desktopPopoverWidth(target, placement);
  const clampedLeft = Math.min(
    Math.max(leftMargin, rawRect.left),
    Math.max(leftMargin, window.innerWidth - width - rightMargin),
    Math.max(VIEWPORT_PAD, window.innerWidth - width - VIEWPORT_PAD),
  );
  const docLeft = Math.round(clampedLeft + window.scrollX);
  const height = placement.size?.height;
  const heightStyle = height === undefined ? {} : { height: `${height}px` };
  const minH = minCardHeight(target, placement.size);
  const maxHCap = height ?? Math.max(180, window.innerHeight - 96);

  if (placement.side === "above") {
    const availAbove = Math.round(rawRect.top - 22);
    const maxHeight = Math.min(maxHCap, Math.max(minH, availAbove));
    const minBottomVp = Math.min(
      window.innerHeight - (height === undefined ? 76 : VIEWPORT_PAD),
      12 + maxHeight,
    );
    const bottomVp = Math.max(minBottomVp, rawRect.top - 10);
    const docBottomY = Math.round(bottomVp + window.scrollY);
    return {
      position: "absolute",
      left: `${docLeft}px`,
      top: "auto",
      bottom: `${-docBottomY}px`,
      width: `${width}px`,
      maxHeight: `${maxHeight}px`,
      ...heightStyle,
    };
  }

  const maxBottom = Math.max(220, window.innerHeight - 76);
  const vpTop = resolveBelowTop(target, rawRect, { maxBottom, minH });
  const docTop = Math.round(vpTop + window.scrollY);
  const maxHeight = Math.min(
    maxHCap,
    Math.max(minH, Math.round(maxBottom - vpTop)),
  );
  return {
    position: "absolute",
    left: `${docLeft}px`,
    top: `${docTop}px`,
    bottom: "auto",
    width: `${width}px`,
    maxHeight: `${maxHeight}px`,
    ...heightStyle,
  };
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
    const top = Math.max(
      opts.edge + opts.safe.top,
      Math.round(window.innerHeight * 0.28),
    );
    return { top: `${top}px`, bottom: "auto" };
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
  const safe = readSafeInsets();
  const edge = dockEdgeMargin(window.innerWidth);
  const dockPlace = placement.dockPlace ?? "mr";
  const side = dockSide(dockPlace);
  const width = desktopPopoverWidth(target, placement);
  const extraClear = placement.hasStatusPill ? 40 : 0;
  return {
    position: "fixed",
    width: `${width}px`,
    maxHeight: "min(520px, calc(100vh - 104px))",
    ...sendHorizontalPos({ dockPlace, width, safe, edge }),
    ...dockAnchoredVerticalPos({ side, safe, edge, extraClear }),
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
  minimized: boolean;
  wide: boolean;
  mobilePlaceAtTop: boolean;
  dockPlace?: DockPlace;
  dockFolded?: boolean;
  hasStatusPill?: boolean;
  currentRoute?: string;
  size?: SurfaceSize;
  sheetExpanded?: boolean;
}

function buildDesktopFingerprint(input: LockedLayoutInput): string {
  return [
    input.idKey,
    input.minimized ? 1 : 0,
    input.wide ? 1 : 0,
    input.dockPlace ?? "",
    input.dockFolded ? 1 : 0,
    window.innerWidth,
    window.innerHeight,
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
  const anchorRect = resolveTargetRect(input.target, input.currentRoute);
  if (isCompactViewport() || !anchorRect) {
    return {
      style: popoverStyle(input.target, {
        mobilePlaceAtTop: input.mobilePlaceAtTop,
        dockPlace: input.dockPlace,
        dockFolded: input.dockFolded,
        hasStatusPill: input.hasStatusPill,
        currentRoute: input.currentRoute,
        wide: input.wide,
        size: input.size,
        sheetExpanded: input.sheetExpanded,
      }),
      nextLocked: prev,
    };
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
  const style = popoverStyle(input.target, {
    mobilePlaceAtTop: input.mobilePlaceAtTop,
    desktopSide: side,
    dockPlace: input.dockPlace,
    dockFolded: input.dockFolded,
    hasStatusPill: input.hasStatusPill,
    currentRoute: input.currentRoute,
    wide: input.wide,
    size: input.size,
  });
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
  const rawRect = resolveTargetRect(target, placement.currentRoute);
  if (isCompactViewport()) {
    return fitFixedStyle(
      mobilePopoverStyle(placement, rawRect === null),
      placement.size,
    );
  }
  if (anchorOfTarget(target).kind === "page") {
    return fitFixedStyle(
      pageDockAnchoredStyle(target, placement),
      placement.size,
    );
  }
  if (!rawRect) {
    const width = desktopPopoverWidth(target, placement);
    const left = Math.round(Math.max(12, (window.innerWidth - width) / 2));
    const maxHeight = Math.max(
      minCardHeight(target),
      window.innerHeight - HIDDEN_SAFE_BOTTOM - 16,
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
      left: `${Math.round((window.innerWidth - width) / 2)}px`,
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

function compactSendPopoverStyle(options: {
  dockFolded: boolean;
  safe: SafeInsets;
  edge: number;
  sheetExpanded?: boolean;
}): CSSProperties {
  const vp = readVisualBox();
  const isShortLandscape = vp.height <= 460 && vp.width > 500;
  let dockClear = 64;
  if (isShortLandscape && options.sheetExpanded) dockClear = 0;
  else if (options.dockFolded) dockClear = 56;
  else if (isShortLandscape) dockClear = 54;
  const kbOffset = Math.max(
    0,
    Math.round(window.innerHeight - (vp.top + vp.height)),
  );
  const bottom = vp.keyboardOpen
    ? kbOffset + 10
    : options.edge + options.safe.bottom + dockClear;
  const topInset = 10 + options.safe.top;
  const availH = Math.max(
    180,
    Math.round(vp.height - (bottom - kbOffset) - topInset),
  );
  if (isShortLandscape) {
    const width = Math.min(440, Math.max(280, Math.round(vp.width - 24)));
    const left = Math.round(vp.left + (vp.width - width) / 2);
    return {
      position: "fixed",
      left: `${left}px`,
      right: "auto",
      top: "auto",
      bottom: `${bottom}px`,
      width: `${width}px`,
      maxHeight: `${availH}px`,
    };
  }
  return {
    position: "fixed",
    left: "10px",
    right: "10px",
    top: "auto",
    bottom: `${bottom}px`,
    width: "auto",
    maxHeight: `${Math.min(Math.round(vp.height * 0.72), availH)}px`,
  };
}

export function resolveCompactSendBottomPad(dockFolded: boolean): number {
  const safe = readSafeInsets();
  const edge = dockEdgeMargin(window.innerWidth);
  const vp = readVisualBox();
  const isShortLandscape = vp.height <= 460 && vp.width > 500;
  let dockClear = 64;
  if (dockFolded) dockClear = 56;
  else if (isShortLandscape) dockClear = 54;
  return edge + safe.bottom + dockClear;
}

export function sendPopoverStyle(options: {
  dockPlace: DockPlace;
  dockFolded: boolean;
  size?: SurfaceSize;
  sheetExpanded?: boolean;
}): CSSProperties {
  const safe = readSafeInsets();
  const edge = dockEdgeMargin(window.innerWidth);
  if (isCompactViewport()) {
    return fitFixedStyle(
      compactSendPopoverStyle({
        dockFolded: options.dockFolded,
        safe,
        edge,
        sheetExpanded: options.sheetExpanded,
      }),
      options.size,
    );
  }
  const width = options.size?.width ?? Math.min(360, window.innerWidth - 24);
  const side = dockSide(options.dockPlace);
  return fitFixedStyle(
    {
      position: "fixed",
      width: `${width}px`,
      maxHeight: "min(520px, calc(100dvh - 96px))",
      ...sendHorizontalPos({ dockPlace: options.dockPlace, width, safe, edge }),
      ...dockAnchoredVerticalPos({ side, safe, edge }),
    },
    options.size,
  );
}

function compactMinimizedBottom(
  options: MinimizedChipLayoutOptions,
  safe: SafeInsets,
  edge: number,
): number {
  const dockPlace = options.dockPlace ?? "mr";
  if (dockSide(dockPlace) === "bottom") {
    const dockClear = options.dockFolded ? 56 : 62;
    const pillClear = options.hasStatusPill ? 46 : 0;
    return edge + safe.bottom + dockClear + pillClear;
  }
  if (options.hasStatusPill && (dockPlace === "mr" || dockPlace === "ml")) {
    return edge + safe.bottom + 54;
  }
  return edge + safe.bottom;
}

function desktopMinimizedChipStyle(
  options: MinimizedChipLayoutOptions,
  safe: SafeInsets,
  edge: number,
): CSSProperties {
  const dockPlace = options.dockPlace ?? "mr";
  const baseBottom = edge + safe.bottom;
  if (dockPlace === "bc") {
    const dockClear = options.dockFolded ? 40 : 50;
    const pillClear = options.hasStatusPill ? 40 : 0;
    return {
      position: "fixed",
      left: "50%",
      top: "auto",
      bottom: `${baseBottom + dockClear + pillClear}px`,
      translate: "-50% 0",
    };
  }
  const maxWidth = options.hasStatusPill
    ? "min(364px, calc(50vw - 24px))"
    : "min(364px, calc(100vw - 28px))";
  if (dockPlace === "ml" || dockPlace === "bl") {
    return {
      position: "fixed",
      right: `${edge + safe.right}px`,
      top: "auto",
      bottom: `${baseBottom}px`,
      maxWidth,
    };
  }
  return {
    position: "fixed",
    left: `${edge + safe.left}px`,
    top: "auto",
    bottom: `${baseBottom}px`,
    maxWidth,
  };
}

export function minimizedChipStyle(
  options: MinimizedChipLayoutOptions = {},
): CSSProperties {
  const vp = readVisualBox();
  const safe = readSafeInsets();
  const edge = dockEdgeMargin(vp.width);
  if (isCompactViewport()) {
    const keyboardOffset = Math.max(
      0,
      window.innerHeight - (vp.top + vp.height),
    );
    const bottom = vp.keyboardOpen
      ? keyboardOffset + 12
      : compactMinimizedBottom(options, safe, edge);
    return {
      position: "fixed",
      left: "50%",
      top: "auto",
      bottom: `${Math.round(bottom)}px`,
      translate: "-50% 0",
      maxWidth: `min(364px, calc(100vw - ${edge * 2 + safe.left + safe.right}px))`,
    };
  }
  return desktopMinimizedChipStyle(options, safe, edge);
}
