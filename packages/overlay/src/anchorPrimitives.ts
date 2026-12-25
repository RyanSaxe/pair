import { isElementVisible, isIgnoredElement } from "./lib/dom.ts";

/** Stable CSS selectors for anchored elements. */

export const nodeToElement = (node: Node): Element | null =>
  node instanceof Element ? node : node.parentElement;

export function safeQuerySelector(selector: string): Element | null {
  try {
    return document.querySelector(selector);
  } catch {
    return null;
  }
}

function isUniqueSelector(selector: string, element: Element): boolean {
  try {
    const matches = document.querySelectorAll(selector);
    return matches.length === 1 && matches[0] === element;
  } catch {
    return false;
  }
}

function segmentForElement(el: Element, parent: Element): string {
  const tag = el.tagName.toLowerCase();
  const siblings = Array.from(parent.children).filter(
    (c) => c.tagName === el.tagName,
  );
  return siblings.length > 1
    ? `${tag}:nth-of-type(${siblings.indexOf(el) + 1})`
    : tag;
}

function buildAncestorChain(element: Element): string {
  const parts: string[] = [];
  for (
    let cur: Element | null = element;
    cur && cur !== document.body && cur !== document.documentElement;
    cur = cur.parentElement
  ) {
    const parent = cur.parentElement;
    if (!parent) {
      parts.unshift(cur.tagName.toLowerCase());
      break;
    }
    parts.unshift(segmentForElement(cur, parent));
    if (parent.id) {
      const anchored = `#${CSS.escape(parent.id)} > ${parts.join(" > ")}`;
      if (isUniqueSelector(anchored, element)) return anchored;
    }
    if (parts.length >= 4 && isUniqueSelector(parts.join(" > "), element)) {
      return parts.join(" > ");
    }
  }
  return parts.join(" > ") || "body";
}

export function computeStableSelector(element: Element): string {
  if (element.id) {
    const byId = `#${CSS.escape(element.id)}`;
    if (isUniqueSelector(byId, element)) return byId;
  }
  const codeFile = element.getAttribute("data-code-file");
  if (codeFile) {
    const byFile = `[data-code-file="${codeFile.replaceAll('"', '\\"')}"]`;
    if (isUniqueSelector(byFile, element)) return byFile;
  }
  return buildAncestorChain(element);
}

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

const IGNORED_TAGS = new Set(["SCRIPT", "STYLE", "NOSCRIPT", "TEMPLATE"]);

const isSkipped = (el: Element): boolean =>
  IGNORED_TAGS.has(el.tagName) || isIgnoredElement(el);

interface TextIndex {
  epoch: number;
  nodes: Text[];
  offsets: number[];
  fullText: string;
}

let cacheEpoch = 0;

const textIndexCache = new WeakMap<Node, TextIndex>();

export function invalidateAnchorTextCache(): void {
  cacheEpoch += 1;
}

export function buildTextIndex(root: Node): TextIndex {
  const rootEl = nodeToElement(root);
  if (rootEl && isSkipped(rootEl)) {
    return { epoch: cacheEpoch, nodes: [], offsets: [], fullText: "" };
  }
  const walker = document.createTreeWalker(
    root,
    NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT,
    {
      acceptNode(node: Node): number {
        if (node instanceof Element) {
          return isSkipped(node)
            ? NodeFilter.FILTER_REJECT
            : NodeFilter.FILTER_SKIP;
        }
        return NodeFilter.FILTER_ACCEPT;
      },
    },
  );
  const nodes: Text[] = [];
  const offsets: number[] = [];
  const parts: string[] = [];
  let offset = 0;
  for (let cur = walker.nextNode(); cur; cur = walker.nextNode()) {
    if (cur instanceof Text && cur.data.length > 0) {
      nodes.push(cur);
      offsets.push(offset);
      parts.push(cur.data);
      offset += cur.data.length;
    }
  }
  return { epoch: cacheEpoch, nodes, offsets, fullText: parts.join("") };
}

export function getTextIndex(root: Node): TextIndex {
  const cached = textIndexCache.get(root);
  if (cached && cached.epoch === cacheEpoch) return cached;
  const index = buildTextIndex(root);
  textIndexCache.set(root, index);
  return index;
}

export function rangeOffsetsInIndex(
  index: TextIndex,
  range: Range,
): { startOffset: number; endOffset: number; quote: string } | null {
  let startOffset = -1;
  let endOffset = -1;
  let quote = "";
  for (const [i, node] of index.nodes.entries()) {
    if (!range.intersectsNode(node)) continue;
    const base = index.offsets[i] ?? 0;
    const s = node === range.startContainer ? range.startOffset : 0;
    const e = node === range.endContainer ? range.endOffset : node.data.length;
    if (e <= s) continue;
    if (startOffset === -1) startOffset = base + s;
    endOffset = base + e;
    quote += node.data.slice(s, e);
  }
  return startOffset === -1 || quote.trim() === ""
    ? null
    : { startOffset, endOffset, quote };
}

function findOffsetIndex(
  offsets: number[],
  pos: number,
  inclusive: boolean,
): number {
  let lo = 0;
  let hi = offsets.length - 1;
  let best = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    const off = offsets[mid];
    if (off === undefined) break;
    if (inclusive ? off <= pos : off < pos) {
      best = mid;
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }
  return best;
}

export function rangeFromTextOffsets(
  index: TextIndex,
  start: number,
  end: number,
): Range | null {
  if (start < 0 || end <= start || end > index.fullText.length) return null;
  const startIdx = findOffsetIndex(index.offsets, start, true);
  const endIdx = findOffsetIndex(index.offsets, end, false);
  const startNode = index.nodes[startIdx];
  const endNode = index.nodes[endIdx];
  const startBase = index.offsets[startIdx];
  const endBase = index.offsets[endIdx];
  if (
    !startNode ||
    !endNode ||
    startBase === undefined ||
    endBase === undefined
  ) {
    return null;
  }
  const range = document.createRange();
  range.setStart(startNode, start - startBase);
  range.setEnd(endNode, end - endBase);
  return range;
}
