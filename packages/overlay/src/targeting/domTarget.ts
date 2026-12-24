/**
 * Pure DOM targeting, interactive control detection, point-based element
 * resolution through `pointer-events: none` (Pick element shield), ephemeral
 * popup labeling, region/element anchor building, and text selection capture.
 */
import type { Anchor } from "@ryansaxe/pair-protocol/overlay-types";
import {
  captureTextAnchor,
  clipRectToAncestors,
  computeStableSelector,
  type TextAnchor,
} from "../anchors.ts";
import { isIgnoredElement } from "../lib/dom.ts";
import { isOverlayOrProbeNode } from "../lib/hostObserver.ts";
import { findScrollContainer } from "../store/reviewHelpers.ts";
import { readLayoutViewportSize, readViewportSize } from "../viewport.ts";

export interface BoxRect {
  readonly left: number;
  readonly top: number;
  readonly width: number;
  readonly height: number;
}

export interface SelectionRect extends BoxRect {
  readonly docLeft: number;
  readonly docTop: number;
}

export interface SelectionDraft {
  readonly anchor: TextAnchor;
  readonly rect: SelectionRect;
  readonly docRect: BoxRect;
}

export const ELEMENT_HIGHLIGHT_OUTSET = 6;

const NATIVE_INTERACTIVE_SELECTOR =
  'a[href], button, input, select, textarea, summary, label, option, [contenteditable]:not([contenteditable="false"])';
const PICK_SNAP_CONTROL_SELECTOR =
  'a[href], button, input, select, textarea, summary, option, [role="option"], [role="menuitem"], [role="menuitemcheckbox"], [role="menuitemradio"], [role="switch"], [role="slider"], [role="tab"], [role="checkbox"], [role="radio"], [role="button"]';
const ARIA_WIDGET_ROLE_SELECTOR =
  '[role="button"], [role="link"], [role="switch"], [role="slider"], [role="tab"], [role="checkbox"], [role="radio"], [role="option"], [role="menuitem"], [role="menuitemcheckbox"], [role="menuitemradio"], [role="combobox"], [role="listbox"], [role="menu"], [role="spinbutton"], [role="textbox"], [role="searchbox"], [role="treeitem"]';
const EPHEMERAL_POPUP_SELECTOR =
  '[role="listbox"], [role="menu"], [role="tooltip"], [data-radix-popper-content-wrapper]';
const BLOCK_HOVER_SELECTOR =
  "[data-diagram], [data-code-file], [data-card], .pk-callout, .pk-card, .pk-metric, .pk-decision, .pk-checklist, .pk-fold, .card, article, figure, table, pre, blockquote, p, h1, h2, h3, h4, h5, h6, li, dt, dd";
const CONTAINER_TARGET_SELECTOR = "aside, section, article, form";
const EMBEDDED_WIDGET_CHILD_SELECTOR =
  ":scope > pre, :scope > table, :scope > svg, :scope > img, :scope > canvas, :scope > figure";
const PAGE_SHELL_SELECTOR =
  "#__pair_tsx_root__, main, .pk-page, [data-pair-canvas]";
const EXCLUDED_CHROME_SELECTOR =
  ".pk-code-add-btn, [data-pair-annotate-trigger], [data-pair-ignore]";
const MEDIA_TARGET_SELECTOR = "img, svg, canvas, video";
const SCROLLABLE_Y_VALUES = new Set(["auto", "scroll"]);
const REACT_POINTER_PROPS = [
  "onPointerDown",
  "onPointerUp",
  "onMouseDown",
] as const;

const isDocumentEdge = (el: Element | null): boolean =>
  !el || el === document.body || el === document.documentElement;

function hasReactProp(el: Element, propNames: readonly string[]): boolean {
  for (const key of Object.keys(el)) {
    if (!key.startsWith("__reactProps$")) continue;
    const props: unknown = Reflect.get(el, key);
    if (typeof props !== "object" || props === null) continue;
    if (propNames.some((n) => typeof Reflect.get(props, n) === "function")) {
      return true;
    }
  }
  return false;
}

function hasCardBorder(style: CSSStyleDeclaration): boolean {
  const hasBorder =
    Number.parseFloat(style.borderTopWidth) > 0 ||
    Number.parseFloat(style.borderLeftWidth) > 0;
  if (!hasBorder) return false;
  const bg = style.backgroundColor.trim().toLowerCase();
  const opaqueBg =
    Boolean(bg) &&
    bg !== "transparent" &&
    !/^rgba\(\s*0\s*,\s*0\s*,\s*0\s*,\s*0(?:\.0+)?\s*\)$/.test(bg);
  return Number.parseFloat(style.borderTopLeftRadius) > 0 || opaqueBg;
}

