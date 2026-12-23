/**
 * Generic viewport Safe Rectangle measurement hook. Samples
 * `document.elementsFromPoint` at 9 points along each viewport edge (4px in)
 * on load, resize, orientationchange, and 300ms debounced scroll to detect
 * `fixed`, `sticky`, and viewport-locked CSS-grid edge bars spanning >= 60%
 * of an edge (capped at 96px), combined with `env(safe-area-inset-*)`.
 * Ignores the overlay shadow host and normal scrollable panes so document
 * content containers produce 0px phantom inset.
 */
import { useEffect, useState } from "react";
import { OVERLAY_HOST_ID } from "../chromeIgnore.ts";
import { readLayoutViewportSize } from "../viewport.ts";
import {
  readSafeInsets,
  ZERO_INSETS,
  type SafeInsets,
} from "../state/dockModel.ts";

export type ViewportEdge = "top" | "right" | "bottom" | "left";

export const EDGE_SAMPLE_COUNT = 9;
export const EDGE_PROBE_OFFSET_PX = 4;
export const MIN_EDGE_SPAN_RATIO = 0.6;
export const MAX_EDGE_THICKNESS_RATIO = 0.35;
export const MAX_EDGE_INSET_PX = 96;
export const EDGE_TOUCH_TOLERANCE_PX = 8;
export const SCROLL_DEBOUNCE_MS = 300;

export interface EdgeCandidateRect {
  readonly top: number;
  readonly right: number;
  readonly bottom: number;
  readonly left: number;
  readonly width: number;
  readonly height: number;
}

export interface EdgeCandidateInput {
  readonly edge: ViewportEdge;
  readonly rect: EdgeCandidateRect;
  readonly viewport: { readonly width: number; readonly height: number };
  readonly position: string;
  readonly display: string;
  readonly visibility: string;
  readonly opacity?: string;
  readonly isIgnored?: boolean;
  readonly isRoot?: boolean;
  readonly isScrollable?: boolean;
  readonly insideScrollablePane?: boolean;
  readonly inViewportLockedGrid?: boolean;
  readonly envInset?: number;
}

const SCROLLABLE_OVERFLOW = new Set(["auto", "scroll", "overlay"]);
const LOCKED_OVERFLOW = new Set(["hidden", "clip"]);

function isHiddenStyle(candidate: EdgeCandidateInput): boolean {
  if (candidate.display === "none") return true;
  if (
    candidate.visibility === "hidden" ||
    candidate.visibility === "collapse"
  ) {
    return true;
  }
  return candidate.opacity === "0";
}

function qualifiesAsEdgeBar(candidate: EdgeCandidateInput): boolean {
  if (candidate.isIgnored || candidate.isRoot || candidate.isScrollable) {
    return false;
  }
  if (isHiddenStyle(candidate)) return false;
  const isFixed = candidate.position === "fixed";
  if (candidate.insideScrollablePane && !isFixed) return false;
  if (isFixed || candidate.position === "sticky") return true;
  return candidate.inViewportLockedGrid === true;
}

function measureHorizontalEdgeInset(candidate: EdgeCandidateInput): number {
  const { edge, rect, viewport } = candidate;
  const tol = EDGE_TOUCH_TOLERANCE_PX + (candidate.envInset ?? 0);
  if (rect.width < viewport.width * MIN_EDGE_SPAN_RATIO) return 0;
  if (
    rect.height <= 0 ||
    rect.height > viewport.height * MAX_EDGE_THICKNESS_RATIO
  ) {
    return 0;
  }
  if (edge === "top") {
    if (rect.top > tol || rect.bottom <= 0) return 0;
    return Math.min(MAX_EDGE_INSET_PX, Math.max(0, Math.ceil(rect.bottom)));
  }
  if (rect.bottom < viewport.height - tol || rect.top >= viewport.height) {
    return 0;
  }
  return Math.min(
    MAX_EDGE_INSET_PX,
    Math.max(0, Math.ceil(viewport.height - rect.top)),
  );
}

