/**
 * Short human labels for picked elements: popup items with their trigger, form
 * controls, captioned visuals, or the element's own text.
 */

import { collapseSpace } from "../lib/dom.ts";

export const EPHEMERAL_POPUP_SELECTOR =
  '[role="listbox"], [role="menu"], [role="tooltip"], [data-radix-popper-content-wrapper]';

const visibleText = (el: Element): string =>
  el instanceof HTMLElement ? el.innerText : (el.textContent ?? "");

function truncateLabel(text: string, max = 56): string {
  const clean = collapseSpace(text);
  if (clean.length <= max) return clean;
  const cut = clean.slice(0, max - 1).trimEnd();
  const lastSpace = cut.lastIndexOf(" ");
  return `${lastSpace > max * 0.55 ? cut.slice(0, lastSpace) : cut}…`;
}

const labelForControlId = (id: string): string | null =>
  id
    ? document
        .querySelector(`label[for="${CSS.escape(id)}"]`)
        ?.textContent?.trim() || null
    : null;

function readPopupTriggerLabel(popup: Element): string | null {
  const trigger = popup.id
    ? document.querySelector(`[aria-controls="${CSS.escape(popup.id)}"]`)
    : document.querySelector('[aria-expanded="true"]');
  if (!trigger) return null;
  return (
    trigger.getAttribute("aria-label") ||
    labelForControlId(trigger.id) ||
    trigger.closest("label")?.textContent?.trim() ||
    trigger.textContent?.trim() ||
    null
  );
}

function ephemeralPopupLabel(el: Element): string | null {
  const popup = el.closest('[role="listbox"], [role="menu"]');
  if (!popup) return null;
  const itemText = collapseSpace(visibleText(el));
  if (!itemText) return null;
  const triggerLabel = readPopupTriggerLabel(popup);
  return triggerLabel ? `${itemText} (${triggerLabel})` : itemText;
}

function formControlLabel(el: Element): string | null {
  if (
    !(
      el instanceof HTMLInputElement ||
      el instanceof HTMLSelectElement ||
      el instanceof HTMLTextAreaElement
    )
  ) {
    return null;
  }
  return (
    el.closest("label")?.textContent?.trim() ||
    labelForControlId(el.id) ||
    el.getAttribute("placeholder") ||
    el.getAttribute("name")
  );
}

const queryText = (root: Element | null, sel: string): string | null =>
  root?.querySelector(sel)?.textContent?.trim() || null;

function visualOrControlLabel(el: Element): string | null {
  const ctrl = formControlLabel(el);
  if (ctrl) return ctrl;
  const direct = queryText(el, "figcaption") ?? queryText(el, "h1, h2, h3, h4");
  if (direct) return direct;
  const isVisual =
    el.matches("[data-diagram], [data-chart], figure, svg") ||
    el.querySelector("svg") !== null;
  if (!isVisual) return null;
  return queryText(
    el.closest(".pk-card, .card, [data-card], section, article"),
    "h1, h2, h3, h4",
  );
}

export function labelForElement(el: Element): string {
  const picked =
    ephemeralPopupLabel(el) ??
    el.getAttribute("data-label") ??
    el.getAttribute("aria-label") ??
    el.getAttribute("data-code-file") ??
    visualOrControlLabel(el);
  if (picked) return truncateLabel(picked);
  return truncateLabel(visibleText(el)) || "Block";
}
