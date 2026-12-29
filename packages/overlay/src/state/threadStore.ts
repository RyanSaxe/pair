/**
 * Single-owner ThreadStore keyed by `(targetId, threadId)`:
 *  - Stable item keys & optimistic-to-server ID aliasing (Popover + Workbench)
 *  - Optimistic feedback & sent-state overlays
 *  - Paginated thread message history
 */
import { useCallback, useMemo, useSyncExternalStore } from "react";
import type {
  Attachment,
  FeedbackState,
  Note,
  Thread,
  ThreadMessage,
} from "@ryansaxe/pair-protocol/overlay-types";
import { toRecord } from "../lib/decode.ts";
import { OPTIMISTIC_ID_PREFIX } from "./runStatus.ts";
import { createListenerSet } from "./storeUtils.ts";

export type ThreadStoreMessage = ThreadMessage & { readonly ack?: boolean };

export interface PendingThreadReply {
  readonly id: string;
  readonly clientRequestId?: string;
  readonly targetId: string;
  readonly threadId: string;
  readonly text: string;
  readonly selectedOptionId?: string;
  readonly attachments?: readonly Attachment[];
  readonly status: "sending" | "failed";
  readonly createdAt: string;
}

const threadStoreKey = (targetId: string, threadId: string): string =>
  `${targetId}\0${threadId}`;

// ── Optimistic IDs & stable item key aliasing ──

let optimisticSeq = 0;

export function nextOptimisticId(prefix: "note" | "thread" | "msg"): string {
  optimisticSeq += 1;
  return `${OPTIMISTIC_ID_PREFIX}${prefix}-${optimisticSeq}`;
}

const stableItemKeys = new Map<string, string>();
const resolvedItemIds = new Map<string, string>();

export function stableItemKey(id: string): string {
  const existing = stableItemKeys.get(id);
  if (existing) return existing;
  stableItemKeys.set(id, id);
  return id;
}

export const resolveAliasedId = (id: string): string =>
  resolvedItemIds.get(id) ?? id;

export function aliasItemKey(fromId: string, toId: string): void {
  resolvedItemIds.set(fromId, toId);
  if (!stableItemKeys.has(toId)) {
    stableItemKeys.set(toId, stableItemKey(fromId));
  }
}

function reconcileOptimisticList<T extends { readonly id: string }>(
  lists: {
    readonly prev: readonly T[];
    readonly next: readonly T[];
    readonly pending: readonly T[];
  },
  isMatch: (opt: T, incoming: T) => boolean,
  onMatch?: (opt: T, match: T) => void,
): void {
  const prevIds = new Set(lists.prev.map((item) => item.id));
  const incoming = lists.next.filter((item) => !prevIds.has(item.id));
  if (incoming.length === 0) return;
  const used = new Set<string>();
  const optItems = [
    ...lists.prev.filter((item) => item.id.startsWith(OPTIMISTIC_ID_PREFIX)),
    ...lists.pending,
  ];
  for (const opt of optItems) {
    if (resolvedItemIds.has(opt.id)) continue;
    const match = incoming.find((it) => !used.has(it.id) && isMatch(opt, it));
    if (match) {
      used.add(match.id);
      aliasItemKey(opt.id, match.id);
      onMatch?.(opt, match);
    }
  }
}

const sameAuthorText = (a: ThreadMessage, b: ThreadMessage): boolean =>
  a.author === b.author && a.markdown === b.markdown;

export function reconcileOptimisticAliases(
  prev: FeedbackState,
  next: FeedbackState,
  pending: OptimisticFeedbackState,
): void {
  reconcileOptimisticList(
    { prev: prev.notes, next: next.notes, pending: pending.notes },
    (opt, item) =>
      item.text === opt.text && item.anchor.kind === opt.anchor.kind,
  );
  reconcileOptimisticList(
    { prev: prev.threads, next: next.threads, pending: pending.threads },
    (opt, item) =>
      item.anchor.kind === opt.anchor.kind &&
      item.messages[0]?.markdown === opt.messages[0]?.markdown,
    (opt, match) =>
      reconcileOptimisticList(
        { prev: [], next: match.messages, pending: opt.messages },
        sameAuthorText,
      ),
  );
}

// ── Cross-target optimistic reply aliasing ──

const DELIVERED_WINDOW_MS = 15_000;
const recentSentReplies = new Map<string, PendingThreadReply>();

