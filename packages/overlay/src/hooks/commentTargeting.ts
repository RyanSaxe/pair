/**
 * DOM targeting, interactive control pass-through detection, text-glyph hit
 * testing, and dynamic Comment/Capture mode cursor stylesheets.
 */
import type { Anchor } from "@pair/protocol/overlay-types";
import { computeStableSelector } from "../anchors.ts";
import { isIgnoredElement } from "../chromeIgnore.ts";

export interface BoxRect {
  left: number;
  top: number;
  width: number;
  height: number;
}

const INTERACTIVE_CONTROL_SELECTOR = [
  "a[href]",
  "button",
  "input",
  "select",
  "textarea",
  "summary",
  "label",
  "option",
  '[role="tab"]',
  '[role="button"]',
  '[role="checkbox"]',
  '[role="radio"]',
  '[role="switch"]',
  '[role="menuitem"]',
  '[role="link"]',
  '[role="slider"]',
  '[role="option"]',
  '[contenteditable]:not([contenteditable="false"])',
].join(", ");

const POINTER_CONTROL_SELECTOR = [
  "a[href]",
  "button",
  "summary",
  "label",
  "select",
  'input[type="checkbox"]',
  'input[type="radio"]',
  'input[type="button"]',
  'input[type="submit"]',
  'input[type="reset"]',
  'input[type="range"]',
  '[role="tab"]',
  '[role="button"]',
  '[role="checkbox"]',
  '[role="radio"]',
  '[role="switch"]',
  '[role="menuitem"]',
  '[role="link"]',
  '[role="slider"]',
  '[role="option"]',
].join(", ");

const TEXT_INPUT_SELECTOR = [
  'input:not([type="checkbox"]):not([type="radio"]):not([type="button"]):not([type="submit"]):not([type="reset"]):not([type="range"]):not([type="color"]):not([type="file"])',
  "textarea",
  '[contenteditable]:not([contenteditable="false"])',
].join(", ");

const TEXT_CONTENT_SELECTOR = [
  "p",
  "span",
  "li",
  "td",
  "th",
  "dt",
  "dd",
  "code",
  "pre",
  "blockquote",
  "h1",
  "h2",
  "h3",
  "h4",
  "h5",
  "h6",
  "em",
  "strong",
  "small",
  "mark",
  "q",
  "cite",
  "figcaption",
  "legend",
  ".pk-callout-title",
  ".pk-callout-body",
  ".pk-callout > div",
  ".pk-metric-label",
  ".pk-metric-val",
  ".pk-metric-value",
  ".pk-metric-delta",
  ".pk-step-row > div",
  ".pk-source-title",
  ".pk-source-path",
  ".pk-source-excerpt",
  ".pk-code-text",
].join(", ");

const BLOCK_HOVER_SELECTOR =
  "[data-diagram], [data-code-file], .pk-callout, .pk-card, .pk-metric, .pk-decision, .pk-checklist, .pk-fold, .card, figure, table, pre, blockquote";

const CLICK_TARGET_SELECTOR = `${BLOCK_HOVER_SELECTOR}, ${INTERACTIVE_CONTROL_SELECTOR}, h1, h2, h3, h4, p, li`;

const CONTAINER_TARGET_SELECTOR = "aside, section, article, form";

const EMBEDDED_WIDGET_CHILD_SELECTOR =
  ":scope > pre, :scope > table, :scope > svg, :scope > img, :scope > canvas, :scope > figure";

const COMMENT_CURSOR_SVG = encodeURIComponent(
  '<svg xmlns="http://www.w3.org/2000/svg" width="22" height="22" viewBox="0 0 22 22"><path d="M3 19V9a7 7 0 0 1 7-7h2a7 7 0 0 1 0 14H8l-5 3z" fill="#ffffff" stroke="#1e293b" stroke-width="1.6" stroke-linejoin="round"/><circle cx="11" cy="9" r="2.2" fill="#1e66f5"/></svg>',
);