function measureVerticalEdgeInset(candidate: EdgeCandidateInput): number {
  const { edge, rect, viewport } = candidate;
  const tol = EDGE_TOUCH_TOLERANCE_PX + (candidate.envInset ?? 0);
  const maxWidth = Math.min(
    MAX_EDGE_INSET_PX,
    viewport.width * MAX_EDGE_THICKNESS_RATIO,
  );
  if (
    rect.height < viewport.height * MIN_EDGE_SPAN_RATIO ||
    rect.width <= 0 ||
    rect.width > maxWidth
  ) {
    return 0;
  }
  if (edge === "left") {
    if (rect.left > tol || rect.right <= 0) return 0;
    return Math.min(MAX_EDGE_INSET_PX, Math.max(0, Math.ceil(rect.right)));
  }
  if (rect.right < viewport.width - tol || rect.left >= viewport.width) {
    return 0;
  }
  return Math.min(
    MAX_EDGE_INSET_PX,
    Math.max(0, Math.ceil(viewport.width - rect.left)),
  );
}

export function evaluateEdgeCandidate(candidate: EdgeCandidateInput): number {
  if (candidate.viewport.width <= 0 || candidate.viewport.height <= 0) {
    return 0;
  }
  if (!qualifiesAsEdgeBar(candidate)) return 0;
  if (candidate.edge === "top" || candidate.edge === "bottom") {
    return measureHorizontalEdgeInset(candidate);
  }
  return measureVerticalEdgeInset(candidate);
}

function isScrollableOverflow(cs: CSSStyleDeclaration): boolean {
  return (
    SCROLLABLE_OVERFLOW.has(cs.overflowY) ||
    SCROLLABLE_OVERFLOW.has(cs.overflowX)
  );
}

function isInsideScrollablePane(el: Element): boolean {
  let cur = el.parentElement;
  while (cur && cur !== document.body && cur !== document.documentElement) {
    const cs = window.getComputedStyle(cur);
    if (isScrollableOverflow(cs)) return true;
    cur = cur.parentElement;
  }
  return false;
}

function isInViewportLockedGrid(
  el: Element,
  viewport: { width: number; height: number },
): boolean {
  const parent = el.parentElement;
  if (!parent || parent === document.documentElement) {
    return false;
  }
  const pcs = window.getComputedStyle(parent);
  const isGridOrFlex =
    pcs.display.includes("grid") || pcs.display.includes("flex");
  if (!isGridOrFlex) return false;
  if (
    !LOCKED_OVERFLOW.has(pcs.overflowY) &&
    !LOCKED_OVERFLOW.has(pcs.overflow)
  ) {
    return false;
  }
  const rect = parent.getBoundingClientRect();
  return (
    rect.height >= viewport.height * 0.9 &&
    rect.height <= viewport.height + 4 &&
    rect.width >= viewport.width * 0.9
  );
}

function isOverlayHostElement(el: Element, host: Element | null): boolean {
  if (el.id === OVERLAY_HOST_ID) return true;
  return host !== null && (el === host || host.contains(el));
}

function buildSamplePoints(
  edge: ViewportEdge,
  viewport: { width: number; height: number },
): Array<{ x: number; y: number }> {
  const points: Array<{ x: number; y: number }> = [];
  for (let i = 1; i <= EDGE_SAMPLE_COUNT; i += 1) {
    const frac = i / (EDGE_SAMPLE_COUNT + 1);
    if (edge === "top") {
      points.push({
        x: Math.round(viewport.width * frac),
        y: EDGE_PROBE_OFFSET_PX,
      });
    } else if (edge === "bottom") {
      points.push({
        x: Math.round(viewport.width * frac),
        y: Math.max(0, viewport.height - EDGE_PROBE_OFFSET_PX),
      });
    } else if (edge === "left") {
      points.push({
        x: EDGE_PROBE_OFFSET_PX,
        y: Math.round(viewport.height * frac),
      });
    } else {
      points.push({
        x: Math.max(0, viewport.width - EDGE_PROBE_OFFSET_PX),
        y: Math.round(viewport.height * frac),
      });
    }
  }
  return points;
}

