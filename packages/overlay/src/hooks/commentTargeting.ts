/**
 * DOM target sizing, HTML-spec native interactive check, point-based element
 * resolution through `pointer-events: none` (for Pick element shield), and
 * ephemeral popup context labeling.
 */
import type { Anchor } from "@ryansaxe/pair-protocol/overlay-types";
import { computeStableSelector } from "../anchors.ts";
import { isIgnoredElement } from "../chromeIgnore.ts";
import { readLayoutViewportSize } from "../viewport.ts";

export interface BoxRect {
  left: number;
  top: number;
  width: number;
  height: number;
}

export const ELEMENT_HIGHLIGHT_OUTSET = 6;

const NATIVE_INTERACTIVE_SELECTOR = [
  "a[href]",
  "button",
  "input",
  "select",
  "textarea",
  "summary",
  "label",
  "option",
  '[contenteditable]:not([contenteditable="false"])',
].join(", ");

const PICK_SNAP_CONTROL_SELECTOR = [
  "a[href]",
  "button",
  "input",
  "select",
  "textarea",
  "summary",
  "option",
  '[role="option"]',
  '[role="menuitem"]',
  '[role="menuitemcheckbox"]',
  '[role="menuitemradio"]',
  '[role="switch"]',
  '[role="slider"]',
  '[role="tab"]',
  '[role="checkbox"]',
  '[role="radio"]',
  '[role="button"]',
].join(", ");

const ARIA_WIDGET_ROLE_SELECTOR = [
  '[role="button"]',
  '[role="link"]',
  '[role="switch"]',
  '[role="slider"]',
  '[role="tab"]',
  '[role="checkbox"]',
  '[role="radio"]',
  '[role="option"]',
  '[role="menuitem"]',
  '[role="menuitemcheckbox"]',
  '[role="menuitemradio"]',
  '[role="combobox"]',
  '[role="listbox"]',
  '[role="menu"]',
  '[role="spinbutton"]',
  '[role="textbox"]',
  '[role="searchbox"]',
  '[role="treeitem"]',
].join(", ");

const EPHEMERAL_POPUP_SELECTOR = [
  '[role="listbox"]',
  '[role="menu"]',
  '[role="tooltip"]',
  "[data-radix-popper-content-wrapper]",
].join(", ");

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

const CONTAINER_TARGET_SELECTOR = "aside, section, article, form";

const EMBEDDED_WIDGET_CHILD_SELECTOR =
  ":scope > pre, :scope > table, :scope > svg, :scope > img, :scope > canvas, :scope > figure";

const PAGE_SHELL_SELECTOR = [
  "#__pair_tsx_root__",
  "main",
  ".pk-page",
  "[data-pair-canvas]",
].join(", ");

const EXCLUDED_CHROME_SELECTOR =
  ".pk-code-add-btn, [data-pair-annotate-trigger], [data-pair-ignore]";

const MEDIA_TARGET_SELECTOR = "img, svg, canvas, video";
const PICK_MEDIA_SELECTOR = "canvas, img, video";
const PICK_CELL_SELECTOR = "td, th";
const PICK_BADGE_SELECTOR = ".pk-badge, [data-badge]";
const SCROLLABLE_Y_VALUES = new Set(["auto", "scroll"]);
const REACT_CLICK_PROP = "onClick";
const REACT_POINTER_PROPS = [
  "onPointerDown",
  "onPointerUp",
  "onMouseDown",
] as const;

function hasReactProp(el: Element, propNames: readonly string[]): boolean {
  for (const key of Object.keys(el)) {
    if (!key.startsWith("__reactProps$")) continue;
    const props: unknown = Reflect.get(el, key);
    if (typeof props !== "object" || props === null) continue;
    for (const propName of propNames) {
      if (typeof Reflect.get(props, propName) === "function") return true;
    }
  }
  return false;
}

function hasReactClickHandler(el: Element): boolean {
  return hasReactProp(el, [REACT_CLICK_PROP]);
}

