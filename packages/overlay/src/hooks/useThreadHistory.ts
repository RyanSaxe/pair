import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import type { ThreadMessage } from "@ryansaxe/pair-protocol/overlay-types";
import { OPTIMISTIC_ID_PREFIX } from "../store/optimisticFeedback.ts";
import { stableItemKey } from "../store/overlayStore.ts";
import type { WorkbenchMessage } from "../workbench/workbenchModel.ts";

const HISTORY_PAGE_LIMIT = 15;
const MAX_CACHED_THREADS = 24;
const EMPTY_MESSAGES: readonly WorkbenchMessage[] = [];

function toRecord(raw: unknown): Record<string, unknown> | null {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    return null;
  }
  return Object.fromEntries(Object.entries(raw));
}

interface CachedThreadHistory {
  readonly older: readonly WorkbenchMessage[];
  readonly retained: readonly WorkbenchMessage[];
  readonly hasOlder: boolean;
}

const historyCache = new Map<string, CachedThreadHistory>();

function cacheKey(apiBase: string, threadId: string): string {
  return `${apiBase}\0${threadId}`;
}

function writeCachedHistory(key: string, entry: CachedThreadHistory): void {
  historyCache.delete(key);
  historyCache.set(key, entry);
  if (historyCache.size > MAX_CACHED_THREADS) {
    const oldest = historyCache.keys().next().value;
    if (typeof oldest === "string") historyCache.delete(oldest);
  }
}

function isThreadMessage(raw: unknown): raw is ThreadMessage {
  const rec = toRecord(raw);
  return (
    rec !== null &&
    typeof rec.id === "string" &&
    (rec.author === "reviewer" || rec.author === "agent") &&
    typeof rec.markdown === "string" &&
    typeof rec.createdAt === "string" &&
    Array.isArray(rec.attachments)
  );
}

async function fetchOlderOverlayMessages(opts: {
  readonly apiBase: string;
  readonly threadId: string;
  readonly beforeId: string;
  readonly limit?: number;
}): Promise<{
  readonly messages: WorkbenchMessage[];
  readonly hasOlder: boolean;
}> {
  const params = new URLSearchParams({
    before: opts.beforeId,
    limit: String(opts.limit ?? HISTORY_PAGE_LIMIT),
    format: "overlay",
  });
  const url = `${opts.apiBase}/threads/${encodeURIComponent(opts.threadId)}/messages?${params.toString()}`;
  const res = await fetch(url, { cache: "no-store" });
  if (!res.ok) throw new Error(`History fetch failed (${res.status})`);
  const rec = toRecord(await res.json());
  const rawList = Array.isArray(rec?.messages) ? rec.messages : [];
  return {
    messages: rawList.filter(isThreadMessage),
    hasOlder: rec?.hasOlder === true,
  };
}

function mergeDedupedMessages(opts: {
  readonly lists: readonly (readonly WorkbenchMessage[])[];
  readonly excludeId?: string;
}): WorkbenchMessage[] {
  const excludeKey = opts.excludeId ? stableItemKey(opts.excludeId) : null;
  const indexByKey = new Map<string, number>();
  const out: WorkbenchMessage[] = [];
  for (const list of opts.lists) {
    for (const msg of list) {
      const msgKey = stableItemKey(msg.id);
      if (excludeKey && msgKey === excludeKey) continue;
      const existingIdx = indexByKey.get(msgKey);
      if (existingIdx !== undefined) {
        out[existingIdx] = msg;
        continue;
      }
      indexByKey.set(msgKey, out.length);
      out.push(msg);
    }
  }
  return out;
}

function isPersistedMessage(msg: WorkbenchMessage): boolean {
  return !msg.id.startsWith(OPTIMISTIC_ID_PREFIX);
}

interface HistoryState {
  readonly key: string;
  readonly older: readonly WorkbenchMessage[];
  readonly hasOlder: boolean;
  readonly loading: boolean;
  readonly prependSeq: number;
}

function initialHistoryState(
  key: string,
  hasOlderFromServer: boolean,
): HistoryState {
  const cached = historyCache.get(key);
  return {
    key,
    older: cached?.older ?? [],
    hasOlder: cached ? cached.hasOlder : hasOlderFromServer,
    loading: false,
    prependSeq: 0,
  };
}

