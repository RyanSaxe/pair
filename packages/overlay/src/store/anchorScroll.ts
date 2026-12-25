/** Scrolling a comment's anchor into view, on the page or in a scroll box. */
import type { Anchor } from "@ryansaxe/pair-protocol/overlay-types";
import {
  resolveAnchorGeometry,
  resolveUnclippedAnchorGeometry,
} from "../anchors.ts";
import { prefersReducedMotion } from "../hooks/motion/waapi.ts";
import {
  collectTopStickyBars,
  OVERLAY_HOST_ID,
  stickyBottomForElement,
} from "../lib/dom.ts";
import { readLayoutViewportSize } from "../viewport.ts";

const SCROLLABLE_Y_OVERFLOW = new Set(["auto", "scroll", "overlay"]);

function syncTopLayerScrollVars(): void {
  const host = document.getElementById(OVERLAY_HOST_ID);
  if (host?.hasAttribute("popover")) {
    host.style.setProperty("--pair-scroll-x", `${-window.scrollX}px`);
    host.style.setProperty("--pair-scroll-y", `${-window.scrollY}px`);
  }
}

export function findScrollContainer(el: Element | null): HTMLElement | null {
  for (let cur: Element | null = el; cur; cur = cur.parentElement) {
    if (
      cur === document.body ||
      cur === document.documentElement ||
      cur === document.scrollingElement
    ) {
      return null;
    }
    if (
      cur instanceof HTMLElement &&
      cur.scrollHeight > cur.clientHeight + 1 &&
      SCROLLABLE_Y_OVERFLOW.has(window.getComputedStyle(cur).overflowY)
    ) {
      return cur;
    }
  }
  return null;
}

/** The box that scrolls `el`, measured the same way for page and container. */
function readScrollSurface(el: Element | null, rect: DOMRect) {
  const container = findScrollContainer(el?.parentElement ?? null);
  if (container) {
    const cRect = container.getBoundingClientRect();
    return {
      container,
      relTop: rect.top - cRect.top,
      viewH: cRect.height,
      scrollTop: container.scrollTop,
      maxScroll: Math.max(0, container.scrollHeight - container.clientHeight),
      safeTop: 16,
      scrollTo: (top: number, behavior: ScrollBehavior) =>
        container.scrollTo({ top, behavior }),
    };
  }
  const vh = readLayoutViewportSize().height;
  const stickyBottom = stickyBottomForElement(collectTopStickyBars(), el);
  return {
    container: null,
    relTop: rect.top,
    viewH: vh,
    scrollTop: window.scrollY,
    maxScroll: Math.max(0, document.documentElement.scrollHeight - vh),
    safeTop: Math.max(16, stickyBottom + 16),
    scrollTo: (top: number, behavior: ScrollBehavior) =>
      window.scrollTo({ top, behavior }),
  };
}

function scrollAnchorGeometry(anchor: Anchor): boolean {
  const geom =
    resolveAnchorGeometry(anchor) ?? resolveUnclippedAnchorGeometry(anchor);
  if (!geom) return false;
  const s = readScrollSurface(geom.el, geom.rect);
  const bottomClipped =
    geom.rect.height < s.viewH * 0.6 &&
    s.relTop + geom.rect.height > s.viewH - 64;
  if (s.relTop < s.safeTop || s.relTop > s.viewH - 120 || bottomClipped) {
    const desiredTop = Math.max(s.safeTop, Math.round(s.viewH * 0.32));
    s.scrollTo(Math.max(0, s.scrollTop + s.relTop - desiredTop), "instant");
    syncTopLayerScrollVars();
  }
  return true;
}

export function scrollAnchorToCenter(anchor: Anchor): {
  moved: boolean;
  container: HTMLElement | null;
} {
  const geom = resolveUnclippedAnchorGeometry(anchor);
  if (!geom) return { moved: false, container: null };
  const s = readScrollSurface(geom.el, geom.rect);
  const safeTop = s.container ? 24 : Math.max(24, s.safeTop + 4);
  const desiredTop = Math.max(
    safeTop,
    Math.round((s.viewH - Math.min(geom.rect.height, s.viewH * 0.44)) / 2),
  );
  const targetTop = Math.max(
    0,
    Math.min(s.maxScroll, Math.round(s.scrollTop + s.relTop - desiredTop)),
  );
  const moved = Math.abs(targetTop - s.scrollTop) >= 8;
  if (moved) {
    s.scrollTo(targetTop, prefersReducedMotion() ? "instant" : "smooth");
    syncTopLayerScrollVars();
  }
  return { moved, container: s.container };
}

export function scrollAnchorIfOffscreen(anchor: Anchor): void {
  if (scrollAnchorGeometry(anchor)) return;
  if (anchor.kind === "page" || typeof anchor.scrollY !== "number") return;
  const docEl = document.scrollingElement;
  const pairScroll =
    docEl && docEl.scrollHeight > docEl.clientHeight + 1
      ? null
      : document.querySelector(".pair-scroll");
  const targetTop = Math.max(0, anchor.scrollY);
  if (
    pairScroll instanceof HTMLElement &&
    pairScroll.scrollHeight > pairScroll.clientHeight + 1
  ) {
    pairScroll.scrollTo({ top: targetTop, behavior: "instant" });
  } else {
    window.scrollTo({ top: targetTop, behavior: "instant" });
  }
  syncTopLayerScrollVars();
  window.requestAnimationFrame(() => {
    window.requestAnimationFrame(() => {
      if (scrollAnchorGeometry(anchor)) {
        window.dispatchEvent(new Event("resize"));
      }
    });
  });
}
