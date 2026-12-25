/** Single-owner external store for overlay state, and the hooks that read it. */
import { createContext, useContext, useSyncExternalStore } from "react";
import type { OverlayConfig } from "@ryansaxe/pair-protocol/overlay-types";
import { reduceOverlayState } from "./overlayReducer.ts";
import {
  createInitialOverlayState,
  type OverlayPatchFields,
  type OverlayState,
  type OverlayStoreAction,
} from "./overlayState.ts";
import type { OverlaySurface } from "./surfaceMachine.ts";

export {
  aliasItemKey,
  nextOptimisticId,
  OPTIMISTIC_ID_PREFIX,
  reconcileOptimisticAliases,
  resolveAliasedId,
  stableItemKey,
} from "./optimisticFeedback.ts";
export type { OverlayState, RawBanner } from "./overlayState.ts";
export * from "./surfaceMachine.ts";

export interface OverlayStore {
  readonly getState: () => OverlayState;
  readonly dispatch: (action: OverlayStoreAction) => void;
  readonly patch: (values: OverlayPatchFields) => void;
  readonly setSurface: (next: OverlaySurface) => void;
  readonly subscribe: (listener: () => void) => () => void;
}

export function createOverlayStore(config: OverlayConfig): OverlayStore {
  let state = createInitialOverlayState(config);
  const listeners = new Set<() => void>();
  const dispatch = (action: OverlayStoreAction): void => {
    const next = reduceOverlayState(state, action);
    if (next === state) return;
    state = next;
    for (const listener of listeners) listener();
  };
  return {
    getState: () => state,
    dispatch,
    patch: (values) => dispatch({ type: "patch", values }),
    setSurface: (next) => dispatch({ type: "set_surface", next }),
    subscribe: (listener) => {
      listeners.add(listener);
      return (): void => {
        listeners.delete(listener);
      };
    },
  };
}

export const OverlayStoreContext = createContext<OverlayStore | null>(null);

export function useOverlayStore(): OverlayState {
  const store = useContext(OverlayStoreContext);
  if (!store) {
    throw new Error("OverlayStoreContext is missing above this component.");
  }
  return useSyncExternalStore(store.subscribe, store.getState, store.getState);
}
