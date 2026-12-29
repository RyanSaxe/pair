import type { Note, Thread } from "@ryansaxe/pair-protocol/overlay-types";
import { readLayoutViewportSize } from "../viewport.ts";

/**
 * HTTP-safe clipboard copy: `navigator.clipboard` on secure origins, then
 * `execCommand` through offscreen elements for phones on plain-HTTP LAN hubs.
 */
const OFFSCREEN_COPY_CSS =
  "position:fixed;top:0;left:0;width:2em;height:2em;padding:0;border:0;opacity:0.01;font-size:16px;user-select:text;";

function runExecCopy(text: string): boolean {
  let intercepted = false;
  const onCopy = (event: ClipboardEvent): void => {
    if (!event.clipboardData) return;
    event.clipboardData.setData("text/plain", text);
    event.preventDefault();
    intercepted = true;
  };
  document.addEventListener("copy", onCopy, true);
  try {
    return document.execCommand("copy") || intercepted;
  } finally {
    document.removeEventListener("copy", onCopy, true);
  }
}

function buildCopyElement(
  text: string,
  mode: "ios" | "textarea" | "span",
): HTMLElement {
  const el = document.createElement(mode === "span" ? "span" : "textarea");
  el.style.cssText =
    mode === "span"
      ? `${OFFSCREEN_COPY_CSS}white-space:pre;`
      : OFFSCREEN_COPY_CSS;
  if (el instanceof HTMLTextAreaElement) {
    el.value = text;
    if (mode === "ios") {
      el.textContent = text;
      el.setAttribute("readonly", "");
      el.contentEditable = "true";
    }
  } else {
    el.textContent = text;
    el.contentEditable = "true";
  }
  return el;
}

function copyViaOffscreen(
  text: string,
  container: ParentNode,
  mode: "ios" | "textarea" | "span",
): boolean {
  const el = buildCopyElement(text, mode);
  container.append(el);
  const sel = mode === "textarea" ? null : window.getSelection();
  try {
    if (el instanceof HTMLTextAreaElement) el.focus({ preventScroll: true });
    if (sel) {
      const range = document.createRange();
      range.selectNodeContents(el);
      sel.removeAllRanges();
      sel.addRange(range);
    }
    if (el instanceof HTMLTextAreaElement) {
      if (mode === "textarea") el.select();
      el.setSelectionRange(0, text.length);
    }
    return runExecCopy(text);
  } catch {
    return false;
  } finally {
    sel?.removeAllRanges();
    el.remove();
  }
}

function execCommandCopy(text: string): boolean {
  if (typeof document === "undefined" || !document.body) return false;
  const prev = document.activeElement;
  const shadow = prev instanceof HTMLElement ? prev.shadowRoot : null;
  const ok =
    copyViaOffscreen(text, document.body, "ios") ||
    copyViaOffscreen(text, document.body, "textarea") ||
    (shadow !== null && copyViaOffscreen(text, shadow, "textarea")) ||
    copyViaOffscreen(text, document.body, "span");
  if (prev instanceof HTMLElement && prev.isConnected) {
    prev.focus({ preventScroll: true });
  }
  return ok;
}

export async function copyTextSafely(text: string): Promise<boolean> {
  if (!text) return false;
  if (
    typeof window !== "undefined" &&
    window.isSecureContext &&
    typeof navigator !== "undefined" &&
    typeof navigator.clipboard?.writeText === "function"
  ) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      // Fall through to execCommand fallback
    }
  }
  return execCommandCopy(text);
}

const fallbackByArtifact = new Map<string, Map<string, number>>();

function isPositiveInt(val: number | undefined): val is number {
  return typeof val === "number" && Number.isInteger(val) && val > 0;
}

export function computeItemNumbers(
  notes: readonly Note[],
  threads: readonly Thread[],
  artifactId = "",
): ReadonlyMap<string, number> {
  let cache: Map<string, number> | null = null;
  if (artifactId) {
    cache = fallbackByArtifact.get(artifactId) ?? new Map();
    fallbackByArtifact.set(artifactId, cache);
  }
  const items = [...notes, ...threads].map((it, order) => ({
    id: it.id,
    seq: it.seq,
    createdAt: it.createdAt,
    order,
  }));
  const numbers = new Map<string, number>();
  const used = new Set<number>();
  for (const it of items) {
    if (isPositiveInt(it.seq)) {
      numbers.set(it.id, it.seq);
      used.add(it.seq);
      cache?.set(it.id, it.seq);
    }
  }
  const remaining = items.filter((it) => {
    if (numbers.has(it.id)) return false;
    const prev = cache?.get(it.id);
    if (prev !== undefined && !used.has(prev)) {
      numbers.set(it.id, prev);
      used.add(prev);
      return false;
    }
    return true;
  });
  remaining.sort(
    (a, b) => a.createdAt.localeCompare(b.createdAt) || a.order - b.order,
  );
  let next = 1;
  for (const it of remaining) {
    while (used.has(next)) next += 1;
    used.add(next);
    numbers.set(it.id, next);
    cache?.set(it.id, next);
    next += 1;
  }
  return numbers;
}

