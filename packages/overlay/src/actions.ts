/**
 * Overlay action helpers: PopoverTarget/ActiveSelection types, anchor
 * scrolling with top-layer scroll sync, optimistic item key aliasing &
 * deferred pin moves, draft persistence, review/send badge summarization,
 * submitted note outcome lookup, review queue partitioning, and popover
 * submission.
 */
import { stableJson } from "@ryansaxe/pair-protocol/format";
import type {
  Anchor,
  Attachment,
  FeedbackState,
  Note,
  NoteOutcome,
  PinOffset,
  ReplyCard,
  Submission,
  Thread,
} from "@ryansaxe/pair-protocol/overlay-types";
import { resolveAnchorGeometry } from "./anchors.ts";
import type { BoxRect } from "./hooks/useCommentMode.ts";
import { computeItemNumbers } from "./itemNumbers.ts";
import { collectTopStickyBars, stickyBottomForElement } from "./sticky.ts";
import type { OverlayTransport } from "./transport.ts";

export type ActiveSelection =
  | { kind: "new"; mode: "note" | "ask"; anchor: Anchor; rect: BoxRect }
  | { kind: "note"; noteId: string }
  | { kind: "thread"; threadId: string };

export type PopoverTarget =
  | { kind: "new"; mode: "note" | "ask"; anchor: Anchor; rect: BoxRect }
  | { kind: "note"; note: Note; number: number }
  | { kind: "thread"; thread: Thread; number: number };

function syncTopLayerScrollVars(): void {
  const host = document.getElementById("__pair_overlay_host__");
  if (host?.hasAttribute("popover")) {
    host.style.setProperty("--pair-scroll-x", `${-window.scrollX}px`);
    host.style.setProperty("--pair-scroll-y", `${-window.scrollY}px`);
  }
}

function scrollAnchorGeometry(anchor: Anchor): boolean {
  const geom = resolveAnchorGeometry(anchor);
  if (!geom) return false;
  const { el, rect } = geom;
  const stickyBottom = stickyBottomForElement(collectTopStickyBars(), el);
  const safeTop = Math.max(16, stickyBottom + 16);
  const bottomClipped =
    rect.height < window.innerHeight * 0.6 &&
    rect.top + rect.height > window.innerHeight - 64;
  if (
    rect.top < safeTop ||
    rect.top > window.innerHeight - 120 ||
    bottomClipped
  ) {
    const desiredTop = Math.max(safeTop, Math.round(window.innerHeight * 0.32));
    const top = Math.max(0, window.scrollY + rect.top - desiredTop);
    window.scrollTo({ top, behavior: "instant" });
    syncTopLayerScrollVars();
  }
  return true;
}

export function scrollAnchorIfOffscreen(anchor: Anchor): void {
  if (scrollAnchorGeometry(anchor)) return;
  if (anchor.kind === "page" || typeof anchor.scrollY !== "number") return;
  window.scrollTo({ top: Math.max(0, anchor.scrollY), behavior: "instant" });
  syncTopLayerScrollVars();
  // Give virtualized/recycled lists a moment to mount the row at scrollY, then refine.
  window.requestAnimationFrame(() => {
    window.requestAnimationFrame(() => {
      if (scrollAnchorGeometry(anchor)) {
        window.dispatchEvent(new Event("resize"));
      }
    });
  });
}

export function popoverKey(target: PopoverTarget): string {
  if (target.kind === "note") return `note:${target.note.id}`;
  if (target.kind === "thread") return `thread:${target.thread.id}`;
  return "new";
}

export const OUTCOME_LABEL: Readonly<Record<NoteOutcome["result"], string>> = {
  changed: "Changed",
  answered: "Answered",
  unchanged: "Kept",
};

export const OUTCOME_DOT_CLASS: Readonly<
  Record<NoteOutcome["result"], string>
> = {
  changed: "status-dot is-ok",
  answered: "status-dot is-accent",
  unchanged: "status-dot",
};

export function extractCreatedId(
  value: unknown,
  key?: "thread" | "message",
): string | null {
  if (typeof value !== "object" || value === null) return null;
  const target: unknown = key ? Reflect.get(value, key) : value;
  if (typeof target !== "object" || target === null) return null;
  const id: unknown = Reflect.get(target, "id");
  return typeof id === "string" ? id : null;
}

export function activeItemId(active: ActiveSelection | null): string | null {
  if (active?.kind === "note") return active.noteId;
  return active?.kind === "thread" ? active.threadId : null;
}

export function resolvePopoverTarget(
  active: ActiveSelection | null,
  notes: Note[],
  threads: Thread[],
): PopoverTarget | null {
  if (!active) return null;
  if (active.kind === "new") return active;
  const numbers = computeItemNumbers(notes, threads);
  if (active.kind === "note") {
    const note = notes.find((item) => item.id === active.noteId);
    return note
      ? { kind: "note", note, number: numbers.get(note.id) ?? 1 }
      : null;
  }
  const thread = threads.find((item) => item.id === active.threadId);
  return thread
    ? { kind: "thread", thread, number: numbers.get(thread.id) ?? 1 }
    : null;
}