function evaluateDomElement(
  el: Element,
  ctx: {
    edge: ViewportEdge;
    viewport: { width: number; height: number };
    host: Element | null;
    envInset: number;
  },
): number {
  const isRoot = el === document.body || el === document.documentElement;
  if (isRoot || isOverlayHostElement(el, ctx.host)) return 0;
  const cs = window.getComputedStyle(el);
  const rect = el.getBoundingClientRect();
  return evaluateEdgeCandidate({
    edge: ctx.edge,
    rect: {
      top: rect.top,
      right: rect.right,
      bottom: rect.bottom,
      left: rect.left,
      width: rect.width,
      height: rect.height,
    },
    viewport: ctx.viewport,
    position: cs.position,
    display: cs.display,
    visibility: cs.visibility,
    opacity: cs.opacity,
    isIgnored: false,
    isRoot: false,
    isScrollable: isScrollableOverflow(cs),
    insideScrollablePane: isInsideScrollablePane(el),
    inViewportLockedGrid: isInViewportLockedGrid(el, ctx.viewport),
    envInset: ctx.envInset,
  });
}

function collectEdgeInset(
  edge: ViewportEdge,
  viewport: { width: number; height: number },
  envInset: number,
): number {
  const host = document.getElementById(OVERLAY_HOST_ID);
  const seen = new Set<Element>();
  let maxInset = 0;
  for (const pt of buildSamplePoints(edge, viewport)) {
    const hits = document.elementsFromPoint(pt.x, pt.y);
    for (const hit of hits) {
      let cur: Element | null = hit;
      while (cur && cur !== document.body && cur !== document.documentElement) {
        if (seen.has(cur)) break;
        seen.add(cur);
        const inset = evaluateDomElement(cur, {
          edge,
          viewport,
          host,
          envInset,
        });
        if (inset > maxInset) maxInset = inset;
        cur = cur.parentElement;
      }
    }
  }
  return maxInset;
}

const MUTATION_THROTTLE_MS = 80;
const SAFE_PROBE_ATTR = "data-pair-safe-probe";

function syncHostBarInset(domBottom: number, envBottom: number): void {
  if (typeof document === "undefined") return;
  const host = document.getElementById(OVERLAY_HOST_ID);
  if (!host) return;
  const extraBottom = Math.max(0, domBottom - envBottom);
  host.style.setProperty("--pair-bar-b", `${extraBottom}px`);
}

function isProbeOrHostNode(node: Node, host: Element | null): boolean {
  if (node instanceof Element && node.hasAttribute(SAFE_PROBE_ATTR)) {
    return true;
  }
  return host !== null && (node === host || host.contains(node));
}

function isExternalSafeMutation(
  rec: MutationRecord,
  host: Element | null,
): boolean {
  if (isProbeOrHostNode(rec.target, host)) return false;
  if (rec.type !== "childList") return true;
  const nodes = [
    ...Array.from(rec.addedNodes),
    ...Array.from(rec.removedNodes),
  ];
  return nodes.some((node) => !isProbeOrHostNode(node, host));
}

export function measureSafeRect(): SafeInsets {
  if (typeof window === "undefined" || typeof document === "undefined") {
    return ZERO_INSETS;
  }
  const env = readSafeInsets();
  if (typeof document.elementsFromPoint !== "function") {
    syncHostBarInset(0, env.bottom);
    return { ...env, domBottom: 0 };
  }
  const viewport = readLayoutViewportSize();
  if (viewport.width <= 0 || viewport.height <= 0) {
    syncHostBarInset(0, env.bottom);
    return { ...env, domBottom: 0 };
  }
  const domBottom = collectEdgeInset("bottom", viewport, env.bottom);
  syncHostBarInset(domBottom, env.bottom);
  return {
    top: Math.max(env.top, collectEdgeInset("top", viewport, env.top)),
    right: Math.max(env.right, collectEdgeInset("right", viewport, env.right)),
    bottom: Math.max(env.bottom, domBottom),
    left: Math.max(env.left, collectEdgeInset("left", viewport, env.left)),
    domBottom,
  };
}

