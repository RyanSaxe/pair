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
    const matched = match[0];
    if (!matched) continue;
    if (match.index > cursor) {
      frag.appendChild(document.createTextNode(val.slice(cursor, match.index)));
    }
    const mark = document.createElement("mark");
    mark.className = "pair-hit";
    mark.textContent = matched;
    created.push(mark);
    frag.appendChild(mark);
    cursor = match.index + matched.length;
  }
  if (cursor < val.length) {
    frag.appendChild(document.createTextNode(val.slice(cursor)));
  }
  textNode.parentNode?.replaceChild(frag, textNode);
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
  const created: HTMLElement[] = [];
  for (const textNode of textNodes) {
    wrapTextNodeMatches(textNode, pattern, created);
  }
  return {
    total: created.length,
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

const CTRL_STEP_KEYS: Readonly<Record<string, -1 | 1>> = {
  n: 1,
  p: -1,
  g: 1,
};

function isFindRepeatKey(ev: {
  readonly key: string;
  readonly ctrlKey: boolean;
  readonly metaKey: boolean;
}): boolean {
  if (ev.key === "F3") return !ev.ctrlKey && !ev.metaKey;
  return ev.key.toLowerCase() === "g" && (ev.metaKey || ev.ctrlKey);
}

export function matchStepDeltaForKey(ev: {
  readonly key: string;
  readonly ctrlKey: boolean;
  readonly metaKey: boolean;
  readonly altKey: boolean;
  readonly shiftKey: boolean;
}): -1 | 1 | 0 {
  if (ev.altKey) return 0;
  if (isFindRepeatKey(ev)) return ev.shiftKey ? -1 : 1;
  return ev.ctrlKey && !ev.metaKey && !ev.shiftKey
    ? (CTRL_STEP_KEYS[ev.key.toLowerCase()] ?? 0)
    : 0;
}

export interface SnippetSegment {
  readonly text: string;
  readonly match: boolean;
}

function highlightQueryTerms(text: string, query: string): SnippetSegment[] {
  const pattern = buildSearchPattern(query);
  if (!pattern) return [{ text, match: false }];
  const segments: SnippetSegment[] = [];
  let cursor = 0;
  for (const hit of text.matchAll(pattern)) {
    const matched = hit[0];
    if (!matched) continue;
    if (hit.index > cursor) {
      segments.push({ text: text.slice(cursor, hit.index), match: false });
    }
    segments.push({ text: matched, match: true });
    cursor = hit.index + matched.length;
  }
  if (cursor < text.length) {
    segments.push({ text: text.slice(cursor), match: false });
  }
  return segments;
}

function parseBracketHighlights(snippet: string): SnippetSegment[] {
  const segments: SnippetSegment[] = [];
  let cursor = 0;
  while (cursor < snippet.length) {
    const open = snippet.indexOf("[", cursor);
    if (open === -1) {
      segments.push({ text: snippet.slice(cursor), match: false });
      break;
    }
    const close = snippet.indexOf("]", open + 1);
    if (close === -1) {
      const rest = snippet
        .slice(cursor)
        .replaceAll("[", "")
        .replaceAll("]", "");
      if (rest) segments.push({ text: rest, match: false });
      break;
    }
    if (open > cursor) {
      segments.push({ text: snippet.slice(cursor, open), match: false });
    }
    const inner = snippet.slice(open + 1, close);
    if (inner) segments.push({ text: inner, match: true });
    cursor = close + 1;
  }
  return segments;
}

export function parseSnippetHighlights(
  snippet: string,
  query?: string,
): SnippetSegment[] {
  if (!snippet) return [];
  const bracketed = parseBracketHighlights(snippet);
  if (bracketed.some((seg) => seg.match) || !query?.trim()) return bracketed;
  return highlightQueryTerms(snippet, query);
}
