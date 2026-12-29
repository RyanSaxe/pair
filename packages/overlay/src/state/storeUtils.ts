import { useSyncExternalStore } from "react";

/**
 * Safe browser storage helpers shared across overlay state and hooks.
 * All operations guard against SSR and restricted/private storage frames.
 */

type StorageKind = "local" | "session";

function getStorage(kind: StorageKind): Storage | null {
  if (typeof window === "undefined") return null;
  return kind === "local" ? window.localStorage : window.sessionStorage;
}

export function readStorageString(
  kind: StorageKind,
  key: string,
): string | null {
  try {
    return getStorage(kind)?.getItem(key) ?? null;
  } catch {
    return null;
  }
}

export function writeStorageString(
  kind: StorageKind,
  key: string,
  value: string | null,
): void {
  try {
    const store = getStorage(kind);
    if (!store) return;
    if (value === null) store.removeItem(key);
    else store.setItem(key, value);
  } catch {
    // Ignore restricted or quota-exceeded storage frames.
  }
}

export function removeStorageKey(kind: StorageKind, key: string): void {
  writeStorageString(kind, key, null);
}

function parseJson(raw: string | null): unknown {
  if (!raw) return null;
  try {
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

export const readStorageJson = (kind: StorageKind, key: string): unknown =>
  parseJson(readStorageString(kind, key));

export const writeStorageJson = (
  kind: StorageKind,
  key: string,
  value: unknown,
): void => writeStorageString(kind, key, JSON.stringify(value));

export function consumeStorageJson(kind: StorageKind, key: string): unknown {
  const value = readStorageJson(kind, key);
  removeStorageKey(kind, key);
  return value;
}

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

/**
 * Shared relative-age and message timestamp formatters for overlay surfaces.
 */

const MINUTE_MS = 60_000;
const HOUR_MIN = 60;
const DAY_MIN = 24 * HOUR_MIN;

const parseDate = (iso: string): Date | null => {
  const ms = Date.parse(iso);
  return Number.isFinite(ms) ? new Date(ms) : null;
};

export function formatMessageTimestamp(
  iso: string,
  now: Date = new Date(),
): string {
  const date = parseDate(iso);
  if (!date) return "";
  const sameYear = date.getFullYear() === now.getFullYear();
  const sameDay = date.toDateString() === now.toDateString();
  return new Intl.DateTimeFormat(undefined, {
    ...(sameDay ? {} : { month: "short", day: "numeric" }),
    ...(sameYear ? {} : { year: "numeric" }),
    hour: "numeric",
    minute: "2-digit",
  }).format(date);
}

export function formatFullTimestamp(iso: string): string {
  const date = parseDate(iso);
  if (!date) return "";
  return new Intl.DateTimeFormat(undefined, {
    dateStyle: "medium",
    timeStyle: "short",
  }).format(date);
}

/** Whole minutes from `iso` to `nowMs`, or null when `iso` isn't a date. */
function minutesSince(iso: string, nowMs: number): number | null {
  const date = parseDate(iso);
  return date && Math.max(0, Math.floor((nowMs - date.getTime()) / MINUTE_MS));
}

function formatMinutes(mins: number): string {
  if (mins < HOUR_MIN) return `${mins}m`;
  if (mins < DAY_MIN) return `${Math.floor(mins / HOUR_MIN)}h`;
  return `${Math.floor(mins / DAY_MIN)}d`;
}

function formatAge(iso: string, justNow: string): string {
  if (!iso) return "";
  const mins = minutesSince(iso, Date.now());
  return mins ? formatMinutes(mins) : justNow;
}

export const formatShortAge = (iso: string): string =>
  formatAge(iso, "just now");
export const formatCompactAge = (iso: string): string => formatAge(iso, "now");

export function formatRelativeAge(iso: string, nowMs = Date.now()): string {
  const mins = minutesSince(iso, nowMs);
  if (mins === null) return "";
  if (mins < 1) return "just now";
  const months = Math.floor(mins / (30 * DAY_MIN));
  return `${months > 0 ? `${months}mo` : formatMinutes(mins)} ago`;
}

export function formatUpdatedAgo(updatedAt: string, nowMs: number): string {
  const mins = minutesSince(updatedAt, nowMs);
  if (mins === null) return "";
  if (mins < 1) return "Updated just now";
  if (mins < HOUR_MIN) return `Updated ${mins}m ago`;
  const rest = mins % HOUR_MIN;
  const hours = `${Math.floor(mins / HOUR_MIN)}h`;
  return `Updated ${rest > 0 ? `${hours} ${rest}m` : hours} ago`;
}

export function formatQuietDuration(updatedAt: string, nowMs: number): string {
  const mins = minutesSince(updatedAt, nowMs);
  if (mins === null || mins < 1) return "No recent updates";
  if (mins < HOUR_MIN) return `Quiet for ${mins}m`;
  const rest = mins % HOUR_MIN;
  const hours = `${Math.floor(mins / HOUR_MIN)}h`;
  return `Quiet for ${rest > 0 ? `${hours} ${rest}m` : hours}`;
}
