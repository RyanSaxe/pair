/**
 * Locally pending notes, threads, and replies: optimistic ids, their aliases
 * to server ids, and merging them over server feedback until it catches up.
 */
import type {
  Attachment,
  FeedbackState,
  Note,
  Thread,
  ThreadMessage,
} from "@ryansaxe/pair-protocol/overlay-types";

export const OPTIMISTIC_ID_PREFIX = "opt-";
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
    }
  }
}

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
  );
  const prevById = new Map(prev.threads.map((t) => [t.id, t]));
  for (const nextThread of next.threads) {
    reconcileOptimisticList(
      {
        prev: prevById.get(nextThread.id)?.messages ?? [],
        next: nextThread.messages,
        pending: pending.threadMessages.get(nextThread.id) ?? [],
      },
      (opt, m) => m.author === opt.author && m.markdown === opt.markdown,
    );
  }
}

interface OptimisticNotePatch {
  readonly text: string;
  readonly attachments: Attachment[];
  readonly draft?: boolean;
}

export interface OptimisticFeedbackState {
  readonly notes: readonly Note[];
  readonly notePatches: ReadonlyMap<string, OptimisticNotePatch>;
  readonly threads: readonly Thread[];
  readonly threadMessages: ReadonlyMap<string, readonly ThreadMessage[]>;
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
  threadMessages: new Map(),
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

export function applyOptimisticFeedback(
  base: FeedbackState,
  opt: OptimisticFeedbackState,
): FeedbackState {
  if (
    opt.notes.length === 0 &&
    opt.notePatches.size === 0 &&
    opt.threads.length === 0 &&
    opt.threadMessages.size === 0
  ) {
    return base;
  }
  const patchedNotes = base.notes.map((note) => {
    const patch = opt.notePatches.get(note.id);
    return patch ? { ...note, draft: false, ...patch } : note;
  });
  const withReplies = base.threads.map((thread) => {
    const pending = opt.threadMessages.get(thread.id);
    if (!pending || pending.length === 0) return thread;
    const messages = appendUnresolved(thread.messages, pending);
    return messages.length > thread.messages.length
      ? { ...thread, messages }
      : thread;
  });
  return {
    ...base,
    notes: appendUnresolved(patchedNotes, opt.notes),
    threads: appendUnresolved(withReplies, opt.threads),
  };
}

function isThreadSubmittedWithoutNewActivity(
  thread: Thread,
  submissions: FeedbackState["submissions"],
): boolean {
  const last = submissions.findLast((s) => s.threadIds.includes(thread.id));
  return last !== undefined && last.createdAt >= thread.updatedAt;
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
    const alreadySent =
      snapshot?.sentThreadUpdatedAt.get(thread.id) === thread.updatedAt ||
      isThreadSubmittedWithoutNewActivity(thread, feedback.submissions);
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
