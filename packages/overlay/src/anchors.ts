/**
 * W3C TextQuoteSelector capture and resolution (with LaTeX and multi-cell table
 * quoting), anchor geometry, and human-readable anchor labels.
 */
import type { Anchor } from "@ryansaxe/pair-protocol/overlay-types";
import {
  clipRectToAncestors,
  hasArea,
  isDisclosed,
  type PlainRect,
  toPlainRect,
} from "./anchorClip.ts";
import {
  computeStableSelector,
  nodeToElement,
  safeQuerySelector,
} from "./anchorSelector.ts";
import {
  closestFormula,
  findFormulaRangeHost,
  readFormulaTex,
  resolveFormulaAnchor,
} from "./formulaAnchors.ts";
import { isElementVisible } from "./lib/dom.ts";
import {
  extractTableSelectionQuote,
  resolveMultiCellTableAnchor,
} from "./tableAnchors.ts";
import {
  buildTextIndex,
  getTextIndex,
  rangeFromTextOffsets,
  rangeOffsetsInIndex,
} from "./textIndex.ts";

export { clipRectToAncestors } from "./anchorClip.ts";
export { computeStableSelector } from "./anchorSelector.ts";
export { invalidateAnchorTextCache } from "./textIndex.ts";

export type TextAnchor = Extract<Anchor, { kind: "text" }>;

const CONTEXT_LEN = 32;

export function formatAnchorLabel(anchor: Anchor, includeLine = false): string {
  if (anchor.kind === "text") {
    const quoted = `“${anchor.quote.trim()}”`;
    return includeLine && anchor.line ? `L${anchor.line} · ${quoted}` : quoted;
  }
  if (anchor.kind === "page") return "General";
  if (anchor.kind === "element") return anchor.label || "Block";
  return anchor.label || "Region";
}

function findAnchorContainer(node: Node): Element {
  const start = nodeToElement(node) ?? document.body;
  return (
    start.closest("figcaption") ??
    start.closest("[data-code-file]") ??
    closestFormula(start) ??
    start.closest(
      "[data-pair-tab-id], table, article, section, pre, blockquote, p, li, td, th, h1, h2, h3, h4, main, [id]",
    ) ??
    document.body
  );
}

function findCodeLine(node: Node): number | undefined {
  const raw = nodeToElement(node)
    ?.closest("[data-code-line]")
    ?.getAttribute("data-code-line");
  const parsed = raw ? Number(raw) : Number.NaN;
  return Number.isInteger(parsed) && parsed > 0 ? parsed : undefined;
}

export function captureTextAnchor(range: Range): TextAnchor | null {
  const formulaHost = findFormulaRangeHost(range);
  const formulaTex = formulaHost ? readFormulaTex(formulaHost) : null;
  if (formulaHost && formulaTex) {
    return {
      kind: "text",
      quote: formulaTex,
      prefix: "",
      suffix: "",
      occurrence: 0,
      selector: computeStableSelector(formulaHost),
      scrollY: Math.max(0, Math.round(window.scrollY)),
    };
  }
  const container = findAnchorContainer(range.commonAncestorContainer);
  const index = buildTextIndex(container);
  const extracted = rangeOffsetsInIndex(index, range);
  if (!extracted) return null;
  const quote = extractTableSelectionQuote(range) ?? extracted.quote;
  let occurrence = 0;
  for (
    let pos = index.fullText.indexOf(quote);
    pos !== -1 && pos < extracted.startOffset;
    pos = index.fullText.indexOf(quote, pos + 1)
  ) {
    occurrence += 1;
  }
  return {
    kind: "text",
    quote,
    prefix: index.fullText.slice(
      Math.max(0, extracted.startOffset - CONTEXT_LEN),
      extracted.startOffset,
    ),
    suffix: index.fullText.slice(
      extracted.endOffset,
      extracted.endOffset + CONTEXT_LEN,
    ),
    occurrence,
    selector: computeStableSelector(container),
    line: findCodeLine(range.startContainer),
    scrollY: Math.max(0, Math.round(window.scrollY)),
  };
}

function scoreMatch(
  fullText: string,
  index: number,
  anchor: TextAnchor,
): number {
  let score = 0;
  if (anchor.prefix) {
    const before = fullText.slice(
      Math.max(0, index - anchor.prefix.length),
      index,
    );
    if (before === anchor.prefix) score += 4;
    else if (before.endsWith(anchor.prefix.slice(-8))) score += 2;
  }
  if (anchor.suffix) {
    const end = index + anchor.quote.length;
    const after = fullText.slice(end, end + anchor.suffix.length);
    if (after === anchor.suffix) score += 4;
    else if (after.startsWith(anchor.suffix.slice(0, 8))) score += 2;
  }
  return score;
}

