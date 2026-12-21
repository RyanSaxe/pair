/**
 * W3C TextQuoteSelector capture (with MathML LaTeX and multi-cell table
 * quoting), cached resolution with subtree-pruned text indexing, cache
 * invalidation, DOM visibility + overflow-clipped ancestor geometry lookup
 * (clipRectToAncestors / resolveAnchorGeometry), and human-readable anchor
 * label formatting without mutating the artifact DOM.
 */
import type { Anchor } from "@ryansaxe/pair-protocol/overlay-types";
import { isIgnoredElement } from "./chromeIgnore.ts";
import { isElementVisible } from "./sticky.ts";

const CONTEXT_LEN = 32;

export type TextAnchor = Extract<Anchor, { kind: "text" }>;

function escapeCssIdent(value: string): string {
  if (typeof CSS !== "undefined" && typeof CSS.escape === "function") {
    return CSS.escape(value);
  }
  return value.replaceAll(/([^\w-])/g, "\\$1");
}

function segmentForElement(el: Element, parent: Element): string {
  const tag = el.tagName.toLowerCase();
  const siblings = Array.from(parent.children).filter(
    (child) => child.tagName === el.tagName,
  );
  const index = siblings.indexOf(el) + 1;
  return siblings.length > 1 ? `${tag}:nth-of-type(${index})` : tag;
}

function isUniqueSelector(selector: string, element: Element): boolean {
  try {
    const matches = document.querySelectorAll(selector);
    return matches.length === 1 && matches[0] === element;
  } catch {
    return false;
  }
}

function buildAncestorChain(element: Element): string {
  const parts: string[] = [];
  let cur: Element | null = element;
  while (cur && cur !== document.body && cur !== document.documentElement) {
    const parent: Element | null = cur.parentElement;
    if (!parent) {
      parts.unshift(cur.tagName.toLowerCase());
      break;
    }
    parts.unshift(segmentForElement(cur, parent));
    if (parent.id) {
      const anchored = `#${escapeCssIdent(parent.id)} > ${parts.join(" > ")}`;
      if (isUniqueSelector(anchored, element)) return anchored;
    }
    if (parts.length >= 4) {
      const candidate = parts.join(" > ");
      if (isUniqueSelector(candidate, element)) return candidate;
    }
    cur = parent;
  }
  return parts.join(" > ") || "body";
}

export function computeStableSelector(element: Element): string {
  if (element.id) {
    const byId = `#${escapeCssIdent(element.id)}`;
    if (isUniqueSelector(byId, element)) return byId;
  }
  const codeFile = element.getAttribute("data-code-file");
  if (codeFile) {
    const byFile = `[data-code-file="${codeFile.replaceAll('"', '\\"')}"]`;
    if (isUniqueSelector(byFile, element)) return byFile;
  }
  return buildAncestorChain(element);
}

export function formatAnchorLabel(anchor: Anchor, includeLine = false): string {
  if (anchor.kind === "text") {
    const quoted = `“${anchor.quote.trim()}”`;
    return includeLine && anchor.line ? `L${anchor.line} · ${quoted}` : quoted;
  }
  if (anchor.kind === "page") return "General";
  if (anchor.kind === "element") return anchor.label || "Block";
  return anchor.label || "Region";
}

function nodeToElement(node: Node): Element | null {
  if (node instanceof Element) return node;
  return node.parentElement;
}

function findAnchorContainer(node: Node): Element {
  const start = nodeToElement(node) ?? document.body;
  const figcaption = start.closest("figcaption");
  if (figcaption) return figcaption;
  const codeBlock = start.closest("[data-code-file]");
  if (codeBlock) return codeBlock;
  const formula = start.closest(
    "[data-formula-tex], .pk-formula-stage, .pk-formula, .pk-math, math",
  );
  if (formula) return formula;
  const block = start.closest(
    "[data-pair-tab-id], table, article, section, pre, blockquote, p, li, td, th, h1, h2, h3, h4, main, [id]",
  );
  return block ?? document.body;
}

