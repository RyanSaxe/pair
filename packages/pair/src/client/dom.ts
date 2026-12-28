import {
  formatCompactRelativeTime,
  formatDurationMs,
  formatRelativeAge,
} from "../shared/work-copy.ts";
import { morphHtml, prefersReducedMotion } from "./morph.ts";
import type {
  HostLayerOptions,
  OverlayApi,
  OverlayRuntimeConfig,
  OverlayStatusPayload,
  PairViewFragmentPayload,
} from "./types.ts";
import { isRecord } from "./types.ts";

const MOBILE_BREAKPOINT = 820;
const POP_CLOSE_MS = 230;
const popCloseTimers = new WeakMap<HTMLElement, number>();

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

function readCssPx(cs: CSSStyleDeclaration, prop: string): number {
  return Number.parseFloat(cs.getPropertyValue(prop)) || 0;
}

export function readShellViewportBox(): ShellViewportBox {
  const cs = getComputedStyle(document.documentElement);
  const vv = window.visualViewport;
  const bottom =
    readCssPx(cs, "--pair-dock-bottom") + readCssPx(cs, "--pair-status-bottom");
  const top =
    readCssPx(cs, "--pair-dock-top") + readCssPx(cs, "--pair-status-top");
  return {
    width: vv ? vv.width : window.innerWidth,
    height: vv ? vv.height : window.innerHeight,
    left: vv ? vv.offsetLeft : 0,
    top: vv ? vv.offsetTop : 0,
    bottomClear: Math.max(12, bottom + 12),
    topClear: Math.max(12, top + 12),
  };
}

/** Shows or animates-closed a popover/menu using `[data-closing="true"]`. */
export function setPopVisible(el: HTMLElement, visible: boolean): void {
  const prev = popCloseTimers.get(el);
  if (prev !== undefined) {
    window.clearTimeout(prev);
    popCloseTimers.delete(el);
  }
  if (visible) {
    delete el.dataset.closing;
    el.hidden = false;
    return;
  }
  if (el.hidden || prefersReducedMotion()) {
    el.hidden = true;
    delete el.dataset.closing;
    return;
  }
  el.dataset.closing = "true";
  popCloseTimers.set(
    el,
    window.setTimeout(() => {
      popCloseTimers.delete(el);
      if (el.dataset.closing === "true") el.hidden = true;
      delete el.dataset.closing;
    }, POP_CLOSE_MS),
  );
}

export function getInnerScrollPane(): HTMLElement | null {
  const pane = document.querySelector(".pair-scroll");
  if (!(pane instanceof HTMLElement)) return null;
  const oy = window.getComputedStyle(pane).overflowY;
  return oy === "auto" || oy === "scroll" ? pane : null;
}

export function isEditableElement(el: unknown): boolean {
  if (!(el instanceof Element)) return false;
  if (
    el.tagName === "INPUT" ||
    el.tagName === "TEXTAREA" ||
    el.tagName === "SELECT"
  ) {
    return true;
  }
  if (el instanceof HTMLElement && el.isContentEditable) return true;
  return Boolean(
    el.closest(
      'input, textarea, select, [contenteditable]:not([contenteditable="false"])',
    ),
  );
}

const POPUP_TARGET_SEL =
  '[role="listbox"], [role="option"], [role="menu"], [role="menuitem"], [role="menuitemradio"], [role="menuitemcheckbox"], [role="combobox"][aria-expanded="true"], [data-radix-popper-content-wrapper]';
const BASE_DIALOG_SEL =
  'dialog[open], [role="dialog"]:not([hidden]), [aria-modal="true"]:not([hidden])';
const FULL_DIALOG_SEL =
  'dialog[open], dialog:popover-open, [popover]:popover-open, [role="dialog"]:not([hidden]), [aria-modal="true"]:not([hidden])';
const POPUP_SEL =
  '[data-radix-popper-content-wrapper], [role="listbox"]:not([hidden]), [role="menu"]:not([hidden]), [role="combobox"][aria-expanded="true"]';

