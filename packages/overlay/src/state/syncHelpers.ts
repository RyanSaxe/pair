/**
 * Pure synchronization helpers for useOverlayState: sessionStorage summary
 * persistence, delayed-delete reconciliation and unload flushing, unread
 * masking, input-descriptor equality, and status banner resolution.
 */
import type {
  FeedbackState,
  InputDescriptor,
} from "@ryansaxe/pair-protocol/overlay-types";
import { computeItemNumbers } from "../lib/dom.ts";
import { normalizeRoutePath } from "../route.ts";
import type { OverlayTransport } from "../transport.ts";
import type { StatusBanner, UndoDeleteToast } from "./status.ts";
import { readStorageString, writeStorageString } from "./storage.ts";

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

export const readStoredSummary = (artifactId: string): string =>
  readStorageString("session", `pair-mcp:summary:${artifactId}`) ?? "";

export const writeStoredSummary = (artifactId: string, value: string): void =>
  writeStorageString(
    "session",
    `pair-mcp:summary:${artifactId}`,
    value || null,
  );

export const isNothingToSubmitError = (err: unknown): boolean =>
  err instanceof Error &&
  err.message.includes("(400)") &&
  /nothing new to submit|already submitted/i.test(err.message);

export function hasNewFeedbackContent(
  prev: FeedbackState,
  next: FeedbackState,
): boolean {
  const prevNoteIds = new Set(prev.notes.map((n) => n.id));
  if (next.notes.some((n) => !prevNoteIds.has(n.id))) return true;
  const prevCounts = new Map(
    prev.threads.map((t) => [t.id, t.messages.length]),
  );
  return next.threads.some(
    (t) => t.messages.length > (prevCounts.get(t.id) ?? -1),
  );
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

export const isDocumentVisible = (): boolean =>
  typeof document === "undefined" || document.visibilityState === "visible";

export function removeSetItems(
  prev: ReadonlySet<string>,
  ids: readonly string[],
): ReadonlySet<string> {
  if (!ids.some((id) => prev.has(id))) return prev;
  const next = new Set(prev);
  for (const id of ids) next.delete(id);
  return next;
}

export const shouldSendThreadReadAck = (options: {
  readonly threadId: string;
  readonly messageId: string;
  readonly isUnread: boolean;
  readonly ackedByThread: ReadonlyMap<string, string>;
}): boolean =>
  options.isUnread &&
  options.ackedByThread.get(options.threadId) !== options.messageId;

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
    apply(
      maskOpenThreadUnread(
        await transport.fetchFeedback(),
        openThreadRef.current,
      ),
    );
  } catch {
    // Next reconnect or SSE event will resync.
  }
}

export function sameInputDescriptor(
  a: InputDescriptor | undefined,
  b: InputDescriptor,
): boolean {
  if (!a || a.label !== b.label || a.emptyText !== b.emptyText) return false;
  const aKeys = a.options ? Object.keys(a.options) : [];
  const bKeys = b.options ? Object.keys(b.options) : [];
  return (
    aKeys.length === bKeys.length &&
    aKeys.every((key) => a.options?.[key] === b.options?.[key])
  );
}

export function resolveStatusBanner(
  raw: RawBanner | null,
  feedback: FeedbackState,
): StatusBanner | null {
  if (!raw || raw.kind !== "thread_reply") return raw;
  const numbers = computeItemNumbers(
    feedback.notes,
    feedback.threads,
    feedback.artifactId,
  );
  return {
    kind: "thread_reply",
    threadId: raw.threadId,
    threadNumber: numbers.get(raw.threadId) ?? 1,
  };
}

export function filterPendingNotes(
  feedback: FeedbackState,
  pendingIds: ReadonlySet<string>,
): FeedbackState {
  return pendingIds.size === 0
    ? feedback
    : {
        ...feedback,
        notes: feedback.notes.filter((n) => !pendingIds.has(n.id)),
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
  if (options.handoffPrompt?.trim()) return options.handoffPrompt;
  const lines = [`# Feedback handoff: ${options.title || "Page"}`];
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
  const raw =
    /\/p\/([^/?#]+)$/.exec(route)?.[1] ??
    route.split("/").findLast((part) => part.length > 0);
  if (!raw) return route;
  let decoded = raw;
  try {
    decoded = decodeURIComponent(raw);
  } catch {
    decoded = raw;
  }
  const spaced = decoded.replace(/[-_]+/g, " ").trim();
  return spaced ? spaced.charAt(0).toUpperCase() + spaced.slice(1) : route;
}

export function resolveRouteDisplayTitle(
  route: string,
  routeTitles: ReadonlyMap<string, string>,
): string {
  const normalized = normalizeRoutePath(route);
  const withoutRound = normalized.replace(
    /^(\/s\/[^/]+)\/r\/\d+(\/.*)$/,
    "$1$2",
  );
  const matched = routeTitles.get(normalized) ?? routeTitles.get(withoutRound);
  if (matched) return matched;
  return normalized.startsWith("/s/") || normalized.startsWith("/a/")
    ? humanizeRouteSlug(normalized)
    : route;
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