function matchesDeliveredReply(
  msg: ThreadStoreMessage,
  entry: PendingThreadReply,
): boolean {
  if (msg.author !== "reviewer" || msg.markdown.trim() !== entry.text.trim()) {
    return false;
  }
  const gapMs = Date.parse(msg.createdAt) - Date.parse(entry.createdAt);
  return Number.isNaN(gapMs) || Math.abs(gapMs) <= DELIVERED_WINDOW_MS;
}

function rememberPendingReplies(pending: readonly PendingThreadReply[]): void {
  for (const entry of pending) {
    if (entry.status === "sending") recentSentReplies.set(entry.id, entry);
  }
  while (recentSentReplies.size > 16) {
    const oldest = recentSentReplies.keys().next().value;
    if (oldest) recentSentReplies.delete(oldest);
  }
}

/** Keeps optimistic and echoed reply identities aligned so arrival motion does not replay. */
export function reconcileDeliveredReplyAliases(opts: {
  readonly targetId: string;
  readonly threadId: string;
  readonly messages: readonly ThreadStoreMessage[];
  readonly pending: readonly PendingThreadReply[];
}): readonly PendingThreadReply[] {
  rememberPendingReplies(opts.pending);
  const tail = opts.messages.slice(-4);
  if (tail.length > 0) {
    const claimed = new Set<string>();
    for (const entry of recentSentReplies.values()) {
      if (
        entry.targetId !== opts.targetId ||
        entry.threadId !== opts.threadId
      ) {
        continue;
      }
      const existing = resolveAliasedId(entry.id);
      if (existing !== entry.id) {
        claimed.add(existing);
        continue;
      }
      const match = tail.find(
        (msg) => !claimed.has(msg.id) && matchesDeliveredReply(msg, entry),
      );
      if (match) {
        claimed.add(match.id);
        aliasItemKey(entry.id, match.id);
      }
    }
  }
  return opts.pending.filter((entry) => {
    const aliased = resolveAliasedId(entry.id);
    return !(
      entry.status === "sending" &&
      aliased !== entry.id &&
      opts.messages.some((msg) => msg.id === aliased)
    );
  });
}

// ── Optimistic feedback overlays ──

interface OptimisticNotePatch {
  readonly text: string;
  readonly attachments: Attachment[];
  readonly draft?: boolean;
}

export interface OptimisticFeedbackState {
  readonly notes: readonly Note[];
  readonly notePatches: ReadonlyMap<string, OptimisticNotePatch>;
  readonly threads: readonly Thread[];
}

export interface OptimisticSentSnapshot {
  readonly lastEventId: number;
  readonly submissionCount: number;
  readonly sentNoteIds: ReadonlySet<string>;
  readonly sentThreadUpdatedAt: ReadonlyMap<string, string>;
  readonly sentInputs: Readonly<Record<string, unknown>>;
}

export const EMPTY_OPTIMISTIC: OptimisticFeedbackState = {
  notes: [],
  notePatches: new Map(),
  threads: [],
};

function appendUnresolved<T extends { readonly id: string }>(
  base: readonly T[],
  pending: readonly T[],
): T[] {
  const ids = new Set(base.map((item) => item.id));
  return [
    ...base,
    ...pending.filter(
      (item) => !ids.has(item.id) && !ids.has(resolveAliasedId(item.id)),
    ),
  ];
}

export function mergeResolvedOptimisticThread(
  optThreads: readonly Thread[],
  tempId: string,
  saved: Thread | undefined,
): Thread | undefined {
  const existingOpt = optThreads.find((t) => t.id === tempId);
  return saved && existingOpt
    ? {
        ...saved,
        resolved: existingOpt.resolved,
        includeInReview: existingOpt.includeInReview,
      }
    : saved;
}

export function remapPendingReplyThreadId(
  replies: readonly PendingThreadReply[],
  fromId: string,
  toId: string,
): readonly PendingThreadReply[] {
  return replies.some((entry) => entry.threadId === fromId)
    ? replies.map((entry) =>
        entry.threadId === fromId ? { ...entry, threadId: toId } : entry,
      )
    : replies;
}

export function dropPendingRepliesForThread(
  replies: readonly PendingThreadReply[],
  threadId: string,
): readonly PendingThreadReply[] {
  const remaining = replies.filter((entry) => entry.threadId !== threadId);
  return remaining.length === replies.length ? replies : remaining;
}