const COMMENT_PIN_CURSOR = `url("data:image/svg+xml,${COMMENT_CURSOR_SVG}") 3 19, crosshair`;

export const COMMENT_MODE_CSS = [
  `[data-pair-comment-mode="true"], [data-pair-comment-mode="true"] body, [data-pair-comment-mode="true"] #__pair_tsx_root__, [data-pair-comment-mode="true"] main, [data-pair-comment-mode="true"] .pk-page { cursor: default !important; }`,
  `[data-pair-comment-mode="true"]:not([data-pair-comment-alt="true"]) :is(${TEXT_CONTENT_SELECTOR}) { cursor: text !important; }`,
  `[data-pair-comment-mode="true"][data-pair-over-text="true"]:not([data-pair-comment-alt="true"]), [data-pair-comment-mode="true"][data-pair-over-text="true"]:not([data-pair-comment-alt="true"]) * { cursor: text !important; }`,
  `[data-pair-comment-mode="true"]:not([data-pair-comment-alt="true"]) :is(${POINTER_CONTROL_SELECTOR}), [data-pair-comment-mode="true"]:not([data-pair-comment-alt="true"]) :is(${POINTER_CONTROL_SELECTOR}) * { cursor: pointer !important; }`,
  `[data-pair-comment-mode="true"]:not([data-pair-comment-alt="true"]) :is(${TEXT_INPUT_SELECTOR}) { cursor: text !important; }`,
  `[data-pair-comment-mode="true"][data-pair-comment-alt="true"], [data-pair-comment-mode="true"][data-pair-comment-alt="true"] * { cursor: ${COMMENT_PIN_CURSOR} !important; }`,
  `[data-pair-capture-mode="true"], [data-pair-capture-mode="true"] * { cursor: crosshair !important; user-select: none !important; -webkit-user-select: none !important; touch-action: none !important; }`,
].join("\n");

const PAGE_SHELL_SELECTOR = "#__pair_tsx_root__, main, .pk-page";

export function isPageShellElement(el: Element): boolean {
  if (el === document.body || el === document.documentElement) return true;
  if (el.matches(PAGE_SHELL_SELECTOR)) return true;
  if (el.matches(BLOCK_HOVER_SELECTOR)) return false;
  const r = el.getBoundingClientRect();
  return (
    r.width >= window.innerWidth * 0.85 && r.height >= window.innerHeight * 0.8
  );
}

export function isExcludedHostTarget(
  hit: Element,
  hostElement: HTMLElement,
  ignoreSelectors?: readonly string[],
): boolean {
  if (hit === hostElement || hostElement.contains(hit)) return true;
  if (isIgnoredElement(hit, ignoreSelectors)) return true;
  if (isPageShellElement(hit)) return true;
  return hit.closest(".pk-code-add-btn, [data-pair-annotate-trigger]") !== null;
}

export function isInteractiveControl(hit: Element): boolean {
  if (hit instanceof HTMLElement && hit.isContentEditable) return true;
  return hit.closest(INTERACTIVE_CONTROL_SELECTOR) !== null;
}

export function hasActiveTextSelection(): boolean {
  const sel = window.getSelection();
  return Boolean(sel && !sel.isCollapsed && sel.toString().trim().length > 0);
}

interface CaretHit {
  node: Node;
  offset: number;
}

function caretAtPoint(clientX: number, clientY: number): CaretHit | null {
  const posFn: unknown = Reflect.get(document, "caretPositionFromPoint");
  if (typeof posFn === "function") {
    const pos: unknown = Reflect.apply(posFn, document, [clientX, clientY]);
    if (pos && typeof pos === "object") {
      const offsetNode: unknown = Reflect.get(pos, "offsetNode");
      const offset: unknown = Reflect.get(pos, "offset");
      if (offsetNode instanceof Node && typeof offset === "number") {
        return { node: offsetNode, offset };
      }
    }
  }
  const rangeFn: unknown = Reflect.get(document, "caretRangeFromPoint");
  if (typeof rangeFn === "function") {
    const range: unknown = Reflect.apply(rangeFn, document, [clientX, clientY]);
    if (range instanceof Range) {
      return { node: range.startContainer, offset: range.startOffset };
    }
  }
  return null;
}

