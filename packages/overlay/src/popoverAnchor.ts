/** Where a popover's target sits on the page, clipped to what is visible. */
import type { Anchor } from "@ryansaxe/pair-protocol/overlay-types";
import {
  clipRectToAncestors,
  hasArea,
  toPlainRect,
  unionDomRects,
} from "./anchorClip.ts";
import {
  isAnchorVisibleInDom,
  resolveAnchorRect,
  resolveTextAnchor,
} from "./anchors.ts";
import { nodeToElement } from "./anchorSelector.ts";
import { isRangeInsideMath } from "./formulaAnchors.ts";
import { splitCodeViewRanges } from "./highlights.ts";
import { anchorMatchesRoute } from "./route.ts";
import type { PopoverTarget } from "./store/reviewHelpers.ts";
import { multiCellTableRects } from "./tableAnchors.ts";
import type { BoxRect } from "./targeting/domTarget.ts";

const isNonEmptyRect = (rect: BoxRect | null): rect is BoxRect =>
  rect !== null && (rect.width > 0 || rect.height > 0);

export const anchorOfTarget = (target: PopoverTarget): Anchor => {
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
