/**
 * Single-owner pointer targeting state machine (`reducePointerPhase`) and
 * external store (`createPointerStore`) owning comment-mode hover, region
 * drag-box, and text-selection phases.
 */
import { useSyncExternalStore } from "react";
import type { BoxRect, SelectionDraft } from "./domTarget.ts";

export interface PointerPoint {
  readonly x: number;
  readonly y: number;
}

export type PointerPhase =
  | { readonly kind: "idle" }
  | { readonly kind: "hover"; readonly rect: BoxRect }
  | {
      readonly kind: "dragging";
      readonly source: "shift" | "capture";
      readonly origin: PointerPoint;
      readonly rect: BoxRect | null;
    }
  | { readonly kind: "selecting"; readonly draft: SelectionDraft };

export type PointerAction =
  | { readonly type: "hover_set"; readonly rect: BoxRect }
  | { readonly type: "hover_clear" }
  | {
      readonly type: "drag_start";
      readonly source: "shift" | "capture";
      readonly origin: PointerPoint;
    }
  | {
      readonly type: "drag_move";
      readonly point: PointerPoint;
      readonly threshold: number;
    }
  | { readonly type: "drag_end" }
  | { readonly type: "selection_set"; readonly draft: SelectionDraft }
  | { readonly type: "selection_clear" }
  | { readonly type: "reset" };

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

function reduceHoverSet(state: PointerPhase, rect: BoxRect): PointerPhase {
  if (state.kind === "dragging" || state.kind === "selecting") return state;
  if (state.kind === "hover" && sameRect(state.rect, rect)) return state;
  return { kind: "hover", rect };
}

function reduceDragAction(
  state: PointerPhase,
  action: Extract<
    PointerAction,
    { type: "drag_start" | "drag_move" | "drag_end" }
  >,
): PointerPhase {
  if (action.type === "drag_start") {
    return {
      kind: "dragging",
      source: action.source,
      origin: action.origin,
      rect: null,
    };
  }
  if (action.type === "drag_move") {
    return state.kind === "dragging"
      ? reduceDragMove(state, action.point, action.threshold)
      : state;
  }
  return state.kind === "dragging" ? IDLE_POINTER_PHASE : state;
}

function reduceSelectionOrReset(
  state: PointerPhase,
  action: Extract<
    PointerAction,
    { type: "selection_set" | "selection_clear" | "reset" }
  >,
): PointerPhase {
  if (action.type === "selection_set") {
    return { kind: "selecting", draft: action.draft };
  }
  if (action.type === "selection_clear") {
    return state.kind === "selecting" ? IDLE_POINTER_PHASE : state;
  }
  return state.kind === "idle" ? state : IDLE_POINTER_PHASE;
}

export function reducePointerPhase(
  state: PointerPhase,
  action: PointerAction,
): PointerPhase {
  if (action.type === "hover_set") return reduceHoverSet(state, action.rect);
  if (action.type === "hover_clear") {
    return state.kind === "hover" ? IDLE_POINTER_PHASE : state;
  }
  if (
    action.type === "drag_start" ||
    action.type === "drag_move" ||
    action.type === "drag_end"
  ) {
    return reduceDragAction(state, action);
  }
  return reduceSelectionOrReset(state, action);
}

export interface PointerStore {
  readonly getState: () => PointerPhase;
  readonly dispatch: (action: PointerAction) => void;
  readonly subscribe: (listener: () => void) => () => void;
}

export function createPointerStore(
  initial: PointerPhase = IDLE_POINTER_PHASE,
): PointerStore {
  let state = initial;
  const listeners = new Set<() => void>();
  return {
    getState: () => state,
    dispatch: (action) => {
      const next = reducePointerPhase(state, action);
      if (next === state) return;
      state = next;
      for (const listener of listeners) listener();
    },
    subscribe: (listener) => {
      listeners.add(listener);
      return (): void => {
        listeners.delete(listener);
      };
    },
  };
}

export function usePointerPhase(store: PointerStore): PointerPhase {
  return useSyncExternalStore(store.subscribe, store.getState, store.getState);
}