export function applyOptimisticFeedback(
  base: FeedbackState,
  opt: OptimisticFeedbackState,
): FeedbackState {
  if (!opt.notes.length && !opt.notePatches.size && !opt.threads.length) {
    return base;
  }
  const patchedNotes = base.notes.map((note) => {
    const patch = opt.notePatches.get(note.id);
    return patch ? { ...note, draft: false, ...patch } : note;
  });
  return {
    ...base,
    notes: appendUnresolved(patchedNotes, opt.notes),
    threads: appendUnresolved(base.threads, opt.threads),
  };
}

export function applyOptimisticSentState(
  feedback: FeedbackState,
  snapshot: OptimisticSentSnapshot | null,
  manualIncludes: ReadonlySet<string>,
): FeedbackState {
  const pendingSend =
    snapshot &&
    feedback.lastEventId <= snapshot.lastEventId &&
    feedback.submissions.length <= snapshot.submissionCount
      ? snapshot
      : null;
  const threads = feedback.threads.map((thread) => {
    if (!thread.includeInReview || manualIncludes.has(thread.id)) return thread;
    const lastSub = feedback.submissions.findLast((s) =>
      s.threadIds.includes(thread.id),
    );
    const alreadySent =
      snapshot?.sentThreadUpdatedAt.get(thread.id) === thread.updatedAt ||
      (lastSub !== undefined && lastSub.createdAt >= thread.updatedAt);
    return alreadySent ? { ...thread, includeInReview: false } : thread;
  });
  if (!pendingSend) return { ...feedback, threads };
  return {
    ...feedback,
    threads,
    notes: feedback.notes.map((n) =>
      pendingSend.sentNoteIds.has(n.id) && !n.submittedIn
        ? { ...n, submittedIn: "__optimistic__" }
        : n,
    ),
    submissions: [
      ...feedback.submissions,
      {
        id: "__optimistic__",
        eventId: String(pendingSend.lastEventId),
        summary: "",
        noteIds: Array.from(pendingSend.sentNoteIds),
        threadIds: Array.from(pendingSend.sentThreadUpdatedAt.keys()),
        inputs: { ...pendingSend.sentInputs },
        createdAt: new Date().toISOString(),
      },
    ],
  };
}

// ── Paginated thread history store (keyed by targetId + threadId) ──

const HISTORY_PAGE_LIMIT = 30;
const MAX_CACHED_THREADS = 24;

interface ThreadHistoryRecord {
  readonly older: readonly ThreadStoreMessage[];
  readonly retained: readonly ThreadStoreMessage[];
  readonly hasOlder: boolean | null;
  readonly loading: boolean;
  readonly failed: boolean;
}

const EMPTY_HISTORY: ThreadHistoryRecord = {
  older: [],
  retained: [],
  hasOlder: null,
  loading: false,
  failed: false,
};

const historyRecords = new Map<string, ThreadHistoryRecord>();
const historyListeners = createListenerSet();

const readHistoryRecord = (key: string): ThreadHistoryRecord =>
  historyRecords.get(key) ?? EMPTY_HISTORY;

