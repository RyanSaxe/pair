/**
 * Async Shiki syntax-token loader for CodeView. Skips empty blocks, caches
 * results by (theme, language, code), deduplicates concurrent requests, and
 * microtask-batches requests into POST /__pair/api/highlight-batch (chunked at
 * 64 items) without blocking initial DOM rendering.
 */
import { useCallback, useSyncExternalStore } from "react";
import { trackSettling } from "../settling.ts";
import { usePageTheme } from "./useArtifactBridge.ts";

export interface CodeToken {
  content: string;
  color?: string;
  fontStyle?: number;
}

export interface ShikiHighlightState {
  lines: CodeToken[][] | null;
  bg?: string;
  fg?: string;
  diffOverrides?: Record<string, string>;
}

interface HighlightRequestItem {
  code: string;
  language?: string;
  theme: "light" | "dark";
}

interface PendingBatchItem {
  key: string;
  item: HighlightRequestItem;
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

function notifyKeyListeners(key: string): void {
  const listeners = LISTENERS.get(key);
  if (!listeners) return;
  for (const listener of listeners) listener();
}

function parseToken(item: unknown): CodeToken | null {
  if (typeof item !== "object" || item === null) return null;
  const content: unknown = Reflect.get(item, "content");
  if (typeof content !== "string") return null;
  const color: unknown = Reflect.get(item, "color");
  const fontStyle: unknown = Reflect.get(item, "fontStyle");
  return {
    content,
    color: typeof color === "string" ? color : undefined,
    fontStyle: typeof fontStyle === "number" ? fontStyle : undefined,
  };
}

function parseHighlightResponse(raw: unknown): ShikiHighlightState | null {
  if (typeof raw !== "object" || raw === null) return null;
  const rawLines: unknown = Reflect.get(raw, "lines");
  if (!Array.isArray(rawLines)) return null;
  const lines: CodeToken[][] = rawLines.map((line) =>
    Array.isArray(line)
      ? line.flatMap((item) => {
          const tok = parseToken(item);
          return tok ? [tok] : [];
        })
      : [],
  );
  const bg: unknown = Reflect.get(raw, "bg");
  const fg: unknown = Reflect.get(raw, "fg");
  const diff: unknown = Reflect.get(raw, "diffOverrides");
  const diffOverrides: Record<string, string> | undefined =
    typeof diff === "object" && diff !== null && !Array.isArray(diff)
      ? Object.fromEntries(
          Object.entries(diff).filter(
            (entry): entry is [string, string] => typeof entry[1] === "string",
          ),
        )
      : undefined;
  return {
    lines,
    bg: typeof bg === "string" ? bg : undefined,
    fg: typeof fg === "string" ? fg : undefined,
    diffOverrides,
  };
}

function parseBatchResponse(
  raw: unknown,
): Array<ShikiHighlightState | null> | null {
  if (typeof raw !== "object" || raw === null) return null;
  const results: unknown = Reflect.get(raw, "results");
  if (!Array.isArray(results)) return null;
  return results.map((item) => parseHighlightResponse(item));
}

async function sendHighlightBatch(
  entries: ReadonlyArray<PendingBatchItem>,
): Promise<void> {
  try {
    const res = await fetch("/__pair/api/highlight-batch", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ items: entries.map((entry) => entry.item) }),
    });
    const json: unknown = res.ok ? await res.json() : null;
    const results = parseBatchResponse(json);
    for (const [index, entry] of entries.entries()) {
      const parsed = results?.[index] ?? null;
      if (parsed) TOKEN_CACHE.set(entry.key, parsed);
      IN_FLIGHT.delete(entry.key);
      entry.resolve(parsed);
      if (parsed) notifyKeyListeners(entry.key);
    }
  } catch {
    for (const entry of entries) {
      IN_FLIGHT.delete(entry.key);
      entry.resolve(null);
    }
  }
}

function flushBatch(): void {
  flushScheduled = false;
  const entries = pendingQueue.splice(0);
  for (let i = 0; i < entries.length; i += MAX_BATCH_SIZE) {
    void sendHighlightBatch(entries.slice(i, i + MAX_BATCH_SIZE));
  }
}

function requestHighlight(
  key: string,
  item: HighlightRequestItem,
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
      if (isEmpty || TOKEN_CACHE.has(cacheKey)) return (): void => {};
      let listeners = LISTENERS.get(cacheKey);
      if (!listeners) {
        listeners = new Set();
        LISTENERS.set(cacheKey, listeners);
      }
      listeners.add(onStoreChange);
      void trackSettling(requestHighlight(cacheKey, { code, language, theme }));
      return (): void => {
        const current = LISTENERS.get(cacheKey);
        if (!current) return;
        current.delete(onStoreChange);
        if (current.size === 0) LISTENERS.delete(cacheKey);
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