function hasVisibleCardChrome(el: Element): boolean {
  if (typeof window === "undefined" || !window.getComputedStyle) return false;
  const style = window.getComputedStyle(el);
  if (style.display === "inline") return false;
  if (style.boxShadow !== "none" && style.boxShadow.length > 0) return true;
  return hasCardBorder(style);
}

function isFocusableRegionContainer(el: Element): boolean {
  if (el.matches(ARIA_WIDGET_ROLE_SELECTOR)) return false;
  if (
    el.querySelector(NATIVE_INTERACTIVE_SELECTOR) !== null ||
    el.querySelector(ARIA_WIDGET_ROLE_SELECTOR) !== null
  ) {
    return true;
  }
  const rect = el.getBoundingClientRect();
  return hasVisibleCardChrome(el) && rect.width >= 200 && rect.height >= 120;
}

function isCustomInteractiveElement(el: Element): boolean {
  if (
    el.hasAttribute("onclick") ||
    (el instanceof HTMLElement && el.onclick !== null) ||
    (typeof window !== "undefined" &&
      window.getComputedStyle(el).cursor === "pointer") ||
    hasReactProp(el, ["onClick"])
  ) {
    return true;
  }
  if (isFocusableRegionContainer(el)) return false;
  return (
    el.matches('[tabindex]:not([tabindex="-1"])') ||
    hasReactProp(el, REACT_POINTER_PROPS)
  );
}

export function isInteractiveCustomControl(
  hit: Element,
  stopAt: Element | null = null,
): boolean {
  for (
    let cursor: Element | null = hit;
    cursor && !isDocumentEdge(cursor);
    cursor = cursor.parentElement
  ) {
    if (isCustomInteractiveElement(cursor)) return true;
    if (cursor === stopAt) break;
  }
  return false;
}

function isPageShellElement(el: Element): boolean {
  if (isDocumentEdge(el) || el.matches(PAGE_SHELL_SELECTOR)) return true;
  if (el.querySelector("main, .pk-page, [data-pair-canvas]") !== null) {
    return true;
  }
  if (el.matches(BLOCK_HOVER_SELECTOR) || hasVisibleCardChrome(el)) {
    return false;
  }
  const r = el.getBoundingClientRect();
  const vp = readLayoutViewportSize();
  return r.width >= vp.width * 0.6 && r.height >= vp.height * 0.8;
}

export function isExcludedHostTarget(
  hit: Element,
  hostElement: HTMLElement,
  ignoreSelectors?: readonly string[],
): boolean {
  return (
    hit === hostElement ||
    hostElement.contains(hit) ||
    isIgnoredElement(hit, ignoreSelectors) ||
    isPageShellElement(hit) ||
    hit.closest(EXCLUDED_CHROME_SELECTOR) !== null
  );
}

export function isNativeInteractive(hit: Element): boolean {
  return (
    (hit instanceof HTMLElement && hit.isContentEditable) ||
    hit.closest(NATIVE_INTERACTIVE_SELECTOR) !== null
  );
}

export function isAriaWidgetOrPopup(hit: Element): boolean {
  if (
    hit.closest(ARIA_WIDGET_ROLE_SELECTOR) !== null ||
    hit.closest(EPHEMERAL_POPUP_SELECTOR) !== null
  ) {
    return true;
  }
  const oriented = hit.closest("[data-orientation]");
  return (
    oriented !== null && oriented.querySelector('[role="slider"]') !== null
  );
}

export const isEphemeralPopupElement = (el: Element): boolean =>
  el.closest(EPHEMERAL_POPUP_SELECTOR) !== null;

export function hasActiveTextSelection(): boolean {
  const sel = window.getSelection();
  return Boolean(sel && !sel.isCollapsed && sel.toString().trim().length > 0);
}

