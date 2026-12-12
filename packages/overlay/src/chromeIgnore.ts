/**
 * Pure host-chrome exclusion helper: detects whether a DOM node (or any of its
 * ancestors) belongs to the overlay host, carries `data-pair-ignore`, or
 * matches a host-supplied ignore selector.
 */

export const OVERLAY_HOST_ID = "__pair_overlay_host__";

interface ElementLike {
  readonly id?: string;
  readonly nodeType?: number;
  readonly parentElement?: ElementLike | null;
  hasAttribute?: (name: string) => boolean;
  matches?: (selector: string) => boolean;
}

function isElementLike(value: unknown): value is ElementLike {
  if (typeof value !== "object" || value === null) return false;
  if (typeof Element !== "undefined" && value instanceof Element) return true;
  return Reflect.get(value, "nodeType") === 1;
}

function startingElement(node: Node | ElementLike | null): ElementLike | null {
  if (!node) return null;
  if (isElementLike(node)) return node;
  const parent: unknown = Reflect.get(node, "parentElement");
  return isElementLike(parent) ? parent : null;
}

function matchesAnySelector(
  el: ElementLike,
  selectors: readonly string[] | undefined,
): boolean {
  if (
    !selectors ||
    selectors.length === 0 ||
    typeof el.matches !== "function"
  ) {
    return false;
  }
  for (const selector of selectors) {
    if (!selector) continue;
    try {
      if (el.matches(selector)) return true;
    } catch {
      // Ignore malformed host-provided selectors
    }
  }
  return false;
}

function isSingleIgnoredElement(
  el: ElementLike,
  ignoreSelectors?: readonly string[],
): boolean {
  if (el.id === OVERLAY_HOST_ID) return true;
  if (
    typeof el.hasAttribute === "function" &&
    el.hasAttribute("data-pair-ignore")
  ) {
    return true;
  }
  return matchesAnySelector(el, ignoreSelectors);
}

export function isIgnoredElement(
  node: Node | ElementLike | null,
  ignoreSelectors?: readonly string[],
): boolean {
  let cursor = startingElement(node);
  while (cursor) {
    if (isSingleIgnoredElement(cursor, ignoreSelectors)) return true;
    const next = cursor.parentElement ?? null;
    cursor = next === cursor ? null : next;
  }
  return false;
}
