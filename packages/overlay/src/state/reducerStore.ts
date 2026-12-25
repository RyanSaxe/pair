/**
 * Listener set, typed action-handler reducer, and `useSyncExternalStore`-ready
 * reducer store shared by every single-owner overlay state machine.
 */
import { useSyncExternalStore } from "react";

interface ListenerSet {
  readonly emit: () => void;
  readonly subscribe: (listener: () => void) => () => void;
  readonly size: () => number;
}

export function createListenerSet(): ListenerSet {
  const listeners = new Set<() => void>();
  return {
    emit: () => {
      for (const listener of listeners) listener();
    },
    subscribe: (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    size: () => listeners.size,
  };
}

/** Actions described by a `{ type: payload }` map. */
export type ActionOf<M, K extends keyof M = keyof M> = {
  [P in K]: { readonly type: P } & M[P];
}[K];

export type ActionHandlers<S, M> = {
  readonly [P in keyof M]: (state: S, action: ActionOf<M, P>) => S;
};

export interface ReducerStore<S, A> {
  readonly getState: () => S;
  readonly dispatch: (action: A) => void;
  readonly subscribe: (listener: () => void) => () => void;
}

export function createReducerStore<S, A>(
  initial: S,
  reduce: (state: S, action: A) => S,
  onChange?: (next: S, prev: S) => void,
): ReducerStore<S, A> {
  let state = initial;
  const listeners = createListenerSet();
  return {
    getState: () => state,
    dispatch: (action) => {
      const prev = state;
      const next = reduce(prev, action);
      if (next === prev) return;
      state = next;
      onChange?.(next, prev);
      listeners.emit();
    },
    subscribe: listeners.subscribe,
  };
}

export const useReducerStore = <S, A>(store: ReducerStore<S, A>): S =>
  useSyncExternalStore(store.subscribe, store.getState, store.getState);
