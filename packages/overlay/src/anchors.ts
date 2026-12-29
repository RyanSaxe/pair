import {
  nodeToElement,
  computeStableSelector,
  safeQuerySelector,
  clipRectToAncestors,
  hasArea,
  type PlainRect,
  toPlainRect,
  unionDomRects,
  isDisclosed,
  buildTextIndex,
  getTextIndex,
  rangeOffsetsInIndex,
  rangeFromTextOffsets,
} from "./anchorPrimitives.ts";
import type { Anchor } from "@ryansaxe/pair-protocol/overlay-types";
import { isElementVisible } from "./lib/dom.ts";

export { clipRectToAncestors } from "./anchorPrimitives.ts";
export { computeStableSelector } from "./anchorPrimitives.ts";
export { invalidateAnchorTextCache } from "./anchorPrimitives.ts";

const FORMULA_SELECTOR =
  "[data-formula-tex], .pk-formula-stage, .pk-math, math";
const RENDERED_MATH_SELECTOR = "math, .pk-formula-stage, .pk-math";

function readBraceGroup(
  src: string,
  openIdx: number,
): { body: string; end: number } | null {
  if (src[openIdx] !== "{") return null;
  let depth = 0;
  for (let i = openIdx; i < src.length; i += 1) {
    if (src[i] === "\\") i += 1;
    else if (src[i] === "{") depth += 1;
    else if (src[i] === "}") {
      depth -= 1;
      if (depth === 0) return { body: src.slice(openIdx + 1, i), end: i + 1 };
    }
  }
  return null;
}

/** Drops the `\part{id}{body}` wrappers pages use to address a sub-formula. */
function stripFormulaPartWrappers(tex: string): string {
  let out = "";
  let i = 0;
  while (i < tex.length) {
    if (tex.startsWith("\\part{", i)) {
      const idGroup = readBraceGroup(tex, i + 5);
      const bodyGroup = idGroup ? readBraceGroup(tex, idGroup.end) : null;
      if (bodyGroup) {
        out += stripFormulaPartWrappers(bodyGroup.body);
        i = bodyGroup.end;
        continue;
      }
    }
    out += tex[i] ?? "";
    i += 1;
  }
  return out.trim();
}

function readFormulaTex(el: Element): string | null {
  const attrTex = el
    .closest("[data-formula-tex]")
    ?.getAttribute("data-formula-tex")
    ?.trim();
  const math = el.closest("math") ?? el.querySelector("math");
  const tex =
    attrTex ||
    math
      ?.querySelector('annotation[encoding="application/x-tex"]')
      ?.textContent?.trim();
  return tex ? stripFormulaPartWrappers(tex) : null;
}

/** The outer of two hosts when one contains the other, otherwise null. */
function commonHost(
  a: Element | null | undefined,
  b: Element | null | undefined,
): Element | null {
  if (!a || !b) return null;
  if (a.contains(b)) return a;
  return b.contains(a) ? b : null;
}

function formulaHostOf(node: Node): Element | null {
  const el = nodeToElement(node);
  return !el || el.closest("figcaption") ? null : el.closest(FORMULA_SELECTOR);
}

const findFormulaRangeHost = (range: Range): Element | null =>
  commonHost(
    formulaHostOf(range.startContainer),
    formulaHostOf(range.endContainer),
  );

export const isRangeInsideMath = (range: Range): boolean =>
  commonHost(
    nodeToElement(range.startContainer)?.closest(RENDERED_MATH_SELECTOR),
    nodeToElement(range.endContainer)?.closest(RENDERED_MATH_SELECTOR),
  ) !== null;

const closestFormula = (el: Element): Element | null =>
  el.closest(`${FORMULA_SELECTOR}, .pk-formula`);

function resolveFormulaAnchor(
  container: Element | null,
  quote: string,
): Range | null {
  const el = [
    ...(container ? [container] : []),
    ...document.querySelectorAll("[data-formula-tex], math"),
  ].find((candidate) => readFormulaTex(candidate) === quote);
  if (!el) return null;
  const range = document.createRange();
  range.selectNodeContents(
    el.tagName.toLowerCase() === "math" ? el : (el.querySelector("math") ?? el),
  );
  return range;
}

