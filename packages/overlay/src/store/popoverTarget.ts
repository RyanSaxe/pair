/** Which note, thread, or new anchor a popover shows, and opening one. */
import type {
  Anchor,
  Note,
  NoteOutcome,
  Submission,
  Thread,
} from "@ryansaxe/pair-protocol/overlay-types";
import { toRecord } from "../lib/decode.ts";
import { computeItemNumbers } from "../lib/dom.ts";
import type { BoxRect } from "../targeting/domTarget.ts";
import type { OverlayTransport } from "../transport.ts";
import { scrollAnchorIfOffscreen } from "./anchorScroll.ts";
import { resolveAliasedId, stableItemKey } from "./optimisticFeedback.ts";
import { ackThreadRead, latestMessageKey } from "./readAck.ts";
import type { ActiveSelection, PopoverDraft } from "./surfaceTypes.ts";

export type PopoverTarget =
  | { kind: "new"; mode: "note" | "ask"; anchor: Anchor; rect: BoxRect }
  | { kind: "note"; note: Note; number: number }
  | { kind: "thread"; thread: Thread; number: number };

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

export function popoverTargetIdentity(target: PopoverTarget): string {
  if (target.kind === "note") return `note:${stableItemKey(target.note.id)}`;
  if (target.kind === "thread") {
    return `thread:${stableItemKey(target.thread.id)}`;
  }
  const { anchor } = target;
  if (anchor.kind === "text") {
    return `new:text:${anchor.selector}:${anchor.quote}:${anchor.occurrence}`;
  }
  if (anchor.kind === "page") return `new:page:${anchor.route ?? "/"}`;
  if (anchor.kind === "element") return `new:el:${anchor.selector}`;
  return `new:reg:${anchor.hostSelector}:${anchor.relBox.x}:${anchor.relBox.y}`;
}

export function extractCreatedId(
  value: unknown,
  key?: "thread" | "message",
): string | null {
  const rec = toRecord(value);
  const target = rec && key ? toRecord(rec[key]) : rec;
  return target && typeof target.id === "string" ? target.id : null;
}

function findItemById<T extends { id: string }>(
  items: readonly T[],
  id: string,
): T | undefined {
  const direct = items.find((item) => item.id === id);
  if (direct) return direct;
  const resolvedId = resolveAliasedId(id);
  return resolvedId === id
    ? undefined
    : items.find((item) => item.id === resolvedId);
}

export function resolvePopoverTarget(
  active: ActiveSelection | null,
  notes: Note[],
  threads: Thread[],
): PopoverTarget | null {
  if (!active || active.kind === "new") return active;
  const numbers = computeItemNumbers(notes, threads);
  if (active.kind === "note") {
    const note = findItemById(notes, active.noteId);
    return note
      ? { kind: "note", note, number: numbers.get(note.id) ?? 1 }
      : null;
  }
  const thread = findItemById(threads, active.threadId);
  return thread
    ? { kind: "thread", thread, number: numbers.get(thread.id) ?? 1 }
    : null;
}

export function hasWideHtmlContent(html?: string, markdown?: string): boolean {
  return Boolean(
    (html && /<(?:table|pre)\b/i.test(html)) ||
    (markdown && /```/.test(markdown)),
  );
}

export function findNoteOutcome(
  noteId: string,
  submissions: readonly Submission[],
): NoteOutcome | null {
  for (const submission of submissions.toReversed()) {
    const match = submission.reply?.notes?.find((n) => n.noteId === noteId);
    if (match) return match;
  }
  return null;
}

export function openFeedbackSelection(
  kind: "note" | "thread",
  id: string,
  ctx: {
    readonly notes: readonly Note[];
    readonly threads: readonly Thread[];
    readonly transport: OverlayTransport;
    readonly skipScroll?: boolean;
  },
): { selection: ActiveSelection; draft: PopoverDraft } | null {
  const list = kind === "note" ? ctx.notes : ctx.threads;
  const item = list.find((entry) => entry.id === id);
  if (item && !ctx.skipScroll) scrollAnchorIfOffscreen(item.anchor);
  if (kind === "note") {
    return item && "text" in item
      ? {
          selection: { kind: "note", noteId: id },
          draft: { text: item.text, attachments: item.attachments },
        }
      : null;
  }
  if (item && "messages" in item) {
    ackThreadRead(ctx.transport, {
      threadId: id,
      messageId: latestMessageKey(item),
      isUnread: item.unread,
    });
  }
  return {
    selection: { kind: "thread", threadId: id },
    draft: { text: "", attachments: [] },
  };
}