function writeHistoryRecord(key: string, entry: ThreadHistoryRecord): void {
  historyRecords.delete(key);
  historyRecords.set(key, entry);
  if (historyRecords.size > MAX_CACHED_THREADS) {
    const oldest = historyRecords.keys().next().value;
    if (typeof oldest === "string") historyRecords.delete(oldest);
  }
  historyListeners.emit();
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

function mergeDedupedMessages(
  lists: readonly (readonly ThreadStoreMessage[])[],
  excludeId?: string,
): ThreadStoreMessage[] {
  const excludeKey = excludeId ? stableItemKey(excludeId) : null;
  const indexByKey = new Map<string, number>();
  const out: ThreadStoreMessage[] = [];
  for (const list of lists) {
    for (const msg of list) {
      const msgKey = stableItemKey(msg.id);
      if (excludeKey && msgKey === excludeKey) continue;
      const existingIdx = indexByKey.get(msgKey);
      if (existingIdx === undefined) {
        indexByKey.set(msgKey, out.length);
        out.push(msg);
      } else {
        out[existingIdx] = msg;
      }
    }
  }
  return out;
}

function loadOlderThreadMessages(opts: {
  readonly apiBase: string;
  readonly targetId: string;
  readonly threadId: string;
  readonly beforeId: string;
  readonly tailMessages: readonly ThreadStoreMessage[];
  readonly excludeMessageId?: string;
}): void {
  const key = threadStoreKey(opts.targetId, opts.threadId);
  const current = readHistoryRecord(key);
  if (current.loading) return;
  const persistedTail = opts.tailMessages.filter(
    (m) => !m.id.startsWith(OPTIMISTIC_ID_PREFIX),
  );
  writeHistoryRecord(key, {
    ...current,
    retained: persistedTail.length
      ? mergeDedupedMessages([current.retained, persistedTail])
      : current.retained,
    loading: true,
    failed: false,
  });
  const params = new URLSearchParams({
    before: opts.beforeId,
    limit: String(HISTORY_PAGE_LIMIT),
    format: "overlay",
  });
  void fetch(
    `${opts.apiBase}/threads/${encodeURIComponent(opts.threadId)}/messages?${params.toString()}`,
    { cache: "no-store" },
  )
    .then(async (res) => {
      if (!res.ok) throw new Error(`History fetch failed (${res.status})`);
      const rec = toRecord(await res.json());
      const messages = (
        Array.isArray(rec?.messages) ? rec.messages : []
      ).filter(isThreadMessage);
      const latest = readHistoryRecord(key);
      const hitExclude =
        opts.excludeMessageId !== undefined &&
        messages.some((m) => m.id === opts.excludeMessageId);
      writeHistoryRecord(key, {
        older: mergeDedupedMessages([messages, latest.older]),
        retained: latest.retained,
        hasOlder: rec?.hasOlder === true && messages.length > 0 && !hitExclude,
        loading: false,
        failed: false,
      });
    })
    .catch(() => {
      writeHistoryRecord(key, {
        ...readHistoryRecord(key),
        loading: false,
        failed: true,
      });
    });
}

export interface ThreadHistoryView {
  readonly messages: readonly ThreadStoreMessage[];
  readonly hasOlder: boolean;
  readonly loadingOlder: boolean;
  readonly loadFailed: boolean;
  readonly loadOlder: () => void;
}

export function useThreadHistoryState(opts: {
  readonly apiBase: string;
  readonly targetId: string;
  readonly threadId: string;
  readonly baseMessages: readonly ThreadStoreMessage[];
  readonly hasOlderFromServer: boolean;
  readonly excludeMessageId?: string;
}): ThreadHistoryView {
  const {
    apiBase,
    targetId,
    threadId,
    baseMessages,
    hasOlderFromServer,
    excludeMessageId,
  } = opts;
  const key = threadStoreKey(targetId, threadId);
  const record = useSyncExternalStore(
    historyListeners.subscribe,
    () => readHistoryRecord(key),
    () => EMPTY_HISTORY,
  );
  const tailSlice = useMemo(
    () =>
      hasOlderFromServer && baseMessages.length > 1
        ? baseMessages.slice(1)
        : baseMessages,
    [baseMessages, hasOlderFromServer],
  );
  const effectiveHasOlder =
    record.hasOlder === null ? hasOlderFromServer : record.hasOlder;
  const messages = useMemo(
    () =>
      mergeDedupedMessages(
        [
          ...(effectiveHasOlder || !hasOlderFromServer || !baseMessages[0]
            ? []
            : [[baseMessages[0]]]),
          record.older,
          record.retained,
          tailSlice,
        ],
        excludeMessageId,
      ),
    [
      baseMessages,
      effectiveHasOlder,
      excludeMessageId,
      hasOlderFromServer,
      record.older,
      record.retained,
      tailSlice,
    ],
  );
  const hasOlder =
    hasOlderFromServer &&
    effectiveHasOlder &&
    messages.length > 0 &&
    !messages.some((m) => m.id === baseMessages[0]?.id);
  const oldestId = messages[0]?.id;
  const loadOlder = useCallback(() => {
    if (!hasOlder || record.loading || !oldestId || !threadId) return;
    loadOlderThreadMessages({
      apiBase,
      targetId,
      threadId,
      beforeId: oldestId,
      tailMessages: tailSlice,
      excludeMessageId,
    });
  }, [
    apiBase,
    excludeMessageId,
    hasOlder,
    oldestId,
    record.loading,
    tailSlice,
    targetId,
    threadId,
  ]);
  return {
    messages,
    hasOlder,
    loadingOlder: record.loading,
    loadFailed: record.failed,
    loadOlder,
  };
}