function findBestQuoteIndex(fullText: string, anchor: TextAnchor): number {
  const indices: number[] = [];
  for (
    let pos = fullText.indexOf(anchor.quote);
    pos !== -1;
    pos = fullText.indexOf(anchor.quote, pos + 1)
  ) {
    indices.push(pos);
  }
  if (indices.length <= 1) return indices[0] ?? -1;
  let bestIndex = indices[anchor.occurrence] ?? indices[0] ?? -1;
  let bestScore = -1;
  for (const [i, idx] of indices.entries()) {
    const score =
      scoreMatch(fullText, idx, anchor) + (i === anchor.occurrence ? 1 : 0);
    if (score > bestScore) {
      bestScore = score;
      bestIndex = idx;
    }
  }
  return bestIndex;
}

export function resolveTextAnchor(anchor: TextAnchor): Range | null {
  const container = safeQuerySelector(anchor.selector);
  for (const root of container ? [container, document.body] : [document.body]) {
    const index = getTextIndex(root);
    const idx = findBestQuoteIndex(index.fullText, anchor);
    if (idx !== -1) {
      const range = rangeFromTextOffsets(index, idx, idx + anchor.quote.length);
      if (range) return range;
    }
  }
  return (
    resolveMultiCellTableAnchor(container, anchor.quote) ??
    resolveFormulaAnchor(container, anchor.quote)
  );
}

function resolveRegionAnchorRect(
  anchor: Extract<Anchor, { kind: "region" }>,
): { el: Element; rawRect: DOMRect } | null {
  const host = safeQuerySelector(anchor.hostSelector);
  if (!host) return null;
  const hr = host.getBoundingClientRect();
  if (hr.width === 0 && hr.height === 0) return null;
  const { relBox } = anchor;
  return {
    el: host,
    rawRect: new DOMRect(
      hr.left + relBox.x * hr.width,
      typeof relBox.offsetY === "number"
        ? hr.top + relBox.offsetY
        : hr.top + relBox.y * hr.height,
      relBox.w * hr.width,
      typeof relBox.pxHeight === "number"
        ? relBox.pxHeight
        : relBox.h * hr.height,
    ),
  };
}

function resolveRawAnchor(
  anchor: Anchor,
): { el: Element | null; rawRect: DOMRect } | null {
  if (anchor.kind === "page") return null;
  if (anchor.kind === "text") {
    const range = resolveTextAnchor(anchor);
    return range
      ? {
          el: nodeToElement(range.commonAncestorContainer),
          rawRect: range.getBoundingClientRect(),
        }
      : null;
  }
  if (anchor.kind === "element") {
    const el = safeQuerySelector(anchor.selector);
    return el ? { el, rawRect: el.getBoundingClientRect() } : null;
  }
  return resolveRegionAnchorRect(anchor);
}

export function resolveUnclippedAnchorGeometry(
  anchor: Anchor,
): { el: Element | null; rect: DOMRect } | null {
  const raw = resolveRawAnchor(anchor);
  if (!raw || !hasArea(raw.rawRect)) return null;
  if (raw.el && !isDisclosed(raw.el)) return null;
  return { el: raw.el, rect: raw.rawRect };
}

export const isAnchorVisibleInDom = (anchor: Anchor): boolean =>
  resolveUnclippedAnchorGeometry(anchor) !== null;

export function resolveAnchorGeometry(
  anchor: Anchor,
): { el: Element | null; rect: DOMRect; rawRect: DOMRect } | null {
  const raw = resolveRawAnchor(anchor);
  if (!raw || !hasArea(raw.rawRect)) return null;
  if (raw.el && !isElementVisible(raw.el)) return null;
  const rect = clipRectToAncestors(
    raw.el,
    raw.rawRect,
    anchor.kind !== "element",
  );
  return rect ? { ...raw, rect } : null;
}

export const resolveAnchorRect = (anchor: Anchor): DOMRect | null =>
  resolveAnchorGeometry(anchor)?.rect ?? null;

export function measureSelectorBox(selector: string): PlainRect {
  const el = safeQuerySelector(selector);
  const clipped = el
    ? clipRectToAncestors(el, el.getBoundingClientRect())
    : null;
  return clipped
    ? toPlainRect(clipped)
    : { left: 24, top: 24, width: 100, height: 32 };
}