function isVisibleLayerElement(el: Element): boolean {
  return (
    !el.closest('[hidden], [aria-hidden="true"]') &&
    el.getAttribute("data-state") !== "closed"
  );
}

function queryLayerMatches(root: Document): boolean {
  let list: NodeListOf<Element>;
  try {
    list = root.querySelectorAll(`${FULL_DIALOG_SEL}, ${POPUP_SEL}`);
  } catch {
    list = root.querySelectorAll(`${BASE_DIALOG_SEL}, ${POPUP_SEL}`);
  }
  return Array.from(list).some(isVisibleLayerElement);
}

export function hasOpenDialog(): boolean {
  return queryLayerMatches(document);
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
  if (el.textContent !== css) el.textContent = css;
}

function syncReadonlyState(isReadOnly: boolean): void {
  for (const el of [
    document.documentElement,
    document.querySelector(".pair-main"),
  ]) {
    if (!el) continue;
    if (isReadOnly) el.setAttribute("data-pair-readonly", "1");
    else el.removeAttribute("data-pair-readonly");
  }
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
      (node instanceof Element &&
        (node.shadowRoot !== null ||
          node.closest(POPUP_TARGET_SEL) !== null)) ||
      isEditableElement(node),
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
  const blocked =
    !direction ||
    evt.metaKey ||
    evt.ctrlKey ||
    evt.altKey ||
    evt.defaultPrevented ||
    evt.isComposing;
  if (blocked || isTypingOrInPopup(evt) || hasOpenDialog()) return null;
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
  if (typeof api?.pushStatus === "function") api.pushStatus(detail);
  else dispatchOverlayEvent("pair-overlay:push-status", detail);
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
  } else dispatchOverlayEvent("pair-overlay:set-dock-action", { id, active });
}

export function setOverlayDockActionBadge(
  id: string,
  badge: number | null,
): void {
  const api = getOverlayApi();
  if (typeof api?.setDockActionBadge === "function") {
    api.setDockActionBadge(id, badge);
  } else dispatchOverlayEvent("pair-overlay:set-dock-action", { id, badge });
}

export function setOverlayDockHidden(hidden: boolean): void {
  const api = getOverlayApi();
  if (typeof api?.setDockHidden === "function") api.setDockHidden(hidden);
  else dispatchOverlayEvent("pair-overlay:set-dock-hidden", { hidden });
}

export function openOverlayModal(spec: Record<string, unknown>): boolean {
  const api = getOverlayApi();
  if (typeof api?.openModal !== "function") return false;
  api.openModal(spec);
  return true;
}

export function closeOverlayModal(id: string): void {
  const api = getOverlayApi();
  if (typeof api?.closeModal === "function") api.closeModal(id);
}

interface TrackedHostLayer {
  readonly opts: HostLayerOptions;
  open: boolean;
  release: (() => void) | null;
}

const hostLayers = new Set<TrackedHostLayer>();

function bindHostLayer(layer: TrackedHostLayer): void {
  if (!layer.open || layer.release) return;
  const push = getOverlayApi()?.pushHostLayer;
  if (typeof push !== "function") return;
  layer.release = push(layer.opts);
}

function releaseHostLayer(layer: TrackedHostLayer): void {
  const release = layer.release;
  layer.release = null;
  release?.();
}

export function hasOverlayHostLayerApi(): boolean {
  return typeof getOverlayApi()?.pushHostLayer === "function";
}

/** Tracks one shell drawer/popover on the overlay's shared SurfaceStackMachine. */
export function createHostLayerSlot(opts: HostLayerOptions): {
  readonly sync: (open: boolean) => void;
} {
  const layer: TrackedHostLayer = { opts, open: false, release: null };
  hostLayers.add(layer);
  return {
    sync(open: boolean): void {
      if (open === layer.open) {
        if (open) bindHostLayer(layer);
        return;
      }
      layer.open = open;
      if (open) bindHostLayer(layer);
      else releaseHostLayer(layer);
    },
  };
}

/** Binds any open shell layers created before `__PAIR_OVERLAY_API__` booted. */
export function rebindOverlayHostLayers(): void {
  for (const layer of hostLayers) bindHostLayer(layer);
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
