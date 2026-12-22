/**
 * DOM visibility and sticky/fixed header geometry helpers used to hide pins
 * for hidden/closed host elements, hide pins scrolled behind sticky headers,
 * and keep pins attached inside sticky headers locked cleanly on scroll.
 */

import { readLayoutViewportSize } from "./viewport.ts";

const STICKY_POSITIONS = new Set(["sticky", "fixed"]);

export interface StickyBar {
  el: Element;
  bottom: number;
}

export function isElementVisible(el: Element): boolean {
  if (!el.isConnected) return false;
  if (el.closest("[hidden], dialog:not([open])") !== null) return false;
  let cur: Element | null = el;
  while (cur && cur !== document.documentElement) {
    const cs = window.getComputedStyle(cur);
    if (
      cs.display === "none" ||
      cs.visibility === "hidden" ||
      cs.visibility === "collapse"
    ) {
      return false;
    }
    cur = cur.parentElement;
  }
  return true;
}

export function findStickyOrFixedAncestor(el: Element | null): Element | null {
  let cur: Element | null = el;
  while (cur && cur !== document.body && cur !== document.documentElement) {
    const pos = window.getComputedStyle(cur).position;
    if (STICKY_POSITIONS.has(pos)) return cur;
    cur = cur.parentElement;
  }
  return null;
}

function fitsTopBarBounds(rect: DOMRect, vw: number, vh: number): boolean {
  return (
    rect.top <= 8 &&
    rect.bottom > 0 &&
    rect.height >= 16 &&
    rect.height <= vh * 0.4 &&
    rect.width >= vw * 0.4
  );
}

function isTopStickyBar(el: Element, vw: number, vh: number): DOMRect | null {
  if (
    el === document.body ||
    el === document.documentElement ||
    el.id === "__pair_overlay_host__"
  ) {
    return null;
  }
  const cs = window.getComputedStyle(el);
  if (!STICKY_POSITIONS.has(cs.position)) return null;
  if (cs.display === "none" || cs.visibility === "hidden") return null;
  const rect = el.getBoundingClientRect();
  return fitsTopBarBounds(rect, vw, vh) ? rect : null;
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
  const host = document.getElementById("__pair_overlay_host__");
  const hits = document.elementsFromPoint(Math.round(vw * 0.5), 8);
  const bars: StickyBar[] = [];
  for (const el of hits) {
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
    if (el && (bar.el === el || bar.el.contains(el))) continue;
    maxBottom = Math.max(maxBottom, bar.bottom);
  }
  return maxBottom;
}
