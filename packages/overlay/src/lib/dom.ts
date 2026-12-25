/**
 * Shared DOM foundation utilities: overlay host exclusion, window-capture
 * isolation guard, plain-click detection, ancestor walks, scroll containers,
 * box chrome, and sticky-header visibility geometry.
 */
import { readLayoutViewportSize } from "../viewport.ts";

export { copyTextSafely } from "./clipboard.ts";
export { computeItemNumbers } from "./itemNumbers.ts";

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
