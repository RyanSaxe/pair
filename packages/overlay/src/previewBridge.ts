/**
 * Runs inside `?__pair_preview=1` iframes instead of mounting the full overlay.
 * Highlights search matches without mutating host DOM (via CSS Custom Highlight
 * API with element outline fallback), opens collapsed <details> around the
 * primary match, scrolls straight to it, and notifies the parent preview cache.
 */

import { matchStepDeltaForKey } from "./searchDomHighlight.ts";

export const PREVIEW_HIGHLIGHT_MSG = "pair-preview-highlight";
export const PREVIEW_STEP_MSG = "pair-preview-step";
export const PREVIEW_READY_MSG = "pair-preview-ready";
export const PREVIEW_ESCAPE_MSG = "pair-preview-escape";
export const PREVIEW_KEY_MSG = "pair-preview-key";

export interface PreviewHighlightMessage {
  readonly type: typeof PREVIEW_HIGHLIGHT_MSG;
  readonly requestId?: number;
  readonly query: string;
  readonly snippet?: string;
}

export interface PreviewStepMessage {
  readonly type: typeof PREVIEW_STEP_MSG;
  readonly delta: -1 | 1;
}

export interface PreviewReadyMessage {
  readonly type: typeof PREVIEW_READY_MSG;
  readonly requestId?: number;
  readonly href: string;
  readonly matchCount: number;
  readonly activeIndex: number;
}

export interface PreviewKeyMessage {
  readonly type: typeof PREVIEW_KEY_MSG;
  readonly action: "step-match" | "move-list";
  readonly delta: -1 | 1;
}

interface HighlightRegistryLike {
  set(name: string, highlight: unknown): void;
  delete(name: string): boolean;
}

type HighlightCtor = new (...ranges: Range[]) => unknown;

const STYLE_ID = "__pair_preview_match_style__";
const FOCUS_ATTR = "data-pair-preview-focus";
const HYDRATION_WATCH_MS = 1400;
const SKIP_TAGS = new Set([
  "SCRIPT",
  "STYLE",
  "NOSCRIPT",
  "TEMPLATE",
  "SVG",
  "TEXTAREA",
  "INPUT",
]);

function isHighlightRegistry(value: unknown): value is HighlightRegistryLike {
  return (
    typeof value === "object" &&
    value !== null &&
    typeof Reflect.get(value, "set") === "function" &&
    typeof Reflect.get(value, "delete") === "function"
  );
}

function isHighlightCtor(value: unknown): value is HighlightCtor {
  return typeof value === "function";
}

function readHighlightApi(): {
  readonly registry: HighlightRegistryLike;
  readonly Ctor: HighlightCtor;
} | null {
  const cssVal: unknown = Reflect.get(globalThis, "CSS");
  const highlightsVal: unknown =
    typeof cssVal === "object" && cssVal !== null
      ? Reflect.get(cssVal, "highlights")
      : undefined;
  const ctorVal: unknown = Reflect.get(globalThis, "Highlight");
  if (!isHighlightRegistry(highlightsVal) || !isHighlightCtor(ctorVal)) {
    return null;
  }
  return { registry: highlightsVal, Ctor: ctorVal };
}

function ensurePreviewStyles(): void {
  if (document.getElementById(STYLE_ID)) return;
  const style = document.createElement("style");
  style.id = STYLE_ID;
  style.textContent = `
    ::highlight(pair-search-hit) {
      background-color: #664d14;
      color: #fef3c7;
    }
    ::highlight(pair-search-primary) {
      background-color: #f59e0b;
      color: #17120a;
      text-decoration: underline;
      text-decoration-color: #fde68a;
      text-decoration-thickness: 2px;
      text-underline-offset: 2px;
    }
    :root[data-theme="light"] ::highlight(pair-search-hit),
    :root.light ::highlight(pair-search-hit) {
      background-color: #fde68a;
      color: #1e1b18;
    }
    :root[data-theme="light"] ::highlight(pair-search-primary),
    :root.light ::highlight(pair-search-primary) {
      background-color: #ff9632;
      color: #1a1105;
      text-decoration: underline;
      text-decoration-color: #d97706;
      text-decoration-thickness: 2px;
      text-underline-offset: 2px;
    }
    [${FOCUS_ATTR}="true"] {
      outline: 2px solid #f59e0b;
      outline-offset: 2px;
      border-radius: 4px;
    }
  `;
  (document.head ?? document.documentElement).append(style);
}

