import type { Anchor } from "@ryansaxe/pair-protocol/overlay-types";
import type { PaintedRange } from "../highlights.ts";
import { createSingleTimer } from "../hooks/useDomPrimitives.ts";
import {
  captureTextAnchor,
  clipRectToAncestors,
  computeStableSelector,
  type TextAnchor,
} from "../anchors.ts";
import {
  findScrollableAncestor,
  findVerticalScrollContainer,
  isIgnoredElement,
  pageAncestors,
  isExternalRecord,
} from "../lib/dom.ts";
import { isCoarsePointer, readViewportSize } from "../viewport.ts";
import {
  EPHEMERAL_POPUP_SELECTOR,
  labelForElement,
  resolveTargetUnderPoint,
} from "./elementPicking.ts";
import {
  createReducerStore,
  useReducerStore,
  type ActionHandlers,
  type ActionOf,
  type ReducerStore,
} from "../state/storeUtils.ts";

export {
  isAriaWidgetOrPopup,
  isExcludedHostTarget,
  isInteractiveCustomControl,
  isNativeInteractive,
  pickClickTarget,
  pickHoverBlock,
  resolveTargetUnderPoint,
} from "./elementPicking.ts";

export interface BoxRect {
  readonly left: number;
  readonly top: number;
  readonly width: number;
  readonly height: number;
}

interface SelectionRect extends BoxRect {
  readonly docLeft: number;
  readonly docTop: number;
}

export interface SelectionDraft {
  readonly anchor: TextAnchor;
  readonly rect: SelectionRect;
}

export const ELEMENT_HIGHLIGHT_OUTSET = 6;

export function hasActiveTextSelection(): boolean {
  const sel = window.getSelection();
  return Boolean(sel && !sel.isCollapsed && sel.toString().trim().length > 0);
}

/** Whether a page change after a click means the page handled that click. */
export const isMeaningfulMutation = (
  rec: MutationRecord,
  hostElement: HTMLElement,
): boolean =>
  isExternalRecord(rec, hostElement) &&
  !rec.attributeName?.startsWith("data-pair-");

const toBoxRect = (rect: DOMRect): BoxRect => ({
  left: rect.left,
  top: rect.top,
  width: rect.width,
  height: rect.height,
});

export function rectFromTarget(target: Element): BoxRect | null {
  const clipped = clipRectToAncestors(target, target.getBoundingClientRect());
  return clipped && toBoxRect(clipped);
}

function computeDragBox(
  start: { x: number; y: number },
  end: { x: number; y: number },
): BoxRect {
  return {
    left: Math.min(start.x, end.x),
    top: Math.min(start.y, end.y),
    width: Math.max(24, Math.abs(end.x - start.x)),
    height: Math.max(24, Math.abs(end.y - start.y)),
  };
}

function buildElementAnchor(target: Element): {
  anchor: Anchor;
  rect: BoxRect;
  captureCrop: boolean;
} {
  const scroller = findScrollableAncestor(target.parentElement, "y");
  return {
    anchor: {
      kind: "element",
      selector: computeStableSelector(target),
      label: labelForElement(target),
      scrollY: Math.max(0, Math.round(scroller?.scrollTop ?? window.scrollY)),
    },
    rect: rectFromTarget(target) ?? toBoxRect(target.getBoundingClientRect()),
    captureCrop: target.closest(EPHEMERAL_POPUP_SELECTOR) !== null,
  };
}

const rectEncloses = (outer: DOMRect, inner: BoxRect): boolean =>
  outer.left <= inner.left + 4 &&
  outer.right >= inner.left + inner.width - 4 &&
  outer.top <= inner.top + 4 &&
  outer.bottom >= inner.top + inner.height - 4;

function resolveRegionHost(centerEl: Element, dragRect: BoxRect): Element {
  for (const el of pageAncestors(centerEl)) {
    if (
      el.tagName !== "DETAILS" &&
      rectEncloses(el.getBoundingClientRect(), dragRect)
    ) {
      return el;
    }
  }
  return document.body;
}