export function activeThreadStatus(
  target: PopoverTarget | null,
  status?: {
    targetId: string;
    text: string;
    state?: "running" | "done" | "error";
  },
): string | undefined {
  if (target?.kind !== "thread" || !status) return undefined;
  if (status.state !== undefined && status.state !== "running") {
    return undefined;
  }
  return status.targetId === target.thread.id ? status.text : undefined;
}

export function isFilledInputValue(value: unknown): boolean {
  if (value === null || value === undefined || value === false) return false;
  if (typeof value === "string") return value.trim().length > 0;
  if (Array.isArray(value)) return value.length > 0;
  return true;
}

export function listChangedFilledInputs(
  feedback: FeedbackState,
): Array<[string, unknown]> {
  const prevInputs = feedback.submissions.at(-1)?.inputs ?? {};
  const changed: Array<[string, unknown]> = [];
  for (const [key, value] of Object.entries(feedback.inputs)) {
    if (!isFilledInputValue(value)) continue;
    if (stableJson(value) !== stableJson(prevInputs[key])) {
      changed.push([key, value]);
    }
  }
  return changed;
}

export function countChangedFilledInputs(feedback: FeedbackState): number {
  return listChangedFilledInputs(feedback).length;
}

export function hasWideHtmlContent(html?: string, markdown?: string): boolean {
  if (html && /<(?:table|pre)\b/i.test(html)) return true;
  if (markdown && /```/.test(markdown)) return true;
  return false;
}

export function findNoteOutcome(
  noteId: string,
  submissions: readonly Submission[],
): NoteOutcome | null {
  for (let i = submissions.length - 1; i >= 0; i -= 1) {
    const outcomes = submissions[i]?.reply?.notes;
    if (!outcomes) continue;
    const match = outcomes.find((item) => item.noteId === noteId);
    if (match) return match;
  }
  return null;
}

export const MAX_SEND_BADGE_COUNT = 99;

export function countSendItems(
  feedback: FeedbackState,
  attachedFileCount = 0,
): number {
  const unsentNotes = feedback.notes.filter(
    (n) => !n.submittedIn && !n.draft,
  ).length;
  const changedAnswers = countChangedFilledInputs(feedback);
  const files =
    Number.isFinite(attachedFileCount) && attachedFileCount > 0
      ? Math.floor(attachedFileCount)
      : 0;
  return unsentNotes + changedAnswers + files;
}

export function formatSendBadgeCount(count: number): string {
  if (!Number.isFinite(count) || count <= 0) return "";
  const whole = Math.floor(count);
  return whole > MAX_SEND_BADGE_COUNT ? `${MAX_SEND_BADGE_COUNT}+` : `${whole}`;
}

function hasSendableReview(input: {
  noteCount: number;
  includedThreadCount: number;
  feedback: FeedbackState;
  summary: string;
  options?: { attachmentCount?: number; hasIntent?: boolean };
}): boolean {
  return (
    input.noteCount > 0 ||
    input.includedThreadCount > 0 ||
    countChangedFilledInputs(input.feedback) > 0 ||
    (input.options?.attachmentCount ?? 0) > 0 ||
    input.summary.trim().length > 0 ||
    Boolean(input.options?.hasIntent)
  );
}

export function partitionReviewQueue(
  feedback: FeedbackState,
  summary: string,
  options?: { attachmentCount?: number; hasIntent?: boolean },
): {
  pending: Array<{ note: Note; num: number }>;
  drafts: Array<{ note: Note; num: number }>;
  threads: Array<{ thread: Thread; num: number }>;
  inputs: Array<[string, unknown]>;
  latestReply: ReplyCard | undefined;
  canSend: boolean;
} {
  const numbers = computeItemNumbers(
    feedback.notes,
    feedback.threads,
    feedback.artifactId,
  );
  const notes = feedback.notes.map((note) => ({
    note,
    num: numbers.get(note.id) ?? 1,
  }));
  const pending = notes.filter(({ note }) => !note.draft && !note.submittedIn);
  const drafts = notes.filter(({ note }) => note.draft && !note.submittedIn);
  const threads = feedback.threads.map((thread) => ({
    thread,
    num: numbers.get(thread.id) ?? 1,
  }));
  const included = feedback.threads.filter((t) => t.includeInReview);
  const inputs = Object.entries(feedback.inputs);
  const latestReply = feedback.submissions
    .toReversed()
    .find((s) => s.reply)?.reply;
  const canSend = hasSendableReview({
    noteCount: pending.length,
    includedThreadCount: included.length,
    feedback,
    summary,
    options,
  });
  return {
    pending,
    drafts,
    threads,
    inputs,
    latestReply,
    canSend,
  };
}

export function upsertAttachment(
  list: Attachment[],
  next: Attachment,
  replaceId?: string,
): Attachment[] {
  if (!replaceId) return [...list, next];
  return list.map((item) => (item.id === replaceId ? next : item));
}

const sentThreadReadAcks = new WeakMap<OverlayTransport, Map<string, string>>();

function claimThreadReadAck(
  transport: OverlayTransport,
  thread: Thread | undefined,
): boolean {
  if (!thread || !thread.unread) return false;
  let acked = sentThreadReadAcks.get(transport);
  if (!acked) {
    acked = new Map();
    sentThreadReadAcks.set(transport, acked);
  }
  const key = thread.messages.at(-1)?.id ?? thread.updatedAt ?? "unread";
  if (acked.get(thread.id) === key) return false;
  acked.set(thread.id, key);
  return true;
}

export function openFeedbackSelection(
  kind: "note" | "thread",
  id: string,
  ctx: { notes: Note[]; threads: Thread[]; transport: OverlayTransport },
): {
  selection: ActiveSelection;
  draft: { text: string; attachments: Attachment[] };
} | null {
  if (kind === "note") {
    const note = ctx.notes.find((item) => item.id === id);
    if (!note) return null;
    scrollAnchorIfOffscreen(note.anchor);
    return {
      selection: { kind: "note", noteId: id },
      draft: { text: note.text, attachments: note.attachments },
    };
  }
  const thread = ctx.threads.find((item) => item.id === id);
  if (thread) scrollAnchorIfOffscreen(thread.anchor);
  if (claimThreadReadAck(ctx.transport, thread)) {
    void ctx.transport
      .send({
        type: "update_thread",
        threadId: id,
        unread: false,
      })
      .catch(() => undefined);
  }
  return {
    selection: { kind: "thread", threadId: id },
    draft: { text: "", attachments: [] },
  };
}

const stableItemKeys = new Map<string, string>();
const resolvedItemIds = new Map<string, string>();
const deferredPinMoves = new Map<
  string,
  { kind: "note" | "thread"; offset: PinOffset }
>();

export function stableItemKey(id: string): string {
  const existing = stableItemKeys.get(id);
  if (existing) return existing;
  stableItemKeys.set(id, id);
  return id;
}

export function resolveAliasedId(id: string): string {
  return resolvedItemIds.get(id) ?? id;
}

export function getDeferredPinOffset(id: string): PinOffset | undefined {
  return deferredPinMoves.get(id)?.offset;
}

export function deferPinMove(
  kind: "note" | "thread",
  id: string,
  offset: PinOffset,
): void {
  deferredPinMoves.set(id, { kind, offset });
}

export function aliasItemKey(
  fromId: string,
  toId: string,
  onFlushMove?: (
    kind: "note" | "thread",
    id: string,
    offset: PinOffset,
  ) => void,
): void {
  resolvedItemIds.set(fromId, toId);
  if (!stableItemKeys.has(toId)) {
    stableItemKeys.set(toId, stableItemKey(fromId));
  }
  const deferred = deferredPinMoves.get(fromId);
  if (deferred && onFlushMove) {
    deferredPinMoves.delete(fromId);
    onFlushMove(deferred.kind, toId, deferred.offset);
  }
}

function reconcilePendingNotes(
  prev: readonly Note[],
  next: readonly Note[],
  pending: readonly Note[],
): void {
  const prevIds = new Set(prev.map((n) => n.id));
  const incoming = next.filter((n) => !prevIds.has(n.id));
  if (incoming.length === 0) return;
  const used = new Set<string>();
  const optNotes = [...prev.filter((n) => n.id.startsWith("opt-")), ...pending];
  for (const opt of optNotes) {
    if (resolvedItemIds.has(opt.id)) continue;
    const match = incoming.find(
      (n) =>
        !used.has(n.id) &&
        n.text === opt.text &&
        n.anchor.kind === opt.anchor.kind,
    );
    if (match) {
      used.add(match.id);
      aliasItemKey(opt.id, match.id);
    }
  }
}

function reconcilePendingThreads(
  prev: readonly Thread[],
  next: readonly Thread[],
  pending: readonly Thread[],
): void {
  const prevIds = new Set(prev.map((t) => t.id));
  const incoming = next.filter((t) => !prevIds.has(t.id));
  if (incoming.length === 0) return;
  const used = new Set<string>();
  const optThreads = [
    ...prev.filter((t) => t.id.startsWith("opt-")),
    ...pending,
  ];
  for (const opt of optThreads) {
    if (resolvedItemIds.has(opt.id)) continue;
    const firstMd = opt.messages[0]?.markdown;
    const match = incoming.find(
      (t) =>
        !used.has(t.id) &&
        t.anchor.kind === opt.anchor.kind &&
        t.messages[0]?.markdown === firstMd,
    );
    if (match) {
      used.add(match.id);
      aliasItemKey(opt.id, match.id);
    }
  }
}

export function reconcileOptimisticAliases(
  prev: FeedbackState,
  next: FeedbackState,
  pending?: { notes: readonly Note[]; threads: readonly Thread[] },
): void {
  reconcilePendingNotes(prev.notes, next.notes, pending?.notes ?? []);
  reconcilePendingThreads(prev.threads, next.threads, pending?.threads ?? []);
}