interface SafeRectState {
  insets: SafeInsets;
  vw: number;
  vh: number;
}

function sameSafeInsets(a: SafeInsets, b: SafeInsets): boolean {
  return (
    a.top === b.top &&
    a.right === b.right &&
    a.bottom === b.bottom &&
    a.left === b.left &&
    (a.domBottom ?? 0) === (b.domBottom ?? 0)
  );
}

function readSafeRectState(): SafeRectState {
  const vp =
    typeof window === "undefined"
      ? { width: 0, height: 0 }
      : readLayoutViewportSize();
  return {
    insets: measureSafeRect(),
    vw: vp.width,
    vh: vp.height,
  };
}

function createSafeMutationObserver(
  onMutate: () => void,
): MutationObserver | null {
  if (
    typeof MutationObserver === "undefined" ||
    typeof document === "undefined" ||
    !document.body
  ) {
    return null;
  }
  const observer = new MutationObserver((records) => {
    const host = document.getElementById(OVERLAY_HOST_ID);
    if (records.some((rec) => isExternalSafeMutation(rec, host))) {
      onMutate();
    }
  });
  observer.observe(document.body, {
    childList: true,
    subtree: true,
    attributes: true,
    attributeFilter: ["class", "style", "hidden"],
  });
  return observer;
}

export function useSafeRect(enabled = true): SafeInsets {
  const [state, setState] = useState<SafeRectState>(() =>
    enabled ? readSafeRectState() : { insets: ZERO_INSETS, vw: 0, vh: 0 },
  );

  useEffect(() => {
    if (!enabled) return undefined;
    let scrollTimer: number | null = null;
    let mutationTimer: number | null = null;
    let rafId: number | null = null;
    let observer: MutationObserver | null = null;

    const update = (): void => {
      const next = readSafeRectState();
      observer?.takeRecords();
      setState((prev) =>
        sameSafeInsets(prev.insets, next.insets) &&
        prev.vw === next.vw &&
        prev.vh === next.vh
          ? prev
          : next,
      );
    };
    const scheduleMutationUpdate = (): void => {
      if (mutationTimer !== null) return;
      mutationTimer = window.setTimeout(() => {
        mutationTimer = null;
        update();
      }, MUTATION_THROTTLE_MS);
    };
    const onScroll = (): void => {
      if (scrollTimer !== null) window.clearTimeout(scrollTimer);
      scrollTimer = window.setTimeout(() => {
        scrollTimer = null;
        update();
      }, SCROLL_DEBOUNCE_MS);
    };

    observer = createSafeMutationObserver(scheduleMutationUpdate);
    update();
    rafId = window.requestAnimationFrame(() => {
      rafId = null;
      update();
    });
    window.addEventListener("load", update);
    window.addEventListener("resize", update);
    window.addEventListener("orientationchange", update);
    window.addEventListener("scroll", onScroll, {
      capture: true,
      passive: true,
    });
    return (): void => {
      observer?.disconnect();
      if (rafId !== null) window.cancelAnimationFrame(rafId);
      if (scrollTimer !== null) window.clearTimeout(scrollTimer);
      if (mutationTimer !== null) window.clearTimeout(mutationTimer);
      window.removeEventListener("load", update);
      window.removeEventListener("resize", update);
      window.removeEventListener("orientationchange", update);
      window.removeEventListener("scroll", onScroll, true);
    };
  }, [enabled]);

  return enabled ? state.insets : ZERO_INSETS;
}
