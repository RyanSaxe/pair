/** Clipping anchor boxes to what their scrolling ancestors actually show. */
import { isElementVisible } from "./lib/dom.ts";

const CLIPPING_OVERFLOW = new Set(["hidden", "clip", "auto", "scroll"]);

export interface PlainRect {
  readonly left: number;
  readonly top: number;
  readonly width: number;
  readonly height: number;
}

export const toPlainRect = (r: DOMRect): PlainRect => ({
  left: r.left,
  top: r.top,
  width: r.width,
  height: r.height,
});

export const hasArea = (r: DOMRect | null): r is DOMRect =>
  r !== null && r.width >= 1 && r.height >= 1;

function readClipAxes(el: Element) {
  const cs = window.getComputedStyle(el);
  return {
    clipX: CLIPPING_OVERFLOW.has(cs.overflowX),
    clipY: CLIPPING_OVERFLOW.has(cs.overflowY),
    isInline: cs.display === "inline",
  };
}

/** Walks from `el` up to, but not including, the page body. */
function* ancestorsWithinBody(el: Element | null): Generator<Element> {
  for (
    let cur = el;
    cur && cur !== document.body && cur !== document.documentElement;
    cur = cur.parentElement
  ) {
    yield cur;
  }
}

function startClipElement(
  el: Element | null,
  rect: DOMRect,
  includeSelf: boolean,
): Element | null {
  if (!el || includeSelf) return el;
  const er = el.getBoundingClientRect();
  const sameBox = (["left", "top", "right", "bottom"] as const).every(
    (side) => Math.abs(er[side] - rect[side]) <= 1,
  );
  return sameBox ? el.parentElement : el;
}

function intersectWithAncestor(rect: DOMRect, cur: Element): DOMRect {
  const { clipX, clipY, isInline } = readClipAxes(cur);
  if (!clipX && !clipY) return rect;
  const outer = cur.getBoundingClientRect();
  const box =
    cur instanceof HTMLElement && !isInline
      ? new DOMRect(
          outer.left + cur.clientLeft,
          outer.top + cur.clientTop,
          cur.clientWidth,
          cur.clientHeight,
        )
      : outer;
  const left = clipX ? Math.max(rect.left, box.left) : rect.left;
  const right = clipX ? Math.min(rect.right, box.right) : rect.right;
  const top = clipY ? Math.max(rect.top, box.top) : rect.top;
  const bottom = clipY ? Math.min(rect.bottom, box.bottom) : rect.bottom;
  return new DOMRect(
    left,
    top,
    Math.max(0, right - left),
    Math.max(0, bottom - top),
  );
}

export function clipRectToAncestors(
  el: Element | null,
  rect: DOMRect,
  includeSelf = false,
): DOMRect | null {
  let bounds = rect;
  for (const cur of ancestorsWithinBody(
    startClipElement(el, rect, includeSelf),
  )) {
    const next = intersectWithAncestor(bounds, cur);
    if (next !== bounds && !hasArea(next)) return null;
    bounds = next;
  }
  return bounds;
}

function isCollapsedClipBox(el: Element): boolean {
  const { clipX, clipY } = readClipAxes(el);
  if (!clipX && !clipY) return false;
  const box = el.getBoundingClientRect();
  return (clipX && box.width < 1) || (clipY && box.height < 1);
}

const isHiddenByDetails = (el: Element): boolean =>
  el.parentElement?.tagName === "DETAILS" &&
  !el.parentElement.hasAttribute("open") &&
  el.tagName !== "SUMMARY";

/** Whether `el` renders, with no closed disclosure hiding it. */
export const isDisclosed = (el: Element): boolean =>
  isElementVisible(el) &&
  !Array.from(ancestorsWithinBody(el)).some(
    (cur) => isHiddenByDetails(cur) || isCollapsedClipBox(cur),
  );

export function unionDomRects(rects: readonly DOMRect[]): DOMRect | null {
  const solid = rects.filter((r) => r.width > 0 && r.height > 0);
  if (solid.length === 0) return null;
  const left = Math.min(...solid.map((r) => r.left));
  const top = Math.min(...solid.map((r) => r.top));
  const right = Math.max(...solid.map((r) => r.right));
  const bottom = Math.max(...solid.map((r) => r.bottom));
  return new DOMRect(left, top, right - left, bottom - top);
}