function extractTerms(query: string): string[] {
  const cleaned = query
    .replaceAll(/\b[a-z]+:[^\s]+/gi, " ")
    .trim()
    .toLowerCase();
  if (!cleaned) return [];
  const raw = cleaned
    .split(/[\s,;:()[\]{}"'`]+/)
    .map((part) => part.trim())
    .filter((part) => part.length > 0);
  const meaningful = raw.filter((part) => part.length >= 2);
  const picked = meaningful.length > 0 ? meaningful : raw;
  return [...new Set(picked)].slice(0, 12);
}

function isHiddenNode(el: Element): boolean {
  if (el.hasAttribute("hidden") || el.closest("[hidden], .pair-rail")) {
    return true;
  }
  const style = window.getComputedStyle(el);
  return style.display === "none" || style.visibility === "hidden";
}

function findSearchRoot(): HTMLElement {
  const candidate = document.querySelector<HTMLElement>(
    ".pair-doc, main, article, .pk-page",
  );
  return candidate ?? document.body ?? document.documentElement;
}

function collectTextNodes(root: HTMLElement): Text[] {
  const out: Text[] = [];
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  let node = walker.nextNode();
  while (node) {
    if (node instanceof Text && node.data.trim().length > 0) {
      const parent = node.parentElement;
      if (parent && !SKIP_TAGS.has(parent.tagName) && !isHiddenNode(parent)) {
        out.push(node);
      }
    }
    node = walker.nextNode();
  }
  return out;
}

interface MatchCandidate {
  readonly range: Range;
  readonly block: Element;
  readonly score: number;
}

function scoreMatch(
  textLower: string,
  terms: readonly string[],
  snippetLower: string,
): number {
  let score = 0;
  for (const term of terms) {
    if (textLower.includes(term)) score += 2;
  }
  if (snippetLower.length >= 8) {
    const probe = snippetLower.slice(0, 36);
    if (textLower.includes(probe)) score += 8;
  }
  return score;
}

function findTermRanges(
  nodes: readonly Text[],
  terms: readonly string[],
  snippet: string,
): MatchCandidate[] {
  if (terms.length === 0) return [];
  const snippetLower = snippet.trim().toLowerCase();
  const candidates: MatchCandidate[] = [];
  for (const node of nodes) {
    const lower = node.data.toLowerCase();
    const block =
      node.parentElement?.closest(
        "h1, h2, h3, h4, p, li, td, th, pre, code, blockquote, summary, section, div",
      ) ?? node.parentElement;
    if (!block) continue;
    const blockScore = scoreMatch(
      (block.textContent ?? lower).toLowerCase(),
      terms,
      snippetLower,
    );
    for (const term of terms) {
      let idx = lower.indexOf(term);
      while (idx !== -1) {
        const range = document.createRange();
        range.setStart(node, idx);
        range.setEnd(node, idx + term.length);
        candidates.push({ range, block, score: blockScore + term.length });
        if (candidates.length >= 160) return candidates;
        idx = lower.indexOf(term, idx + term.length);
      }
    }
  }
  return candidates;
}

function clearHighlights(): void {
  const api = readHighlightApi();
  if (api) {
    api.registry.delete("pair-search-hit");
    api.registry.delete("pair-search-primary");
  }
  for (const el of document.querySelectorAll(`[${FOCUS_ATTR}="true"]`)) {
    el.removeAttribute(FOCUS_ATTR);
  }
}

function openAncestorDetails(el: Element): void {
  let cur: Element | null = el;
  while (cur) {
    if (cur instanceof HTMLDetailsElement && !cur.open) {
      cur.open = true;
    }
    cur = cur.parentElement;
  }
}

function pickPrimaryIndex(candidates: readonly MatchCandidate[]): number {
  let bestIdx = -1;
  let bestScore = -1;
  candidates.forEach((candidate, idx) => {
    if (bestIdx === -1 || candidate.score > bestScore) {
      bestIdx = idx;
      bestScore = candidate.score;
    }
  });
  return bestIdx;
}

function paintHighlightRanges(
  candidates: readonly MatchCandidate[],
  primary: MatchCandidate,
): void {
  const api = readHighlightApi();
  if (!api) {
    primary.block.setAttribute(FOCUS_ATTR, "true");
    return;
  }
  const others = candidates.filter((c) => c !== primary).map((c) => c.range);
  if (others.length > 0) {
    api.registry.set("pair-search-hit", new api.Ctor(...others));
  } else {
    api.registry.delete("pair-search-hit");
  }
  api.registry.set("pair-search-primary", new api.Ctor(primary.range));
}

function focusCandidate(
  candidates: readonly MatchCandidate[],
  index: number,
  behavior: ScrollBehavior,
): number {
  if (candidates.length === 0) return -1;
  const clamped =
    ((index % candidates.length) + candidates.length) % candidates.length;
  const primary = candidates[clamped];
  if (!primary) return -1;
  openAncestorDetails(primary.block);
  paintHighlightRanges(candidates, primary);
  const scrollTarget =
    primary.range.startContainer.parentElement ?? primary.block;
  scrollTarget.scrollIntoView({ block: "center", behavior });
  return clamped;
}

function applyHighlightsAndScroll(
  query: string,
  snippet = "",
): { readonly candidates: MatchCandidate[]; readonly activeIndex: number } {
  ensurePreviewStyles();
  clearHighlights();
  const terms = extractTerms(query);
  if (terms.length === 0) {
    window.scrollTo({ top: 0, behavior: "instant" });
    return { candidates: [], activeIndex: -1 };
  }
  const candidates = findTermRanges(
    collectTextNodes(findSearchRoot()),
    terms,
    snippet,
  );
  const primaryIdx = pickPrimaryIndex(candidates);
  if (primaryIdx < 0) return { candidates: [], activeIndex: -1 };
  const activeIndex = focusCandidate(candidates, primaryIdx, "instant");
  return { candidates, activeIndex };
}

function postReady(
  requestId: number | undefined,
  matchCount: number,
  activeIndex: number,
): void {
  try {
    const msg: PreviewReadyMessage = {
      type: PREVIEW_READY_MSG,
      requestId,
      href: `${window.location.pathname}${window.location.search}`,
      matchCount,
      activeIndex,
    };
    window.parent.postMessage(msg, "*");
  } catch {
    // Ignore detached parent messaging errors
  }
}

function isPreviewHighlightMessage(
  data: unknown,
): data is PreviewHighlightMessage {
  if (typeof data !== "object" || data === null) return false;
  return (
    Reflect.get(data, "type") === PREVIEW_HIGHLIGHT_MSG &&
    typeof Reflect.get(data, "query") === "string"
  );
}

function isPreviewStepMessage(data: unknown): data is PreviewStepMessage {
  if (typeof data !== "object" || data === null) return false;
  const delta = Reflect.get(data, "delta");
  return (
    Reflect.get(data, "type") === PREVIEW_STEP_MSG &&
    (delta === 1 || delta === -1)
  );
}

const PREVIEW_CTRL_LIST_KEYS: Readonly<Record<string, -1 | 1>> = {
  j: 1,
  k: -1,
};

function resolveForwardedPreviewKey(
  event: KeyboardEvent,
): PreviewKeyMessage | null {
  if (event.ctrlKey && !event.metaKey && !event.altKey && !event.shiftKey) {
    const moveDelta = PREVIEW_CTRL_LIST_KEYS[event.key.toLowerCase()];
    if (moveDelta) {
      return { type: PREVIEW_KEY_MSG, action: "move-list", delta: moveDelta };
    }
  }
  const stepDelta = matchStepDeltaForKey(event);
  if (stepDelta !== 0) {
    return { type: PREVIEW_KEY_MSG, action: "step-match", delta: stepDelta };
  }
  return null;
}

export function installPreviewMatchBridge(): void {
  const params = new URLSearchParams(window.location.search);
  const forcedTheme = params.get("__pair_theme");
  if (forcedTheme === "light" || forcedTheme === "dark") {
    document.documentElement.setAttribute("data-theme", forcedTheme);
  }
  let activeQuery = params.get("__pair_q") ?? "";
  let activeSnippet = params.get("__pair_s") ?? "";
  let activeRequestId: number | undefined;
  let activeCandidates: MatchCandidate[] = [];
  let activeIndex = -1;
  let hydrationObserver: MutationObserver | null = null;
  let hydrationTimer: number | null = null;

  const stopHydrationWatch = (): void => {
    hydrationObserver?.disconnect();
    hydrationObserver = null;
    if (hydrationTimer !== null) {
      window.clearTimeout(hydrationTimer);
      hydrationTimer = null;
    }
  };

  const commitHighlightPass = (): number => {
    const result = applyHighlightsAndScroll(activeQuery, activeSnippet);
    activeCandidates = result.candidates;
    activeIndex = result.activeIndex;
    return activeCandidates.length;
  };

  const runHighlight = (watchIfEmpty: boolean): void => {
    stopHydrationWatch();
    const count = commitHighlightPass();
    if (count > 0 || !watchIfEmpty || extractTerms(activeQuery).length === 0) {
      postReady(activeRequestId, count, activeIndex);
      return;
    }
    const root = document.body ?? document.documentElement;
    hydrationObserver = new MutationObserver(() => {
      const nextCount = commitHighlightPass();
      if (nextCount > 0) {
        stopHydrationWatch();
        postReady(activeRequestId, nextCount, activeIndex);
      }
    });
    hydrationObserver.observe(root, { childList: true, subtree: true });
    hydrationTimer = window.setTimeout(() => {
      stopHydrationWatch();
      const finalCount = commitHighlightPass();
      postReady(activeRequestId, finalCount, activeIndex);
    }, HYDRATION_WATCH_MS);
  };

  window.addEventListener("message", (event: MessageEvent) => {
    if (event.source !== window.parent) return;
    if (isPreviewStepMessage(event.data)) {
      if (activeCandidates.length === 0) return;
      activeIndex = focusCandidate(
        activeCandidates,
        activeIndex + event.data.delta,
        "smooth",
      );
      postReady(activeRequestId, activeCandidates.length, activeIndex);
      return;
    }
    if (!isPreviewHighlightMessage(event.data)) return;
    activeQuery = event.data.query;
    activeSnippet = event.data.snippet ?? "";
    activeRequestId = event.data.requestId;
    runHighlight(true);
  });

  window.addEventListener("keydown", (event: KeyboardEvent) => {
    const forwarded = resolveForwardedPreviewKey(event);
    if (forwarded) {
      event.preventDefault();
      try {
        window.parent.postMessage(forwarded, "*");
      } catch {
        // Ignore messaging errors
      }
      return;
    }
    if (event.key !== "Escape") return;
    const target = event.target;
    if (
      target instanceof HTMLElement &&
      target.closest("input, textarea, select, [contenteditable], dialog[open]")
    ) {
      return;
    }
    try {
      window.parent.postMessage({ type: PREVIEW_ESCAPE_MSG }, "*");
    } catch {
      // Ignore messaging errors
    }
  });

  const boot = (): void => {
    window.requestAnimationFrame(() => runHighlight(true));
  };
  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", boot, { once: true });
  } else {
    boot();
  }
}
