/**
 * Single-owner Dock state machine (`reduceDockState`, `createDockStore`),
 * safe-area edge-bar store (`useSafeRect`, `measureSafeRect`), and non-React
 * DOM helpers for dock positioning, frame-seam observation, and popup overlap.
 */
import { useSyncExternalStore } from "react";
import {
  createFrameTask,
  createSingleTimer,
} from "../hooks/useDomPrimitives.ts";
import {
  hasScrollableOverflow,
  isDocumentEdge,
  OVERLAY_HOST_ID,
  pageAncestors,
  subscribeDocumentAttributes,
  subscribeHostMutations,
} from "../lib/dom.ts";
import { isVisibleHostPopup } from "../overlayShortcuts.ts";
import {
  createListenerSet,
  createReducerStore,
  readStorageJson,
  useReducerStore,
  writeStorageJson,
  type ActionHandlers,
  type ActionOf,
  type ReducerStore,
} from "../state/storeUtils.ts";
import {
  readLayoutViewportSize,
  readSafeInsets,
  ZERO_INSETS,
  type SafeInsets,
} from "../viewport.ts";
import {
  nextSettledExpandedSizes,
  resolveDockAnchorOffsets,
  sameSize,
  type DockCoord,
  type DockEdge,
  type DockOrientation,
  type DockSize,
  type DockSlot,
  type DockTranslateOptions,
  type FrameSeamEdge,
  type FrameSeamSnapshot,
  type SettledExpandedSizes,
} from "./dockGeometry.ts";

export interface DockDragSession {
  readonly active: boolean;
  readonly offset: DockCoord | null;
  readonly previewSlot: DockSlot | null;
  readonly previewSeamEdge: FrameSeamEdge | null;
}

export interface DockState {
  readonly folded: boolean;
  readonly animatingFold: boolean;
  readonly suppressTips: boolean;
  readonly foldSeq: number;
  readonly still: boolean;
  readonly drag: DockDragSession;
  readonly overflowOpen: boolean;
  readonly peeking: boolean;
  readonly popupOverlap: boolean;
  readonly seamSnapshot: FrameSeamSnapshot | null;
  readonly attachedSeamEdge: FrameSeamEdge | null;
  readonly measuredSize: DockSize | null;
  readonly settledSizes: SettledExpandedSizes;
}

interface DockMode {
  readonly orientation: DockOrientation;
  readonly compact: boolean;
}

interface DockActions {
  readonly toggle_folded: object;
  readonly finish_fold_anim: DockMode & { readonly foldSeq: number };
  readonly clear_tip_suppress: object;
  readonly mount_settled: object;
  readonly drag_move: Omit<DockDragSession, "active">;
  readonly drag_end: object;
  readonly toggle_overflow: object;
  readonly close_overflow: object;
  readonly set_peeking: { readonly peeking: boolean };
  readonly set_popup_overlap: { readonly overlap: boolean };
  readonly seam_snapshot: {
    readonly snapshot: FrameSeamSnapshot | null;
    readonly attachedEdge: FrameSeamEdge | null;
  };
  readonly dock_measured: DockMode & { readonly size: DockSize };
}

export type DockStore = ReducerStore<DockState, ActionOf<DockActions>>;

const IDLE_DRAG: DockDragSession = {
  active: false,
  offset: null,
  previewSlot: null,
  previewSeamEdge: null,
};

const SNAPSHOT_KEYS = [
  "left",
  "right",
  "top",
  "bottom",
  "width",
  "height",
  "rightSpace",
  "bottomSpace",
  "surfaceBg",
  "surfaceBorder",
] as const;

const sameFrameSeamSnapshot = (
  a: FrameSeamSnapshot | null,
  b: FrameSeamSnapshot | null,
): boolean =>
  a === b || (Boolean(a && b) && SNAPSHOT_KEYS.every((k) => a?.[k] === b?.[k]));

