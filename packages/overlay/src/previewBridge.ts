/**
 * Runs inside `?__pair_preview=1` iframes instead of mounting the full overlay.
 * Highlights search matches without mutating host DOM (via CSS Custom Highlight
 * API with element outline fallback), opens collapsed <details> around the
 * primary match, scrolls straight to it, and notifies the parent preview cache.
 */
import { readFiniteNumber, readRawString, toRecord } from "./lib/decode.ts";
import { matchStepDeltaForKey } from "./workbench/domHighlight.ts";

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
interface MatchCandidate {
  readonly range: Range;
  readonly block: Element;
  readonly score: number;
}

const STYLE_ID = "__pair_preview_match_style__";
const FOCUS_ATTR = "data-pair-preview-focus";
const SKIP_TAGS = new Set([
  "SCRIPT",
  "STYLE",
  "NOSCRIPT",
  "TEMPLATE",
  "SVG",
  "TEXTAREA",
  "INPUT",
]);
const PREVIEW_STYLE_CSS = `
  ::highlight(pair-search-hit){background-color:#664d14;color:#fef3c7}
  ::highlight(pair-search-primary){background-color:#f59e0b;color:#17120a;text-decoration:underline;text-decoration-color:#fde68a;text-decoration-thickness:2px;text-underline-offset:2px}
  :root[data-theme="light"] ::highlight(pair-search-hit),:root.light ::highlight(pair-search-hit){background-color:#fde68a;color:#1e1b18}
  :root[data-theme="light"] ::highlight(pair-search-primary),:root.light ::highlight(pair-search-primary){background-color:#ff9632;color:#1a1105;text-decoration:underline;text-decoration-color:#d97706;text-decoration-thickness:2px;text-underline-offset:2px}
  [${FOCUS_ATTR}="true"]{outline:2px solid #f59e0b;outline-offset:2px;border-radius:4px}
`;

function isHighlightRegistry(v: unknown): v is HighlightRegistryLike {
  return (
    typeof v === "object" &&
    v !== null &&
    typeof Reflect.get(v, "set") === "function" &&
    typeof Reflect.get(v, "delete") === "function"
  );
}

function isHighlightCtor(fn: unknown): fn is HighlightCtor {
  return typeof fn === "function";
}

function readHighlightApi(): {
  registry: HighlightRegistryLike;
  Ctor: HighlightCtor;
} | null {
  const cssVal: unknown = Reflect.get(globalThis, "CSS");
  const reg: unknown =
    typeof cssVal === "object" && cssVal !== null
      ? Reflect.get(cssVal, "highlights")
      : undefined;
  const ctor: unknown = Reflect.get(globalThis, "Highlight");
  if (!isHighlightRegistry(reg) || !isHighlightCtor(ctor)) return null;
  return { registry: reg, Ctor: ctor };
}

