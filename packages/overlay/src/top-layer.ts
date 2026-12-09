export const OVERLAY_HOST_ID = "__pair_overlay_host__";

export interface OverlayHostHandle {
  readonly host: HTMLElement;
  readonly shadowRoot: ShadowRoot;
  syncParent(): void;
  destroy(): void;
}

function applyHostStyles(host: HTMLElement): void {
  host.style.position = "fixed";
  host.style.inset = "0";
  host.style.margin = "0";
  host.style.padding = "0";
  host.style.border = "0";
  host.style.width = "100%";
  host.style.height = "100%";
  host.style.maxWidth = "none";
  host.style.maxHeight = "none";
  host.style.background = "transparent";
  host.style.pointerEvents = "none";
  host.style.overflow = "visible";
  host.style.zIndex = "2147483647";
}

function safeShowPopover(host: HTMLElement): void {
  if (!host.isConnected) return;
  if (typeof host.showPopover !== "function") return;
  try {
    if (!host.matches(":popover-open")) {
      host.showPopover();
    }
  } catch {
    // Fallback to fixed z-index when Popover API is unavailable or blocked.
  }
}

function findTopmostModalDialog(doc: Document): HTMLDialogElement | null {
  let nodes: NodeListOf<Element>;
  try {
    nodes = doc.querySelectorAll("dialog:modal");
  } catch {
    return null;
  }
  for (let i = nodes.length - 1; i >= 0; i -= 1) {
    const candidate = nodes[i];
    if (
      typeof HTMLDialogElement !== "undefined" &&
      candidate instanceof HTMLDialogElement &&
      candidate.isConnected
    ) {
      return candidate;
    }
  }
  return null;
}

function ensureHostElement(doc: Document): HTMLElement {
  const existing = doc.getElementById(OVERLAY_HOST_ID);
  if (existing) {
    return existing;
  }
  const host = doc.createElement("div");
  host.id = OVERLAY_HOST_ID;
  host.setAttribute("popover", "manual");
  host.setAttribute("data-pair-overlay-host", "1");
  applyHostStyles(host);
  return host;
}

export function attachOverlayHost(doc: Document): OverlayHostHandle {
  const host = ensureHostElement(doc);
  const shadowRoot = host.shadowRoot ?? host.attachShadow({ mode: "open" });
  let isReparenting = false;

  const syncParent = (): void => {
    if (isReparenting) return;
    const modalDialog = findTopmostModalDialog(doc);
    const desiredParent: Element | null = modalDialog ?? doc.documentElement;
    if (!desiredParent) return;
    if (host.parentElement === desiredParent && host.isConnected) {
      safeShowPopover(host);
      return;
    }
    isReparenting = true;
    try {
      desiredParent.append(host);
      safeShowPopover(host);
    } finally {
      isReparenting = false;
    }
  };

  syncParent();

  let observer: MutationObserver | null = null;
  if (typeof MutationObserver === "function" && doc.documentElement) {
    observer = new MutationObserver(() => {
      if (isReparenting) return;
      syncParent();
    });
    observer.observe(doc.documentElement, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ["open"],
    });
  }

  const onDialogChange = (): void => {
    syncParent();
  };
  doc.addEventListener("close", onDialogChange, true);
  doc.addEventListener("cancel", onDialogChange, true);

  const destroy = (): void => {
    observer?.disconnect();
    doc.removeEventListener("close", onDialogChange, true);
    doc.removeEventListener("cancel", onDialogChange, true);
    host.remove();
  };

  return { host, shadowRoot, syncParent, destroy };
}
