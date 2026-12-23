export const MOBILE_BREAKPOINT = 820;

export interface ShellViewportBox {
  readonly width: number;
  readonly height: number;
  readonly left: number;
  readonly top: number;
  readonly bottomClear: number;
  readonly topClear: number;
}

export function isMobileViewport(): boolean {
  if (window.innerWidth <= MOBILE_BREAKPOINT) return true;
  return (
    typeof window.matchMedia === "function" &&
    window.matchMedia("(pointer: coarse) and (max-height: 500px)").matches
  );
}

export function readShellViewportBox(): ShellViewportBox {
  const cs = getComputedStyle(document.documentElement);
  const vv = window.visualViewport;
  const dockBottom =
    Number.parseFloat(cs.getPropertyValue("--pair-dock-bottom")) || 0;
  const statusBottom =
    Number.parseFloat(cs.getPropertyValue("--pair-status-bottom")) || 0;
  const dockTop =
    Number.parseFloat(cs.getPropertyValue("--pair-dock-top")) || 0;
  const statusTop =
    Number.parseFloat(cs.getPropertyValue("--pair-status-top")) || 0;
  return {
    width: vv ? vv.width : window.innerWidth,
    height: vv ? vv.height : window.innerHeight,
    left: vv ? vv.offsetLeft : 0,
    top: vv ? vv.offsetTop : 0,
    bottomClear: Math.max(12, dockBottom + statusBottom + 12),
    topClear: Math.max(12, dockTop + statusTop + 12),
  };
}

export function getInnerScrollPane(): HTMLElement | null {
  const pane = document.querySelector(".pair-scroll");
  if (!(pane instanceof HTMLElement)) return null;
  const oy = window.getComputedStyle(pane).overflowY;
  return oy === "auto" || oy === "scroll" ? pane : null;
}

export function isEditableElement(el: unknown): boolean {
  if (!(el instanceof Element)) return false;
  const tag = el.tagName;
  if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return true;
  if (el instanceof HTMLElement && el.isContentEditable) return true;
  return Boolean(
    el.closest(
      'input, textarea, select, [contenteditable]:not([contenteditable="false"])',
    ),
  );
}

export function isInteractivePopupTarget(el: unknown): boolean {
  if (!(el instanceof Element)) return false;
  return Boolean(
    el.closest(
      '[role="listbox"], [role="option"], [role="menu"], [role="menuitem"], [role="menuitemradio"], [role="menuitemcheckbox"], [role="combobox"][aria-expanded="true"], [data-radix-popper-content-wrapper]',
    ),
  );
}

function isVisibleLayerElement(el: Element): boolean {
  if (el.closest('[hidden], [aria-hidden="true"]')) return false;
  return el.getAttribute("data-state") !== "closed";
}

const BASE_DIALOG_SEL =
  'dialog[open], [role="dialog"]:not([hidden]), [aria-modal="true"]:not([hidden])';
const FULL_DIALOG_SEL =
  'dialog[open], dialog:popover-open, [popover]:popover-open, [role="dialog"]:not([hidden]), [aria-modal="true"]:not([hidden])';
const POPUP_SEL =
  '[data-radix-popper-content-wrapper], [role="listbox"]:not([hidden]), [role="menu"]:not([hidden]), [role="combobox"][aria-expanded="true"]';

function queryLayerMatches(
  root: Document | ShadowRoot,
  includePopups: boolean,
): boolean {
  const suffix = includePopups ? `, ${POPUP_SEL}` : "";
  const query = (sel: string): NodeListOf<Element> =>
    root.querySelectorAll(sel);
  let list: NodeListOf<Element>;
  try {
    list = query(`${FULL_DIALOG_SEL}${suffix}`);
  } catch {
    list = query(`${BASE_DIALOG_SEL}${suffix}`);
  }
  for (const el of list) {
    if (!includePopups || isVisibleLayerElement(el)) return true;
  }
  return false;
}

export function hasOpenDialog(): boolean {
  if (queryLayerMatches(document, true)) return true;
  const overlayHost = document.getElementById("__pair_overlay_host__");
  if (
    overlayHost?.shadowRoot &&
    queryLayerMatches(overlayHost.shadowRoot, false)
  ) {
    return true;
  }
  return false;
}

export function isEventInsideOverlayHost(evt: Event): boolean {
  const host = document.getElementById("__pair_overlay_host__");
  if (!host) return false;
  if (
    typeof evt.composedPath === "function" &&
    evt.composedPath().includes(host)
  ) {
    return true;
  }
  return evt.target instanceof Node && host.contains(evt.target);
}

export function syncPairJsonScript(id: string, value: unknown): void {
  let el = document.getElementById(id);
  if (value === null) {
    el?.remove();
    return;
  }
  if (!el) {
    el = document.createElement("script");
    el.id = id;
    el.setAttribute("type", "application/json");
    document.body.append(el);
  }
  el.textContent = JSON.stringify(value);
}

export function syncTailwindCss(css: string): void {
  let el = document.getElementById("__pair_tw__");
  if (!css) {
    if (el) el.textContent = "";
    return;
  }
  if (!el) {
    el = document.createElement("style");
    el.id = "__pair_tw__";
    document.head.append(el);
  }
  el.textContent = css;
}

export function syncReadonlyState(isReadOnly: boolean): void {
  const root = document.documentElement;
  const mainEl = document.querySelector(".pair-main");
  if (isReadOnly) {
    root.setAttribute("data-pair-readonly", "1");
    mainEl?.setAttribute("data-pair-readonly", "1");
    return;
  }
  root.removeAttribute("data-pair-readonly");
  mainEl?.removeAttribute("data-pair-readonly");
}

function detailsKey(el: HTMLDetailsElement, idx: number): string {
  return (
    el.getAttribute("data-round-progress") ||
    el.closest("[data-proposal]")?.getAttribute("data-proposal") ||
    `idx:${idx}`
  );
}

export function snapshotOpenDetails(root: Element): Set<string> {
  const openKeys = new Set<string>();
  let idx = 0;
  for (const el of root.querySelectorAll("details")) {
    if (el.open) openKeys.add(detailsKey(el, idx));
    idx += 1;
  }
  return openKeys;
}

export function restoreOpenDetails(
  root: Element,
  openKeys: ReadonlySet<string> | null,
): void {
  if (!openKeys || openKeys.size === 0) return;
  let idx = 0;
  for (const el of root.querySelectorAll("details")) {
    if (openKeys.has(detailsKey(el, idx))) el.open = true;
    idx += 1;
  }
}
