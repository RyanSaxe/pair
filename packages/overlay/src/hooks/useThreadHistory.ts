import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type RefObject,
} from "react";
import type { ThreadMessage } from "@ryansaxe/pair-protocol/overlay-types";
import { OPTIMISTIC_ID_PREFIX } from "../store/optimisticFeedback.ts";
import { stableItemKey } from "../store/overlayStore.ts";
import type { WorkbenchMessage } from "../workbench/workbenchModel.ts";

function toRecord(raw: unknown): Record<string, unknown> | null {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    return null;
  }
  return Object.fromEntries(Object.entries(raw));
}

const HISTORY_PAGE_LIMIT = 15;
const TOP_LOAD_THRESHOLD_PX = 280;
const INITIAL_ARM_DELAY_MS = 320;
const MAX_CACHED_THREADS = 24;
const EMPTY_MESSAGES: readonly WorkbenchMessage[] = [];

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

interface AnchorSnapshot {
  readonly msgId: string;
  readonly top: number;
}

function captureTopVisibleAnchor(el: HTMLElement): AnchorSnapshot | null {
  const boxTop = el.getBoundingClientRect().top;
  const rows = el.querySelectorAll<HTMLElement>("[data-msg-id]");
  let fallback: AnchorSnapshot | null = null;
  for (const row of rows) {
    const rect = row.getBoundingClientRect();
    const id = row.getAttribute("data-msg-id");
    if (!id || rect.height <= 0) continue;
    if (rect.top >= boxTop - 4) return { msgId: id, top: rect.top };
    if (!fallback && rect.bottom > boxTop + 4) {
      fallback = { msgId: id, top: rect.top };
    }
  }
  return fallback;
}

function restoreTopVisibleAnchor(
  el: HTMLElement,
  anchor: AnchorSnapshot,
): void {
  const target = Array.from(
    el.querySelectorAll<HTMLElement>("[data-msg-id]"),
  ).find((node) => node.getAttribute("data-msg-id") === anchor.msgId);
  if (!target) return;
  const delta = target.getBoundingClientRect().top - anchor.top;
  if (Math.abs(delta) > 0.5 && el.scrollTop + delta >= 0) {
    el.scrollTop += delta;
  }
}

interface HistoryState {
  readonly key: string;
  readonly older: readonly WorkbenchMessage[];
  readonly hasOlder: boolean;
  readonly loading: boolean;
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
  };
}

export interface UseThreadHistoryOptions {
  readonly scrollRef: RefObject<HTMLDivElement | null>;
  readonly apiBase: string;
  readonly threadId: string;
  readonly baseMessages: readonly WorkbenchMessage[];
  readonly hasOlderFromServer: boolean;
  /** Opening message already rendered above the conversation (e.g. Ask heading). */
  readonly excludeMessageId?: string;
}

export interface UseThreadHistoryResult {
  readonly messages: readonly WorkbenchMessage[];
  readonly hasOlder: boolean;
  readonly loadingOlder: boolean;
}

export function useThreadHistory(
  opts: UseThreadHistoryOptions,
): UseThreadHistoryResult {
  const {
    scrollRef,
    apiBase,
    threadId,
    baseMessages,
    hasOlderFromServer,
    excludeMessageId,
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

  // Sync observed tail messages into the LRU cache so a sliding server window
  // never drops messages between older loaded pages and the newest tail.
  useEffect(() => {
    if (!hasOlderFromServer || tailSlice.length === 0) return;
    const persisted = tailSlice.filter(isPersistedMessage);
    if (persisted.length === 0) return;
    const prev = historyCache.get(key);
    const merged = mergeDedupedMessages({
      lists: [prev?.retained ?? [], persisted],
    });
    writeCachedHistory(key, {
      older: prev?.older ?? effective.older,
      retained: merged,
      hasOlder: prev ? prev.hasOlder : effective.hasOlder,
    });
  }, [effective.hasOlder, effective.older, hasOlderFromServer, key, tailSlice]);

  const hasOlder =
    hasOlderFromServer &&
    effective.hasOlder &&
    combined.length > 0 &&
    !combined.some((m) => m.id === baseMessages[0]?.id);

  const pendingAnchorRef = useRef<AnchorSnapshot | null>(null);
  const inflightKeyRef = useRef<string | null>(null);
  const armedKeyRef = useRef<string | null>(null);

  const loadOlder = useCallback(() => {
    if (!hasOlder || effective.loading || inflightKeyRef.current === key) {
      return;
    }
    const oldestId = combined[0]?.id;
    if (!oldestId) return;
    inflightKeyRef.current = key;
    setState((prev) => (prev.key === key ? { ...prev, loading: true } : prev));
    void fetchOlderOverlayMessages({
      apiBase,
      threadId,
      beforeId: oldestId,
    })
      .then((page) => {
        if (inflightKeyRef.current !== key) return;
        inflightKeyRef.current = null;
        const scrollEl = scrollRef.current;
        if (scrollEl) {
          pendingAnchorRef.current = captureTopVisibleAnchor(scrollEl);
        }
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
    scrollRef,
    threadId,
  ]);

  const olderCount = effective.older.length;
  useLayoutEffect(() => {
    const anchor = pendingAnchorRef.current;
    const el = scrollRef.current;
    if (!anchor || !el || olderCount < 0) return;
    pendingAnchorRef.current = null;
    restoreTopVisibleAnchor(el, anchor);
  }, [olderCount, scrollRef]);

  useEffect(() => {
    if (inflightKeyRef.current && inflightKeyRef.current !== key) {
      inflightKeyRef.current = null;
    }
    const timer = window.setTimeout(() => {
      armedKeyRef.current = key;
    }, INITIAL_ARM_DELAY_MS);
    return (): void => window.clearTimeout(timer);
  }, [key]);

  useEffect(() => {
    const el = scrollRef.current;
    if (!el || !hasOlder) return undefined;
    let prevTop = el.scrollTop;
    const maybeLoad = (): void => {
      const curTop = el.scrollTop;
      if (curTop < prevTop - 2) armedKeyRef.current = key;
      prevTop = curTop;
      if (armedKeyRef.current !== key) return;
      if (curTop <= TOP_LOAD_THRESHOLD_PX) loadOlder();
    };
    const armAndCheck = (): void => {
      armedKeyRef.current = key;
      maybeLoad();
    };
    el.addEventListener("scroll", maybeLoad, { passive: true });
    el.addEventListener("wheel", armAndCheck, { passive: true });
    el.addEventListener("touchmove", armAndCheck, { passive: true });
    return (): void => {
      el.removeEventListener("scroll", maybeLoad);
      el.removeEventListener("wheel", armAndCheck);
      el.removeEventListener("touchmove", armAndCheck);
    };
  }, [hasOlder, key, loadOlder, scrollRef]);

  return {
    messages: combined,
    hasOlder,
    loadingOlder: effective.loading,
  };
}

export function isTailMessageAdded(
  prevIds: ReadonlySet<string>,
  messages: readonly { readonly id: string }[],
): boolean {
  const last = messages.at(-1);
  return Boolean(last && !prevIds.has(stableItemKey(last.id)));
}