export const OVERLAY_HOST_ID = "__pair_overlay_host__";
const STICKY_POSITIONS = new Set(["sticky", "fixed"]);

/** `"true"` or absent, for data and ARIA attributes. */
export const flagAttr = (on: boolean | undefined): "true" | undefined =>
  on ? "true" : undefined;

export const collapseSpace = (text: string): string =>
  text.trim().replaceAll(/\s+/g, " ");

export function isPlainPrimaryClick(event: MouseEvent): boolean {
  return (
    !event.defaultPrevented &&
    event.button === 0 &&
    !event.metaKey &&
    !event.ctrlKey &&
    !event.shiftKey &&
    !event.altKey
  );
}

// ── Host chrome exclusion ──

function matchesAnySelector(
  el: Element,
  selectors: readonly string[] | undefined,
): boolean {
  if (!selectors?.length) return false;
  for (const selector of selectors) {
    if (!selector) continue;
    try {
      if (el.matches(selector)) return true;
    } catch {
      // Ignore malformed host-provided selectors
    }
  }
  return false;
}

export function isIgnoredElement(
  node: Node | null,
  ignoreSelectors?: readonly string[],
): boolean {
  let cursor = node instanceof Element ? node : (node?.parentElement ?? null);
  while (cursor) {
    if (
      cursor.id === OVERLAY_HOST_ID ||
      cursor.hasAttribute("data-pair-ignore") ||
      matchesAnySelector(cursor, ignoreSelectors)
    ) {
      return true;
    }
    cursor = cursor.parentElement;
  }
  return false;
}

// ── Earliest window-capture guard ──

interface PairOverlayGuard {
  hostId: string;
  shieldActive: boolean;
  onEscape: (() => boolean) | null;
}

declare global {
  interface Window {
    pairOverlayGuard?: PairOverlayGuard;
  }
}

const SHIELD_BLOCKED_EVENTS = [
  "pointerdown",
  "pointerup",
  "pointermove",
  "mousedown",
  "mouseup",
  "click",
  "touchstart",
  "touchend",
  "touchmove",
  "contextmenu",
] as const;

export function ensureWindowGuard(hostId: string): PairOverlayGuard {
  const existing = window.pairOverlayGuard;
  if (existing) {
    existing.hostId = hostId;
    return existing;
  }
  const guard: PairOverlayGuard = {
    hostId,
    shieldActive: false,
    onEscape: null,
  };
  window.pairOverlayGuard = guard;
  const getHost = (): HTMLElement | null =>
    document.getElementById(guard.hostId);

  window.addEventListener(
    "focusout",
    (event: FocusEvent) => {
      const host = getHost();
      const next = event.relatedTarget;
      if (
        host &&
        (next === host || (next instanceof Node && host.contains(next)))
      ) {
        event.stopImmediatePropagation();
      }
    },
    true,
  );

  window.addEventListener(
    "keydown",
    (event: KeyboardEvent) => {
      if (event.key === "Escape" && guard.onEscape?.()) {
        event.preventDefault();
        event.stopPropagation();
        event.stopImmediatePropagation();
      }
    },
    true,
  );

  for (const type of SHIELD_BLOCKED_EVENTS) {
    const nonPassive = type === "touchstart" || type === "touchmove";
    window.addEventListener(
      type,
      (event: Event) => {
        if (!guard.shieldActive) return;
        const host = getHost();
        if (
          host &&
          (event.composedPath().includes(host) ||
            (event.target instanceof Node && host.contains(event.target)))
        ) {
          return;
        }
        if (event.cancelable) event.preventDefault();
        event.stopPropagation();
        event.stopImmediatePropagation();
      },
      nonPassive ? { capture: true, passive: false } : true,
    );
  }
  return guard;
}

// ── Ancestor walks, scroll containers, & box chrome ──

const SCROLLABLE_VALUES = new Set(["auto", "scroll", "overlay"]);

export const isDocumentEdge = (el: Element | null): boolean =>
  !el || el === document.body || el === document.documentElement;

/** Yields `start` and its ancestors, stopping before `<body>`. */
export function* pageAncestors(start: Element | null): Generator<Element> {
  for (let cur = start; cur && !isDocumentEdge(cur); cur = cur.parentElement) {
    yield cur;
  }
}