function buildRegionAnchor(
  dragRect: BoxRect,
  hostElement: HTMLElement,
  ignoreSelectors?: readonly string[],
): { anchor: Anchor; mermaidSource?: string } {
  const centerEl =
    resolveTargetUnderPoint(
      {
        x: dragRect.left + dragRect.width / 2,
        y: dragRect.top + dragRect.height / 2,
      },
      hostElement,
      ignoreSelectors,
    ) ?? document.body;
  const hostEl = resolveRegionHost(centerEl, dragRect);
  const hr = hostEl.getBoundingClientRect();
  const w = Math.max(1, hr.width);
  const h = Math.max(1, hr.height);
  const mermaidSource =
    centerEl
      .closest("[data-mermaid-source]")
      ?.getAttribute("data-mermaid-source") ?? undefined;
  return {
    anchor: {
      kind: "region",
      hostSelector: computeStableSelector(hostEl),
      label: `Region · ${labelForElement(centerEl)}`,
      relBox: {
        x: (dragRect.left - hr.left) / w,
        y: (dragRect.top - hr.top) / h,
        w: dragRect.width / w,
        h: dragRect.height / h,
        offsetY: Math.round(dragRect.top - hr.top),
        pxHeight: Math.round(dragRect.height),
      },
      scrollY: Math.max(0, Math.round(window.scrollY)),
    },
    mermaidSource,
  };
}

function measureSelectionRect(range: Range): DOMRect | null {
  const raw = range.getBoundingClientRect();
  if (raw.width > 0 || raw.height > 0) return raw;
  const rects = [...range.getClientRects()].filter(
    (r) => r.width > 0 || r.height > 0,
  );
  if (rects.length === 0) return null;
  const left = Math.min(...rects.map((r) => r.left));
  const top = Math.min(...rects.map((r) => r.top));
  const right = Math.max(...rects.map((r) => r.right));
  const bottom = Math.max(...rects.map((r) => r.bottom));
  return new DOMRect(left, top, right - left, bottom - top);
}

function extractSelectionRange(
  hostElement: HTMLElement,
  ignoreSelectors?: readonly string[],
): Range | null {
  const sel = window.getSelection();
  if (!sel?.rangeCount || !hasActiveTextSelection()) return null;
  const range = sel.getRangeAt(0);
  const { commonAncestorContainer, startContainer, endContainer } = range;
  const ignored =
    hostElement.contains(commonAncestorContainer) ||
    [commonAncestorContainer, startContainer, endContainer].some((node) =>
      isIgnoredElement(node, ignoreSelectors),
    );
  return ignored ? null : range;
}

function clipSelectionRange(range: Range): DOMRect | null {
  const rawRect = measureSelectionRect(range);
  if (!rawRect) return null;
  const node = range.commonAncestorContainer;
  return clipRectToAncestors(
    node instanceof Element ? node : node.parentElement,
    rawRect,
  );
}

function readCurrentSelection(
  hostElement: HTMLElement,
  allowOffscreen: boolean,
  ignoreSelectors?: readonly string[],
): SelectionDraft | null {
  const range = extractSelectionRange(hostElement, ignoreSelectors);
  if (!range) return null;
  const anchor = captureTextAnchor(range);
  const clipped = anchor ? clipSelectionRange(range) : null;
  if (!anchor || !clipped) return null;
  if (
    !allowOffscreen &&
    (clipped.bottom < 0 || clipped.top > readViewportSize().height)
  ) {
    return null;
  }
  return {
    anchor,
    rect: {
      ...toBoxRect(clipped),
      docLeft: clipped.left + window.scrollX,
      docTop: clipped.top + window.scrollY,
    },
  };
}

export interface PointerPoint {
  readonly x: number;
  readonly y: number;
}

type PointerPhase =
  | { readonly kind: "idle" }
  | { readonly kind: "hover"; readonly rect: BoxRect }
  | {
      readonly kind: "dragging";
      readonly source: "shift" | "capture";
      readonly origin: PointerPoint;
      readonly rect: BoxRect | null;
    }
  | { readonly kind: "selecting"; readonly draft: SelectionDraft };

