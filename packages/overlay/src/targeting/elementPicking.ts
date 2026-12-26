import {
  collapseSpace,
  colorAlpha,
  isDocumentEdge,
  isIgnoredElement,
  pageAncestors,
} from "../lib/dom.ts";
import { readLayoutViewportSize } from "../viewport.ts";

export const EPHEMERAL_POPUP_SELECTOR =
  '[role="listbox"], [role="menu"], [role="tooltip"], [data-radix-popper-content-wrapper]';

const visibleText = (el: Element): string =>
  el instanceof HTMLElement ? el.innerText : (el.textContent ?? "");

function truncateLabel(text: string, max = 56): string {
  const clean = collapseSpace(text);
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
  const itemText = collapseSpace(visibleText(el));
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
  return truncateLabel(visibleText(el)) || "Block";
}

const NATIVE_INTERACTIVE_SELECTOR =
  'a[href], button, input, select, textarea, summary, label, option, [contenteditable]:not([contenteditable="false"])';
const PICK_SNAP_CONTROL_SELECTOR =
  'a[href], button, input, select, textarea, summary, option, [role="option"], [role="menuitem"], [role="menuitemcheckbox"], [role="menuitemradio"], [role="switch"], [role="slider"], [role="tab"], [role="checkbox"], [role="radio"], [role="button"]';
const ARIA_WIDGET_ROLE_SELECTOR =
  '[role="button"], [role="link"], [role="switch"], [role="slider"], [role="tab"], [role="checkbox"], [role="radio"], [role="option"], [role="menuitem"], [role="menuitemcheckbox"], [role="menuitemradio"], [role="combobox"], [role="listbox"], [role="menu"], [role="spinbutton"], [role="textbox"], [role="searchbox"], [role="treeitem"]';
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
    if (propNames.some((n) => typeof Reflect.get(props, n) === "function")) {
      return true;
    }
  }
  return false;
}

function hasVisibleCardChrome(el: Element): boolean {
  const style = window.getComputedStyle(el);
  if (style.display === "inline") return false;
  if (style.boxShadow && style.boxShadow !== "none") return true;
  const hasBorder =
    Number.parseFloat(style.borderTopWidth) > 0 ||
    Number.parseFloat(style.borderLeftWidth) > 0;
  return (
    hasBorder &&
    (Number.parseFloat(style.borderTopLeftRadius) > 0 ||
      colorAlpha(style.backgroundColor) > 0)
  );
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
    window.getComputedStyle(el).cursor === "pointer" ||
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
  for (const el of pageAncestors(hit)) {
    if (isCustomInteractiveElement(el)) return true;
    if (el === stopAt) break;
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

const hasDirectTextContent = (el: Element): boolean =>
  [...el.childNodes].some(
    (node) => node.nodeType === Node.TEXT_NODE && node.textContent?.trim(),
  );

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
  for (const el of pageAncestors(hit)) {
    if (el === container) break;
    if (isVisualBlock(el, container)) return el;
  }
  return null;
}

const validTarget = (el: Element | null): Element | null =>
  el && !isPageShellElement(el) ? el : null;

/** A bare layout wrapper around several blocks isn't a target itself. */
function isBareWrapper(hit: Element, container: Element): boolean {
  if (isPageShellElement(container)) return true;
  return (
    hit === container &&
    !hasVisibleCardChrome(container) &&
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
  return container && !isBareWrapper(hit, container) ? container : null;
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

type PickFilter = (el: Element) => boolean;

const createPickFilter =
  (hostElement: HTMLElement, ignoreSelectors?: readonly string[]): PickFilter =>
  (el) =>
    !hostElement.contains(el) &&
    !isIgnoredElement(el, ignoreSelectors) &&
    el.closest(EXCLUDED_CHROME_SELECTOR) === null;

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

/** Reaches elements `elementsFromPoint` skips for `pointer-events: none`. */
function descendIntoChildAtPoint(
  root: Element,
  point: { x: number; y: number },
  ignoreSelectors?: readonly string[],
): Element {
  let current = root;
  for (let depth = 0; depth < 12; depth += 1) {
    const topmost = [...current.children].findLast(
      (child) =>
        !isIgnoredElement(child, ignoreSelectors) &&
        isVisiblePointHit(child, point),
    );
    if (!topmost) break;
    current = topmost;
  }
  return current;
}

function findInteractivePickTarget(
  deepest: Element,
  canPick: PickFilter,
): Element | null {
  let found: Element | null = null;
  for (const el of pageAncestors(deepest)) {
    if (isPageShellElement(el)) break;
    if (canPick(el) && isCustomInteractiveElement(el)) {
      found = el;
      if (window.getComputedStyle(el).display !== "inline") return el;
    } else if (found) {
      return found;
    }
    if (el.matches(`${BLOCK_HOVER_SELECTOR}, ${CONTAINER_TARGET_SELECTOR}`)) {
      break;
    }
  }
  return found;
}

function findNestedScrollBox(el: Element): Element | null {
  for (const cur of pageAncestors(el.parentElement)) {
    if (isPageShellElement(cur)) return null;
    const { overflowY } = window.getComputedStyle(cur);
    if (overflowY === "auto" || overflowY === "scroll") return cur;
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

function resolvePickFromDeepest(
  deepest: Element,
  canPick: PickFilter,
): Element | null {
  const snapped = deepest.closest(PICK_SNAP_CONTROL_SELECTOR);
  if (snapped && canPick(snapped)) return snapped;
  const direct =
    DIRECT_PICK_SELECTORS.map((sel) => deepest.closest(sel)).find(
      (el) => el && !isPageShellElement(el) && canPick(el),
    ) ??
    findInteractivePickTarget(deepest, canPick) ??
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
  const canPick = createPickFilter(hostElement, ignoreSelectors);
  const top =
    document
      .elementsFromPoint(point.x, point.y)
      .find((el) => !isDocumentEdge(el) && canPick(el)) ?? document.body;
  if (!top) return null;
  const deepest = descendIntoChildAtPoint(top, point, ignoreSelectors);
  return canPick(deepest) ? resolvePickFromDeepest(deepest, canPick) : null;
}