export const hasScrollableOverflow = (cs: CSSStyleDeclaration): boolean =>
  SCROLLABLE_VALUES.has(cs.overflowY) || SCROLLABLE_VALUES.has(cs.overflowX);

function isScrollableElement(el: Element, axis: "y" | "any"): boolean {
  const cs = window.getComputedStyle(el);
  return (
    (SCROLLABLE_VALUES.has(cs.overflowY) &&
      el.scrollHeight > el.clientHeight + 1) ||
    (axis === "any" &&
      SCROLLABLE_VALUES.has(cs.overflowX) &&
      el.scrollWidth > el.clientWidth + 1)
  );
}

/** Nearest element at or above `start` that scrolls, excluding `<body>`. */
export function findScrollableAncestor(
  start: Element | null,
  axis: "y" | "any" = "any",
): Element | null {
  for (const el of pageAncestors(start)) {
    if (isScrollableElement(el, axis)) return el;
  }
  return null;
}

function isBodyScrollContainer(): boolean {
  if (
    document.scrollingElement === document.body ||
    !isScrollableElement(document.body, "any")
  ) {
    return false;
  }
  const root = window.getComputedStyle(document.documentElement);
  return root.overflowY !== "visible" || root.overflowX !== "visible";
}

/** Like `findScrollableAncestor`, but `<body>` counts when it scrolls itself. */
export const findScrollContainer = (start: Element | null): Element | null =>
  findScrollableAncestor(start) ??
  (start && isBodyScrollContainer() ? document.body : null);

/** Nearest vertically scrollable HTMLElement ancestor, excluding the document scroller. */
export function findVerticalScrollContainer(
  el: Element | null,
): HTMLElement | null {
  const scroller = findScrollableAncestor(el, "y");
  return scroller instanceof HTMLElement &&
    scroller !== document.scrollingElement
    ? scroller
    : null;
}

/** Alpha of a computed CSS color, from 0 (transparent or unset) to 1. */
export function colorAlpha(color: string): number {
  const css = color.trim().toLowerCase();
  if (!css || css === "transparent") return 0;
  const alpha = /(?:^rgba\([^)]*,|\/)\s*([0-9.]+)(%?)\s*\)$/.exec(css);
  if (!alpha) return 1;
  return Number.parseFloat(alpha[1] ?? "1") / (alpha[2] ? 100 : 1);
}

export function hasVisibleBoxChrome(cs: CSSStyleDeclaration): boolean {
  return (
    colorAlpha(cs.backgroundColor) > 0 ||
    [
      cs.borderTopWidth,
      cs.borderRightWidth,
      cs.borderBottomWidth,
      cs.borderLeftWidth,
    ].some((width) => Number.parseFloat(width) >= 1)
  );
}

// ── Visibility & top sticky/fixed bar geometry ──

export interface StickyBar {
  el: Element;
  bottom: number;
}

export function isElementVisible(el: Element): boolean {
  if (!el.isConnected || el.closest("[hidden], dialog:not([open])")) {
    return false;
  }
  for (
    let cur: Element | null = el;
    cur && cur !== document.documentElement;
    cur = cur.parentElement
  ) {
    const cs = window.getComputedStyle(cur);
    if (
      cs.display === "none" ||
      cs.visibility === "hidden" ||
      cs.visibility === "collapse"
    ) {
      return false;
    }
  }
  return true;
}

export function findStickyOrFixedAncestor(el: Element | null): Element | null {
  for (const cur of pageAncestors(el)) {
    if (STICKY_POSITIONS.has(window.getComputedStyle(cur).position)) return cur;
  }
  return null;
}

function fitsTopBar(r: DOMRect, vw: number, vh: number): boolean {
  return (
    r.top <= 8 &&
    r.bottom > 0 &&
    r.height >= 16 &&
    r.height <= vh * 0.4 &&
    r.width >= vw * 0.4
  );
}

function isTopStickyBar(el: Element, vw: number, vh: number): DOMRect | null {
  if (isDocumentEdge(el) || el.id === OVERLAY_HOST_ID) return null;
  const cs = window.getComputedStyle(el);
  if (
    !STICKY_POSITIONS.has(cs.position) ||
    cs.display === "none" ||
    cs.visibility === "hidden"
  ) {
    return null;
  }
  const r = el.getBoundingClientRect();
  return fitsTopBar(r, vw, vh) ? r : null;
}

export function collectTopStickyBars(): StickyBar[] {
  if (
    typeof window === "undefined" ||
    typeof document === "undefined" ||
    typeof document.elementsFromPoint !== "function"
  ) {
    return [];
  }
  const { width: vw, height: vh } = readLayoutViewportSize();
  const host = document.getElementById(OVERLAY_HOST_ID);
  const bars: StickyBar[] = [];
  for (const el of document.elementsFromPoint(Math.round(vw * 0.5), 8)) {
    if (host && (el === host || host.contains(el))) continue;
    const rect = isTopStickyBar(el, vw, vh);
    if (rect) bars.push({ el, bottom: rect.bottom });
  }
  return bars;
}

