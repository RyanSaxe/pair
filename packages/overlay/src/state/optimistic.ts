/**
 * Pure optimistic overlay queue for instant Enter-send responsiveness on high-
 * latency connections: layers pending notes, note edits, Ask threads, and
 * thread replies onto server FeedbackState and deduplicates them cleanly once
 * the HTTP response or SSE snapshot arrives.
 */
import type {
  Attachment,
  FeedbackState,
  Note,
  Thread,
  ThreadMessage,
} from "@ryansaxe/pair-protocol/overlay-types";

export interface OptimisticNotePatch {
  text: string;
  attachments: Attachment[];
  draft?: boolean;
}

export interface OptimisticFeedbackState {
  notes: readonly Note[];
  notePatches: ReadonlyMap<string, OptimisticNotePatch>;
  threads: readonly Thread[];
  threadMessages: ReadonlyMap<string, readonly ThreadMessage[]>;
}

export const EMPTY_OPTIMISTIC: OptimisticFeedbackState = {
  notes: [],
  notePatches: new Map(),
  threads: [],
  threadMessages: new Map(),
};

let optimisticSeq = 0;

export const OPTIMISTIC_ID_PREFIX = "opt-";

export function nextOptimisticId(prefix: "note" | "thread" | "msg"): string {
  optimisticSeq += 1;
  return `${OPTIMISTIC_ID_PREFIX}${prefix}-${optimisticSeq}`;
}

function mergeNotesWithOptimistic(
  serverNotes: readonly Note[],
  opt: OptimisticFeedbackState,
  resolveId: (id: string) => string,
): Note[] {
  const patched = serverNotes.map((note) => {
    const patch = opt.notePatches.get(note.id);
    if (!patch) return note;
    return {
      ...note,
      text: patch.text,
      attachments: patch.attachments,
      draft: patch.draft ?? false,
    };
  });
  if (opt.notes.length === 0) return patched;
  const existingIds = new Set(patched.map((n) => n.id));
  const extra = opt.notes.filter(
    (n) => !existingIds.has(n.id) && !existingIds.has(resolveId(n.id)),
  );
  return extra.length > 0 ? [...patched, ...extra] : patched;
}

function mergeThreadsWithOptimistic(
  serverThreads: readonly Thread[],
  opt: OptimisticFeedbackState,
  resolveId: (id: string) => string,
): Thread[] {
  const withReplies = serverThreads.map((thread) => {
    const pending = opt.threadMessages.get(thread.id);
    if (!pending || pending.length === 0) return thread;
    const existingIds = new Set(thread.messages.map((m) => m.id));
    const extra = pending.filter(
      (m) => !existingIds.has(m.id) && !existingIds.has(resolveId(m.id)),
    );
    return extra.length > 0
      ? { ...thread, messages: [...thread.messages, ...extra] }
      : thread;
  });
  if (opt.threads.length === 0) return withReplies;
  const existingThreadIds = new Set(withReplies.map((t) => t.id));
  const extraThreads = opt.threads.filter(
    (t) =>
      !existingThreadIds.has(t.id) && !existingThreadIds.has(resolveId(t.id)),
  );
  return extraThreads.length > 0
    ? [...withReplies, ...extraThreads]
    : withReplies;
}

export function applyOptimisticFeedback(
  base: FeedbackState,
  opt: OptimisticFeedbackState,
  resolveId: (id: string) => string = (id) => id,
): FeedbackState {
  if (
    opt.notes.length === 0 &&
    opt.notePatches.size === 0 &&
    opt.threads.length === 0 &&
    opt.threadMessages.size === 0
  ) {
    return base;
  }
  return {
    ...base,
    notes: mergeNotesWithOptimistic(base.notes, opt, resolveId),
    threads: mergeThreadsWithOptimistic(base.threads, opt, resolveId),
  };
}

export function upsertServerNote(
  feedback: FeedbackState,
  saved: Note,
): FeedbackState {
  if (feedback.notes.some((n) => n.id === saved.id)) return feedback;
  return { ...feedback, notes: [...feedback.notes, saved] };
}

export function upsertServerThread(
  feedback: FeedbackState,
  saved: Thread,
): FeedbackState {
  if (feedback.threads.some((t) => t.id === saved.id)) return feedback;
  return { ...feedback, threads: [...feedback.threads, saved] };
}

export function upsertServerThreadMessage(
  feedback: FeedbackState,
  threadId: string,
  saved: ThreadMessage,
): FeedbackState {
  const threads = feedback.threads.map((thread) => {
    if (thread.id !== threadId) return thread;
    if (thread.messages.some((m) => m.id === saved.id)) return thread;
    return { ...thread, messages: [...thread.messages, saved] };
  });
  return { ...feedback, threads };
}
