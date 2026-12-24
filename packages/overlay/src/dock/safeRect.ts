/**
 * Singleton external store for viewport Safe Rectangle measurement.
 * Samples `document.elementsFromPoint` at 9 points along each viewport edge
 * (4px in) to detect `fixed`, `sticky`, and viewport-locked CSS-grid/flex edge
 * bars spanning >= 60% of an edge (capped at 96px), combined with
 * `env(safe-area-inset-*)`, using ONE shared observer subscription.
 */
import { useSyncExternalStore } from "react";
import { OVERLAY_HOST_ID } from "../lib/dom.ts";
import {
  readLayoutViewportSize,
  readSafeInsets,
  ZERO_INSETS,
  type SafeInsets,
} from "../viewport.ts";

type Edge = "top" | "right" | "bottom" | "left";
interface VpSize {
  readonly width: number;
  readonly height: number;
}

const SCROLLABLE = new Set(["auto", "scroll", "overlay"]);
const LOCKED = new Set(["hidden", "clip"]);
const SAFE_PROBE_ATTR = "data-pair-safe-probe";

function isInsideScrollablePane(el: Element): boolean {
  for (
    let cur = el.parentElement;
    cur && cur !== document.body && cur !== document.documentElement;
    cur = cur.parentElement
  ) {
    const cs = window.getComputedStyle(cur);
    if (SCROLLABLE.has(cs.overflowY) || SCROLLABLE.has(cs.overflowX)) {
      return true;
    }
  }
  return false;
}

function isInLockedGrid(el: Element, vp: VpSize): boolean {
  const parent = el.parentElement;
  if (!parent || parent === document.documentElement) return false;
  const pcs = window.getComputedStyle(parent);
  if (!pcs.display.includes("grid") && !pcs.display.includes("flex")) {
    return false;
  }
  if (!LOCKED.has(pcs.overflowY) && !LOCKED.has(pcs.overflow)) return false;
  const r = parent.getBoundingClientRect();
  return (
    r.height >= vp.height * 0.9 &&
    r.height <= vp.height + 4 &&
    r.width >= vp.width * 0.9
  );
}

function qualifiesAsEdgeBar(
  el: Element,
  cs: CSSStyleDeclaration,
  vp: VpSize,
): boolean {
  if (
    cs.display === "none" ||
    cs.visibility === "hidden" ||
    cs.visibility === "collapse" ||
    cs.opacity === "0" ||
    SCROLLABLE.has(cs.overflowY) ||
    SCROLLABLE.has(cs.overflowX)
  ) {
    return false;
  }
  if (cs.position === "fixed") return true;
  if (isInsideScrollablePane(el)) return false;
  return cs.position === "sticky" || isInLockedGrid(el, vp);
}

function readEdgeGeom(r: DOMRect, edge: Edge, vp: VpSize) {
  return edge === "top" || edge === "bottom"
    ? {
        span: r.width,
        thick: r.height,
        maxSpan: vp.width,
        maxThick: vp.height * 0.35,
        start: r.top,
        end: r.bottom,
        limit: vp.height,
      }
    : {
        span: r.height,
        thick: r.width,
        maxSpan: vp.height,
        maxThick: Math.min(96, vp.width * 0.35),
        start: r.left,
        end: r.right,
        limit: vp.width,
      };
}

function computeEdgeInset(
  r: DOMRect,
  edge: Edge,
  ctx: { readonly vp: VpSize; readonly tol: number },
): number {
  const g = readEdgeGeom(r, edge, ctx.vp);
  if (g.span < g.maxSpan * 0.6 || g.thick <= 0 || g.thick > g.maxThick) {
    return 0;
  }
  if (edge === "top" || edge === "left") {
    return g.start <= ctx.tol && g.end > 0 ? Math.min(96, Math.ceil(g.end)) : 0;
  }
  return g.end >= g.limit - ctx.tol && g.start < g.limit
    ? Math.min(96, Math.ceil(g.limit - g.start))
    : 0;
}

function measureEdgeInset(
  el: Element,
  ctx: {
    readonly edge: Edge;
    readonly vp: VpSize;
    readonly host: Element | null;
    readonly envInset: number;
  },
): number {
  if (
    el === document.body ||
    el === document.documentElement ||
    el.id === OVERLAY_HOST_ID ||
    (ctx.host && (el === ctx.host || ctx.host.contains(el)))
  ) {
    return 0;
  }
  if (!qualifiesAsEdgeBar(el, window.getComputedStyle(el), ctx.vp)) return 0;
  return computeEdgeInset(el.getBoundingClientRect(), ctx.edge, {
    vp: ctx.vp,
    tol: 8 + ctx.envInset,
  });
}

function sampleEdgePoint(edge: Edge, vp: VpSize, frac: number) {
  if (edge === "top") return { x: Math.round(vp.width * frac), y: 4 };
  if (edge === "bottom") {
    return { x: Math.round(vp.width * frac), y: Math.max(0, vp.height - 4) };
  }
  if (edge === "left") return { x: 4, y: Math.round(vp.height * frac) };
  return { x: Math.max(0, vp.width - 4), y: Math.round(vp.height * frac) };
}