export function stickyBottomForElement(
  bars: readonly StickyBar[],
  el: Element | null,
): number {
  let maxBottom = 0;
  for (const bar of bars) {
    if (!el || (bar.el !== el && !bar.el.contains(el))) {
      maxBottom = Math.max(maxBottom, bar.bottom);
    }
  }
  return maxBottom;
}

interface HostMutationFilter {
  readonly scope?: "document" | "root" | "body";
  readonly types?: ReadonlyArray<MutationRecord["type"]>;
  readonly attributes?: readonly string[];
  readonly directTargetOnly?: boolean;
}

interface Subscription {
  readonly listener: (records: readonly MutationRecord[]) => void;
  readonly scope: "document" | "root" | "body";
  readonly types: ReadonlySet<MutationRecord["type"]> | null;
  readonly attributes: ReadonlySet<string> | null;
  readonly directTargetOnly: boolean;
}

const subscriptions = new Set<Subscription>();
let sharedObserver: MutationObserver | null = null;

function isOverlayOrProbeNode(node: Node, host: Element | null): boolean {
  if (host && (node === host || host.contains(node))) return true;
  return node instanceof Element && node.hasAttribute("data-pair-safe-probe");
}

/** False for no-op writes and for changes the overlay made itself. */
export function isExternalRecord(
  rec: MutationRecord,
  host: Element | null,
): boolean {
  const { target } = rec;
  if (isOverlayOrProbeNode(target, host)) return false;
  if (rec.type === "childList") {
    return [...rec.addedNodes, ...rec.removedNodes].some(
      (node) => !isOverlayOrProbeNode(node, host),
    );
  }
  if (rec.type === "characterData") return target.textContent !== rec.oldValue;
  const attr = rec.attributeName;
  return (
    attr !== null &&
    (!(target instanceof Element) || target.getAttribute(attr) !== rec.oldValue)
  );
}

function matchesScope(rec: MutationRecord, sub: Subscription): boolean {
  if (sub.scope === "root") return rec.target === document.documentElement;
  if (sub.scope === "document") return true;
  return sub.directTargetOnly
    ? rec.target === document.body
    : document.body?.contains(rec.target);
}

function matchesSubscription(rec: MutationRecord, sub: Subscription): boolean {
  if (sub.types && !sub.types.has(rec.type)) return false;
  if (
    rec.type === "attributes" &&
    sub.attributes &&
    (!rec.attributeName || !sub.attributes.has(rec.attributeName))
  ) {
    return false;
  }
  return matchesScope(rec, sub);
}

function dispatchHostMutations(records: MutationRecord[]): void {
  if (subscriptions.size === 0) return;
  const host = document.getElementById(OVERLAY_HOST_ID);
  const external = records.filter((rec) => isExternalRecord(rec, host));
  if (external.length === 0) return;
  for (const sub of Array.from(subscriptions)) {
    const matched = external.filter((rec) => matchesSubscription(rec, sub));
    if (matched.length > 0) sub.listener(matched);
  }
}

function ensureObserverAttached(): void {
  if (
    sharedObserver !== null ||
    typeof MutationObserver === "undefined" ||
    typeof document === "undefined" ||
    !document.documentElement
  ) {
    return;
  }
  sharedObserver = new MutationObserver(dispatchHostMutations);
  sharedObserver.observe(document.documentElement, {
    childList: true,
    subtree: true,
    attributes: true,
    attributeOldValue: true,
    characterData: true,
    characterDataOldValue: true,
  });
}

function detachObserverIfUnused(): void {
  if (subscriptions.size > 0 || sharedObserver === null) return;
  sharedObserver.disconnect();
  sharedObserver = null;
}

export function subscribeHostMutations(
  listener: (records: readonly MutationRecord[]) => void,
  filter?: HostMutationFilter,
): () => void {
  const sub: Subscription = {
    listener,
    scope: filter?.scope ?? "document",
    types: filter?.types ? new Set(filter.types) : null,
    attributes: filter?.attributes ? new Set(filter.attributes) : null,
    directTargetOnly: filter?.directTargetOnly ?? false,
  };
  subscriptions.add(sub);
  ensureObserverAttached();
  return (): void => {
    subscriptions.delete(sub);
    detachObserverIfUnused();
  };
}

export function subscribeDocumentAttributes(
  attributes: readonly string[],
  listener: () => void,
): () => void {
  return subscribeHostMutations(() => listener(), {
    scope: "root",
    types: ["attributes"],
    attributes,
  });
}
