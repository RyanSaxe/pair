/**
 * Single-owner undo toast store consolidating all three undo toast machines:
 *  - Note delete undo (`note-delete` scope)
 *  - Thread resolve undo (`inbox` scope)
 *  - Hub archive / bulk archive undo (`hubs` scope)
 */
import { useSyncExternalStore } from "react";
import { createListenerSet } from "./storeUtils.ts";

type UndoToastScope = "inbox" | "hubs" | "note-delete";

interface UndoToastItem {
  readonly id: string;
  readonly scope: UndoToastScope;
  readonly label: string;
  readonly durationMs?: number;
  readonly noteDelete?: {
    readonly noteId: string;
    readonly noteNumber: number;
  };
  readonly onUndo: () => void;
  readonly onExpire?: () => void;
}

type UndoStoreSnapshot = Readonly<Record<UndoToastScope, UndoToastItem | null>>;

const DEFAULT_UNDO_DURATION_MS = 4500;

const listeners = createListenerSet();
const timers: Partial<Record<UndoToastScope, ReturnType<typeof setTimeout>>> =
  {};
let snapshot: UndoStoreSnapshot = {
  inbox: null,
  hubs: null,
  "note-delete": null,
};

function clearScopeTimer(scope: UndoToastScope): void {
  const timer = timers[scope];
  if (timer !== undefined) {
    clearTimeout(timer);
    delete timers[scope];
  }
}

function setScopeItem(scope: UndoToastScope, item: UndoToastItem | null): void {
  if (snapshot[scope] === item) return;
  snapshot = { ...snapshot, [scope]: item };
  listeners.emit();
}

export function pushUndoToast(entry: UndoToastItem): void {
  const { scope, durationMs = DEFAULT_UNDO_DURATION_MS } = entry;
  clearScopeTimer(scope);
  setScopeItem(scope, entry);
  if (durationMs > 0) {
    timers[scope] = setTimeout(() => {
      delete timers[scope];
      if (snapshot[scope]?.id !== entry.id) return;
      setScopeItem(scope, null);
      entry.onExpire?.();
    }, durationMs);
  }
}

export function clearUndoScope(scope: UndoToastScope): void {
  clearScopeTimer(scope);
  setScopeItem(scope, null);
}

export function readActiveUndoToast(
  scope: UndoToastScope,
): UndoToastItem | null {
  return snapshot[scope];
}

export function triggerUndoToast(scope: UndoToastScope): boolean {
  const active = snapshot[scope];
  if (!active) return false;
  clearScopeTimer(scope);
  setScopeItem(scope, null);
  active.onUndo();
  return true;
}

export function useUndoToast(scope: UndoToastScope): UndoToastItem | null {
  return useSyncExternalStore(
    listeners.subscribe,
    () => snapshot[scope],
    () => snapshot[scope],
  );
}

export const useNoteDeleteUndoToast = (): {
  readonly noteId: string;
  readonly noteNumber: number;
} | null => useUndoToast("note-delete")?.noteDelete ?? null;