interface PointerActions {
  readonly hover_set: { readonly rect: BoxRect };
  readonly hover_clear: object;
  readonly drag_start: {
    readonly source: "shift" | "capture";
    readonly origin: PointerPoint;
  };
  readonly drag_move: {
    readonly point: PointerPoint;
    readonly threshold: number;
  };
  readonly drag_end: object;
  readonly selection_set: { readonly draft: SelectionDraft };
  readonly selection_clear: object;
  readonly reset: object;
}

export const IDLE_POINTER_PHASE: PointerPhase = { kind: "idle" };

function sameRect(a: BoxRect | null, b: BoxRect | null): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  return (
    a.left === b.left &&
    a.top === b.top &&
    a.width === b.width &&
    a.height === b.height
  );
}

function reduceDragMove(
  state: Extract<PointerPhase, { kind: "dragging" }>,
  point: PointerPoint,
  threshold: number,
): PointerPhase {
  const width = Math.abs(point.x - state.origin.x);
  const height = Math.abs(point.y - state.origin.y);
  if (width < threshold && height < threshold) return state;
  const nextRect: BoxRect = {
    left: Math.min(state.origin.x, point.x),
    top: Math.min(state.origin.y, point.y),
    width,
    height,
  };
  return sameRect(state.rect, nextRect) ? state : { ...state, rect: nextRect };
}

const leavePhase = (
  state: PointerPhase,
  kind: PointerPhase["kind"],
): PointerPhase => (state.kind === kind ? IDLE_POINTER_PHASE : state);

const HANDLERS: ActionHandlers<PointerPhase, PointerActions> = {
  hover_set: (state, { rect }) => {
    if (state.kind === "dragging" || state.kind === "selecting") return state;
    return state.kind === "hover" && sameRect(state.rect, rect)
      ? state
      : { kind: "hover", rect };
  },
  hover_clear: (state) => leavePhase(state, "hover"),
  drag_start: (_state, { source, origin }) => ({
    kind: "dragging",
    source,
    origin,
    rect: null,
  }),
  drag_move: (state, { point, threshold }) =>
    state.kind === "dragging" ? reduceDragMove(state, point, threshold) : state,
  drag_end: (state) => leavePhase(state, "dragging"),
  selection_set: (_state, { draft }) => ({ kind: "selecting", draft }),
  selection_clear: (state) => leavePhase(state, "selecting"),
  reset: (state) => (state.kind === "idle" ? state : IDLE_POINTER_PHASE),
};

export const reducePointerPhase = <K extends keyof PointerActions>(
  state: PointerPhase,
  action: ActionOf<PointerActions, K>,
): PointerPhase => HANDLERS[action.type](state, action);

type PointerStore = ReducerStore<PointerPhase, ActionOf<PointerActions>>;

export const createPointerStore = (
  initial: PointerPhase = IDLE_POINTER_PHASE,
): PointerStore => createReducerStore(initial, reducePointerPhase);

export const usePointerPhase: (store: PointerStore) => PointerPhase =
  useReducerStore;

// ── Tap tracking & selection capture ──

const MIN_REGION_DRAG_PX = 10;
const SCROLL_SLOP_PX = 4;
const SELECTION_SETTLE_MS = 60;
const HOST_PRESS_GRACE_MS = 180;
const DISMISS_SLOP_PX = 8;
const KNOWN_POINTER_TYPES = new Set(["mouse", "touch", "pen"]);