export function isMeaningfulMutation(
  rec: MutationRecord,
  hostElement: HTMLElement,
): boolean {
  if (isOverlayOrProbeNode(rec.target, hostElement)) return false;
  if (rec.type === "attributes") {
    const attr = rec.attributeName;
    if (!attr || attr.startsWith("data-pair-")) return false;
    return (
      !(rec.target instanceof Element) ||
      rec.target.getAttribute(attr) !== rec.oldValue
    );
  }
  if (rec.type === "characterData") {
    return rec.target.textContent !== rec.oldValue;
  }
  if (rec.type === "childList") {
    return [...rec.addedNodes, ...rec.removedNodes].some(
      (n) => !isOverlayOrProbeNode(n, hostElement),
    );
  }
  return true;
}

function truncateLabel(text: string, max = 56): string {
  const clean = text.trim().replaceAll(/\s+/g, " ");
  if (clean.length <= max) return clean;
  const cut = clean.slice(0, max - 1).trimEnd();
  const lastSpace = cut.lastIndexOf(" ");
  return `${lastSpace > max * 0.55 ? cut.slice(0, lastSpace) : cut}…`;
}

const labelForControlId = (id: string): string | null =>
  id
    ? document
        .querySelector(`label[for="${CSS.escape(id)}"]`)
        ?.textContent?.trim() || null
    : null;

function readPopupTriggerLabel(popup: Element): string | null {
  const trigger = popup.id
    ? document.querySelector(`[aria-controls="${CSS.escape(popup.id)}"]`)
    : document.querySelector('[aria-expanded="true"]');
  if (!trigger) return null;
  return (
    trigger.getAttribute("aria-label") ||
    labelForControlId(trigger.id) ||
    trigger.closest("label")?.textContent?.trim() ||
    trigger.textContent?.trim() ||
    null
  );
}

function ephemeralPopupLabel(el: Element): string | null {
  const popup = el.closest('[role="listbox"], [role="menu"]');
  if (!popup) return null;
  const raw = el instanceof HTMLElement ? el.innerText : (el.textContent ?? "");
  const itemText = raw.trim().replaceAll(/\s+/g, " ");
  if (!itemText) return null;
  const triggerLabel = readPopupTriggerLabel(popup);
  return triggerLabel ? `${itemText} (${triggerLabel})` : itemText;
}

function formControlLabel(el: Element): string | null {
  if (
    !(
      el instanceof HTMLInputElement ||
      el instanceof HTMLSelectElement ||
      el instanceof HTMLTextAreaElement
    )
  ) {
    return null;
  }
  return (
    el.closest("label")?.textContent?.trim() ||
    labelForControlId(el.id) ||
    el.getAttribute("placeholder") ||
    el.getAttribute("name")
  );
}

const queryText = (root: Element | null, sel: string): string | null =>
  root?.querySelector(sel)?.textContent?.trim() || null;

function visualOrControlLabel(el: Element): string | null {
  const ctrl = formControlLabel(el);
  if (ctrl) return ctrl;
  const direct = queryText(el, "figcaption") ?? queryText(el, "h1, h2, h3, h4");
  if (direct) return direct;
  const isVisual =
    el.matches("[data-diagram], [data-chart], figure, svg") ||
    el.querySelector("svg") !== null;
  if (!isVisual) return null;
  return queryText(
    el.closest(".pk-card, .card, [data-card], section, article"),
    "h1, h2, h3, h4",
  );
}

