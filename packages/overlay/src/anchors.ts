import type { Anchor } from "@pair/protocol";

export const CODE_GUTTER_CLASSES = ["pk-code-ln", "pk-code-sign"] as const;
export const CODE_GUTTER_SELECTOR = ".pk-code-ln, .pk-code-sign";
export const OVERLAY_HOST_SELECTOR = "#__pair_overlay_host__";

const BLOCK_LINE_CLASSES = ["pk-code-line", "line"];
const BLOCK_TAGS = new Set(["DIV", "P", "LI", "TR", "PRE", "CODE-LINE"]);

export interface SelectionNodeLike {
  readonly nodeType?: number;
  readonly tagName?: string;
  readonly textContent?: string | null;
  readonly className?: string;
  readonly classList?: { readonly contains: (token: string) => boolean };
  readonly childNodes?: ArrayLike<SelectionNodeLike>;
}

export interface CodeSelectionResult {
  readonly text: string;
  readonly lines: readonly string[];
}

export interface TextAnchorOptions {
  readonly range: Range;
  readonly root?: Document | Element;
  readonly route?: string;
  readonly pageId?: string;
}

export interface ElementAnchorOptions {
  readonly element: Element;
  readonly route?: string;
  readonly pageId?: string;
}

export interface RegionAnchorOptions {
  readonly rect: {
    readonly x: number;
    readonly y: number;
    readonly width: number;
    readonly height: number;
  };
  readonly route?: string;
  readonly pageId?: string;
}

function hasClass(node: SelectionNodeLike, token: string): boolean {
  if (node.classList && typeof node.classList.contains === "function") {
    return node.classList.contains(token);
  }
  if (typeof node.className === "string") {
    return node.className.split(/\s+/).includes(token);
  }
  return false;
}

export function isCodeGutterNode(node: SelectionNodeLike | null): boolean {
  if (!node) return false;
  for (const gutterClass of CODE_GUTTER_CLASSES) {
    if (hasClass(node, gutterClass)) return true;
  }
  return false;
}

function isLineContainer(node: SelectionNodeLike): boolean {
  for (const cls of BLOCK_LINE_CLASSES) {
    if (hasClass(node, cls)) return true;
  }
  if (typeof node.tagName === "string") {
    return BLOCK_TAGS.has(node.tagName.toUpperCase());
  }
  return false;
}

function isBrNode(node: SelectionNodeLike): boolean {
  return (
    typeof node.tagName === "string" && node.tagName.toUpperCase() === "BR"
  );
}

function collectNodeText(node: SelectionNodeLike, buffer: string[]): void {
  if (isCodeGutterNode(node)) return;
  if (isBrNode(node)) {
    buffer.push("\n");
    return;
  }
  const children = node.childNodes;
  if (!children || children.length === 0) {
    const raw = node.textContent;
    if (raw) buffer.push(raw);
    return;
  }
  const isBlock = isLineContainer(node);
  const startLen = buffer.length;
  for (let i = 0; i < children.length; i += 1) {
    const child = children[i];
    if (child) collectNodeText(child, buffer);
  }
  if (isBlock && buffer.length > startLen) {
    buffer.push("\n");
  }
}

function isRangeObject(value: unknown): value is Range {
  return (
    typeof value === "object" &&
    value !== null &&
    "cloneContents" in value &&
    typeof value.cloneContents === "function" &&
    "commonAncestorContainer" in value
  );
}

function isInsideGutterElement(node: Node | null): boolean {
  let cursor: Node | null = node;
  while (cursor) {
    if (
      typeof Element !== "undefined" &&
      cursor instanceof Element &&
      cursor.matches(CODE_GUTTER_SELECTOR)
    ) {
      return true;
    }
    cursor = cursor.parentNode;
  }
  return false;
}

function normalizeSelectedLines(rawText: string): CodeSelectionResult {
  const normalized = rawText.replace(/\r\n/g, "\n").replace(/\n+$/, "");
  if (normalized.length === 0) {
    return { text: "", lines: [] };
  }
  const lines = normalized.split("\n");
  return { text: lines.join("\n"), lines };
}

function isSelectionNodeArray(
  value: SelectionNodeLike | readonly SelectionNodeLike[],
): value is readonly SelectionNodeLike[] {
  return Array.isArray(value);
}

export function splitCodeViewSelection(
  input: Range | SelectionNodeLike | readonly SelectionNodeLike[],
): CodeSelectionResult {
  const buffer: string[] = [];
  if (isRangeObject(input)) {
    if (isInsideGutterElement(input.commonAncestorContainer)) {
      return { text: "", lines: [] };
    }
    const fragment = input.cloneContents();
    collectNodeText(fragment, buffer);
    return normalizeSelectedLines(buffer.join(""));
  }
  if (isSelectionNodeArray(input)) {
    for (const item of input) {
      collectNodeText(item, buffer);
    }
    return normalizeSelectedLines(buffer.join(""));
  }
  collectNodeText(input, buffer);
  return normalizeSelectedLines(buffer.join(""));
}

function escapeCssIdent(value: string): string {
  return value.replace(/[^a-zA-Z0-9_-]/g, (ch) => `\\${ch}`);
}

function buildSegmentForElement(element: Element): string {
  const tag = element.tagName.toLowerCase();
  const anchorAttr = element.getAttribute("data-pair-anchor");
  if (anchorAttr) {
    return `${tag}[data-pair-anchor="${anchorAttr.replace(/"/g, '\\"')}"]`;
  }
  if (element.id) {
    return `#${escapeCssIdent(element.id)}`;
  }
  const parent = element.parentElement;
  if (!parent) return tag;
  let index = 1;
  let sibling = element.previousElementSibling;
  while (sibling) {
    if (sibling.tagName === element.tagName) index += 1;
    sibling = sibling.previousElementSibling;
  }
  return `${tag}:nth-of-type(${index})`;
}