function extractTerms(query: string): string[] {
  const cleaned = query
    .replaceAll(/\b[a-z]+:[^\s]+/gi, " ")
    .trim()
    .toLowerCase();
  if (!cleaned) return [];
  const raw = cleaned
    .split(/[\s,;:()[\]{}"'`]+/)
    .map((p) => p.trim())
    .filter(Boolean);
  const meaningful = raw.filter((p) => p.length >= 2);
  return [...new Set(meaningful.length > 0 ? meaningful : raw)].slice(0, 12);
}

function collectTextNodes(root: HTMLElement): Text[] {
  const out: Text[] = [];
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  let node = walker.nextNode();
  while (node) {
    if (node instanceof Text && node.data.trim()) {
      const parent = node.parentElement;
      if (
        parent &&
        !SKIP_TAGS.has(parent.tagName) &&
        !parent.hasAttribute("hidden") &&
        !parent.closest("[hidden], .pair-rail")
      ) {
        const style = window.getComputedStyle(parent);
        if (style.display !== "none" && style.visibility !== "hidden") {
          out.push(node);
        }
      }
    }
    node = walker.nextNode();
  }
  return out;
}

function scoreBlock(
  textLower: string,
  terms: readonly string[],
  snippetProbe: string,
): number {
  let score =
    snippetProbe.length >= 8 && textLower.includes(snippetProbe) ? 8 : 0;
  for (const term of terms) {
    if (textLower.includes(term)) score += 2;
  }
  return score;
}

function findTermRanges(
  nodes: readonly Text[],
  terms: readonly string[],
  snippet: string,
): MatchCandidate[] {
  if (terms.length === 0) return [];
  const snippetProbe = snippet.trim().toLowerCase().slice(0, 36);
  const candidates: MatchCandidate[] = [];
  for (const node of nodes) {
    const lower = node.data.toLowerCase();
    const block =
      node.parentElement?.closest(
        "h1, h2, h3, h4, p, li, td, th, pre, code, blockquote, summary, section, div",
      ) ?? node.parentElement;
    if (!block) continue;
    const blockScore = scoreBlock(
      (block.textContent ?? lower).toLowerCase(),
      terms,
      snippetProbe,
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
  for (let cur: Element | null = primary.block; cur; cur = cur.parentElement) {
    if (cur instanceof HTMLDetailsElement && !cur.open) cur.open = true;
  }
  const api = readHighlightApi();
  if (api) {
    const others = candidates.filter((c) => c !== primary).map((c) => c.range);
    if (others.length > 0) {
      api.registry.set("pair-search-hit", new api.Ctor(...others));
    } else api.registry.delete("pair-search-hit");
    api.registry.set("pair-search-primary", new api.Ctor(primary.range));
  } else {
    primary.block.setAttribute(FOCUS_ATTR, "true");
  }
  (primary.range.startContainer.parentElement ?? primary.block).scrollIntoView({
    block: "center",
    behavior,
  });
  return clamped;
}

function clearPreviewHighlights(): void {
  if (!document.getElementById(STYLE_ID)) {
    const style = document.createElement("style");
    style.id = STYLE_ID;
    style.textContent = PREVIEW_STYLE_CSS;
    (document.head ?? document.documentElement).append(style);
  }
  const api = readHighlightApi();
  api?.registry.delete("pair-search-hit");
  api?.registry.delete("pair-search-primary");
  for (const el of document.querySelectorAll(`[${FOCUS_ATTR}="true"]`)) {
    el.removeAttribute(FOCUS_ATTR);
  }
}

function applyHighlightsAndScroll(
  query: string,
  snippet = "",
): { candidates: MatchCandidate[]; activeIndex: number } {
  clearPreviewHighlights();
  const terms = extractTerms(query);
  if (terms.length === 0) {
    window.scrollTo({ top: 0, behavior: "instant" });
    return { candidates: [], activeIndex: -1 };
  }
  const root =
    document.querySelector<HTMLElement>(".pair-doc, main, article, .pk-page") ??
    document.body ??
    document.documentElement;
  const candidates = findTermRanges(collectTextNodes(root), terms, snippet);
  let bestIdx = -1;
  let bestScore = -1;
  candidates.forEach((c, i) => {
    if (bestIdx === -1 || c.score > bestScore) {
      bestIdx = i;
      bestScore = c.score;
    }
  });
  if (bestIdx < 0) return { candidates: [], activeIndex: -1 };
  return {
    candidates,
    activeIndex: focusCandidate(candidates, bestIdx, "instant"),
  };
}

function postParent(msg: unknown): void {
  try {
    window.parent.postMessage(msg, "*");
  } catch {
    // Ignore detached parent window
  }
}

function resolveForwardedPreviewKey(
  event: KeyboardEvent,
): PreviewKeyMessage | null {
  if (event.ctrlKey && !event.metaKey && !event.altKey && !event.shiftKey) {
    const k = event.key.toLowerCase();
    if (k === "j" || k === "k") {
      return {
        type: PREVIEW_KEY_MSG,
        action: "move-list",
        delta: k === "j" ? 1 : -1,
      };
    }
  }
  const stepDelta = matchStepDeltaForKey(event);
  return stepDelta === 0
    ? null
    : { type: PREVIEW_KEY_MSG, action: "step-match", delta: stepDelta };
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

  const postReady = (matchCount: number): void =>
    postParent({
      type: PREVIEW_READY_MSG,
      requestId: activeRequestId,
      href: `${window.location.pathname}${window.location.search}`,
      matchCount,
      activeIndex,
    } satisfies PreviewReadyMessage);

  const stopHydration = (): void => {
    hydrationObserver?.disconnect();
    hydrationObserver = null;
    if (hydrationTimer !== null) {
      window.clearTimeout(hydrationTimer);
      hydrationTimer = null;
    }
  };

  const commitPass = (): number => {
    const res = applyHighlightsAndScroll(activeQuery, activeSnippet);
    activeCandidates = res.candidates;
    activeIndex = res.activeIndex;
    return activeCandidates.length;
  };

  const runHighlight = (watchIfEmpty: boolean): void => {
    stopHydration();
    const count = commitPass();
    if (count > 0 || !watchIfEmpty || extractTerms(activeQuery).length === 0) {
      postReady(count);
      return;
    }
    hydrationObserver = new MutationObserver(() => {
      const next = commitPass();
      if (next > 0) {
        stopHydration();
        postReady(next);
      }
    });
    hydrationObserver.observe(document.body ?? document.documentElement, {
      childList: true,
      subtree: true,
    });
    hydrationTimer = window.setTimeout(() => {
      stopHydration();
      postReady(commitPass());
    }, 1400);
  };

  const handleParentMessage = (rec: Record<string, unknown>): void => {
    if (
      rec.type === PREVIEW_STEP_MSG &&
      (rec.delta === 1 || rec.delta === -1)
    ) {
      if (activeCandidates.length === 0) return;
      activeIndex = focusCandidate(
        activeCandidates,
        activeIndex + rec.delta,
        "smooth",
      );
      postReady(activeCandidates.length);
      return;
    }
    if (rec.type === PREVIEW_HIGHLIGHT_MSG && typeof rec.query === "string") {
      activeQuery = rec.query;
      activeSnippet = readRawString(rec.snippet) ?? "";
      activeRequestId = readFiniteNumber(rec.requestId) ?? undefined;
      runHighlight(true);
    }
  };

  window.addEventListener("message", (event: MessageEvent) => {
    if (event.source !== window.parent) return;
    const rec = toRecord(event.data);
    if (rec) handleParentMessage(rec);
  });

  window.addEventListener("keydown", (event: KeyboardEvent) => {
    const forwarded = resolveForwardedPreviewKey(event);
    if (forwarded) {
      event.preventDefault();
      postParent(forwarded);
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
    postParent({ type: PREVIEW_ESCAPE_MSG });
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
