/**
 * Single-owner pointer targeting state machine (`reducePointerPhase`) and
 * external store (`createPointerStore`) owning comment-mode hover, region
 * drag-box, and text-selection phases.
 */
import {
  createReducerStore,
  useReducerStore,
  type ActionHandlers,
  type ActionOf,
  type ReducerStore,
} from "../state/reducerStore.ts";
import type { BoxRect, SelectionDraft } from "./domTarget.ts";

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
