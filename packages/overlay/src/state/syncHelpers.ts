/**
 * Pure synchronization helpers for useOverlayState: sessionStorage summary
 * persistence, delayed-delete reconciliation and unload flushing, unread
 * masking, input-descriptor equality, and status banner resolution.
 */
import type {
  FeedbackState,
  InputDescriptor,
} from "@ryansaxe/pair-protocol/overlay-types";
import { computeItemNumbers } from "../itemNumbers.ts";
import { normalizeRoutePath } from "../route.ts";
import type { OverlayTransport } from "../transport.ts";
import type { StatusBanner, UndoDeleteToast } from "./status.ts";

export type RawBanner =
  | { kind: "thread_reply"; threadId: string }
  | { kind: "revision_ready"; revision: number }
  | { kind: "submission_reply"; summary: string }
  | { kind: "feedback_sent" };

export interface PendingDeleteEntry {
  timerId: number;
  noteNumber: number;
  updatedAt: string;
}

export function readStoredSummary(artifactId: string): string {
  try {
    return (
      window.sessionStorage.getItem(`pair-mcp:summary:${artifactId}`) ?? ""
    );
  } catch {
    return "";
  }
}

export function writeStoredSummary(artifactId: string, value: string): void {
  const key = `pair-mcp:summary:${artifactId}`;
  try {
    if (value) window.sessionStorage.setItem(key, value);
    else window.sessionStorage.removeItem(key);
  } catch {
    // Ignore private-mode storage errors
  }
}

export function isNothingToSubmitError(err: unknown): boolean {
  if (!(err instanceof Error)) return false;
  return (
    err.message.includes("(400)") &&
    /nothing new to submit|already submitted/i.test(err.message)
  );
}

export function hasNewFeedbackContent(
  prev: FeedbackState,
  next: FeedbackState,
): boolean {
  const prevNoteIds = new Set(prev.notes.map((n) => n.id));
  if (next.notes.some((n) => !prevNoteIds.has(n.id))) return true;
  const prevThreadCounts = new Map(
    prev.threads.map((t) => [t.id, t.messages.length]),
  );
  return next.threads.some((t) => {
    const count = prevThreadCounts.get(t.id);
    return count === undefined || t.messages.length > count;
  });
}

export function reconcilePendingDeletes(
  pending: Map<string, PendingDeleteEntry>,
  next: FeedbackState,
): string[] {
  const cancelled: string[] = [];
  for (const [noteId, entry] of pending) {
    const remote = next.notes.find((n) => n.id === noteId);
    if (
      !remote ||
      Boolean(remote.submittedIn) ||
      remote.updatedAt !== entry.updatedAt
    ) {
      window.clearTimeout(entry.timerId);
      pending.delete(noteId);
      cancelled.push(noteId);
    }
  }
  return cancelled;
}

export function isDocumentVisible(): boolean {
  return (
    typeof document === "undefined" || document.visibilityState === "visible"
  );
}

export function removeSetItems(
  prev: ReadonlySet<string>,
  ids: readonly string[],
): ReadonlySet<string> {
  if (!ids.some((id) => prev.has(id))) return prev;
  const next = new Set(prev);
  for (const id of ids) next.delete(id);
  return next;
}

export function shouldSendThreadReadAck(options: {
  readonly threadId: string;
  readonly messageId: string;
  readonly isUnread: boolean;
  readonly ackedByThread: ReadonlyMap<string, string>;
}): boolean {
  if (!options.isUnread) return false;
  return options.ackedByThread.get(options.threadId) !== options.messageId;
}

export function maskOpenThreadUnread(
  feedback: FeedbackState,
  openThreadId: string | null,
): FeedbackState {
  if (!openThreadId) return feedback;
  return {
    ...feedback,
    threads: feedback.threads.map((t) =>
      t.id === openThreadId && t.unread ? { ...t, unread: false } : t,
    ),
  };
}

export async function resyncFeedback(
  transport: OverlayTransport,
  openThreadRef: { current: string | null },
  apply: (feedback: FeedbackState) => void,
): Promise<void> {
  try {
    const fresh = await transport.fetchFeedback();
    apply(maskOpenThreadUnread(fresh, openThreadRef.current));
  } catch {
    // Next reconnect or SSE event will resync
  }
}

