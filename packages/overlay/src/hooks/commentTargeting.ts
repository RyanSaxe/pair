/**
 * DOM targeting, interactive control pass-through detection, text-glyph hit
 * testing, and dynamic Comment/Capture mode cursor stylesheets.
 */
import type { Anchor } from "@ryansaxe/pair-protocol/overlay-types";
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

export const ELEMENT_HIGHLIGHT_OUTSET = 6;

const BLOCK_HOVER_SELECTOR = [
  "[data-diagram]",
  "[data-code-file]",
  "[data-card]",
  ".pk-callout",
  ".pk-card",
  ".pk-metric",
  ".pk-decision",
  ".pk-checklist",
  ".pk-fold",
  ".card",
  "article",
  "figure",
  "table",
  "pre",
  "blockquote",
  "p",
  "h1",
  "h2",
  "h3",
  "h4",
  "h5",
  "h6",
  "li",
  "dt",
  "dd",
].join(", ");

const CLICK_TARGET_SELECTOR = `${BLOCK_HOVER_SELECTOR}, ${INTERACTIVE_CONTROL_SELECTOR}`;

const CONTAINER_TARGET_SELECTOR = "aside, section, article, form";

const EMBEDDED_WIDGET_CHILD_SELECTOR =
  ":scope > pre, :scope > table, :scope > svg, :scope > img, :scope > canvas, :scope > figure";

const EXCLUDED_CURSOR_DESCENDANTS =
  ":not([data-pair-ignore]):not([data-pair-ignore] *)";

const TEXT_CURSOR_SELECTOR =
  "p, h1, h2, h3, h4, h5, h6, li, dt, dd, pre, code, blockquote, td, th, figcaption";

export const COMMENT_MODE_CSS = [
  `[data-pair-comment-mode="true"] [data-pair-comment-target="true"]${EXCLUDED_CURSOR_DESCENDANTS}, [data-pair-comment-mode="true"] [data-pair-comment-target="true"] *${EXCLUDED_CURSOR_DESCENDANTS} { cursor: pointer !important; }`,
  `[data-pair-comment-mode="true"]:not([data-pair-comment-alt="true"]) [data-pair-comment-target="true"]:is(${TEXT_CURSOR_SELECTOR})${EXCLUDED_CURSOR_DESCENDANTS}, [data-pair-comment-mode="true"]:not([data-pair-comment-alt="true"]) [data-pair-comment-target="true"] :is(${TEXT_CURSOR_SELECTOR})${EXCLUDED_CURSOR_DESCENDANTS} { cursor: text !important; }`,
  `[data-pair-comment-mode="true"]:not([data-pair-comment-alt="true"]) [data-pair-comment-target="true"] :is(${POINTER_CONTROL_SELECTOR})${EXCLUDED_CURSOR_DESCENDANTS}, [data-pair-comment-mode="true"]:not([data-pair-comment-alt="true"]) [data-pair-comment-target="true"] :is(${POINTER_CONTROL_SELECTOR})${EXCLUDED_CURSOR_DESCENDANTS} * { cursor: pointer !important; }`,
  `[data-pair-comment-mode="true"]:not([data-pair-comment-alt="true"]) [data-pair-comment-target="true"] :is(${TEXT_INPUT_SELECTOR})${EXCLUDED_CURSOR_DESCENDANTS} { cursor: text !important; }`,
  `[data-pair-capture-mode="true"], [data-pair-capture-mode="true"] * { cursor: crosshair !important; user-select: none !important; -webkit-user-select: none !important; touch-action: none !important; }`,
].join("\n");

const PAGE_SHELL_SELECTOR = [
  "#__pair_tsx_root__",
  "main",
  ".pk-page",
  "[data-pair-canvas]",
].join(", ");

const EXCLUDED_CHROME_SELECTOR =
  ".pk-code-add-btn, [data-pair-annotate-trigger], [data-pair-ignore]";

const MEDIA_TARGET_SELECTOR = "img, svg, canvas, video";