function hasReactPointerHandler(el: Element): boolean {
  return hasReactProp(el, REACT_POINTER_PROPS);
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

function isPointerCursor(el: Element): boolean {
  if (
    typeof window === "undefined" ||
    typeof window.getComputedStyle !== "function"
  ) {
    return false;
  }
  return window.getComputedStyle(el).cursor === "pointer";
}

function isCustomInteractiveElement(el: Element): boolean {
  if (el.hasAttribute("onclick")) return true;
  if (el instanceof HTMLElement && el.onclick !== null) return true;
  if (isPointerCursor(el) || hasReactClickHandler(el)) return true;
  if (isFocusableRegionContainer(el)) return false;
  if (el.matches('[tabindex]:not([tabindex="-1"])')) return true;
  return hasReactPointerHandler(el);
}

export function isInteractiveCustomControl(
  hit: Element,
  stopAt: Element | null = null,
): boolean {
  let cursor: Element | null = hit;
  while (
    cursor &&
    cursor !== document.body &&
    cursor !== document.documentElement
  ) {
    if (isCustomInteractiveElement(cursor)) return true;
    if (cursor === stopAt) break;
    cursor = cursor.parentElement;
  }
  return false;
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
  const vp = readLayoutViewportSize();
  return r.width >= vp.width * 0.6 && r.height >= vp.height * 0.8;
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

export function isNativeInteractive(hit: Element): boolean {
  if (hit instanceof HTMLElement && hit.isContentEditable) return true;
  return hit.closest(NATIVE_INTERACTIVE_SELECTOR) !== null;
}

export function isEphemeralPopupElement(el: Element): boolean {
  return el.closest(EPHEMERAL_POPUP_SELECTOR) !== null;
}

export function hasActiveTextSelection(): boolean {
  const sel = window.getSelection();
  return Boolean(sel && !sel.isCollapsed && sel.toString().trim().length > 0);
}

function isOverlayOwnedNode(node: Node, hostElement: HTMLElement): boolean {
  if (node === hostElement || hostElement.contains(node)) return true;
  return node instanceof Element && node.hasAttribute("data-pair-safe-probe");
}

function isMeaningfulAttributeMutation(rec: MutationRecord): boolean {
  const attr = rec.attributeName;
  if (!attr || attr.startsWith("data-pair-")) return false;
  if (rec.target instanceof Element) {
    return rec.target.getAttribute(attr) !== rec.oldValue;
  }
  return true;
}

export function isMeaningfulMutation(
  rec: MutationRecord,
  hostElement: HTMLElement,
): boolean {
  if (isOverlayOwnedNode(rec.target, hostElement)) return false;
  if (rec.type === "attributes") return isMeaningfulAttributeMutation(rec);
  if (rec.type === "characterData") {
    return rec.target.textContent !== rec.oldValue;
  }
  if (rec.type === "childList") {
    const nodes = [
      ...Array.from(rec.addedNodes),
      ...Array.from(rec.removedNodes),
    ];
    return nodes.some((n) => !isOverlayOwnedNode(n, hostElement));
  }
  return true;
}

function isSelfContainedVisualBlock(
  el: Element,
  container: Element | null,
): boolean {
  const rect = el.getBoundingClientRect();
  if (rect.width < 32 || rect.height < 20) return false;
  const hasChrome = hasVisibleCardChrome(el);
  if (hasChrome && (!container || !hasVisibleCardChrome(container))) {
    return true;
  }
  if (container) {
    const cr = container.getBoundingClientRect();
    if (rect.width * rect.height >= cr.width * cr.height * 0.85) return false;
  }
  return hasChrome || el.querySelector(EMBEDDED_WIDGET_CHILD_SELECTOR) !== null;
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

function findPopupTriggerLabel(popup: Element): string | null {
  const id = popup.id;
  const trigger = id
    ? document.querySelector(`[aria-controls="${CSS.escape(id)}"]`)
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
  const triggerLabel = findPopupTriggerLabel(popup);
  return triggerLabel ? `${itemText} (${triggerLabel})` : itemText;
}

export function labelForElement(el: Element): string {
  const popup = ephemeralPopupLabel(el);
  if (popup) return truncateLabel(popup);
  const custom =
    el.getAttribute("data-label") ??
    el.getAttribute("aria-label") ??
    el.getAttribute("data-code-file");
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

function resolveAnnotatableContent(hit: Element): Element | null {
  const specific = validTarget(hit.closest(BLOCK_HOVER_SELECTOR));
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
  return resolveAnnotatableContent(hit);
}

function isElementInReactedSet(
  hit: Element,
  stopAt: Element,
  reacted: WeakSet<Element>,
): boolean {
  let cursor: Element | null = hit;
  while (cursor) {
    if (reacted.has(cursor)) return true;
    if (cursor === stopAt) break;
    cursor = cursor.parentElement;
  }
  return false;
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
  const block = resolveAnnotatableContent(hit);
  if (!block || isElementInReactedSet(hit, block, reacted)) return null;
  if (isInteractiveCustomControl(hit, block)) return null;
  return block;
}

function rectContainsPoint(rect: DOMRect, x: number, y: number): boolean {
  return (
    rect.width > 0 &&
    rect.height > 0 &&
    x >= rect.left &&
    x <= rect.right &&
    y >= rect.top &&
    y <= rect.bottom
  );
}

function isVisibleElement(el: Element): boolean {
  const style = window.getComputedStyle(el);
  return (
    style.display !== "none" &&
    style.visibility !== "hidden" &&
    style.opacity !== "0"
  );
}

function descendIntoChildAtPoint(
  root: Element,
  point: { x: number; y: number },
  ignoreSelectors?: readonly string[],
): Element {
  let current = root;
  for (let depth = 0; depth < 12; depth += 1) {
    let matchedChild: Element | null = null;
    const children = Array.from(current.children);
    for (let i = children.length - 1; i >= 0; i -= 1) {
      const child = children[i];
      if (!child || isIgnoredElement(child, ignoreSelectors)) continue;
      if (
        rectContainsPoint(child.getBoundingClientRect(), point.x, point.y) &&
        isVisibleElement(child)
      ) {
        matchedChild = child;
        break;
      }
    }
    if (!matchedChild) break;
    current = matchedChild;
  }
  return current;
}

function isPickableCandidate(
  el: Element,
  hostElement: HTMLElement,
  ignoreSelectors?: readonly string[],
): boolean {
  if (el === hostElement || hostElement.contains(el)) return false;
  if (isIgnoredElement(el, ignoreSelectors)) return false;
  return el.closest(EXCLUDED_CHROME_SELECTOR) === null;
}

function isInlineDisplay(el: Element): boolean {
  if (
    typeof window === "undefined" ||
    typeof window.getComputedStyle !== "function"
  ) {
    return false;
  }
  return window.getComputedStyle(el).display === "inline";
}

function findNestedScrollContainer(el: Element): Element | null {
  if (
    typeof window === "undefined" ||
    typeof window.getComputedStyle !== "function"
  ) {
    return null;
  }
  let cur = el.parentElement;
  while (cur && cur !== document.body && cur !== document.documentElement) {
    if (isPageShellElement(cur)) return null;
    if (SCROLLABLE_Y_VALUES.has(window.getComputedStyle(cur).overflowY)) {
      return cur;
    }
    cur = cur.parentElement;
  }
  return null;
}

function climbInlineInside(el: Element, boundary: Element): Element {
  let cur = el;
  while (
    isInlineDisplay(cur) &&
    cur.parentElement &&
    cur.parentElement !== boundary &&
    cur.parentElement !== document.body &&
    cur.parentElement !== document.documentElement
  ) {
    cur = cur.parentElement;
  }
  return cur;
}

function isWalkableInsidePage(el: Element | null): el is Element {
  return (
    el !== null &&
    el !== document.body &&
    el !== document.documentElement &&
    !isPageShellElement(el)
  );
}

function isBlockBoundary(el: Element): boolean {
  return (
    el.matches(BLOCK_HOVER_SELECTOR) || el.matches(CONTAINER_TARGET_SELECTOR)
  );
}

function findInteractivePickTarget(
  deepest: Element,
  hostElement: HTMLElement,
  ignoreSelectors?: readonly string[],
): Element | null {
  let cur: Element | null = deepest;
  let found: Element | null = null;
  while (isWalkableInsidePage(cur)) {
    const interactive =
      isPickableCandidate(cur, hostElement, ignoreSelectors) &&
      isCustomInteractiveElement(cur);
    if (interactive) {
      found = cur;
      if (!isInlineDisplay(cur)) return cur;
    } else if (found) {
      return found;
    }
    if (isBlockBoundary(cur)) break;
    cur = cur.parentElement;
  }
  return found;
}

function resolveMediaOrCellPick(
  deepest: Element,
  hostElement: HTMLElement,
  ignoreSelectors?: readonly string[],
): Element | null {
  const media = deepest.closest(PICK_MEDIA_SELECTOR) ?? deepest.closest("svg");
  if (
    media &&
    !isPageShellElement(media) &&
    isPickableCandidate(media, hostElement, ignoreSelectors)
  ) {
    return media;
  }
  const cell = deepest.closest(PICK_CELL_SELECTOR);
  if (
    cell &&
    !isPageShellElement(cell) &&
    isPickableCandidate(cell, hostElement, ignoreSelectors)
  ) {
    return cell;
  }
  return null;
}

function resolveScrollItemPick(deepest: Element): Element | null {
  const scrollBox = findNestedScrollContainer(deepest);
  if (!scrollBox) return null;
  const resolved = resolveAnnotatableContent(deepest);
  if (resolved && resolved !== scrollBox && scrollBox.contains(resolved)) {
    return resolved;
  }
  return climbInlineInside(deepest, scrollBox);
}

function resolveBadgePick(
  deepest: Element,
  hostElement: HTMLElement,
  ignoreSelectors?: readonly string[],
): Element | null {
  const badge = deepest.closest(PICK_BADGE_SELECTOR);
  if (
    badge &&
    !isPageShellElement(badge) &&
    isPickableCandidate(badge, hostElement, ignoreSelectors)
  ) {
    return badge;
  }
  return null;
}

function resolvePickFromDeepest(
  deepest: Element,
  hostElement: HTMLElement,
  ignoreSelectors?: readonly string[],
): Element | null {
  const snappedControl = deepest.closest(PICK_SNAP_CONTROL_SELECTOR);
  if (
    snappedControl &&
    isPickableCandidate(snappedControl, hostElement, ignoreSelectors)
  ) {
    return snappedControl;
  }
  const direct =
    resolveBadgePick(deepest, hostElement, ignoreSelectors) ??
    resolveMediaOrCellPick(deepest, hostElement, ignoreSelectors) ??
    findInteractivePickTarget(deepest, hostElement, ignoreSelectors) ??
    resolveScrollItemPick(deepest);
  if (direct) return direct;
  return isPageShellElement(deepest)
    ? null
    : (resolveAnnotatableContent(deepest) ?? deepest);
}

export function resolveTargetUnderPoint(
  point: { x: number; y: number },
  hostElement: HTMLElement,
  ignoreSelectors?: readonly string[],
): Element | null {
  const stack = document.elementsFromPoint(point.x, point.y);
  const top =
    stack.find(
      (el) =>
        el !== document.documentElement &&
        el !== document.body &&
        isPickableCandidate(el, hostElement, ignoreSelectors),
    ) ?? document.body;
  if (!top) return null;
  const deepest = descendIntoChildAtPoint(top, point, ignoreSelectors);
  if (!isPickableCandidate(deepest, hostElement, ignoreSelectors)) return null;
  return resolvePickFromDeepest(deepest, hostElement, ignoreSelectors);
}

function rectEncloses(outer: DOMRect, inner: BoxRect, tol = 4): boolean {
  return (
    outer.left <= inner.left + tol &&
    outer.right >= inner.left + inner.width - tol &&
    outer.top <= inner.top + tol &&
    outer.bottom >= inner.top + inner.height - tol
  );
}

function resolveRegionHost(
  centerEl: Element,
  dragRect: BoxRect,
  hostElement: HTMLElement,
): Element {
  let cur: Element = centerEl;
  while (cur !== document.body && cur !== document.documentElement) {
    const parent = cur.parentElement;
    if (
      !parent ||
      parent === document.documentElement ||
      parent === hostElement
    ) {
      break;
    }
    const rect = cur.getBoundingClientRect();
    const isCollapsible = cur.tagName === "DETAILS";
    if (!isCollapsible && rectEncloses(rect, dragRect)) {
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
  const hostRect = hostEl.getBoundingClientRect();
  const w = Math.max(1, hostRect.width);
  const h = Math.max(1, hostRect.height);
  const diagramEl = centerEl.closest("[data-mermaid-source]");
  const mermaidSource =
    diagramEl?.getAttribute("data-mermaid-source") ?? undefined;
  return {
    anchor: {
      kind: "region",
      hostSelector: computeStableSelector(hostEl),
      label: `Region · ${labelForElement(centerEl)}`,
      relBox: {
        x: (dragRect.left - hostRect.left) / w,
        y: (dragRect.top - hostRect.top) / h,
        w: dragRect.width / w,
        h: dragRect.height / h,
        offsetY: Math.round(dragRect.top - hostRect.top),
        pxHeight: Math.round(dragRect.height),
      },
      scrollY: Math.max(0, Math.round(window.scrollY)),
    },
    mermaidSource,
  };
}
