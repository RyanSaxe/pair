/**
 * W3C TextQuoteSelector capture (with MathML LaTeX and multi-cell table
 * quoting), cached subtree-pruned text indexing, DOM visibility + overflow
 * ancestor clipping, and human-readable anchor label formatting.
 */
import type { Anchor } from "@ryansaxe/pair-protocol/overlay-types";
import { isElementVisible, isIgnoredElement } from "./lib/dom.ts";

export type TextAnchor = Extract<Anchor, { kind: "text" }>;

const CONTEXT_LEN = 32;
const IGNORED_TAGS = new Set(["SCRIPT", "STYLE", "NOSCRIPT", "TEMPLATE"]);
const CLIPPING_OVERFLOW = new Set(["hidden", "clip", "auto", "scroll"]);
const FORMULA_SELECTOR =
  "[data-formula-tex], .pk-formula-stage, .pk-math, math";

interface TextIndex {
  epoch: number;
  nodes: Text[];
  offsets: number[];
  fullText: string;
}

interface ClipBounds {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

let cacheEpoch = 0;
const textIndexCache = new WeakMap<Node, TextIndex>();

export function invalidateAnchorTextCache(): void {
  cacheEpoch += 1;
}

const nodeToElement = (node: Node): Element | null =>
  node instanceof Element ? node : node.parentElement;

function escapeCssIdent(value: string): string {
  return typeof CSS !== "undefined" && typeof CSS.escape === "function"
    ? CSS.escape(value)
    : value.replaceAll(/([^\w-])/g, "\\$1");
}

function safeQuerySelector(selector: string): Element | null {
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
      const anchored = `#${escapeCssIdent(parent.id)} > ${parts.join(" > ")}`;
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
      if (depth === 0) return { body: src.slice(openIdx + 1, i), end: i + 1 };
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
  const attrTex = el
    .closest("[data-formula-tex]")
    ?.getAttribute("data-formula-tex")
    ?.trim();
  if (attrTex) return stripFormulaPartWrappers(attrTex);
  const mathEl = el.closest("math") ?? el.querySelector("math");
  const ann = mathEl
    ?.querySelector('annotation[encoding="application/x-tex"]')
    ?.textContent?.trim();
  return ann ? stripFormulaPartWrappers(ann) : null;
}

function formulaHostOf(node: Node): Element | null {
  const el = nodeToElement(node);
  return !el || el.closest("figcaption") ? null : el.closest(FORMULA_SELECTOR);
}

function findFormulaRangeHost(range: Range): Element | null {
  const start = formulaHostOf(range.startContainer);
  const end = formulaHostOf(range.endContainer);
  if (!start || !end) return null;
  if (start === end || start.contains(end)) return start;
  return end.contains(start) ? end : null;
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
          return isIgnoredElement(node) || IGNORED_TAGS.has(node.tagName)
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
  return startOffset === -1 || quote.trim() === ""
    ? null
    : { startOffset, endOffset, quote };
}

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
    const text = extracted
      ? extracted.quote.trim().replaceAll(/\s+/g, " ")
      : "";
    if (text) parts.push(text);
  }
  return { parts, count };
}

