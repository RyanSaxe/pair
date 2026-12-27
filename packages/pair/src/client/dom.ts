import {
  formatCompactRelativeTime,
  formatDurationMs,
  formatRelativeAge,
} from "../shared/work-copy.ts";
import { morphHtml } from "./morph.ts";
import type {
  OverlayApi,
  OverlayRuntimeConfig,
  OverlayStatusPayload,
  PairViewFragmentPayload,
} from "./types.ts";
import { isRecord } from "./types.ts";

const MOBILE_BREAKPOINT = 820;

interface ShellViewportBox {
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

function isInteractivePopupTarget(el: unknown): boolean {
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

function syncPairJsonScript(
  id: string,
  value: unknown,
  dataUrl?: string | null,
): void {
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
  if (dataUrl) el.setAttribute("data-url", dataUrl);
  else if (dataUrl === null) el.removeAttribute("data-url");
  el.textContent = JSON.stringify(value);
}

export function syncTailwindCss(css: string): void {
  let el = document.getElementById("__pair_tw__");
  if (!css) {
    if (el && el.textContent !== "") el.textContent = "";
    return;
  }
  if (!el) {
    el = document.createElement("style");
    el.id = "__pair_tw__";
    document.head.append(el);
  }
  if (el.textContent === css) return;
  el.textContent = css;
}

function syncReadonlyState(isReadOnly: boolean): void {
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

/** Reopens the disclosures an authored page had open before it was replaced. */
export function keepOpenDetails(root: Element): () => void {
  const wasOpen = Array.from(root.querySelectorAll("details"), (el) => el.open);
  return (): void => {
    root.querySelectorAll("details").forEach((el, index) => {
      if (wasOpen[index]) el.open = true;
    });
  };
}

const LIVE_TIME_FORMATS = {
  "data-started-at": (iso, now) => {
    const parsed = Date.parse(iso);
    return Number.isNaN(parsed) ? "" : formatDurationMs(now - parsed);
  },
  "data-rel-at": formatRelativeAge,
  "data-rev-rel-at": formatCompactRelativeTime,
} satisfies Record<string, (iso: string, nowMs: number) => string>;

export function tickLiveTimes(): void {
  const now = Date.now();
  for (const [attr, format] of Object.entries(LIVE_TIME_FORMATS)) {
    for (const el of document.querySelectorAll(`time[${attr}]`)) {
      const next = format(el.getAttribute(attr) ?? "", now);
      if (next && el.textContent !== next) el.textContent = next;
    }
  }
}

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
  const dataUrl = data.pageId
    ? `${data.route.replace(/\/+$/, "")}/data.json`
    : null;
  syncPairJsonScript("__pair_data__", data.data ?? {}, dataUrl);
  syncPairJsonScript("pair-revision-data", data.data ?? {}, dataUrl);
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

export function getOverlayApi(): OverlayApi | null {
  const raw: unknown = Reflect.get(window, "__PAIR_OVERLAY_API__");
  return isRecord(raw) ? raw : null;
}

function getOverlayConfig(): OverlayRuntimeConfig | null {
  const raw: unknown = Reflect.get(window, "__PAIR_OVERLAY_CONFIG__");
  return isRecord(raw) ? raw : null;
}

export function dispatchOverlayEvent(name: string, detail?: unknown): void {
  window.dispatchEvent(new CustomEvent(name, { detail }));
}

export function sendOverlayStatus(detail: OverlayStatusPayload): void {
  const api = getOverlayApi();
  if (typeof api?.pushStatus === "function") {
    api.pushStatus(detail);
    return;
  }
  dispatchOverlayEvent("pair-overlay:push-status", detail);
}

export function pushOverlayStatus(
  key: string,
  tone: "neutral" | "warn" | "ok" | "danger",
  text: string,
): void {
  sendOverlayStatus({ key, kind: "event", tone, text });
}

export function setOverlayDockActionActive(id: string, active: boolean): void {
  const api = getOverlayApi();
  if (typeof api?.setDockActionActive === "function") {
    api.setDockActionActive(id, active);
    return;
  }
  dispatchOverlayEvent("pair-overlay:set-dock-action", { id, active });
}

export function setOverlayDockActionBadge(
  id: string,
  badge: number | null,
): void {
  const api = getOverlayApi();
  if (typeof api?.setDockActionBadge === "function") {
    api.setDockActionBadge(id, badge);
    return;
  }
  dispatchOverlayEvent("pair-overlay:set-dock-action", { id, badge });
}

export function setOverlayDockHidden(hidden: boolean): void {
  const api = getOverlayApi();
  if (typeof api?.setDockHidden === "function") {
    api.setDockHidden(hidden);
    return;
  }
  dispatchOverlayEvent("pair-overlay:set-dock-hidden", { hidden });
}

export function openOverlayModal(spec: Record<string, unknown>): boolean {
  const api = getOverlayApi();
  if (typeof api?.openModal !== "function") return false;
  api.openModal(spec);
  return true;
}

export function closeOverlayModal(id: string): void {
  const api = getOverlayApi();
  if (typeof api?.closeModal === "function") {
    api.closeModal(id);
  }
}

function dispatchRouteChange(
  data: PairViewFragmentPayload,
  detail: Readonly<Record<string, unknown>>,
): void {
  const { route, round, sendIntents } = data;
  dispatchOverlayEvent("pair-overlay:route-changed", {
    route,
    round,
    ...detail,
    ...(sendIntents ? { sendIntents } : {}),
  });
}

/** Tells the overlay which view it now covers and what may be sent from it. */
export function syncOverlayRoute(
  data: PairViewFragmentPayload,
  readOnlyNotes: boolean,
): void {
  const { sendIntents, outline, sendDisabledReason } = data;
  const scopeCommentsByRevision = data.route.endsWith("/agreed");
  const cfg = getOverlayConfig();
  if (cfg) {
    Object.assign(cfg, {
      revision: data.round,
      readOnlyNotes,
      sendDisabledReason: sendDisabledReason || undefined,
      scopeCommentsByRevision,
      suppressStatusPill: false,
      outline: outline ?? undefined,
      ...(sendIntents ? { sendIntents } : {}),
    });
  }
  dispatchRouteChange(data, {
    isSnapshot: data.isSnapshot,
    readOnlyNotes,
    sendDisabledReason: sendDisabledReason || null,
    scopeCommentsByRevision,
    suppressStatusPill: false,
    outline: outline ?? null,
  });
}

export function syncOverlayIntents(data: PairViewFragmentPayload): void {
  const { sendIntents } = data;
  const cfg = getOverlayConfig();
  if (!sendIntents || !cfg) return;
  const isChanged =
    JSON.stringify(cfg.sendIntents) !== JSON.stringify(sendIntents);
  cfg.sendIntents = sendIntents;
  if (isChanged) dispatchRouteChange(data, {});
}