export function labelForElement(el: Element): string {
  const picked =
    ephemeralPopupLabel(el) ??
    el.getAttribute("data-label") ??
    el.getAttribute("aria-label") ??
    el.getAttribute("data-code-file") ??
    visualOrControlLabel(el);
  if (picked) return truncateLabel(picked);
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

function isVisualBlock(el: Element, container: Element | null): boolean {
  const rect = el.getBoundingClientRect();
  if (rect.width < 32 || rect.height < 20) return false;
  const chrome = hasVisibleCardChrome(el);
  if (chrome && (!container || !hasVisibleCardChrome(container))) return true;
  const cr = container?.getBoundingClientRect();
  if (cr && rect.width * rect.height >= cr.width * cr.height * 0.85) {
    return false;
  }
  return chrome || el.querySelector(EMBEDDED_WIDGET_CHILD_SELECTOR) !== null;
}

function findVisualBlockBeforeContainer(
  hit: Element,
  container: Element | null,
): Element | null {
  for (
    let cur: Element | null = hit;
    cur && cur !== container && !isDocumentEdge(cur);
    cur = cur.parentElement
  ) {
    if (isVisualBlock(cur, container)) return cur;
  }
  return null;
}

const validTarget = (el: Element | null): Element | null =>
  el && !isPageShellElement(el) ? el : null;

function isWhitespaceOnlyContainer(hit: Element, container: Element): boolean {
  if (isPageShellElement(container) || hasVisibleCardChrome(container)) {
    return isPageShellElement(container);
  }
  return (
    hit === container &&
    !hasDirectTextContent(container) &&
    container.querySelectorAll(BLOCK_HOVER_SELECTOR).length >= 2
  );
}

export function pickClickTarget(hit: Element): Element | null {
  const specific = validTarget(hit.closest(BLOCK_HOVER_SELECTOR));
  const container = hit.closest(CONTAINER_TARGET_SELECTOR);
  if (specific && (!container || container.contains(specific))) return specific;
  const direct =
    validTarget(findVisualBlockBeforeContainer(hit, container)) ??
    validTarget(hit.closest(MEDIA_TARGET_SELECTOR)) ??
    (hasDirectTextContent(hit) ? validTarget(hit) : null);
  if (direct) return direct;
  return container && !isWhitespaceOnlyContainer(hit, container)
    ? container
    : null;
}

export function pickHoverBlock(
  hit: Element,
  reacted: WeakSet<Element>,
): Element | null {
  if (
    isNativeInteractive(hit) ||
    isAriaWidgetOrPopup(hit) ||
    reacted.has(hit)
  ) {
    return null;
  }
  const block = pickClickTarget(hit);
  if (!block || isInteractiveCustomControl(hit, block)) return null;
  for (let cur: Element | null = hit; cur; cur = cur.parentElement) {
    if (reacted.has(cur)) return null;
    if (cur === block) break;
  }
  return block;
}

function isPickableCandidate(
  el: Element,
  hostElement: HTMLElement,
  ignoreSelectors?: readonly string[],
): boolean {
  return (
    el !== hostElement &&
    !hostElement.contains(el) &&
    !isIgnoredElement(el, ignoreSelectors) &&
    el.closest(EXCLUDED_CHROME_SELECTOR) === null
  );
}

function isVisiblePointHit(
  el: Element,
  point: { x: number; y: number },
): boolean {
  const r = el.getBoundingClientRect();
  if (
    r.width <= 0 ||
    r.height <= 0 ||
    point.x < r.left ||
    point.x > r.right ||
    point.y < r.top ||
    point.y > r.bottom
  ) {
    return false;
  }
  const cs = window.getComputedStyle(el);
  return (
    cs.display !== "none" && cs.visibility !== "hidden" && cs.opacity !== "0"
  );
}

function descendIntoChildAtPoint(
  root: Element,
  point: { x: number; y: number },
  ignoreSelectors?: readonly string[],
): Element {
  let current = root;
  for (let depth = 0; depth < 12; depth += 1) {
    let matched: Element | null = null;
    const children = Array.from(current.children);
    for (let i = children.length - 1; i >= 0; i -= 1) {
      const child = children[i];
      if (
        child &&
        !isIgnoredElement(child, ignoreSelectors) &&
        isVisiblePointHit(child, point)
      ) {
        matched = child;
        break;
      }
    }
    if (!matched) break;
    current = matched;
  }
  return current;
}

function findInteractivePickTarget(
  deepest: Element,
  hostElement: HTMLElement,
  ignoreSelectors?: readonly string[],
): Element | null {
  let found: Element | null = null;
  for (
    let cur: Element | null = deepest;
    cur && !isPageShellElement(cur);
    cur = cur.parentElement
  ) {
    if (
      isPickableCandidate(cur, hostElement, ignoreSelectors) &&
      isCustomInteractiveElement(cur)
    ) {
      found = cur;
      if (window.getComputedStyle(cur).display !== "inline") return cur;
    } else if (found) {
      return found;
    }
    if (cur.matches(`${BLOCK_HOVER_SELECTOR}, ${CONTAINER_TARGET_SELECTOR}`)) {
      break;
    }
  }
  return found;
}

function findNestedScrollBox(el: Element): Element | null {
  for (
    let cur = el.parentElement;
    cur && !isDocumentEdge(cur);
    cur = cur.parentElement
  ) {
    if (isPageShellElement(cur)) return null;
    if (SCROLLABLE_Y_VALUES.has(window.getComputedStyle(cur).overflowY)) {
      return cur;
    }
  }
  return null;
}

function resolveScrollItemPick(deepest: Element): Element | null {
  const scrollBox = findNestedScrollBox(deepest);
  if (!scrollBox) return null;
  const resolved = pickClickTarget(deepest);
  if (resolved && resolved !== scrollBox && scrollBox.contains(resolved)) {
    return resolved;
  }
  let cur = deepest;
  while (
    window.getComputedStyle(cur).display === "inline" &&
    cur.parentElement &&
    cur.parentElement !== scrollBox &&
    !isDocumentEdge(cur.parentElement)
  ) {
    cur = cur.parentElement;
  }
  return cur;
}

const DIRECT_PICK_SELECTORS = [
  ".pk-badge, [data-badge]",
  "canvas, img, video",
  "svg",
  "td, th",
] as const;

function matchDirectPickSelector(
  deepest: Element,
  hostElement: HTMLElement,
  ignoreSelectors?: readonly string[],
): Element | null {
  for (const sel of DIRECT_PICK_SELECTORS) {
    const el = deepest.closest(sel);
    if (
      el &&
      !isPageShellElement(el) &&
      isPickableCandidate(el, hostElement, ignoreSelectors)
    ) {
      return el;
    }
  }
  return null;
}

function resolvePickFromDeepest(
  deepest: Element,
  hostElement: HTMLElement,
  ignoreSelectors?: readonly string[],
): Element | null {
  const snapped = deepest.closest(PICK_SNAP_CONTROL_SELECTOR);
  if (snapped && isPickableCandidate(snapped, hostElement, ignoreSelectors)) {
    return snapped;
  }
  const direct =
    matchDirectPickSelector(deepest, hostElement, ignoreSelectors) ??
    findInteractivePickTarget(deepest, hostElement, ignoreSelectors) ??
    resolveScrollItemPick(deepest);
  if (direct) return direct;
  return isPageShellElement(deepest)
    ? null
    : (pickClickTarget(deepest) ?? deepest);
}

export function resolveTargetUnderPoint(
  point: { x: number; y: number },
  hostElement: HTMLElement,
  ignoreSelectors?: readonly string[],
): Element | null {
  const top =
    document
      .elementsFromPoint(point.x, point.y)
      .find(
        (el) =>
          !isDocumentEdge(el) &&
          isPickableCandidate(el, hostElement, ignoreSelectors),
      ) ?? document.body;
  if (!top) return null;
  const deepest = descendIntoChildAtPoint(top, point, ignoreSelectors);
  return isPickableCandidate(deepest, hostElement, ignoreSelectors)
    ? resolvePickFromDeepest(deepest, hostElement, ignoreSelectors)
    : null;
}

export function rectFromTarget(target: Element): BoxRect | null {
  const clipped = clipRectToAncestors(target, target.getBoundingClientRect());
  return clipped
    ? {
        left: clipped.left,
        top: clipped.top,
        width: clipped.width,
        height: clipped.height,
      }
    : null;
}

export function computeDragBox(
  start: { x: number; y: number },
  end: { x: number; y: number },
): BoxRect {
  return {
    left: Math.min(start.x, end.x),
    top: Math.min(start.y, end.y),
    width: Math.max(24, Math.abs(end.x - start.x)),
    height: Math.max(24, Math.abs(end.y - start.y)),
  };
}

export function buildElementAnchor(target: Element): {
  anchor: Anchor;
  rect: BoxRect;
  captureCrop: boolean;
} {
  const raw = target.getBoundingClientRect();
  const r = clipRectToAncestors(target, raw) ?? raw;
  const scrollContainer = findScrollContainer(target.parentElement);
  return {
    anchor: {
      kind: "element",
      selector: computeStableSelector(target),
      label: labelForElement(target),
      scrollY: Math.max(
        0,
        Math.round(scrollContainer?.scrollTop ?? window.scrollY),
      ),
    },
    rect: { left: r.left, top: r.top, width: r.width, height: r.height },
    captureCrop: isEphemeralPopupElement(target),
  };
}

const rectEncloses = (outer: DOMRect, inner: BoxRect): boolean =>
  outer.left <= inner.left + 4 &&
  outer.right >= inner.left + inner.width - 4 &&
  outer.top <= inner.top + 4 &&
  outer.bottom >= inner.top + inner.height - 4;

function resolveRegionHost(
  centerEl: Element,
  dragRect: BoxRect,
  hostElement: HTMLElement,
): Element {
  let cur: Element = centerEl;
  while (!isDocumentEdge(cur)) {
    const parent = cur.parentElement;
    if (
      !parent ||
      parent === document.documentElement ||
      parent === hostElement
    ) {
      break;
    }
    if (
      cur.tagName !== "DETAILS" &&
      rectEncloses(cur.getBoundingClientRect(), dragRect)
    ) {
      return cur;
    }
    cur = parent;
  }
  return cur === document.documentElement ? document.body : cur;
}

export function buildRegionAnchor(
  dragRect: BoxRect,
  hostElement: HTMLElement,
  ignoreSelectors?: readonly string[],
): { anchor: Anchor; mermaidSource?: string } {
  const centerEl =
    resolveTargetUnderPoint(
      {
        x: dragRect.left + dragRect.width / 2,
        y: dragRect.top + dragRect.height / 2,
      },
      hostElement,
      ignoreSelectors,
    ) ?? document.body;
  const hostEl = resolveRegionHost(centerEl, dragRect, hostElement);
  const hr = hostEl.getBoundingClientRect();
  const w = Math.max(1, hr.width);
  const h = Math.max(1, hr.height);
  const mermaidSource =
    centerEl
      .closest("[data-mermaid-source]")
      ?.getAttribute("data-mermaid-source") ?? undefined;
  return {
    anchor: {
      kind: "region",
      hostSelector: computeStableSelector(hostEl),
      label: `Region · ${labelForElement(centerEl)}`,
      relBox: {
        x: (dragRect.left - hr.left) / w,
        y: (dragRect.top - hr.top) / h,
        w: dragRect.width / w,
        h: dragRect.height / h,
        offsetY: Math.round(dragRect.top - hr.top),
        pxHeight: Math.round(dragRect.height),
      },
      scrollY: Math.max(0, Math.round(window.scrollY)),
    },
    mermaidSource,
  };
}

function measureSelectionRect(range: Range): DOMRect | null {
  const raw = range.getBoundingClientRect();
  if (raw.width > 0 || raw.height > 0) return raw;
  const rects = Array.from(range.getClientRects()).filter(
    (r) => r.width > 0 || r.height > 0,
  );
  const first = rects[0];
  if (!first) return null;
  let { left, top, right, bottom } = first;
  for (const r of rects.slice(1)) {
    left = Math.min(left, r.left);
    top = Math.min(top, r.top);
    right = Math.max(right, r.right);
    bottom = Math.max(bottom, r.bottom);
  }
  return new DOMRect(left, top, right - left, bottom - top);
}

function extractSelectionRange(
  hostElement: HTMLElement,
  ignoreSelectors?: readonly string[],
): Range | null {
  const sel = window.getSelection();
  if (
    !sel ||
    sel.isCollapsed ||
    sel.rangeCount === 0 ||
    !sel.toString().trim()
  ) {
    return null;
  }
  const range = sel.getRangeAt(0);
  const ignored =
    hostElement.contains(range.commonAncestorContainer) ||
    isIgnoredElement(range.commonAncestorContainer, ignoreSelectors) ||
    isIgnoredElement(range.startContainer, ignoreSelectors) ||
    isIgnoredElement(range.endContainer, ignoreSelectors);
  return ignored ? null : range;
}

function clipSelectionRange(range: Range): DOMRect | null {
  const rawRect = measureSelectionRect(range);
  if (!rawRect) return null;
  const node = range.commonAncestorContainer;
  return clipRectToAncestors(
    node instanceof Element ? node : node.parentElement,
    rawRect,
  );
}

export function readCurrentSelection(
  hostElement: HTMLElement,
  allowOffscreen: boolean,
  ignoreSelectors?: readonly string[],
): SelectionDraft | null {
  const range = extractSelectionRange(hostElement, ignoreSelectors);
  if (!range) return null;
  const anchor = captureTextAnchor(range);
  const clipped = anchor ? clipSelectionRange(range) : null;
  if (!anchor || !clipped) return null;
  if (
    !allowOffscreen &&
    (clipped.bottom < 0 || clipped.top > readViewportSize().height)
  ) {
    return null;
  }
  const docRect = {
    left: clipped.left + window.scrollX,
    top: clipped.top + window.scrollY,
    width: clipped.width,
    height: clipped.height,
  };
  return {
    anchor,
    rect: {
      left: clipped.left,
      top: clipped.top,
      width: clipped.width,
      height: clipped.height,
      docLeft: docRect.left,
      docTop: docRect.top,
    },
    docRect,
  };
}