export function createInitialDockState(
  opts: { readonly folded?: boolean; readonly compact?: boolean } = {},
): DockState {
  return {
    folded: opts.folded === true,
    animatingFold: false,
    suppressTips: false,
    foldSeq: 0,
    still: true,
    drag: IDLE_DRAG,
    overflowOpen: false,
    peeking: false,
    popupOverlap: false,
    seamSnapshot: null,
    attachedSeamEdge: null,
    measuredSize: null,
    settledSizes: { compact: opts.compact === true, bar: null, railH: null },
  };
}

function setField<K extends keyof DockState>(
  state: DockState,
  key: K,
  value: DockState[K],
): DockState {
  return state[key] === value ? state : { ...state, [key]: value };
}

function settleSizes(
  state: DockState,
  mode: DockMode,
  measured: DockSize,
): SettledExpandedSizes {
  const { folded, animatingFold, settledSizes } = state;
  return nextSettledExpandedSizes(
    settledSizes,
    { ...mode, folded, animatingFold },
    measured,
  );
}

const HANDLERS: ActionHandlers<DockState, DockActions> = {
  toggle_folded: (state) => ({
    ...state,
    folded: !state.folded,
    animatingFold: true,
    suppressTips: true,
    overflowOpen: false,
    foldSeq: state.foldSeq + 1,
  }),
  finish_fold_anim: (state, { foldSeq, orientation, compact }) => {
    if (!state.animatingFold || state.foldSeq !== foldSeq) return state;
    const next = { ...state, animatingFold: false };
    return next.measuredSize
      ? {
          ...next,
          settledSizes: settleSizes(
            next,
            { orientation, compact },
            next.measuredSize,
          ),
        }
      : next;
  },
  clear_tip_suppress: (state) => setField(state, "suppressTips", false),
  mount_settled: (state) => setField(state, "still", false),
  drag_move: (state, { offset, previewSlot, previewSeamEdge }) => ({
    ...state,
    overflowOpen: false,
    drag: { active: true, offset, previewSlot, previewSeamEdge },
  }),
  drag_end: (state) => setField(state, "drag", IDLE_DRAG),
  toggle_overflow: (state) =>
    setField(
      state,
      "overflowOpen",
      !state.folded && !state.drag.active && !state.overflowOpen,
    ),
  close_overflow: (state) => setField(state, "overflowOpen", false),
  set_peeking: (state, { peeking }) => setField(state, "peeking", peeking),
  set_popup_overlap: (state, { overlap }) =>
    setField(state, "popupOverlap", overlap),
  seam_snapshot: (state, { snapshot, attachedEdge }) => {
    const sameEdge = state.attachedSeamEdge === attachedEdge;
    if (sameEdge && sameFrameSeamSnapshot(state.seamSnapshot, snapshot)) {
      return state;
    }
    return {
      ...state,
      seamSnapshot: snapshot,
      attachedSeamEdge: attachedEdge,
      overflowOpen: sameEdge && state.overflowOpen,
    };
  },
  dock_measured: (state, { size, orientation, compact }) => {
    const settledSizes = settleSizes(state, { orientation, compact }, size);
    return sameSize(state.measuredSize, size) &&
      settledSizes === state.settledSizes
      ? state
      : { ...state, measuredSize: size, settledSizes };
  },
};

export const reduceDockState = <K extends keyof DockActions>(
  state: DockState,
  action: ActionOf<DockActions, K>,
): DockState => HANDLERS[action.type](state, action);

function readStoredFolded(artifactId: string): boolean {
  const parsed = readStorageJson("local", `pair-mcp:dock:${artifactId}`);
  return typeof parsed === "object" && parsed !== null
    ? Reflect.get(parsed, "folded") === true
    : false;
}

export const createDockStore = (artifactId: string): DockStore =>
  createReducerStore(
    createInitialDockState({ folded: readStoredFolded(artifactId) }),
    reduceDockState,
    (next, prev) => {
      if (next.folded !== prev.folded) {
        writeStorageJson("local", `pair-mcp:dock:${artifactId}`, {
          folded: next.folded,
        });
      }
    },
  );

