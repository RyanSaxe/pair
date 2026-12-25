import {
  hasOpenDialog,
  isEditableElement,
  isInteractivePopupTarget,
  syncPairJsonScript,
  syncReadonlyState,
} from "./dom.ts";
import { morphHtml } from "./morph.ts";
import type { PairViewFragmentPayload } from "./types.ts";

/** Shell-rendered views have stable keys. Authored pages are swapped whole. */
export function canMorph(
  docEl: Element,
  data: PairViewFragmentPayload,
): boolean {
  if (!data.pageId) return true;
  return (
    docEl.querySelector(":scope > .pair-loading-card") !== null &&
    data.html.includes('class="pair-loading-card"')
  );
}

export function morphPageStrips(docEl: Element, html: string): void {
  const next = document.createElement("div");
  next.innerHTML = html;
  for (const selector of [".pg-strip:not(.end)", ".pg-strip.end"]) {
    const live = docEl.querySelector(`:scope > ${selector}`);
    const wanted = next.querySelector(`:scope > ${selector}`);
    if (live && wanted) morphHtml(live, wanted.innerHTML);
  }
}

function isTypingOrInPopup(evt: KeyboardEvent): boolean {
  return [...evt.composedPath(), document.activeElement].some(
    (node) =>
      node instanceof ShadowRoot ||
      (node instanceof Element && node.shadowRoot !== null) ||
      isEditableElement(node) ||
      isInteractivePopupTarget(node),
  );
}

export function setText(id: string, text: string): void {
  const el = document.getElementById(id);
  if (!el) return;
  el.textContent = text;
  el.hidden = !text;
}

/** Updates the data a page's own scripts read, and its read-only state. */
export function syncPageData(
  docEl: Element,
  data: PairViewFragmentPayload,
  isReadOnly: boolean,
): void {
  syncReadonlyState(isReadOnly);
  syncPairJsonScript(
    "__pair_snapshot_inputs__",
    isReadOnly ? (data.snapshotInputs ?? {}) : null,
  );
  syncPairJsonScript("__pair_data__", data.data ?? {});
  if (data.pageId) docEl.setAttribute("data-pair-page-id", data.pageId);
  else docEl.removeAttribute("data-pair-page-id");
}

const PAGE_KEYS: Readonly<Record<string, "prev" | "next">> = {
  "[": "prev",
  "]": "next",
};

/** The page link a bare "[" or "]" asks for, unless something else has focus. */
export function findPageKeyLink(evt: KeyboardEvent): HTMLAnchorElement | null {
  const direction = PAGE_KEYS[evt.key];
  const hasModifier = evt.metaKey || evt.ctrlKey || evt.altKey;
  if (!direction || hasModifier || evt.defaultPrevented || evt.isComposing) {
    return null;
  }
  if (isTypingOrInPopup(evt) || hasOpenDialog()) return null;
  return document.querySelector<HTMLAnchorElement>(
    `.pair-doc a.pg-foot-link[data-pg-nav="${direction}"]`,
  );
}