function collectEdgeInset(edge: Edge, vp: VpSize, envInset: number): number {
  const host = document.getElementById(OVERLAY_HOST_ID);
  const seen = new Set<Element>();
  let maxInset = 0;
  for (let i = 1; i <= 9; i += 1) {
    const pt = sampleEdgePoint(edge, vp, i / 10);
    for (const hit of document.elementsFromPoint(pt.x, pt.y)) {
      for (
        let cur: Element | null = hit;
        cur && cur !== document.body && cur !== document.documentElement;
        cur = cur.parentElement
      ) {
        if (seen.has(cur)) break;
        seen.add(cur);
        maxInset = Math.max(
          maxInset,
          measureEdgeInset(cur, { edge, vp, host, envInset }),
        );
      }
    }
  }
  return maxInset;
}

function syncHostBarInset(domBottom: number, envBottom: number): void {
  if (typeof document === "undefined") return;
  document
    .getElementById(OVERLAY_HOST_ID)
    ?.style.setProperty(
      "--pair-bar-b",
      `${Math.max(0, domBottom - envBottom)}px`,
    );
}

export function measureSafeRect(): SafeInsets {
  if (typeof window === "undefined" || typeof document === "undefined") {
    return ZERO_INSETS;
  }
  const env = readSafeInsets();
  const vp = readLayoutViewportSize();
  if (
    typeof document.elementsFromPoint !== "function" ||
    vp.width <= 0 ||
    vp.height <= 0
  ) {
    syncHostBarInset(0, env.bottom);
    return { ...env, domBottom: 0 };
  }
  const domBottom = collectEdgeInset("bottom", vp, env.bottom);
  syncHostBarInset(domBottom, env.bottom);
  return {
    top: Math.max(env.top, collectEdgeInset("top", vp, env.top)),
    right: Math.max(env.right, collectEdgeInset("right", vp, env.right)),
    bottom: Math.max(env.bottom, domBottom),
    left: Math.max(env.left, collectEdgeInset("left", vp, env.left)),
    domBottom,
  };
}

const isProbeOrHost = (node: Node, host: Element | null): boolean =>
  (node instanceof Element && node.hasAttribute(SAFE_PROBE_ATTR)) ||
  (host !== null && (node === host || host.contains(node)));

const sameSafeInsets = (a: SafeInsets, b: SafeInsets): boolean =>
  a.top === b.top &&
  a.right === b.right &&
  a.bottom === b.bottom &&
  a.left === b.left &&
  (a.domBottom ?? 0) === (b.domBottom ?? 0);

let snapshot: SafeInsets = ZERO_INSETS;
let initialized = false;
let teardownObservers: (() => void) | null = null;
const subscribers = new Set<() => void>();

function refreshSafeRect(notify: boolean): void {
  const next = measureSafeRect();
  initialized = true;
  if (sameSafeInsets(snapshot, next)) return;
  snapshot = next;
  if (notify) for (const listener of subscribers) listener();
}

function attachSafeRectObservers(): () => void {
  let scrollTimer: number | null = null;
  let mutationTimer: number | null = null;
  let observer: MutationObserver | null = null;
  const update = (): void => {
    refreshSafeRect(true);
    observer?.takeRecords();
  };
  const onScroll = (): void => {
    if (scrollTimer !== null) window.clearTimeout(scrollTimer);
    scrollTimer = window.setTimeout(() => {
      scrollTimer = null;
      update();
    }, 300);
  };
  if (typeof MutationObserver !== "undefined" && document.body) {
    observer = new MutationObserver((records) => {
      const host = document.getElementById(OVERLAY_HOST_ID);
      const external = records.some(
        (rec) =>
          !isProbeOrHost(rec.target, host) &&
          (rec.type !== "childList" ||
            [...rec.addedNodes, ...rec.removedNodes].some(
              (n) => !isProbeOrHost(n, host),
            )),
      );
      if (!external || mutationTimer !== null) return;
      mutationTimer = window.setTimeout(() => {
        mutationTimer = null;
        update();
      }, 80);
    });
    observer.observe(document.body, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ["class", "style", "hidden"],
    });
  }
  const rafId = window.requestAnimationFrame(update);
  window.addEventListener("load", update);
  window.addEventListener("resize", update);
  window.addEventListener("orientationchange", update);
  window.addEventListener("scroll", onScroll, { capture: true, passive: true });
  return (): void => {
    observer?.disconnect();
    window.cancelAnimationFrame(rafId);
    if (scrollTimer !== null) window.clearTimeout(scrollTimer);
    if (mutationTimer !== null) window.clearTimeout(mutationTimer);
    window.removeEventListener("load", update);
    window.removeEventListener("resize", update);
    window.removeEventListener("orientationchange", update);
    window.removeEventListener("scroll", onScroll, true);
  };
}

export function getSafeRectSnapshot(): SafeInsets {
  if (!initialized && typeof window !== "undefined") refreshSafeRect(false);
  return snapshot;
}

export function subscribeSafeRect(listener: () => void): () => void {
  if (
    subscribers.size === 0 &&
    typeof window !== "undefined" &&
    typeof document !== "undefined"
  ) {
    refreshSafeRect(false);
    teardownObservers = attachSafeRectObservers();
  }
  subscribers.add(listener);
  return (): void => {
    subscribers.delete(listener);
    if (subscribers.size === 0 && teardownObservers) {
      teardownObservers();
      teardownObservers = null;
      initialized = false;
    }
  };
}

const NOOP_SUBSCRIBE = (): (() => void) => () => undefined;
const getZeroInsets = (): SafeInsets => ZERO_INSETS;

export function useSafeRect(enabled = true): SafeInsets {
  return useSyncExternalStore(
    enabled ? subscribeSafeRect : NOOP_SUBSCRIBE,
    enabled ? getSafeRectSnapshot : getZeroInsets,
    getZeroInsets,
  );
}