export const useDockStore: (store: DockStore) => DockState = useReducerStore;

// ── Safe-area + host-edge-bar store ──

interface VpSize {
  readonly width: number;
  readonly height: number;
}
const LOCKED = new Set(["hidden", "clip"]);

function isInsideScrollablePane(el: Element): boolean {
  for (const cur of pageAncestors(el.parentElement)) {
    if (hasScrollableOverflow(window.getComputedStyle(cur))) return true;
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
    hasScrollableOverflow(cs)
  ) {
    return false;
  }
  if (cs.position === "fixed") return true;
  if (isInsideScrollablePane(el)) return false;
  return cs.position === "sticky" || isInLockedGrid(el, vp);
}

function readEdgeGeom(r: DOMRect, edge: DockEdge, vp: VpSize) {
  if (edge === "top" || edge === "bottom") {
    return {
      span: r.width,
      thick: r.height,
      maxSpan: vp.width,
      maxThick: vp.height * 0.35,
      start: r.top,
      end: r.bottom,
      limit: vp.height,
    };
  }
  return {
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
  edge: DockEdge,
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
    readonly edge: DockEdge;
    readonly vp: VpSize;
    readonly host: Element | null;
    readonly envInset: number;
  },
): number {
  const skip =
    el.getRootNode() !== document ||
    isDocumentEdge(el) ||
    el.id === OVERLAY_HOST_ID ||
    Boolean(ctx.host && (el === ctx.host || ctx.host.contains(el)));
  if (skip || !qualifiesAsEdgeBar(el, window.getComputedStyle(el), ctx.vp)) {
    return 0;
  }
  return computeEdgeInset(el.getBoundingClientRect(), ctx.edge, {
    vp: ctx.vp,
    tol: 8 + ctx.envInset,
  });
}

function sampleEdgePoint(edge: DockEdge, vp: VpSize, frac: number) {
  if (edge === "top") return { x: Math.round(vp.width * frac), y: 4 };
  if (edge === "bottom") {
    return { x: Math.round(vp.width * frac), y: Math.max(0, vp.height - 4) };
  }
  if (edge === "left") return { x: 4, y: Math.round(vp.height * frac) };
  return { x: Math.max(0, vp.width - 4), y: Math.round(vp.height * frac) };
}

