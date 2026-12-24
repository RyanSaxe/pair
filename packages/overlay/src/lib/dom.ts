/**
 * Shared DOM foundation utilities: overlay host exclusion, window-capture
 * isolation guard, HTTP-safe clipboard copy, permanent non-shifting item
 * numbering, plain-click detection, and sticky-header visibility geometry.
 */
import type { Note, Thread } from "@ryansaxe/pair-protocol/overlay-types";
import { readLayoutViewportSize } from "../viewport.ts";

export const OVERLAY_HOST_ID = "__pair_overlay_host__";
const STICKY_POSITIONS = new Set(["sticky", "fixed"]);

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

// ── HTTP-safe clipboard copy ──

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

// ── Permanent non-shifting item numbering ──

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
  for (
    let cur: Element | null = el;
    cur && cur !== document.body && cur !== document.documentElement;
    cur = cur.parentElement
  ) {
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
  if (
    el === document.body ||
    el === document.documentElement ||
    el.id === OVERLAY_HOST_ID
  ) {
    return null;
  }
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