export function buildElementSelector(element: Element): string {
  const parts: string[] = [];
  let current: Element | null = element;
  while (current && parts.length < 6) {
    const segment = buildSegmentForElement(current);
    parts.unshift(segment);
    if (segment.startsWith("#") || segment.includes("data-pair-anchor")) {
      break;
    }
    if (current.tagName.toLowerCase() === "body") break;
    current = current.parentElement;
  }
  return parts.join(" > ");
}

function toAnchorRect(rect: DOMRectReadOnly): {
  x: number;
  y: number;
  width: number;
  height: number;
} {
  return {
    x: Math.round(rect.x),
    y: Math.round(rect.y),
    width: Math.max(0, Math.round(rect.width)),
    height: Math.max(0, Math.round(rect.height)),
  };
}

function closestElementFromNode(node: Node | null): Element | null {
  if (!node) return null;
  if (typeof Element !== "undefined" && node instanceof Element) {
    return node;
  }
  return node.parentElement;
}

function extractContextAroundQuote(
  fullText: string,
  quote: string,
): { prefix?: string; suffix?: string } {
  const idx = fullText.indexOf(quote);
  if (idx === -1) return {};
  const prefix = fullText.slice(Math.max(0, idx - 32), idx).trim();
  const suffix = fullText
    .slice(idx + quote.length, idx + quote.length + 32)
    .trim();
  return {
    ...(prefix.length > 0 ? { prefix } : {}),
    ...(suffix.length > 0 ? { suffix } : {}),
  };
}

export function buildTextAnchor(options: TextAnchorOptions): Anchor {
  const { range, route, pageId } = options;
  const cleaned = splitCodeViewSelection(range);
  const quote = cleaned.text.trim();
  const hostEl = closestElementFromNode(range.commonAncestorContainer);
  const selector = hostEl ? buildElementSelector(hostEl) : undefined;
  const containerText = hostEl?.textContent ?? "";
  const context = quote ? extractContextAroundQuote(containerText, quote) : {};
  const rect = toAnchorRect(range.getBoundingClientRect());
  return {
    type: "text",
    ...(quote.length > 0 ? { quote } : {}),
    ...context,
    ...(selector ? { selector } : {}),
    rect,
    ...(route ? { route } : {}),
    ...(pageId ? { pageId } : {}),
  };
}

export function buildElementAnchor(options: ElementAnchorOptions): Anchor {
  const { element, route, pageId } = options;
  const rawText = (element.textContent ?? "").replace(/\s+/g, " ").trim();
  const quote = rawText.length > 120 ? `${rawText.slice(0, 117)}...` : rawText;
  return {
    type: "element",
    selector: buildElementSelector(element),
    ...(quote.length > 0 ? { quote } : {}),
    rect: toAnchorRect(element.getBoundingClientRect()),
    ...(route ? { route } : {}),
    ...(pageId ? { pageId } : {}),
  };
}

export function buildRegionAnchor(options: RegionAnchorOptions): Anchor {
  return {
    type: "region",
    rect: {
      x: Math.round(options.rect.x),
      y: Math.round(options.rect.y),
      width: Math.max(0, Math.round(options.rect.width)),
      height: Math.max(0, Math.round(options.rect.height)),
    },
    ...(options.route ? { route: options.route } : {}),
    ...(options.pageId ? { pageId: options.pageId } : {}),
  };
}

function querySelectorSafe(doc: Document, selector: string): Element | null {
  try {
    return doc.querySelector(selector);
  } catch {
    return null;
  }
}

function isInsideOverlayHost(element: Element): boolean {
  return element.closest(OVERLAY_HOST_SELECTOR) !== null;
}

function findElementByQuote(doc: Document, quote: string): Element | null {
  const needle = quote.trim();
  if (needle.length === 0) return null;
  const root = doc.body ?? doc.documentElement;
  if (!root) return null;
  const candidates = root.querySelectorAll(
    "p, h1, h2, h3, h4, li, td, th, pre, code, blockquote, section, article, div, span",
  );
  let best: Element | null = null;
  let bestLen = Number.POSITIVE_INFINITY;
  for (const el of candidates) {
    if (isInsideOverlayHost(el)) continue;
    const text = el.textContent ?? "";
    if (text.includes(needle) && text.length < bestLen) {
      best = el;
      bestLen = text.length;
    }
  }
  return best;
}

export function findAnchorTarget(
  doc: Document,
  anchor: Anchor,
): Element | null {
  if (anchor.selector) {
    const matched = querySelectorSafe(doc, anchor.selector);
    if (matched && !isInsideOverlayHost(matched)) {
      return matched;
    }
  }
  if (anchor.quote) {
    return findElementByQuote(doc, anchor.quote);
  }
  return null;
}

function isHiddenByClosedDialog(element: Element): boolean {
  const dialog = element.closest("dialog");
  if (!dialog) return false;
  return !dialog.hasAttribute("open");
}

export function isElementVisible(element: Element): boolean {
  if (!element.isConnected) return false;
  if (element.closest("[hidden]")) return false;
  if (isHiddenByClosedDialog(element)) return false;
  const rect = element.getBoundingClientRect();
  return rect.width > 0 || rect.height > 0;
}

export function isAnchorOffscreen(doc: Document, anchor: Anchor): boolean {
  if (anchor.type === "page" || anchor.type === "region") return false;
  const target = findAnchorTarget(doc, anchor);
  if (!target) return true;
  return !isElementVisible(target);
}