export function sameInputDescriptor(
  a: InputDescriptor | undefined,
  b: InputDescriptor,
): boolean {
  if (!a || a.label !== b.label || a.emptyText !== b.emptyText) return false;
  const aKeys = a.options ? Object.keys(a.options) : [];
  const bKeys = b.options ? Object.keys(b.options) : [];
  if (aKeys.length !== bKeys.length) return false;
  return aKeys.every((key) => a.options?.[key] === b.options?.[key]);
}

export function resolveStatusBanner(
  raw: RawBanner | null,
  feedback: FeedbackState,
): StatusBanner | null {
  if (!raw) return null;
  if (raw.kind !== "thread_reply") return raw;
  const numbers = computeItemNumbers(
    feedback.notes,
    feedback.threads,
    feedback.artifactId,
  );
  const threadNumber = numbers.get(raw.threadId) ?? 1;
  return { kind: "thread_reply", threadId: raw.threadId, threadNumber };
}

export function filterPendingNotes(
  feedback: FeedbackState,
  pendingIds: ReadonlySet<string>,
): FeedbackState {
  if (pendingIds.size === 0) return feedback;
  return {
    ...feedback,
    notes: feedback.notes.filter((note) => !pendingIds.has(note.id)),
  };
}

export function clearTimer(ref: { current: number | null }): void {
  if (ref.current !== null) {
    window.clearTimeout(ref.current);
    ref.current = null;
  }
}

export function latestPendingToast(
  pending: ReadonlyMap<string, PendingDeleteEntry>,
): UndoDeleteToast | null {
  let latest: UndoDeleteToast | null = null;
  for (const [noteId, entry] of pending) {
    latest = { noteId, noteNumber: entry.noteNumber };
  }
  return latest;
}

export function buildOfflineHandoffText(options: {
  title: string;
  handoffPrompt?: string;
  feedback: FeedbackState;
  summary: string;
}): string {
  if (options.handoffPrompt && options.handoffPrompt.trim().length > 0) {
    return options.handoffPrompt;
  }
  const lines: string[] = [`# Feedback handoff: ${options.title || "Page"}`];
  if (options.summary.trim()) lines.push("", options.summary.trim());
  const unsent = options.feedback.notes.filter(
    (n) => !n.submittedIn && !n.draft,
  );
  if (unsent.length > 0) {
    lines.push("", "## Notes");
    for (const note of unsent) {
      if (note.text.trim()) lines.push(`- ${note.text.trim()}`);
    }
  }
  return lines.join("\n");
}

function humanizeRouteSlug(route: string): string {
  const pageMatch = /\/p\/([^/?#]+)$/.exec(route);
  const raw =
    pageMatch?.[1] ?? route.split("/").findLast((part) => part.length > 0);
  if (!raw) return route;
  let decoded = raw;
  try {
    decoded = decodeURIComponent(raw);
  } catch {
    decoded = raw;
  }
  const spaced = decoded.replace(/[-_]+/g, " ").trim();
  if (!spaced) return route;
  return spaced.charAt(0).toUpperCase() + spaced.slice(1);
}

export function resolveRouteDisplayTitle(
  route: string,
  routeTitles: ReadonlyMap<string, string>,
): string {
  const normalized = normalizeRoutePath(route);
  const exact = routeTitles.get(normalized);
  if (exact) return exact;
  const withoutRound = normalized.replace(
    /^(\/s\/[^/]+)\/r\/\d+(\/.*)$/,
    "$1$2",
  );
  if (withoutRound !== normalized) {
    const matched = routeTitles.get(withoutRound);
    if (matched) return matched;
  }
  if (normalized.startsWith("/s/") || normalized.startsWith("/a/")) {
    return humanizeRouteSlug(normalized);
  }
  return route;
}

export function flushPendingDeletesOnUnload(
  pending: Map<string, PendingDeleteEntry>,
  apiBase: string,
): void {
  for (const [noteId, entry] of pending) {
    window.clearTimeout(entry.timerId);
    void window
      .fetch(`${apiBase}/notes/${encodeURIComponent(noteId)}`, {
        method: "DELETE",
        keepalive: true,
      })
      .catch(() => undefined);
  }
  pending.clear();
}
