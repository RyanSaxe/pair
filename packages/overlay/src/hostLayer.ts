/** Keeps the overlay host above the page, including its open modal dialogs. */
import { subscribeHostMutations } from "./lib/hostObserver.ts";

export const FALLBACK_HOST_STYLE =
  "all: initial !important; position: absolute !important; top: 0 !important; left: 0 !important; width: 0 !important; height: 0 !important; z-index: 2147483647 !important; direction: ltr !important; unicode-bidi: isolate !important; pointer-events: none !important;";

const TOP_LAYER_HOST_STYLE =
  "all: initial !important; position: fixed !important; inset: 0 !important; width: auto !important; height: auto !important; border: none !important; padding: 0 !important; margin: 0 !important; background: transparent !important; overflow: visible !important; pointer-events: none !important; z-index: 2147483647 !important; direction: ltr !important; unicode-bidi: isolate !important;";

function applyHostLayerStyle(host: HTMLElement, cssText: string): void {
  const prev = host.style.getPropertyValue("--pair-bar-b");
  host.style.cssText = cssText;
  if (prev) host.style.setProperty("--pair-bar-b", prev);
}

function findTopmostModalDialog(host: HTMLElement): HTMLDialogElement | null {
  let topmost: HTMLDialogElement | null = null;
  for (const node of document.querySelectorAll("dialog[open]")) {
    if (!(node instanceof HTMLDialogElement) || host.contains(node)) continue;
    let modal = node.open;
    try {
      modal = node.matches(":modal");
    } catch {
      // Fallback to open attribute
    }
    if (modal) topmost = node;
  }
  return topmost;
}

function hasDialogNode(n: Node): boolean {
  return (
    n instanceof Element &&
    (n.tagName === "DIALOG" || n.querySelector("dialog") !== null)
  );
}

function hasDialogMutation(
  records: readonly MutationRecord[],
  host: HTMLElement,
): boolean {
  if (!host.isConnected) return true;
  return records.some((rec) => {
    if (host.contains(rec.target)) return false;
    return rec.type === "attributes"
      ? rec.target instanceof HTMLDialogElement
      : [...rec.addedNodes, ...rec.removedNodes].some(hasDialogNode);
  });
}

export function promoteOverlayHost(host: HTMLElement): void {
  let inTopLayer = false;
  let reparenting = false;
  let activeDialog: HTMLDialogElement | null = null;

  const syncScrollVars = (): void => {
    if (!inTopLayer) return;
    host.style.setProperty("--pair-scroll-x", `${-window.scrollX}px`);
    host.style.setProperty("--pair-scroll-y", `${-window.scrollY}px`);
  };
  const applyFallback = (): void => {
    try {
      if (host.matches(":popover-open")) host.hidePopover();
    } catch {
      // Ignore browsers without popover API
    }
    host.removeAttribute("popover");
    applyHostLayerStyle(host, FALLBACK_HOST_STYLE);
    host.style.setProperty("--pair-scroll-x", "0px");
    host.style.setProperty("--pair-scroll-y", "0px");
    inTopLayer = false;
  };
  const applyLayer = (useTopLayer: boolean): void => {
    if (!useTopLayer || typeof host.showPopover !== "function") {
      applyFallback();
      return;
    }
    host.setAttribute("popover", "manual");
    applyHostLayerStyle(host, TOP_LAYER_HOST_STYLE);
    try {
      if (host.matches(":popover-open")) host.hidePopover();
      host.showPopover();
      inTopLayer = true;
      syncScrollVars();
    } catch {
      applyFallback();
    }
  };
  const moveHostTo = (parent: Element, useTopLayer: boolean): void => {
    if (host.parentElement === parent && host.isConnected) {
      applyLayer(useTopLayer);
      return;
    }
    const prevFocus =
      host.shadowRoot?.activeElement instanceof HTMLElement
        ? host.shadowRoot.activeElement
        : null;
    reparenting = true;
    try {
      parent.append(host);
      applyLayer(useTopLayer);
      if (prevFocus?.isConnected) prevFocus.focus({ preventScroll: true });
    } finally {
      reparenting = false;
    }
  };

  function syncReparent(): void {
    if (reparenting) return;
    const modal = findTopmostModalDialog(host);
    if (activeDialog && activeDialog !== modal) {
      activeDialog.removeEventListener("close", syncReparent);
      activeDialog.removeEventListener("cancel", syncReparent);
      activeDialog = null;
    }
    if (modal) {
      if (activeDialog !== modal) {
        activeDialog = modal;
        modal.addEventListener("close", syncReparent);
        modal.addEventListener("cancel", syncReparent);
      }
      moveHostTo(modal, true);
      return;
    }
    moveHostTo(document.documentElement, false);
  }

  window.addEventListener("scroll", syncScrollVars, { passive: true });
  window.addEventListener("resize", syncScrollVars, { passive: true });
  syncReparent();
  subscribeHostMutations(
    (records) => {
      if (!reparenting && hasDialogMutation(records, host)) syncReparent();
    },
    { types: ["childList", "attributes"], attributes: ["open"] },
  );
}