const collapseSpace = (text: string): string =>
  text.trim().replaceAll(/\s+/g, " ");

function collectRowSelectionParts(
  tr: Element,
  range: Range,
): { parts: string[]; count: number } {
  const parts: string[] = [];
  let count = 0;
  for (const cell of Array.from(tr.children)) {
    if (cell.tagName !== "TD" && cell.tagName !== "TH") continue;
    if (!range.intersectsNode(cell)) continue;
    count += 1;
    const extracted = rangeOffsetsInIndex(buildTextIndex(cell), range);
    const text = extracted ? collapseSpace(extracted.quote) : "";
    if (text) parts.push(text);
  }
  return { parts, count };
}

function extractTableSelectionQuote(range: Range): string | null {
  const table = nodeToElement(range.commonAncestorContainer)?.closest("table");
  if (!table) return null;
  const rows: string[] = [];
  let cellCount = 0;
  for (const tr of Array.from(table.querySelectorAll("tr"))) {
    const row = collectRowSelectionParts(tr, range);
    cellCount += row.count;
    if (row.parts.length > 0) rows.push(row.parts.join(" | "));
  }
  return cellCount >= 2 && rows.length > 0 ? rows.join("\n") : null;
}

function findTableForContainer(container: Element | null): Element | null {
  if (!container) return null;
  if (container.tagName === "TABLE") return container;
  return container.closest("table") ?? container.querySelector("table");
}

function buildRangeAcrossCells(first: Element, last: Element): Range | null {
  const firstNode = getTextIndex(first).nodes[0];
  const lastNode = getTextIndex(last).nodes.at(-1);
  if (!firstNode || !lastNode) return null;
  const range = document.createRange();
  range.setStart(firstNode, 0);
  range.setEnd(lastNode, lastNode.data.length);
  return range;
}

function splitTableQuoteTokens(quote: string): string[] {
  if (!quote.includes(" | ") && !quote.includes("\n")) return [];
  return quote
    .split("\n")
    .flatMap((row) => row.split(" | "))
    .map((part) => part.trim())
    .filter(Boolean);
}

function resolveMultiCellTableAnchor(
  container: Element | null,
  quote: string,
): Range | null {
  const tokens = splitTableQuoteTokens(quote);
  const table = tokens.length >= 2 ? findTableForContainer(container) : null;
  if (!table) return null;
  const cells = Array.from(table.querySelectorAll("td, th")).map((el) => ({
    el,
    text: collapseSpace(el.textContent ?? ""),
  }));
  for (let i = 0; i <= cells.length - tokens.length; i += 1) {
    if (!tokens.every((tok, j) => (cells[i + j]?.text ?? "").includes(tok))) {
      continue;
    }
    const first = cells[i]?.el;
    const last = cells[i + tokens.length - 1]?.el;
    if (first && last) return buildRangeAcrossCells(first, last);
  }
  return null;
}

function collectCellTextRects(cell: Element, range: Range): DOMRect[] {
  const walker = document.createTreeWalker(cell, NodeFilter.SHOW_TEXT);
  const subRects: DOMRect[] = [];
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    if (
      !(node instanceof Text) ||
      node.data.trim().length === 0 ||
      !range.intersectsNode(node)
    ) {
      continue;
    }
    const s = node === range.startContainer ? range.startOffset : 0;
    const e = node === range.endContainer ? range.endOffset : node.data.length;
    if (e <= s) continue;
    const sub = document.createRange();
    sub.setStart(node, s);
    sub.setEnd(node, e);
    subRects.push(...Array.from(sub.getClientRects()));
  }
  return subRects;
}

export function multiCellTableRects(range: Range): PlainRect[] | null {
  const table = nodeToElement(range.commonAncestorContainer)?.closest("table");
  if (!table) return null;
  const cells = Array.from(table.querySelectorAll("td, th")).filter((cell) =>
    range.intersectsNode(cell),
  );
  if (cells.length < 2) return null;
  const boxes = cells
    .map((cell) => {
      const merged = unionDomRects(collectCellTextRects(cell, range));
      return merged ? clipRectToAncestors(cell, merged, true) : null;
    })
    .filter(hasArea)
    .map(toPlainRect);
  return boxes.length > 0 ? boxes : null;
}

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
