/** Scrolls to the first match of a `#find=` query and pulses it briefly. */
import { nodeToElement } from "./anchorSelector.ts";
import { setHighlight } from "./highlightRegistry.ts";
import { ensureHighlightStyles } from "./highlights.ts";
import { createFrameTask, createSingleTimer } from "./hooks/scheduling.ts";
import { subscribeHostMutations } from "./lib/hostObserver.ts";
import { extractSearchTerms } from "./workbench/domHighlight.ts";

const FIND_HIGHLIGHT_NAME = "ov-find";
const FIND_SKIP_TAGS = new Set(["SCRIPT", "STYLE", "NOSCRIPT", "TEMPLATE"]);
let activeFindCleanup: (() => void) | null = null;

function isSkippedFindNode(
  node: Node,
  hostElement: HTMLElement | null,
): boolean {
  if (hostElement?.contains(node)) return true;
  for (let el = node.parentElement; el; el = el.parentElement) {
    if (
      FIND_SKIP_TAGS.has(el.tagName) ||
      el.hidden ||
      el.getAttribute("aria-hidden") === "true"
    ) {
      return true;
    }
  }
  return false;
}

function findTextRangeForNeedle(
  needle: string,
  hostElement: HTMLElement | null,
): Range | null {
  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    if (isSkippedFindNode(node, hostElement)) continue;
    const idx = (node.nodeValue ?? "").toLowerCase().indexOf(needle);
    const rect = idx >= 0 ? node.parentElement?.getBoundingClientRect() : null;
    if (rect && rect.width > 0 && rect.height > 0) {
      const range = document.createRange();
      range.setStart(node, idx);
      range.setEnd(node, idx + needle.length);
      return range;
    }
  }
  return null;
}

function findMatchingDocumentRange(
  query: string,
  hostElement: HTMLElement | null,
): Range | null {
  const phrase = query.trim().toLowerCase();
  if (!phrase) return null;
  const terms = extractSearchTerms(phrase).filter((term) => term.length >= 2);
  for (const needle of new Set([phrase, ...terms])) {
    const found = findTextRangeForNeedle(needle, hostElement);
    if (found) return found;
  }
  return null;
}

export function scrollAndPulseFindQuery(
  query: string,
  hostElement: HTMLElement | null,
): void {
  activeFindCleanup?.();
  const timer = createSingleTimer();
  let unsubscribe: (() => void) | null = null;

  const attempt = (): boolean => {
    const range = findMatchingDocumentRange(query, hostElement);
    if (!range) return false;
    stopWaiting();
    ensureHighlightStyles();
    nodeToElement(range.startContainer)?.scrollIntoView({
      behavior: "smooth",
      block: "center",
    });
    setHighlight(FIND_HIGHLIGHT_NAME, [range]);
    timer.start(() => setHighlight(FIND_HIGHLIGHT_NAME, []), 2800);
    return true;
  };
  const retryFrame = createFrameTask(attempt);
  const stopWaiting = (): void => {
    unsubscribe?.();
    unsubscribe = null;
    retryFrame.cancel();
    timer.clear();
  };
  activeFindCleanup = (): void => {
    stopWaiting();
    setHighlight(FIND_HIGHLIGHT_NAME, []);
  };

  if (attempt()) return;
  unsubscribe = subscribeHostMutations(retryFrame.schedule, {
    scope: "body",
    types: ["childList"],
  });
  timer.start(() => {
    if (!attempt()) stopWaiting();
  }, 2400);
}
