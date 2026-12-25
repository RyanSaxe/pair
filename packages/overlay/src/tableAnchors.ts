/** Quoting and resolving selections that span several table cells. */
import {
  clipRectToAncestors,
  hasArea,
  type PlainRect,
  toPlainRect,
  unionDomRects,
} from "./anchorClip.ts";
import { nodeToElement } from "./anchorSelector.ts";
import {
  buildTextIndex,
  getTextIndex,
  rangeOffsetsInIndex,
} from "./textIndex.ts";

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

export function resolveMultiCellTableAnchor(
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
