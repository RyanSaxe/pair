/**
 * Shared zero-layout-shift DOM search highlighting and excerpt helpers used
 * across CommentsDrawer, ThreadMessages, and CommandSheet.
 */

export function extractSearchTerms(query: string): string[] {
  const seen = new Set<string>();
  const terms: string[] = [];
  for (const raw of query.trim().split(/[\s"()[\]*:]+/)) {
    const term = raw.trim();
    if (!term || /^(?:AND|OR|NOT)$/i.test(term)) continue;
    const key = term.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    terms.push(term);
  }
  return terms.toSorted((a, b) => b.length - a.length);
}

function escapeRegExp(value: string): string {
  return value.replaceAll(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

export function buildSearchPattern(query: string): RegExp | null {
  const terms = extractSearchTerms(query);
  if (terms.length === 0) return null;
  return new RegExp(`(${terms.map(escapeRegExp).join("|")})`, "gi");
}

function snapExcerptStart(
  text: string,
  start: number,
  hitIndex: number,
): number {
  if (start <= 0 || text[start - 1] === " ") return start;
  const nextSpace = text.indexOf(" ", start);
  return nextSpace !== -1 && nextSpace < hitIndex ? nextSpace + 1 : start;
}

export function buildMatchExcerpt(
  rawText: string,
  query: string,
  maxLen = 110,
): string {
  const text = rawText.replaceAll(/\s+/g, " ").trim();
  const pattern = buildSearchPattern(query);
  if (!pattern || text.length <= maxLen) return text;
  const hit = pattern.exec(text);
  if (!hit || hit.index < 0) return text;
  const rawStart = Math.max(0, hit.index - Math.floor(maxLen * 0.35));
  const end = Math.min(text.length, rawStart + maxLen);
  const adjustedStart = snapExcerptStart(
    text,
    Math.max(0, end - maxLen),
    hit.index,
  );
  const slice = text.slice(adjustedStart, end).trim();
  const prefix = adjustedStart > 0 ? "…" : "";
  const suffix = end < text.length ? "…" : "";
  return `${prefix}${slice}${suffix}`;
}

const SKIP_TAGS = new Set([
  "BUTTON",
  "INPUT",
  "TEXTAREA",
  "SELECT",
  "SCRIPT",
  "STYLE",
  "SVG",
]);

function shouldSkipTextNode(node: Text): boolean {
  const parent = node.parentElement;
  if (!parent) return true;
  if (parent.classList.contains("pair-hit")) return true;
  if (parent.closest("[data-no-search-hit='true']")) return true;
  let cur: HTMLElement | null = parent;
  while (cur) {
    if (SKIP_TAGS.has(cur.tagName)) return true;
    cur = cur.parentElement;
  }
  return false;
}

export interface DomSearchHighlightHandle {
  readonly total: number;
  readonly activeEl: HTMLElement | null;
  readonly cleanup: () => void;
}

export function clearDomSearchHighlights(container: HTMLElement): void {
  const marks = container.querySelectorAll("mark.pair-hit");
  for (const mark of marks) {
    const parent = mark.parentNode;
    if (!parent) continue;
    parent.replaceChild(document.createTextNode(mark.textContent ?? ""), mark);
    parent.normalize();
  }
}

function collectSearchableTextNodes(container: HTMLElement): Text[] {
  const walker = document.createTreeWalker(container, NodeFilter.SHOW_TEXT);
  const textNodes: Text[] = [];
  while (walker.nextNode()) {
    const cur = walker.currentNode;
    if (cur instanceof Text && !shouldSkipTextNode(cur)) {
      textNodes.push(cur);
    }
  }
  return textNodes;
}

function wrapTextNodeMatches(
  textNode: Text,
  pattern: RegExp,
  created: HTMLElement[],
): void {
  const val = textNode.nodeValue ?? "";
  if (!val) return;
  pattern.lastIndex = 0;
  const matches = Array.from(val.matchAll(pattern));
  if (matches.length === 0) return;
  const frag = document.createDocumentFragment();
  let cursor = 0;
  for (const match of matches) {
    const start = match.index;
    const matched = match[0];
    if (!matched) continue;
    if (start > cursor) {
      frag.appendChild(document.createTextNode(val.slice(cursor, start)));
    }
    const mark = document.createElement("mark");
    mark.className = "pair-hit";
    mark.textContent = matched;
    created.push(mark);
    frag.appendChild(mark);
    cursor = start + matched.length;
  }
  if (cursor < val.length) {
    frag.appendChild(document.createTextNode(val.slice(cursor)));
  }
  textNode.parentNode?.replaceChild(frag, textNode);
}

export function applyDomSearchHighlights(
  container: HTMLElement,
  query: string,
  activeIndex = 0,
): DomSearchHighlightHandle {
  clearDomSearchHighlights(container);
  const pattern = buildSearchPattern(query);
  if (!pattern) {
    return { total: 0, activeEl: null, cleanup: () => {} };
  }

  const created: HTMLElement[] = [];
  for (const textNode of collectSearchableTextNodes(container)) {
    wrapTextNodeMatches(textNode, pattern, created);
  }

  const activeEl = setActiveDomHighlight(container, activeIndex);
  return {
    total: created.length,
    activeEl,
    cleanup: () => clearDomSearchHighlights(container),
  };
}

export function setActiveDomHighlight(
  container: HTMLElement,
  index: number,
): HTMLElement | null {
  const marks = container.querySelectorAll("mark.pair-hit");
  if (marks.length === 0) return null;
  const clamped = ((index % marks.length) + marks.length) % marks.length;
  let activeEl: HTMLElement | null = null;
  marks.forEach((el, idx) => {
    if (idx === clamped && el instanceof HTMLElement) {
      el.setAttribute("data-active", "true");
      activeEl = el;
    } else {
      el.removeAttribute("data-active");
    }
  });
  return activeEl;
}

const CTRL_STEP_KEYS: Readonly<Record<string, -1 | 1>> = {
  n: 1,
  p: -1,
  g: 1,
};

function isUnmodifiedF3(ev: {
  readonly key: string;
  readonly ctrlKey: boolean;
  readonly metaKey: boolean;
}): boolean {
  return ev.key === "F3" && !ev.ctrlKey && !ev.metaKey;
}

function isFindGKey(
  lower: string,
  ev: { readonly ctrlKey: boolean; readonly metaKey: boolean },
): boolean {
  return lower === "g" && (ev.metaKey || ev.ctrlKey);
}

export function matchStepDeltaForKey(ev: {
  readonly key: string;
  readonly ctrlKey: boolean;
  readonly metaKey: boolean;
  readonly altKey: boolean;
  readonly shiftKey: boolean;
}): -1 | 1 | 0 {
  if (ev.altKey) return 0;
  const lower = ev.key.toLowerCase();
  if (isUnmodifiedF3(ev) || isFindGKey(lower, ev)) {
    return ev.shiftKey ? -1 : 1;
  }
  if (ev.ctrlKey && !ev.metaKey && !ev.shiftKey) {
    return CTRL_STEP_KEYS[lower] ?? 0;
  }
  return 0;
}