export interface PointerLifecycleOptions {
  readonly store: PointerStore;
  readonly hostElement: HTMLElement;
  readonly ignoreSelectors?: readonly string[];
  readonly commentEnabled: boolean;
  readonly pickMode: boolean;
  readonly captureMode: boolean;
  readonly allowShiftCapture: boolean;
  readonly selectionDisabled: boolean;
  readonly dismissOutsideEnabled: boolean;
  readonly guardClickUntilRef: { readonly current: number };
  readonly hitTestHighlight: (
    clientX: number,
    clientY: number,
  ) => PaintedRange | null;
  readonly onHitHighlight: (kind: "note" | "thread", id: string) => void;
  readonly onDismissOutside: () => void;
  readonly onSelectionCaptured: () => void;
  readonly onPickElement: (
    anchor: Anchor,
    rect: BoxRect,
    meta: { readonly captureCrop: boolean },
  ) => void;
  readonly onPickRegion: (info: {
    readonly anchor: Anchor;
    readonly rect: BoxRect;
    readonly mermaidSource?: string;
  }) => void;
  readonly onExitPick: () => void;
  readonly onExitCapture: () => void;
}

export interface PointerContext {
  readonly readOptions: () => PointerLifecycleOptions;
  readonly store: PointerStore;
  readonly hostElement: HTMLElement;
  readonly reacted: WeakSet<Element>;
}

export const pointOf = (event: {
  readonly clientX: number;
  readonly clientY: number;
}): PointerPoint => ({
  x: event.clientX,
  y: event.clientY,
});
export const distanceBetween = (a: PointerPoint, b: PointerPoint): number =>
  Math.hypot(a.x - b.x, a.y - b.y);
export const isHoverCapable = (pointerType: string): boolean =>
  pointerType !== "touch" && !window.matchMedia("(hover: none)").matches;
export const isRegionDrag = (
  origin: PointerPoint,
  end: PointerPoint,
): boolean => distanceBetween(origin, end) >= MIN_REGION_DRAG_PX;

export function pickElement(
  target: Element,
  opts: PointerLifecycleOptions,
): void {
  const { anchor, rect, captureCrop } = buildElementAnchor(target);
  opts.onPickElement(anchor, rect, { captureCrop });
}

export function pickRegion(
  origin: PointerPoint,
  end: PointerPoint,
  opts: PointerLifecycleOptions,
): void {
  const rect = computeDragBox(origin, end);
  const { anchor, mermaidSource } = buildRegionAnchor(
    rect,
    opts.hostElement,
    opts.ignoreSelectors,
  );
  opts.onPickRegion({ anchor, rect, mermaidSource });
}

export interface PressOrigin extends PointerPoint {
  readonly scrollY: number;
  readonly scrollContainer: HTMLElement | null;
  readonly containerScrollTop: number;
  scrolled: boolean;
}

export function capturePressOrigin(event: PointerEvent): PressOrigin {
  const scrollContainer = findVerticalScrollContainer(
    event.target instanceof Element ? event.target : null,
  );
  return {
    ...pointOf(event),
    scrollY: window.scrollY,
    scrollContainer,
    containerScrollTop: scrollContainer?.scrollTop ?? 0,
    scrolled: false,
  };
}

export const didScrollSince = (origin: PressOrigin): boolean =>
  origin.scrolled ||
  Math.abs(window.scrollY - origin.scrollY) >= SCROLL_SLOP_PX ||
  Math.abs(
    (origin.scrollContainer?.scrollTop ?? 0) - origin.containerScrollTop,
  ) >= SCROLL_SLOP_PX;

interface PressState extends PressOrigin {
  readonly pointerType: string;
  readonly wasDismissEnabled: boolean;
}

const isShielded = (opts: PointerLifecycleOptions): boolean =>
  opts.pickMode || opts.captureMode;
const isStationaryPress = (
  start: PressState | null,
  pt: PointerPoint,
): boolean =>
  start !== null &&
  start.wasDismissEnabled &&
  KNOWN_POINTER_TYPES.has(start.pointerType) &&
  distanceBetween(pt, start) < DISMISS_SLOP_PX &&
  !didScrollSince(start);