function collectEdgeInset(
  edge: DockEdge,
  vp: VpSize,
  envInset: number,
): number {
  const host = document.getElementById(OVERLAY_HOST_ID);
  const seen = new Set<Element>();
  let maxInset = 0;
  for (let i = 1; i <= 9; i += 1) {
    const pt = sampleEdgePoint(edge, vp, i / 10);
    for (const hit of document.elementsFromPoint(pt.x, pt.y)) {
      for (const cur of pageAncestors(hit)) {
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

const sameSafeInsets = (a: SafeInsets, b: SafeInsets): boolean =>
  a.top === b.top &&
  a.right === b.right &&
  a.bottom === b.bottom &&
  a.left === b.left &&
  (a.domBottom ?? 0) === (b.domBottom ?? 0);

let safeSnapshot: SafeInsets = ZERO_INSETS;
let safeInit = false;
let safeTeardown: (() => void) | null = null;
const safeSubs = createListenerSet();

function refreshSafeRect(notify: boolean): void {
  const next = measureSafeRect();
  safeInit = true;
  if (sameSafeInsets(safeSnapshot, next)) return;
  safeSnapshot = next;
  if (notify) safeSubs.emit();
}

const updateSafeRect = (): void => refreshSafeRect(true);

function attachSafeRectObservers(): () => void {
  const scrollTimer = createSingleTimer();
  const mutationTimer = createSingleTimer();
  const unsubMutations = subscribeHostMutations(
    () => {
      if (!mutationTimer.isPending()) mutationTimer.start(updateSafeRect, 80);
    },
    {
      scope: "body",
      types: ["childList", "attributes"],
      attributes: ["class", "style", "hidden"],
    },
  );
  const rafId = window.requestAnimationFrame(updateSafeRect);
  const abort = new AbortController();
  const { signal } = abort;
  for (const ev of ["load", "resize", "orientationchange"]) {
    window.addEventListener(ev, updateSafeRect, { signal });
  }
  window.addEventListener(
    "scroll",
    () => scrollTimer.start(updateSafeRect, 300),
    { capture: true, passive: true, signal },
  );
  return (): void => {
    unsubMutations();
    window.cancelAnimationFrame(rafId);
    scrollTimer.clear();
    mutationTimer.clear();
    abort.abort();
  };
}

function subscribeSafeRect(listener: () => void): () => void {
  if (
    safeSubs.size() === 0 &&
    typeof window !== "undefined" &&
    typeof document !== "undefined"
  ) {
    refreshSafeRect(false);
    safeTeardown = attachSafeRectObservers();
  }
  const unsub = safeSubs.subscribe(listener);
  return (): void => {
    unsub();
    if (safeSubs.size() === 0 && safeTeardown) {
      safeTeardown();
      safeTeardown = null;
      safeInit = false;
    }
  };
}

const NOOP_SUB = (): (() => void) => () => undefined;
const getZeroInsets = (): SafeInsets => ZERO_INSETS;
const getSafeSnap = (): SafeInsets => {
  if (!safeInit && typeof window !== "undefined") refreshSafeRect(false);
  return safeSnapshot;
};

export function useSafeRect(enabled = true): SafeInsets {
  return useSyncExternalStore(
    enabled ? subscribeSafeRect : NOOP_SUB,
    enabled ? getSafeSnap : getZeroInsets,
    getZeroInsets,
  );
}

// ── Dock DOM positioning, frame seam, and host popup overlap ──

const OVERLAP_POPUP_SELECTOR =
  '[role="listbox"], [role="menu"], [data-radix-popper-content-wrapper]';

function resolveTopCss(
  bottomOffset: number | undefined,
  centerHalfH: number | undefined,
): string {
  if (bottomOffset !== undefined) return "auto";
  return centerHalfH === undefined ? "0px" : `calc(50svh - ${centerHalfH}px)`;
}

function resolveVerticalCenterHalfH(
  opts: DockTranslateOptions,
): number | undefined {
  const isMid =
    opts.orientation === "vertical" &&
    (opts.slot === "lm" || opts.slot === "rm");
  const pad = Math.max(
    opts.safe.top + 14,
    Math.max(0, opts.safe.domBottom ?? 0) + 20,
  );
  return isMid && opts.size.h + pad * 2 <= opts.viewport.h
    ? Math.round(opts.size.h / 2)
    : undefined;
}

export function writeAnchoredTranslate(
  el: HTMLDivElement,
  pos: {
    readonly x: number;
    readonly y: number;
    readonly rightOffset?: number;
    readonly bottomOffset?: number;
    readonly centerHalfH?: number;
  },
): void {
  const { rightOffset, bottomOffset, centerHalfH } = pos;
  el.style.left = rightOffset === undefined ? "0px" : "auto";
  el.style.right = rightOffset === undefined ? "auto" : `${rightOffset}px`;
  el.style.top = resolveTopCss(bottomOffset, centerHalfH);
  el.style.bottom = bottomOffset === undefined ? "auto" : `${bottomOffset}px`;
  const ty =
    bottomOffset === undefined && centerHalfH === undefined ? pos.y : 0;
  el.style.translate = `${rightOffset === undefined ? pos.x : 0}px ${ty}px`;
}

export function applyDockTranslate(
  el: HTMLDivElement,
  opts: DockTranslateOptions,
): void {
  const { rightOffset, bottomOffset } = resolveDockAnchorOffsets(opts);
  writeAnchoredTranslate(el, {
    x: opts.coord.x,
    y: opts.coord.y,
    rightOffset,
    bottomOffset,
    centerHalfH: resolveVerticalCenterHalfH(opts),
  });
}

const readVisibleColor = (val: string): string | null =>
  !val || val === "transparent" || val === "rgba(0, 0, 0, 0)" ? null : val;

const readBorderColor = (cs: CSSStyleDeclaration): string | null =>
  [
    [cs.borderRightWidth, cs.borderRightColor],
    [cs.borderLeftWidth, cs.borderLeftColor],
    [cs.borderTopWidth, cs.borderTopColor],
    [cs.borderBottomWidth, cs.borderBottomColor],
  ]
    .map(([w = "", c = ""]) => (parseFloat(w) > 0 ? readVisibleColor(c) : null))
    .find(Boolean) ?? null;

function measureFrameElement(el: HTMLElement | null): FrameSeamSnapshot | null {
  if (!el) return null;
  const r = el.getBoundingClientRect();
  if (r.width <= 0 || r.height <= 0) return null;
  const vp = readLayoutViewportSize();
  const cs = window.getComputedStyle(el);
  const left = Math.round(r.left);
  const right = Math.round(r.right);
  const top = Math.round(r.top);
  const bottom = Math.round(r.bottom);
  return {
    left,
    right,
    top,
    bottom,
    width: Math.round(r.width),
    height: Math.round(r.height),
    leftSpace: Math.max(0, left),
    rightSpace: Math.max(0, Math.round(vp.width - right)),
    topSpace: Math.max(0, top),
    bottomSpace: Math.max(0, Math.round(vp.height - bottom)),
    surfaceBg: readVisibleColor(cs.backgroundColor),
    surfaceBorder: readBorderColor(cs),
  };
}

export function subscribeFrameSeam(
  frameSelector: string,
  onSnapshot: (snap: FrameSeamSnapshot | null) => void,
): () => void {
  let observedEl: HTMLElement | null = null;
  const sync = (): void => {
    let el: HTMLElement | null = null;
    try {
      const hit = document.querySelector(frameSelector);
      el = hit instanceof HTMLElement ? hit : null;
    } catch {
      el = null;
    }
    if (el !== observedEl) {
      ro.disconnect();
      observedEl = el;
      if (el) ro.observe(el);
    }
    onSnapshot(measureFrameElement(el));
  };
  const { schedule, cancel } = createFrameTask(sync);
  const ro = new ResizeObserver(schedule);
  const unsubRoot = subscribeDocumentAttributes(
    ["style", "data-page-full", "data-edge-drag", "data-theme", "class"],
    schedule,
  );
  const unsubBody = subscribeHostMutations(schedule, {
    scope: "body",
    types: ["childList"],
    directTargetOnly: true,
  });
  sync();
  const abort = new AbortController();
  window.addEventListener("resize", schedule, {
    passive: true,
    signal: abort.signal,
  });
  window
    .matchMedia?.("(prefers-color-scheme: dark)")
    .addEventListener("change", schedule, { signal: abort.signal });
  return (): void => {
    cancel();
    ro.disconnect();
    unsubRoot();
    unsubBody();
    abort.abort();
  };
}

export function hasOverlappingHostPopup(dockEl: HTMLElement | null): boolean {
  if (!dockEl) return false;
  const a = dockEl.getBoundingClientRect();
  if (a.width <= 0 || a.height <= 0) return false;
  const root = dockEl.getRootNode();
  const host = root instanceof ShadowRoot ? root.host : undefined;
  const hostEl = host instanceof HTMLElement ? host : undefined;
  return Array.from(document.querySelectorAll(OVERLAP_POPUP_SELECTOR)).some(
    (popup) => {
      if (!isVisibleHostPopup(popup, hostEl)) return false;
      const b = popup.getBoundingClientRect();
      return (
        b.width > 0 &&
        b.height > 0 &&
        a.left < b.right &&
        a.right > b.left &&
        a.top < b.bottom &&
        a.bottom > b.top
      );
    },
  );
}
