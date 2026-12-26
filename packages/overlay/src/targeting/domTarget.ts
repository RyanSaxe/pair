import type { Anchor } from "@ryansaxe/pair-protocol/overlay-types";
import {
  captureTextAnchor,
  clipRectToAncestors,
  computeStableSelector,
  type TextAnchor,
} from "../anchors.ts";
import {
  findScrollableAncestor,
  isIgnoredElement,
  pageAncestors,
  isExternalRecord,
} from "../lib/dom.ts";
import { readViewportSize } from "../viewport.ts";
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

export function computeDragBox(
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

export function buildElementAnchor(target: Element): {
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

export function buildRegionAnchor(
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

export function readCurrentSelection(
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

export type PointerStore = ReducerStore<PointerPhase, ActionOf<PointerActions>>;

export const createPointerStore = (
  initial: PointerPhase = IDLE_POINTER_PHASE,
): PointerStore => createReducerStore(initial, reducePointerPhase);

export const usePointerPhase: (store: PointerStore) => PointerPhase =
  useReducerStore;
