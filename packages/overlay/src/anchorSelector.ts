/** Stable CSS selectors for anchored elements. */

export const nodeToElement = (node: Node): Element | null =>
  node instanceof Element ? node : node.parentElement;

export function safeQuerySelector(selector: string): Element | null {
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
      const anchored = `#${CSS.escape(parent.id)} > ${parts.join(" > ")}`;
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
    const byId = `#${CSS.escape(element.id)}`;
    if (isUniqueSelector(byId, element)) return byId;
  }
  const codeFile = element.getAttribute("data-code-file");
  if (codeFile) {
    const byFile = `[data-code-file="${codeFile.replaceAll('"', '\\"')}"]`;
    if (isUniqueSelector(byFile, element)) return byFile;
  }
  return buildAncestorChain(element);
}
