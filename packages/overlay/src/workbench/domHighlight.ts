/**
 * Zero-layout-shift DOM search highlighting, match stepping, and excerpt
 * helpers shared across CommentsDrawer, ThreadMessages, and CommandSheet.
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

export function buildSearchPattern(query: string): RegExp | null {
  const terms = extractSearchTerms(query);
  if (terms.length === 0) return null;
  const escaped = terms.map((v) => v.replaceAll(/[.*+?^${}()|[\]\\]/g, "\\$&"));
  return new RegExp(`(${escaped.join("|")})`, "gi");
}

export interface SnippetSegment {
  readonly text: string;
  readonly match: boolean;
}

/** Splitting on a pattern with one group puts the matches at odd positions. */
const splitMatches = (text: string, pattern: RegExp): SnippetSegment[] =>
  text
    .split(pattern)
    .map((part, idx) => ({ text: part, match: idx % 2 === 1 }))
    .filter((seg) => seg.text);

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
  const end = Math.min(
    text.length,
    Math.max(0, hit.index - Math.floor(maxLen * 0.35)) + maxLen,
  );
  const start = snapExcerptStart(text, Math.max(0, end - maxLen), hit.index);
  return `${start > 0 ? "…" : ""}${text.slice(start, end).trim()}${end < text.length ? "…" : ""}`;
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
  if (
    !parent ||
    parent.classList.contains("pair-hit") ||
    parent.closest("[data-no-search-hit='true']")
  ) {
    return true;
  }
  for (let cur: HTMLElement | null = parent; cur; cur = cur.parentElement) {
    if (SKIP_TAGS.has(cur.tagName)) return true;
  }
  return false;
}

function clearDomSearchHighlights(container: HTMLElement): void {
  for (const mark of container.querySelectorAll("mark.pair-hit")) {
    const parent = mark.parentNode;
    if (!parent) continue;
    parent.replaceChild(document.createTextNode(mark.textContent ?? ""), mark);
    parent.normalize();
  }
}

function wrapTextNodeMatches(textNode: Text, pattern: RegExp): number {
  const segments = splitMatches(textNode.data, pattern);
  const nodes = segments.map(({ text, match }) => {
    if (!match) return document.createTextNode(text);
    const mark = document.createElement("mark");
    mark.className = "pair-hit";
    mark.textContent = text;
    return mark;
  });
  const total = segments.filter((seg) => seg.match).length;
  if (total > 0) textNode.replaceWith(...nodes);
  return total;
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

export function applyDomSearchHighlights(
  container: HTMLElement,
  query: string,
  activeIndex = 0,
): {
  readonly total: number;
  readonly activeEl: HTMLElement | null;
  readonly cleanup: () => void;
} {
  clearDomSearchHighlights(container);
  const pattern = buildSearchPattern(query);
  if (!pattern) return { total: 0, activeEl: null, cleanup: () => {} };
  const walker = document.createTreeWalker(container, NodeFilter.SHOW_TEXT);
  const textNodes: Text[] = [];
  while (walker.nextNode()) {
    const cur = walker.currentNode;
    if (cur instanceof Text && !shouldSkipTextNode(cur)) textNodes.push(cur);
  }
  let total = 0;
  for (const textNode of textNodes) {
    total += wrapTextNodeMatches(textNode, pattern);
  }
  return {
    total,
    activeEl: setActiveDomHighlight(container, activeIndex),
    cleanup: () => clearDomSearchHighlights(container),
  };
}

export function centerMatchInsideScroll(
  container: HTMLElement,
  activeEl: HTMLElement,
): void {
  const box = container.getBoundingClientRect();
  const hit = activeEl.getBoundingClientRect();
  if (box.height <= 0) return;
  const delta = hit.top - box.top - box.height / 2 + hit.height / 2;
  container.scrollTop = Math.max(0, container.scrollTop + delta);
}

const CTRL_STEP_KEYS: Readonly<Record<string, -1 | 1>> = { n: 1, p: -1 };

/** Ctrl+N and Ctrl+P, or the browser's own find keys: F3 and Ctrl/Cmd+G. */
export function matchStepDeltaForKey(ev: {
  readonly key: string;
  readonly ctrlKey: boolean;
  readonly metaKey: boolean;
  readonly altKey: boolean;
  readonly shiftKey: boolean;
}): -1 | 1 | 0 {
  if (ev.altKey) return 0;
  const key = ev.key.toLowerCase();
  const hasCommand = ev.metaKey || ev.ctrlKey;
  if (hasCommand ? key === "g" : key === "f3") return ev.shiftKey ? -1 : 1;
  return ev.ctrlKey && !ev.metaKey && !ev.shiftKey
    ? (CTRL_STEP_KEYS[key] ?? 0)
    : 0;
}

/** Uses the server's `[match]` marks, or finds the query when there are none. */
export function parseSnippetHighlights(
  snippet: string,
  query = "",
): SnippetSegment[] {
  const marked = splitMatches(snippet, /\[([^\]]*)\]/);
  const pattern = buildSearchPattern(query);
  if (pattern && !marked.some((seg) => seg.match)) {
    return splitMatches(snippet, pattern);
  }
  return marked.map(({ text, match }) => ({
    text: match ? text : text.replaceAll("[", ""),
    match,
  }));
}