export function attachSelectionListeners(ctx: PointerContext): () => void {
  const { readOptions, store, hostElement } = ctx;
  const selectionTimer = createSingleTimer();
  const upTimer = createSingleTimer();
  let hostPressedAt = 0;
  let press: PressState | null = null;

  const isIgnored = (target: EventTarget | null): boolean =>
    target instanceof Node &&
    isIgnoredElement(target, readOptions().ignoreSelectors);
  const clearSelection = (): void => {
    selectionTimer.clear();
    store.dispatch({ type: "selection_clear" });
  };
  const syncSelection = (): boolean => {
    const opts = readOptions();
    const draft =
      opts.selectionDisabled || isShielded(opts)
        ? null
        : readCurrentSelection(
            hostElement,
            isCoarsePointer(),
            opts.ignoreSelectors,
          );
    if (!draft) {
      store.dispatch({ type: "selection_clear" });
      return false;
    }
    store.dispatch({ type: "selection_set", draft });
    opts.onSelectionCaptured();
    return true;
  };
  const onSelectionChange = (): void => {
    const shielded = isShielded(readOptions());
    if (!shielded && hasActiveTextSelection()) {
      selectionTimer.start(syncSelection, SELECTION_SETTLE_MS);
      return;
    }
    if (!shielded && performance.now() - hostPressedAt < HOST_PRESS_GRACE_MS) {
      selectionTimer.start(() => {
        if (!hasActiveTextSelection()) clearSelection();
      }, HOST_PRESS_GRACE_MS);
      return;
    }
    clearSelection();
  };
  const onPointerDown = (event: PointerEvent): void => {
    const opts = readOptions();
    if (opts.selectionDisabled && !opts.dismissOutsideEnabled) return;
    press = null;
    if (event.composedPath().includes(hostElement)) {
      hostPressedAt = performance.now();
      return;
    }
    if (!opts.dismissOutsideEnabled && isIgnored(event.target)) return;
    press = {
      ...capturePressOrigin(event),
      pointerType: event.pointerType,
      wasDismissEnabled: opts.dismissOutsideEnabled,
    };
  };
  const settlePress = (
    start: PressState | null,
    pt: PointerPoint,
    ignored: boolean,
  ): void => {
    const opts = readOptions();
    if (!opts.selectionDisabled && !ignored) {
      if (syncSelection()) return;
      const hit = isShielded(opts) ? null : opts.hitTestHighlight(pt.x, pt.y);
      if (hit) {
        opts.onHitHighlight(hit.itemType, hit.itemId);
        return;
      }
    }
    if (opts.dismissOutsideEnabled && isStationaryPress(start, pt)) {
      opts.onDismissOutside();
    }
  };
  const onPointerUp = (event: PointerEvent): void => {
    const opts = readOptions();
    if (
      (opts.selectionDisabled && !opts.dismissOutsideEnabled) ||
      event.composedPath().includes(hostElement)
    ) {
      return;
    }
    const ignored = isIgnored(event.target);
    if (!opts.dismissOutsideEnabled && ignored) return;
    const start = press;
    press = null;
    if (start?.pointerType === "touch" && didScrollSince(start)) {
      if (!hasActiveTextSelection()) clearSelection();
      return;
    }
    upTimer.start(() => settlePress(start, pointOf(event), ignored), 0);
  };
  const onScroll = (event: Event): void => {
    if (event.composedPath().includes(hostElement)) return;
    if (press) press.scrolled = true;
    if (
      isCoarsePointer() &&
      (!hasActiveTextSelection() || press?.pointerType === "touch")
    ) {
      clearSelection();
    }
  };

  const listeners = new AbortController();
  const { signal } = listeners;
  const capture = { capture: true, signal };
  document.addEventListener("selectionchange", onSelectionChange, { signal });
  document.addEventListener("pointerdown", onPointerDown, capture);
  document.addEventListener("pointerup", onPointerUp, capture);
  document.addEventListener(
    "pointercancel",
    () => {
      press = null;
    },
    capture,
  );
  document.addEventListener("scroll", onScroll, { ...capture, passive: true });
  window.addEventListener(
    "resize",
    () => {
      if (store.getState().kind === "selecting" && !isCoarsePointer()) {
        syncSelection();
      }
    },
    { passive: true, signal },
  );
  return (): void => {
    listeners.abort();
    upTimer.clear();
    selectionTimer.clear();
  };
}