function isPageShellElement(el: Element): boolean {
  if (el === document.body || el === document.documentElement) return true;
  if (el.matches(PAGE_SHELL_SELECTOR)) return true;
  if (el.querySelector("main, .pk-page, [data-pair-canvas]") !== null) {
    return true;
  }
  if (el.matches(BLOCK_HOVER_SELECTOR) || hasVisibleCardChrome(el)) {
    return false;
  }
  const r = el.getBoundingClientRect();
  return (
    r.width >= window.innerWidth * 0.6 && r.height >= window.innerHeight * 0.8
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
  return hit.closest(EXCLUDED_CHROME_SELECTOR) !== null;
}

export function isInteractiveControl(hit: Element): boolean {
  if (hit instanceof HTMLElement && hit.isContentEditable) return true;
  return hit.closest(INTERACTIVE_CONTROL_SELECTOR) !== null;
}

export function hasActiveTextSelection(): boolean {
  const sel = window.getSelection();
  return Boolean(sel && !sel.isCollapsed && sel.toString().trim().length > 0);
}

function isNonTransparent(color: string): boolean {
  const normalized = color.trim().toLowerCase();
  if (!normalized || normalized === "transparent") return false;
  return !/^rgba\(\s*0\s*,\s*0\s*,\s*0\s*,\s*0(?:\.0+)?\s*\)$/.test(normalized);
}

function hasCardBorder(style: CSSStyleDeclaration): boolean {
  const hasBorder =
    Number.parseFloat(style.borderTopWidth) > 0 ||
    Number.parseFloat(style.borderLeftWidth) > 0;
  if (!hasBorder) return false;
  return (
    Number.parseFloat(style.borderTopLeftRadius) > 0 ||
    isNonTransparent(style.backgroundColor)
  );
}

function hasVisibleCardChrome(el: Element): boolean {
  if (
    typeof window === "undefined" ||
    typeof window.getComputedStyle !== "function"
  ) {
    return false;
  }
  const style = window.getComputedStyle(el);
  if (style.display === "inline") return false;
  const hasShadow = style.boxShadow !== "none" && style.boxShadow.length > 0;
  return hasCardBorder(style) || hasShadow;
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
    el.closest(".pk-card, .card, [data-card], section, article"),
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

function hasDirectTextContent(el: Element): boolean {
  for (const node of Array.from(el.childNodes)) {
    if (node.nodeType === 3 && (node.textContent?.trim().length ?? 0) > 0) {
      return true;
    }
  }
  return false;
}

function isWhitespaceOnlyContainer(hit: Element, container: Element): boolean {
  if (isPageShellElement(container)) return true;
  if (hasVisibleCardChrome(container)) return false;
  if (hit !== container || hasDirectTextContent(container)) return false;
  return container.querySelectorAll(BLOCK_HOVER_SELECTOR).length >= 2;
}

function validTarget(el: Element | null): Element | null {
  return el && !isPageShellElement(el) ? el : null;
}

function directContentTarget(
  hit: Element,
  container: Element | null,
): Element | null {
  return (
    validTarget(findVisualBlockBeforeContainer(hit, container)) ??
    validTarget(hit.closest(MEDIA_TARGET_SELECTOR)) ??
    (hasDirectTextContent(hit) ? validTarget(hit) : null)
  );
}

function resolveAnnotatableContent(
  hit: Element,
  includeControls: boolean,
): Element | null {
  const selector = includeControls
    ? CLICK_TARGET_SELECTOR
    : BLOCK_HOVER_SELECTOR;
  const specific = validTarget(hit.closest(selector));
  const container = hit.closest(CONTAINER_TARGET_SELECTOR);
  if (specific && (!container || container.contains(specific))) {
    return specific;
  }
  const direct = directContentTarget(hit, container);
  if (direct) return direct;
  return container && !isWhitespaceOnlyContainer(hit, container)
    ? container
    : null;
}

export function pickClickTarget(hit: Element): Element | null {
  return resolveAnnotatableContent(hit, true);
}

export function pickHoverBlock(hit: Element, altKey: boolean): Element | null {
  if (altKey) {
    const control = hit.closest(INTERACTIVE_CONTROL_SELECTOR);
    if (control) return control;
  } else if (isInteractiveControl(hit)) {
    return null;
  }
  return resolveAnnotatableContent(hit, false);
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