function applyHistoryPage(
  prev: HistoryState,
  opts: {
    readonly key: string;
    readonly page: {
      readonly messages: readonly WorkbenchMessage[];
      readonly hasOlder: boolean;
    };
    readonly excludeMessageId?: string;
  },
): HistoryState {
  if (prev.key !== opts.key) return prev;
  const nextOlder = mergeDedupedMessages({
    lists: [opts.page.messages, prev.older],
  });
  const hitExclude =
    opts.excludeMessageId !== undefined &&
    opts.page.messages.some((m) => m.id === opts.excludeMessageId);
  const nextHasOlder =
    opts.page.hasOlder && opts.page.messages.length > 0 && !hitExclude;
  writeCachedHistory(opts.key, {
    older: nextOlder,
    retained: historyCache.get(opts.key)?.retained ?? [],
    hasOlder: nextHasOlder,
  });
  return {
    key: opts.key,
    older: nextOlder,
    hasOlder: nextHasOlder,
    loading: false,
    prependSeq: prev.prependSeq + 1,
  };
}

export interface UseThreadHistoryOptions {
  readonly apiBase: string;
  readonly threadId: string;
  readonly baseMessages: readonly WorkbenchMessage[];
  readonly hasOlderFromServer: boolean;
  /** Opening message already rendered above the conversation (e.g. Ask heading). */
  readonly excludeMessageId?: string;
  readonly onBeforePrepend?: () => void;
}

export interface UseThreadHistoryResult {
  readonly messages: readonly WorkbenchMessage[];
  readonly hasOlder: boolean;
  readonly loadingOlder: boolean;
  readonly prependSeq: number;
  readonly loadOlder: () => void;
}

/** Pure data hook for paginated thread history; scroll anchoring stays in threadScroll. */
export function useThreadHistory(
  opts: UseThreadHistoryOptions,
): UseThreadHistoryResult {
  const {
    apiBase,
    threadId,
    baseMessages,
    hasOlderFromServer,
    excludeMessageId,
    onBeforePrepend,
  } = opts;
  const key = cacheKey(apiBase, threadId);
  const [state, setState] = useState<HistoryState>(() =>
    initialHistoryState(key, hasOlderFromServer),
  );
  const effective =
    state.key === key ? state : initialHistoryState(key, hasOlderFromServer);
  if (state.key !== key) setState(effective);

  const tailSlice = useMemo(() => {
    if (!hasOlderFromServer || baseMessages.length <= 1) return baseMessages;
    return baseMessages.slice(1);
  }, [baseMessages, hasOlderFromServer]);

  const cachedRetained = historyCache.get(key)?.retained ?? EMPTY_MESSAGES;
  const combined = useMemo(
    () =>
      mergeDedupedMessages({
        lists: [effective.older, cachedRetained, tailSlice],
        excludeId: excludeMessageId,
      }),
    [effective.older, cachedRetained, tailSlice, excludeMessageId],
  );

  useEffect(() => {
    if (!hasOlderFromServer || tailSlice.length === 0) return;
    const persisted = tailSlice.filter(isPersistedMessage);
    if (persisted.length === 0) return;
    const prev = historyCache.get(key);
    writeCachedHistory(key, {
      older: prev?.older ?? effective.older,
      retained: mergeDedupedMessages({
        lists: [prev?.retained ?? [], persisted],
      }),
      hasOlder: prev ? prev.hasOlder : effective.hasOlder,
    });
  }, [effective.hasOlder, effective.older, hasOlderFromServer, key, tailSlice]);

  const hasOlder =
    hasOlderFromServer &&
    effective.hasOlder &&
    combined.length > 0 &&
    !combined.some((m) => m.id === baseMessages[0]?.id);

  const inflightKeyRef = useRef<string | null>(null);
  const beforePrependRef = useRef(onBeforePrepend);
  useLayoutEffect(() => {
    beforePrependRef.current = onBeforePrepend;
  }, [onBeforePrepend]);

  useEffect(() => {
    if (inflightKeyRef.current && inflightKeyRef.current !== key) {
      inflightKeyRef.current = null;
    }
  }, [key]);

  const loadOlder = useCallback(() => {
    if (!hasOlder || effective.loading || inflightKeyRef.current === key) {
      return;
    }
    const oldestId = combined[0]?.id;
    if (!oldestId) return;
    inflightKeyRef.current = key;
    setState((prev) => (prev.key === key ? { ...prev, loading: true } : prev));
    void fetchOlderOverlayMessages({ apiBase, threadId, beforeId: oldestId })
      .then((page) => {
        if (inflightKeyRef.current !== key) return;
        inflightKeyRef.current = null;
        beforePrependRef.current?.();
        setState((prev) =>
          applyHistoryPage(prev, { key, page, excludeMessageId }),
        );
      })
      .catch(() => {
        if (inflightKeyRef.current === key) inflightKeyRef.current = null;
        setState((prev) =>
          prev.key === key ? { ...prev, loading: false } : prev,
        );
      });
  }, [
    apiBase,
    combined,
    effective.loading,
    excludeMessageId,
    hasOlder,
    key,
    threadId,
  ]);

  return {
    messages: combined,
    hasOlder,
    loadingOlder: effective.loading,
    prependSeq: effective.prependSeq,
    loadOlder,
  };
}