export function isPointOverText(clientX: number, clientY: number): boolean {
  const caret = caretAtPoint(clientX, clientY);
  if (!caret || !(caret.node instanceof Text)) return false;
  const text = caret.node.data;
  if (text.trim().length === 0) return false;
  const start = Math.max(0, Math.min(caret.offset, text.length - 1));
  const end = Math.min(text.length, start + 1);
  if (end <= start) return false;
  const range = document.createRange();
  range.setStart(caret.node, start);
  range.setEnd(caret.node, end);
  const rect = range.getBoundingClientRect();
  if (rect.width <= 0 && rect.height <= 0) return false;
  const pad = 6;
  return (
    clientX >= rect.left - pad &&
    clientX <= rect.right + pad &&
    clientY >= rect.top - pad &&
    clientY <= rect.bottom + pad
  );
}

function isNonTransparent(color: string): boolean {
  const normalized = color.trim().toLowerCase();
  if (!normalized || normalized === "transparent") return false;
  return !/^rgba\(\s*0\s*,\s*0\s*,\s*0\s*,\s*0(?:\.0+)?\s*\)$/.test(normalized);
}

function hasVisibleCardChrome(el: Element): boolean {
  const style = window.getComputedStyle(el);
  if (style.display === "inline") return false;
  const hasBorder =
    Number.parseFloat(style.borderTopWidth) > 0 ||
    Number.parseFloat(style.borderLeftWidth) > 0;
  const hasRadius = Number.parseFloat(style.borderTopLeftRadius) > 0;
  const hasShadow = style.boxShadow !== "none" && style.boxShadow.length > 0;
  return (
    (hasBorder && (hasRadius || isNonTransparent(style.backgroundColor))) ||
    hasShadow
  );
}

function isSelfContainedVisualBlock(
  el: Element,
  container: Element | null,
): boolean {
  const rect = el.getBoundingClientRect();
  if (rect.width < 32 || rect.height < 20) return false;
  if (container) {
    const cr = container.getBoundingClientRect();
    if (rect.width * rect.height >= cr.width * cr.height * 0.85) return false;
  }
  if (el.querySelector(EMBEDDED_WIDGET_CHILD_SELECTOR) !== null) return true;
  return hasVisibleCardChrome(el);
}

function findVisualBlockBeforeContainer(
  hit: Element,
  container: Element | null,
): Element | null {
  let cursor: Element | null = hit;
  while (
    cursor &&
    cursor !== container &&
    cursor !== document.body &&
    cursor !== document.documentElement
  ) {
    if (isSelfContainedVisualBlock(cursor, container)) return cursor;
    cursor = cursor.parentElement;
  }
  return null;
}

function truncateLabel(text: string, max = 56): string {
  const clean = text.trim().replaceAll(/\s+/g, " ");
  if (clean.length <= max) return clean;
  const cut = clean.slice(0, max - 1).trimEnd();
  const lastSpace = cut.lastIndexOf(" ");
  return `${lastSpace > max * 0.55 ? cut.slice(0, lastSpace) : cut}…`;
}

function queryTrimmed(root: Element | null, selector: string): string | null {
  const value = root?.querySelector(selector)?.textContent?.trim();
  return value || null;
}

function visualTitleForElement(el: Element): string | null {
  const direct =
    queryTrimmed(el, "figcaption") ?? queryTrimmed(el, "h1, h2, h3, h4");
  if (direct) return direct;
  const isVisual =
    el.matches("[data-diagram], [data-chart], figure, svg") ||
    el.querySelector("svg") !== null;
  if (!isVisual) return null;
  return queryTrimmed(
    el.closest(".pk-card, .card, section, article"),
    "h1, h2, h3, h4",
  );
}

