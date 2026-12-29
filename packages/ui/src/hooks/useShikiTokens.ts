/**
 * Async Shiki syntax-token loader for CodeView: caches by (theme, lang, code),
 * deduplicates concurrent requests, and microtask-batches into
 * POST /__pair/api/highlight-batch (chunked at 64 items).
 */
import { useCallback, useSyncExternalStore } from "react";
import { trackSettling } from "../settling.ts";
import { isPlainObject, noopSubscribe } from "./artifactDataStore.ts";
import { usePageTheme } from "./useArtifactBridge.ts";

export interface CodeToken {
  content: string;
  color?: string;
  fontStyle?: number;
}

interface ShikiHighlightState {
  lines: CodeToken[][] | null;
  diffOverrides?: Record<string, string>;
}

interface PendingBatchItem {
  key: string;
  item: { code: string; language?: string; theme: "light" | "dark" };
  resolve: (value: ShikiHighlightState | null) => void;
}

const MAX_BATCH_SIZE = 64;
const EMPTY_HIGHLIGHT: ShikiHighlightState = { lines: [] };
const PENDING_HIGHLIGHT: ShikiHighlightState = { lines: null };
const TOKEN_CACHE = new Map<string, ShikiHighlightState>();
const IN_FLIGHT = new Map<string, Promise<ShikiHighlightState | null>>();
const LISTENERS = new Map<string, Set<() => void>>();
const pendingQueue: PendingBatchItem[] = [];
let flushScheduled = false;

function parseToken(item: unknown): CodeToken | null {
  if (!isPlainObject(item) || typeof item.content !== "string") return null;
  return {
    content: item.content,
    color: typeof item.color === "string" ? item.color : undefined,
    fontStyle: typeof item.fontStyle === "number" ? item.fontStyle : undefined,
  };
}

function parseHighlight(raw: unknown): ShikiHighlightState | null {
  if (!isPlainObject(raw) || !Array.isArray(raw.lines)) return null;
  const lines: CodeToken[][] = raw.lines.map((line) =>
    Array.isArray(line)
      ? line.flatMap((item) => {
          const tok = parseToken(item);
          return tok ? [tok] : [];
        })
      : [],
  );
  const diff = raw.diffOverrides;
  const diffOverrides = isPlainObject(diff)
    ? Object.fromEntries(
        Object.entries(diff).filter(
          (e): e is [string, string] => typeof e[1] === "string",
        ),
      )
    : undefined;
  return { lines, diffOverrides };
}

function settleBatchEntry(
  entry: PendingBatchItem,
  parsed: ShikiHighlightState | null,
): void {
  if (parsed) TOKEN_CACHE.set(entry.key, parsed);
  IN_FLIGHT.delete(entry.key);
  entry.resolve(parsed);
  if (!parsed) return;
  for (const listener of LISTENERS.get(entry.key) ?? []) listener();
}

async function sendBatch(
  entries: ReadonlyArray<PendingBatchItem>,
): Promise<void> {
  try {
    const res = await fetch("/__pair/api/highlight-batch", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ items: entries.map((e) => e.item) }),
    });
    const json: unknown = res.ok ? await res.json() : null;
    const rawResults =
      isPlainObject(json) && Array.isArray(json.results) ? json.results : null;
    for (const [index, entry] of entries.entries()) {
      settleBatchEntry(
        entry,
        rawResults ? parseHighlight(rawResults[index]) : null,
      );
    }
  } catch {
    for (const entry of entries) settleBatchEntry(entry, null);
  }
}

function flushBatch(): void {
  flushScheduled = false;
  const entries = pendingQueue.splice(0);
  for (let i = 0; i < entries.length; i += MAX_BATCH_SIZE) {
    void sendBatch(entries.slice(i, i + MAX_BATCH_SIZE));
  }
}

function requestHighlight(
  key: string,
  item: PendingBatchItem["item"],
): Promise<ShikiHighlightState | null> {
  const cached = TOKEN_CACHE.get(key);
  if (cached) return Promise.resolve(cached);
  const existing = IN_FLIGHT.get(key);
  if (existing) return existing;
  const promise = new Promise<ShikiHighlightState | null>((resolve) => {
    pendingQueue.push({ key, item, resolve });
    if (!flushScheduled) {
      flushScheduled = true;
      queueMicrotask(flushBatch);
    }
  });
  IN_FLIGHT.set(key, promise);
  return promise;
}

export function useShikiTokens(
  code: string,
  language?: string,
): ShikiHighlightState {
  const theme = usePageTheme();
  const isEmpty = !code || code.trim().length === 0;
  const cacheKey = `${theme}:${language ?? "text"}:${code}`;

  const subscribe = useCallback(
    (onStoreChange: () => void): (() => void) => {
      if (isEmpty || TOKEN_CACHE.has(cacheKey)) return noopSubscribe();
      let set = LISTENERS.get(cacheKey);
      if (!set) {
        set = new Set();
        LISTENERS.set(cacheKey, set);
      }
      set.add(onStoreChange);
      void trackSettling(requestHighlight(cacheKey, { code, language, theme }));
      return (): void => {
        const cur = LISTENERS.get(cacheKey);
        if (!cur) return;
        cur.delete(onStoreChange);
        if (cur.size === 0) LISTENERS.delete(cacheKey);
      };
    },
    [cacheKey, code, isEmpty, language, theme],
  );

  const getSnapshot = useCallback(
    (): ShikiHighlightState =>
      isEmpty
        ? EMPTY_HIGHLIGHT
        : (TOKEN_CACHE.get(cacheKey) ?? PENDING_HIGHLIGHT),
    [cacheKey, isEmpty],
  );
  const getServerSnapshot = useCallback(
    (): ShikiHighlightState => (isEmpty ? EMPTY_HIGHLIGHT : PENDING_HIGHLIGHT),
    [isEmpty],
  );

  return useSyncExternalStore(subscribe, getSnapshot, getServerSnapshot);
}
