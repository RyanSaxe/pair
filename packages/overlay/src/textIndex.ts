/**
 * Flattens a subtree's visible text once per content epoch, and converts
 * between text offsets and DOM ranges.
 */
import { nodeToElement } from "./anchorSelector.ts";
import { isIgnoredElement } from "./lib/dom.ts";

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
