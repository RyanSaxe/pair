/**
 * Scrolls to and transiently highlights the first matching host text/code node
 * for `#find=<query>` Search jumps, waiting via MutationObserver for dynamic
 * TSX pages to mount and using the CSS Custom Highlight API so host DOM is
 * never mutated.
 */
import { ensureHighlightStyles } from "./highlights.ts";

const FIND_HIGHLIGHT_NAME = "ov-find";
const FIND_WAIT_TIMEOUT_MS = 2400;
const FIND_PULSE_MS = 2800;
const SKIP_TAGS = new Set(["SCRIPT", "STYLE", "NOSCRIPT", "TEMPLATE"]);

let activeCleanup: (() => void) | null = null;

function buildCandidateNeedles(rawQuery: string): string[] {
  const trimmed = rawQuery.trim().toLowerCase();
  if (!trimmed) return [];
  const words = trimmed
    .split(/\s+/)
    .map((w) => w.trim())
    .filter((w) => w.length >= 2)
    .toSorted((a, b) => b.length - a.length);
  const out = [trimmed];
  for (const word of words) {
    if (!out.includes(word)) out.push(word);
  }
  return out;
}

function isInsideSkippedElement(
  node: Node,
  hostElement: HTMLElement | null,
): boolean {
  if (hostElement?.contains(node)) return true;
  let el = node.parentElement;
  while (el) {
    if (SKIP_TAGS.has(el.tagName)) return true;
    if (el.hidden || el.getAttribute("aria-hidden") === "true") return true;
    el = el.parentElement;
  }
  return false;
}

function matchTextNodeRange(
  node: Node,
  needle: string,
  hostElement: HTMLElement | null,
): Range | null {
  if (isInsideSkippedElement(node, hostElement)) return null;
  const text = node.nodeValue ?? "";
  const idx = text.toLowerCase().indexOf(needle);
  if (idx < 0) return null;
  const rect = node.parentElement?.getBoundingClientRect();
  if (!rect || rect.width <= 0 || rect.height <= 0) return null;
  const range = document.createRange();
  range.setStart(node, idx);
  range.setEnd(node, idx + needle.length);
  return range;
}

function findFirstMatchForNeedle(
  needle: string,
  hostElement: HTMLElement | null,
): Range | null {
  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  let node = walker.nextNode();
  while (node) {
    const found = matchTextNodeRange(node, needle, hostElement);
    if (found) return found;
    node = walker.nextNode();
  }
  return null;
}

function findMatchingRange(
  query: string,
  hostElement: HTMLElement | null,
): Range | null {
  if (typeof document === "undefined" || !document.body) return null;
  for (const needle of buildCandidateNeedles(query)) {
    const found = findFirstMatchForNeedle(needle, hostElement);
    if (found) return found;
  }
  return null;
}

function cssHighlightsRegistry(): HighlightRegistry | undefined {
  return typeof CSS === "undefined" ? undefined : CSS.highlights;
}

function clearFindHighlight(): void {
  const reg = cssHighlightsRegistry();
  if (reg && typeof reg.delete === "function") {
    reg.delete(FIND_HIGHLIGHT_NAME);
  }
}

function pulseFindRange(range: Range): number | null {
  ensureHighlightStyles();
  const targetEl =
    range.startContainer instanceof Element
      ? range.startContainer
      : range.startContainer.parentElement;
  targetEl?.scrollIntoView({ behavior: "smooth", block: "center" });

  const reg = cssHighlightsRegistry();
  if (
    reg &&
    typeof reg.set === "function" &&
    typeof Highlight !== "undefined"
  ) {
    reg.set(FIND_HIGHLIGHT_NAME, new Highlight(range));
    return window.setTimeout(() => {
      clearFindHighlight();
    }, FIND_PULSE_MS);
  }
  return null;
}

export function scrollAndPulseFindQuery(
  query: string,
  hostElement: HTMLElement | null,
): void {
  if (typeof window === "undefined") return;
  activeCleanup?.();
  activeCleanup = null;

  let done = false;
  let observer: MutationObserver | null = null;
  let waitTimer: number | null = null;
  let pulseTimer: number | null = null;
  let rafId: number | null = null;

  const stopWaiting = (): void => {
    observer?.disconnect();
    observer = null;
    if (waitTimer !== null) {
      window.clearTimeout(waitTimer);
      waitTimer = null;
    }
    if (rafId !== null) {
      window.cancelAnimationFrame(rafId);
      rafId = null;
    }
  };

  const cleanup = (): void => {
    done = true;
    stopWaiting();
    if (pulseTimer !== null) {
      window.clearTimeout(pulseTimer);
      pulseTimer = null;
    }
    clearFindHighlight();
  };
  activeCleanup = cleanup;

  const attempt = (): void => {
    if (done) return;
    const range = findMatchingRange(query, hostElement);
    if (!range) return;
    done = true;
    stopWaiting();
    pulseTimer = pulseFindRange(range);
  };

  attempt();
  if (done) return;

  if (typeof MutationObserver !== "undefined" && document.body) {
    observer = new MutationObserver(() => {
      if (rafId !== null) return;
      rafId = window.requestAnimationFrame(() => {
        rafId = null;
        attempt();
      });
    });
    observer.observe(document.body, { childList: true, subtree: true });
  }
  waitTimer = window.setTimeout(() => {
    waitTimer = null;
    attempt();
    stopWaiting();
  }, FIND_WAIT_TIMEOUT_MS);
}