function readBraceGroup(
  src: string,
  openIdx: number,
): { body: string; end: number } | null {
  if (src[openIdx] !== "{") return null;
  let depth = 0;
  for (let i = openIdx; i < src.length; i += 1) {
    const ch = src[i];
    if (ch === "\\" && i + 1 < src.length) {
      i += 1;
      continue;
    }
    if (ch === "{") depth += 1;
    else if (ch === "}") {
      depth -= 1;
      if (depth === 0) {
        return { body: src.slice(openIdx + 1, i), end: i + 1 };
      }
    }
  }
  return null;
}

export function stripFormulaPartWrappers(tex: string): string {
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

function extractFormulaTexFromElement(el: Element): string | null {
  const attrHost = el.closest("[data-formula-tex]");
  const attrTex = attrHost?.getAttribute("data-formula-tex")?.trim();
  if (attrTex) return stripFormulaPartWrappers(attrTex);
  const mathEl = el.closest("math") ?? el.querySelector("math");
  const ann = mathEl
    ?.querySelector('annotation[encoding="application/x-tex"]')
    ?.textContent?.trim();
  if (ann) return stripFormulaPartWrappers(ann);
  return null;
}

function formulaHostForNode(node: Node): Element | null {
  const el = nodeToElement(node);
  if (!el || el.closest("figcaption")) return null;
  return el.closest("[data-formula-tex], .pk-formula-stage, .pk-math, math");
}

function findFormulaRangeHost(range: Range): Element | null {
  const startMath = formulaHostForNode(range.startContainer);
  const endMath = formulaHostForNode(range.endContainer);
  if (!startMath || !endMath) return null;
  if (startMath === endMath || startMath.contains(endMath)) return startMath;
  return endMath.contains(startMath) ? endMath : null;
}

function extractSelectedTextInElement(el: Element, range: Range): string {
  const index = buildTextIndex(el);
  const extracted = rangeOffsetsInIndex(index, range);
  return extracted ? extracted.quote.trim().replaceAll(/\s+/g, " ") : "";
}

export function extractTableSelectionQuote(range: Range): string | null {
  const commonEl = nodeToElement(range.commonAncestorContainer);
  const table = commonEl?.closest("table");
  if (!table) return null;
  const rows: string[] = [];
  let cellCount = 0;
  for (const tr of Array.from(table.querySelectorAll("tr"))) {
    const cells = Array.from(tr.children).filter(
      (c) => c.tagName === "TD" || c.tagName === "TH",
    );
    const rowParts: string[] = [];
    for (const cell of cells) {
      if (!range.intersectsNode(cell)) continue;
      cellCount += 1;
      const text = extractSelectedTextInElement(cell, range);
      if (text) rowParts.push(text);
    }
    if (rowParts.length > 0) rows.push(rowParts.join(" | "));
  }
  return cellCount >= 2 && rows.length > 0 ? rows.join("\n") : null;
}

function findCodeLine(node: Node): number | undefined {
  const el = nodeToElement(node);
  const raw = el?.closest("[data-code-line]")?.getAttribute("data-code-line");
  if (!raw) return undefined;
  const parsed = Number(raw);
  return Number.isInteger(parsed) && parsed > 0 ? parsed : undefined;
}

const IGNORED_TAGS = new Set(["SCRIPT", "STYLE", "NOSCRIPT", "TEMPLATE"]);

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

function buildTextIndex(root: Node): TextIndex {
  const rootEl = nodeToElement(root);
  if (
    rootEl &&
    (IGNORED_TAGS.has(rootEl.tagName) || isIgnoredElement(rootEl))
  ) {
    return { epoch: cacheEpoch, nodes: [], offsets: [], fullText: "" };
  }
  const walker = document.createTreeWalker(
    root,
    NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT,
    {
      acceptNode(node: Node): number {
        if (node instanceof Element) {
          const ignored =
            isIgnoredElement(node) || IGNORED_TAGS.has(node.tagName);
          return ignored ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_SKIP;
        }
        return NodeFilter.FILTER_ACCEPT;
      },
    },
  );
  const nodes: Text[] = [];
  const offsets: number[] = [];
  const parts: string[] = [];
  let offset = 0;
  let current = walker.nextNode();
  while (current) {
    if (current instanceof Text && current.data.length > 0) {
      nodes.push(current);
      offsets.push(offset);
      parts.push(current.data);
      offset += current.data.length;
    }
    current = walker.nextNode();
  }
  return {
    epoch: cacheEpoch,
    nodes,
    offsets,
    fullText: parts.join(""),
  };
}

function getTextIndex(root: Node): TextIndex {
  const cached = textIndexCache.get(root);
  if (cached && cached.epoch === cacheEpoch) return cached;
  const index = buildTextIndex(root);
  textIndexCache.set(root, index);
  return index;
}

function rangeOffsetsInIndex(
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
  if (startOffset === -1 || quote.trim() === "") return null;
  return { startOffset, endOffset, quote };
}

export function captureTextAnchor(range: Range): TextAnchor | null {
  const formulaHost = findFormulaRangeHost(range);
  const formulaTex = formulaHost
    ? extractFormulaTexFromElement(formulaHost)
    : null;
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

  const tableQuote = extractTableSelectionQuote(range);
  const container = findAnchorContainer(range.commonAncestorContainer);
  const index = buildTextIndex(container);
  const extracted = rangeOffsetsInIndex(index, range);
  if (!extracted) return null;

  const { fullText } = index;
  const { startOffset, endOffset } = extracted;
  const quote = tableQuote ?? extracted.quote;

  let occurrence = 0;
  let cursor = fullText.indexOf(quote);
  while (cursor !== -1 && cursor < startOffset) {
    occurrence += 1;
    cursor = fullText.indexOf(quote, cursor + 1);
  }

  return {
    kind: "text",
    quote,
    prefix: fullText.slice(Math.max(0, startOffset - CONTEXT_LEN), startOffset),
    suffix: fullText.slice(endOffset, endOffset + CONTEXT_LEN),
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
    const after = fullText.slice(
      index + anchor.quote.length,
      index + anchor.quote.length + anchor.suffix.length,
    );
    if (after === anchor.suffix) score += 4;
    else if (after.startsWith(anchor.suffix.slice(0, 8))) score += 2;
  }
  return score;
}

function collectOccurrences(fullText: string, quote: string): number[] {
  const indices: number[] = [];
  let pos = fullText.indexOf(quote);
  while (pos !== -1) {
    indices.push(pos);
    pos = fullText.indexOf(quote, pos + 1);
  }
  return indices;
}

function findBestQuoteIndex(fullText: string, anchor: TextAnchor): number {
  const indices = collectOccurrences(fullText, anchor.quote);
  const first = indices[0];
  if (first === undefined) return -1;
  if (indices.length === 1) return first;

  let bestIndex = indices[anchor.occurrence] ?? first;
  let bestScore = -1;
  for (let i = 0; i < indices.length; i += 1) {
    const idx = indices[i];
    if (idx === undefined) continue;
    const bonus = i === anchor.occurrence ? 1 : 0;
    const score = scoreMatch(fullText, idx, anchor) + bonus;
    if (score > bestScore) {
      bestScore = score;
      bestIndex = idx;
    }
  }
  return bestIndex;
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
    const mid = Math.floor((lo + hi) / 2);
    const off = offsets[mid];
    if (off === undefined) break;
    const matches = inclusive ? off <= pos : off < pos;
    if (matches) {
      best = mid;
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }
  return best;
}

function rangeFromTextOffsets(
  index: TextIndex,
  start: number,
  end: number,
): Range | null {
  if (
    index.nodes.length === 0 ||
    start < 0 ||
    end <= start ||
    end > index.fullText.length
  ) {
    return null;
  }
  const startIdx = findOffsetIndex(index.offsets, start, true);
  const endIdx = findOffsetIndex(index.offsets, end, false);
  const startNode = index.nodes[startIdx];
  const startBase = index.offsets[startIdx];
  const endNode = index.nodes[endIdx];
  const endBase = index.offsets[endIdx];
  if (
    !startNode ||
    startBase === undefined ||
    !endNode ||
    endBase === undefined
  ) {
    return null;
  }
  const range = document.createRange();
  range.setStart(startNode, start - startBase);
  range.setEnd(endNode, end - endBase);
  return range;
}

function resolveFormulaAnchor(
  container: Element | null,
  quote: string,
): Range | null {
  const candidates: Element[] = [];
  if (container) candidates.push(container);
  for (const el of Array.from(
    document.querySelectorAll("[data-formula-tex], math"),
  )) {
    candidates.push(el);
  }
  for (const el of candidates) {
    if (extractFormulaTexFromElement(el) !== quote) continue;
    const target =
      el.tagName.toLowerCase() === "math"
        ? el
        : (el.querySelector("math") ?? el);
    const range = document.createRange();
    range.selectNodeContents(target);
    return range;
  }
  return null;
}

function collectNormalizedCells(table: Element): Array<{
  el: Element;
  text: string;
}> {
  return Array.from(table.querySelectorAll("td, th")).map((el) => ({
    el,
    text: (el.textContent ?? "").trim().replaceAll(/\s+/g, " "),
  }));
}

function buildRangeAcrossCells(
  startCell: Element,
  endCell: Element,
): Range | null {
  const startIdx = getTextIndex(startCell);
  const endIdx = getTextIndex(endCell);
  const firstNode = startIdx.nodes[0];
  const lastNode = endIdx.nodes.at(-1);
  if (!firstNode || !lastNode) return null;
  const range = document.createRange();
  range.setStart(firstNode, 0);
  range.setEnd(lastNode, lastNode.data.length);
  return range;
}

function tableCellsMatchAt(
  cells: ReadonlyArray<{ el: Element; text: string }>,
  tokens: readonly string[],
  startIndex: number,
): boolean {
  for (let j = 0; j < tokens.length; j += 1) {
    const cellText = cells[startIndex + j]?.text ?? "";
    const token = tokens[j] ?? "";
    if (!cellText.includes(token)) return false;
  }
  return true;
}

function findTableFromContainer(container: Element | null): Element | null {
  if (!container) return null;
  if (container.tagName === "TABLE") return container;
  return container.closest("table") ?? container.querySelector("table");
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
  const table = tokens.length >= 2 ? findTableFromContainer(container) : null;
  if (!table) return null;
  const cells = collectNormalizedCells(table);
  for (let i = 0; i <= cells.length - tokens.length; i += 1) {
    if (!tableCellsMatchAt(cells, tokens, i)) continue;
    const first = cells[i]?.el;
    const last = cells[i + tokens.length - 1]?.el;
    if (first && last) return buildRangeAcrossCells(first, last);
  }
  return null;
}

export function resolveTextAnchor(anchor: TextAnchor): Range | null {
  let container: Element | null = null;
  try {
    container = document.querySelector(anchor.selector);
  } catch {
    container = null;
  }
  const roots = container ? [container, document.body] : [document.body];
  for (const root of roots) {
    const index = getTextIndex(root);
    const idx = findBestQuoteIndex(index.fullText, anchor);
    if (idx !== -1) {
      const range = rangeFromTextOffsets(index, idx, idx + anchor.quote.length);
      if (range) return range;
    }
  }
  const tableRange = resolveMultiCellTableAnchor(container, anchor.quote);
  if (tableRange) return tableRange;
  return resolveFormulaAnchor(container, anchor.quote);
}

const CLIPPING_OVERFLOW = new Set(["hidden", "clip", "auto", "scroll"]);

interface ClipBounds {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

function safeQuerySelector(selector: string): Element | null {
  try {
    return document.querySelector(selector);
  } catch {
    return null;
  }
}

function ancestorClipBox(cur: Element, cs: CSSStyleDeclaration): ClipBounds {
  const cr = cur.getBoundingClientRect();
  if (cur instanceof HTMLElement && cs.display !== "inline") {
    const left = cr.left + cur.clientLeft;
    const top = cr.top + cur.clientTop;
    return {
      left,
      top,
      right: left + cur.clientWidth,
      bottom: top + cur.clientHeight,
    };
  }
  return { left: cr.left, top: cr.top, right: cr.right, bottom: cr.bottom };
}

function intersectAncestor(
  bounds: ClipBounds,
  cur: Element,
): ClipBounds | null {
  const cs = window.getComputedStyle(cur);
  const clipX = CLIPPING_OVERFLOW.has(cs.overflowX);
  const clipY = CLIPPING_OVERFLOW.has(cs.overflowY);
  if (!clipX && !clipY) return bounds;
  const box = ancestorClipBox(cur, cs);
  const next: ClipBounds = {
    left: clipX ? Math.max(bounds.left, box.left) : bounds.left,
    right: clipX ? Math.min(bounds.right, box.right) : bounds.right,
    top: clipY ? Math.max(bounds.top, box.top) : bounds.top,
    bottom: clipY ? Math.min(bounds.bottom, box.bottom) : bounds.bottom,
  };
  return next.right - next.left < 1 || next.bottom - next.top < 1 ? null : next;
}

function startClipElement(
  el: Element | null,
  rect: DOMRect,
  includeSelf: boolean,
): Element | null {
  if (!el) return null;
  if (includeSelf) return el;
  const er = el.getBoundingClientRect();
  const sameBox =
    Math.abs(er.left - rect.left) <= 1 &&
    Math.abs(er.top - rect.top) <= 1 &&
    Math.abs(er.right - rect.right) <= 1 &&
    Math.abs(er.bottom - rect.bottom) <= 1;
  return sameBox ? el.parentElement : el;
}

export function clipRectToAncestors(
  el: Element | null,
  rect: DOMRect,
  includeSelf = false,
): DOMRect | null {
  let bounds: ClipBounds = {
    left: rect.left,
    top: rect.top,
    right: rect.right,
    bottom: rect.bottom,
  };
  let cur = startClipElement(el, rect, includeSelf);
  while (cur && cur !== document.body && cur !== document.documentElement) {
    const next = intersectAncestor(bounds, cur);
    if (!next) return null;
    bounds = next;
    cur = cur.parentElement;
  }
  return new DOMRect(
    bounds.left,
    bounds.top,
    bounds.right - bounds.left,
    bounds.bottom - bounds.top,
  );
}

function resolveRegionBoxRect(
  hr: DOMRect,
  relBox: Extract<Anchor, { kind: "region" }>["relBox"],
): DOMRect {
  const top =
    typeof relBox.offsetY === "number"
      ? hr.top + relBox.offsetY
      : hr.top + relBox.y * hr.height;
  const height =
    typeof relBox.pxHeight === "number"
      ? relBox.pxHeight
      : relBox.h * hr.height;
  return new DOMRect(
    hr.left + relBox.x * hr.width,
    top,
    relBox.w * hr.width,
    height,
  );
}

function resolveRawAnchor(
  anchor: Anchor,
): { el: Element | null; rawRect: DOMRect } | null {
  if (anchor.kind === "page") return null;
  if (anchor.kind === "text") {
    const range = resolveTextAnchor(anchor);
    if (!range) return null;
    return {
      el: nodeToElement(range.commonAncestorContainer),
      rawRect: range.getBoundingClientRect(),
    };
  }
  if (anchor.kind === "element") {
    const el = safeQuerySelector(anchor.selector);
    return el ? { el, rawRect: el.getBoundingClientRect() } : null;
  }
  const host = safeQuerySelector(anchor.hostSelector);
  if (!host) return null;
  const hr = host.getBoundingClientRect();
  if (hr.width === 0 && hr.height === 0) return null;
  return { el: host, rawRect: resolveRegionBoxRect(hr, anchor.relBox) };
}

export function resolveAnchorGeometry(
  anchor: Anchor,
): { el: Element | null; rect: DOMRect; rawRect: DOMRect } | null {
  const raw = resolveRawAnchor(anchor);
  if (!raw || raw.rawRect.width < 1 || raw.rawRect.height < 1) {
    return null;
  }
  if (raw.el && !isElementVisible(raw.el)) {
    return null;
  }
  const rect = clipRectToAncestors(
    raw.el,
    raw.rawRect,
    anchor.kind !== "element",
  );
  return rect ? { el: raw.el, rect, rawRect: raw.rawRect } : null;
}

export function resolveAnchorElement(anchor: Anchor): Element | null {
  return resolveRawAnchor(anchor)?.el ?? null;
}

function isCollapsedClipBox(el: Element): boolean {
  const cs = window.getComputedStyle(el);
  const clipsX = CLIPPING_OVERFLOW.has(cs.overflowX);
  const clipsY = CLIPPING_OVERFLOW.has(cs.overflowY);
  if (!clipsX && !clipsY) return false;
  const box = el.getBoundingClientRect();
  return (clipsX && box.width < 1) || (clipsY && box.height < 1);
}

function isHiddenDetailsChild(el: Element, parent: Element | null): boolean {
  return (
    parent !== null &&
    parent.tagName === "DETAILS" &&
    !parent.hasAttribute("open") &&
    el.tagName !== "SUMMARY"
  );
}

function isInsideClosedDisclosure(el: Element): boolean {
  let cur: Element | null = el;
  while (cur && cur !== document.body && cur !== document.documentElement) {
    const parent: Element | null = cur.parentElement;
    if (isHiddenDetailsChild(cur, parent) || isCollapsedClipBox(cur)) {
      return true;
    }
    cur = parent;
  }
  return false;
}

export function isAnchorVisibleInDom(anchor: Anchor): boolean {
  const raw = resolveRawAnchor(anchor);
  if (!raw || raw.rawRect.width < 1 || raw.rawRect.height < 1) {
    return false;
  }
  if (!raw.el) return true;
  return isElementVisible(raw.el) && !isInsideClosedDisclosure(raw.el);
}

/**
 * Resolves the unclipped DOM bounding rect for any visible anchor, even when
 * scrolled outside an overflow scroll pane such as `.pair-scroll`.
 */
export function resolveUnclippedAnchorGeometry(
  anchor: Anchor,
): { el: Element | null; rect: DOMRect } | null {
  const raw = resolveRawAnchor(anchor);
  if (!raw || raw.rawRect.width < 1 || raw.rawRect.height < 1) {
    return null;
  }
  if (
    raw.el &&
    (!isElementVisible(raw.el) || isInsideClosedDisclosure(raw.el))
  ) {
    return null;
  }
  return { el: raw.el, rect: raw.rawRect };
}

export function resolveAnchorRect(anchor: Anchor): DOMRect | null {
  return resolveAnchorGeometry(anchor)?.rect ?? null;
}

export function unionDomRects(rects: readonly DOMRect[]): DOMRect | null {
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

export function isRangeInsideMath(range: Range): boolean {
  const sm = nodeToElement(range.startContainer)?.closest(
    "math, .pk-formula-stage, .pk-math",
  );
  const em = nodeToElement(range.endContainer)?.closest(
    "math, .pk-formula-stage, .pk-math",
  );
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

function measureCellSelectionBox(
  cell: Element,
  range: Range,
): { left: number; top: number; width: number; height: number } | null {
  const merged = unionDomRects(collectCellTextRects(cell, range));
  if (!merged) return null;
  const clipped = clipRectToAncestors(cell, merged, true);
  return clipped && clipped.width >= 1 && clipped.height >= 1
    ? {
        left: clipped.left,
        top: clipped.top,
        width: clipped.width,
        height: clipped.height,
      }
    : null;
}

export function multiCellTableRects(
  range: Range,
): Array<{ left: number; top: number; width: number; height: number }> | null {
  const table = nodeToElement(range.commonAncestorContainer)?.closest("table");
  if (!table) return null;
  const cells = Array.from(table.querySelectorAll("td, th")).filter((cell) =>
    range.intersectsNode(cell),
  );
  if (cells.length < 2) return null;
  const boxes: Array<{
    left: number;
    top: number;
    width: number;
    height: number;
  }> = [];
  for (const cell of cells) {
    const box = measureCellSelectionBox(cell, range);
    if (box) boxes.push(box);
  }
  return boxes.length > 0 ? boxes : null;
}

export function measureSelectorBox(selector: string): {
  left: number;
  top: number;
  width: number;
  height: number;
} {
  const el = safeQuerySelector(selector);
  const clipped = el
    ? clipRectToAncestors(el, el.getBoundingClientRect())
    : null;
  return clipped
    ? {
        left: clipped.left,
        top: clipped.top,
        width: clipped.width,
        height: clipped.height,
      }
    : { left: 24, top: 24, width: 100, height: 32 };
}
