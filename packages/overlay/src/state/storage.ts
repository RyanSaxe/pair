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