export function extractTableSelectionQuote(range: Range): string | null {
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

function findAnchorContainer(node: Node): Element {
  const start = nodeToElement(node) ?? document.body;
  return (
    start.closest("figcaption") ??
    start.closest("[data-code-file]") ??
    start.closest(`${FORMULA_SELECTOR}, .pk-formula`) ??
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

function rangeFromTextOffsets(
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
    text: (el.textContent ?? "").trim().replaceAll(/\s+/g, " "),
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

function resolveFormulaAnchor(
  container: Element | null,
  quote: string,
): Range | null {
  const candidates = [
    ...(container ? [container] : []),
    ...Array.from(document.querySelectorAll("[data-formula-tex], math")),
  ];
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

function startClipElement(
  el: Element | null,
  rect: DOMRect,
  includeSelf: boolean,
): Element | null {
  if (!el || includeSelf) return el;
  const er = el.getBoundingClientRect();
  const sameBox =
    Math.abs(er.left - rect.left) <= 1 &&
    Math.abs(er.top - rect.top) <= 1 &&
    Math.abs(er.right - rect.right) <= 1 &&
    Math.abs(er.bottom - rect.bottom) <= 1;
  return sameBox ? el.parentElement : el;
}

function intersectAncestorBounds(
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
  for (
    let cur = startClipElement(el, rect, includeSelf);
    cur && cur !== document.body && cur !== document.documentElement;
    cur = cur.parentElement
  ) {
    const next = intersectAncestorBounds(bounds, cur);
    if (!next) return null;
    bounds = next;
  }
  return new DOMRect(
    bounds.left,
    bounds.top,
    bounds.right - bounds.left,
    bounds.bottom - bounds.top,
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

function isCollapsedClipBox(el: Element): boolean {
  const cs = window.getComputedStyle(el);
  const clipX = CLIPPING_OVERFLOW.has(cs.overflowX);
  const clipY = CLIPPING_OVERFLOW.has(cs.overflowY);
  if (!clipX && !clipY) return false;
  const box = el.getBoundingClientRect();
  return (clipX && box.width < 1) || (clipY && box.height < 1);
}

function isInsideClosedDisclosure(el: Element): boolean {
  for (
    let cur: Element | null = el;
    cur && cur !== document.body && cur !== document.documentElement;
    cur = cur.parentElement
  ) {
    const parent = cur.parentElement;
    const hiddenDetails =
      parent?.tagName === "DETAILS" &&
      !parent.hasAttribute("open") &&
      cur.tagName !== "SUMMARY";
    if (hiddenDetails || isCollapsedClipBox(cur)) return true;
  }
  return false;
}

export function resolveAnchorElement(anchor: Anchor): Element | null {
  return resolveRawAnchor(anchor)?.el ?? null;
}

export function resolveUnclippedAnchorGeometry(
  anchor: Anchor,
): { el: Element | null; rect: DOMRect } | null {
  const raw = resolveRawAnchor(anchor);
  if (!raw || raw.rawRect.width < 1 || raw.rawRect.height < 1) return null;
  if (
    raw.el &&
    (!isElementVisible(raw.el) || isInsideClosedDisclosure(raw.el))
  ) {
    return null;
  }
  return { el: raw.el, rect: raw.rawRect };
}

export function isAnchorVisibleInDom(anchor: Anchor): boolean {
  return resolveUnclippedAnchorGeometry(anchor) !== null;
}

export function resolveAnchorGeometry(
  anchor: Anchor,
): { el: Element | null; rect: DOMRect; rawRect: DOMRect } | null {
  const raw = resolveRawAnchor(anchor);
  if (!raw || raw.rawRect.width < 1 || raw.rawRect.height < 1) return null;
  if (raw.el && !isElementVisible(raw.el)) return null;
  const rect = clipRectToAncestors(
    raw.el,
    raw.rawRect,
    anchor.kind !== "element",
  );
  return rect ? { el: raw.el, rect, rawRect: raw.rawRect } : null;
}

export const resolveAnchorRect = (anchor: Anchor): DOMRect | null =>
  resolveAnchorGeometry(anchor)?.rect ?? null;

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
  return !Number.isFinite(left) || right <= left || bottom <= top
    ? null
    : new DOMRect(left, top, right - left, bottom - top);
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
    const merged = unionDomRects(collectCellTextRects(cell, range));
    const clipped = merged ? clipRectToAncestors(cell, merged, true) : null;
    if (clipped && clipped.width >= 1 && clipped.height >= 1) {
      boxes.push({
        left: clipped.left,
        top: clipped.top,
        width: clipped.width,
        height: clipped.height,
      });
    }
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