function isFormControl(
  el: Element,
): el is HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement {
  return (
    el instanceof HTMLInputElement ||
    el instanceof HTMLSelectElement ||
    el instanceof HTMLTextAreaElement
  );
}

function labelForControlId(id: string): string | null {
  if (!id) return null;
  const byFor = document.querySelector(`label[for="${CSS.escape(id)}"]`);
  return byFor?.textContent?.trim() || null;
}

function formControlLabel(el: Element): string | null {
  if (!isFormControl(el)) return null;
  return (
    el.closest("label")?.textContent?.trim() ||
    labelForControlId(el.id) ||
    el.getAttribute("placeholder") ||
    el.getAttribute("name")
  );
}

export function labelForElement(el: Element): string {
  const custom = el.getAttribute("data-label") ?? el.getAttribute("aria-label");
  if (custom) return truncateLabel(custom);
  const controlLabel = formControlLabel(el);
  if (controlLabel) return truncateLabel(controlLabel);
  const title = visualTitleForElement(el);
  if (title) return truncateLabel(title);
  const raw = el instanceof HTMLElement ? el.innerText : (el.textContent ?? "");
  const text = raw.trim().replaceAll(/\s+/g, " ");
  return text ? truncateLabel(text) : "Block";
}

export function pickClickTarget(hit: Element): Element | null {
  const specific = hit.closest(CLICK_TARGET_SELECTOR);
  const container = hit.closest(CONTAINER_TARGET_SELECTOR);
  let picked: Element;
  if (specific && (!container || container.contains(specific))) {
    picked = specific;
  } else {
    picked = findVisualBlockBeforeContainer(hit, container) ?? container ?? hit;
  }
  return isPageShellElement(picked) ? null : picked;
}

export function pickHoverBlock(hit: Element, altKey: boolean): Element | null {
  if (altKey) {
    const control = hit.closest(INTERACTIVE_CONTROL_SELECTOR);
    if (control) return control;
  }
  if (!altKey && isInteractiveControl(hit)) return null;
  const block = hit.closest(BLOCK_HOVER_SELECTOR);
  if (block) return block;
  const container = hit.closest(CONTAINER_TARGET_SELECTOR);
  return findVisualBlockBeforeContainer(hit, container);
}

export function resolveClickTarget(
  point: { x: number; y: number },
  hostElement: HTMLElement,
  ignoreSelectors?: readonly string[],
): Element | null {
  const hit = document.elementFromPoint(point.x, point.y);
  if (!hit || isExcludedHostTarget(hit, hostElement, ignoreSelectors)) {
    return null;
  }
  return pickClickTarget(hit);
}

export function buildRegionAnchor(
  dragRect: BoxRect,
  hostElement: HTMLElement,
  ignoreSelectors?: readonly string[],
): { anchor: Anchor; mermaidSource?: string } {
  const centerEl =
    resolveClickTarget(
      {
        x: dragRect.left + dragRect.width / 2,
        y: dragRect.top + dragRect.height / 2,
      },
      hostElement,
      ignoreSelectors,
    ) ?? document.body;
  const hostRect = centerEl.getBoundingClientRect();
  const w = Math.max(1, hostRect.width);
  const h = Math.max(1, hostRect.height);
  const diagramEl = centerEl.closest("[data-mermaid-source]");
  const mermaidSource =
    diagramEl?.getAttribute("data-mermaid-source") ?? undefined;
  return {
    anchor: {
      kind: "region",
      hostSelector: computeStableSelector(centerEl),
      label: `Region · ${labelForElement(centerEl)}`,
      relBox: {
        x: (dragRect.left - hostRect.left) / w,
        y: (dragRect.top - hostRect.top) / h,
        w: dragRect.width / w,
        h: dragRect.height / h,
      },
      scrollY: Math.max(0, Math.round(window.scrollY)),
    },
    mermaidSource,
  };
}
