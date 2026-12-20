/**
 * Collects and sorts all comments (notes and open threads) belonging to the
 * current route in vertical document order, with whole-page notes grouped
 * cleanly at the top.
 */
import type {
  Anchor,
  Note,
  Thread,
} from "@ryansaxe/pair-protocol/overlay-types";
import {
  formatAnchorLabel,
  resolveUnclippedAnchorGeometry,
} from "../anchors.ts";
import { anchorMatchesRoute } from "../route.ts";

export type PageCommentStatus = "draft" | "unread" | "open" | "sent";

export interface PageCommentEntry {
  readonly id: string;
  readonly itemType: "note" | "thread";
  readonly anchor: Anchor;
  readonly anchorKind: Anchor["kind"];
  readonly variant: "note" | "ask" | "done" | "draft";
  readonly status: PageCommentStatus;
  readonly isUnread: boolean;
  readonly label: string;
  readonly snippet: string;
  readonly replyCount: number;
  readonly docTop: number;
  readonly docLeft: number;
  readonly createdAt: string;
}

function matchesCurrentRoute(
  anchor: Anchor,
  currentRoute?: string,
  artifactId?: string,
): boolean {
  return (
    currentRoute === undefined ||
    anchorMatchesRoute(anchor, currentRoute, artifactId)
  );
}

function measureDocumentPos(anchor: Anchor): { top: number; left: number } {
  if (anchor.kind === "page") return { top: -1, left: 0 };
  const geom = resolveUnclippedAnchorGeometry(anchor);
  if (geom) {
    return {
      top: Math.round(geom.rect.top + window.scrollY),
      left: Math.round(geom.rect.left + window.scrollX),
    };
  }
  const fallbackY =
    typeof anchor.scrollY === "number" && Number.isFinite(anchor.scrollY)
      ? anchor.scrollY
      : Number.POSITIVE_INFINITY;
  return { top: fallbackY, left: 0 };
}

function formatAttachmentFallback(count: number, emptyLabel: string): string {
  if (count === 1) return "1 attachment";
  return count > 1 ? `${count} attachments` : emptyLabel;
}

function summarizeNoteSnippet(note: Note): string {
  const text = note.text.replaceAll(/\s+/g, " ").trim();
  if (text.length > 0) return text;
  return formatAttachmentFallback(note.attachments.length, "Draft note");
}

function pickThreadPreviewMessage(
  thread: Thread,
  isUnread: boolean,
): {
  markdown: string;
  attachments: readonly unknown[];
  isAgentReply: boolean;
} | null {
  const first = thread.messages[0];
  const last = thread.messages.at(-1);
  if (isUnread && last) {
    return {
      markdown: last.markdown,
      attachments: last.attachments,
      isAgentReply: last !== first && last.author === "agent",
    };
  }
  const msg = first ?? last;
  if (!msg) return null;
  return {
    markdown: msg.markdown,
    attachments: msg.attachments,
    isAgentReply: false,
  };
}

function summarizeThreadSnippet(thread: Thread, isUnread: boolean): string {
  const picked = pickThreadPreviewMessage(thread, isUnread);
  if (!picked) return "Open thread";
  const raw = picked.markdown.replaceAll(/\s+/g, " ").trim();
  if (raw.length > 0) {
    return picked.isAgentReply ? `Agent: ${raw}` : raw;
  }
  return formatAttachmentFallback(picked.attachments.length, "Open thread");
}

function resolveNoteVariant(note: Note): "note" | "done" | "draft" {
  if (note.draft) return "draft";
  return note.submittedIn ? "done" : "note";
}

function buildNoteEntry(note: Note): PageCommentEntry {
  const pos = measureDocumentPos(note.anchor);
  const isSent = Boolean(note.submittedIn);
  return {
    id: note.id,
    itemType: "note",
    anchor: note.anchor,
    anchorKind: note.anchor.kind,
    variant: resolveNoteVariant(note),
    status: isSent ? "sent" : "draft",
    isUnread: false,
    label: formatAnchorLabel(note.anchor),
    snippet: summarizeNoteSnippet(note),
    replyCount: 0,
    docTop: pos.top,
    docLeft: pos.left,
    createdAt: note.createdAt,
  };
}

function buildThreadEntry(
  thread: Thread,
  unreadThreadIds: ReadonlySet<string>,
): PageCommentEntry {
  const pos = measureDocumentPos(thread.anchor);
  const isUnread =
    !thread.resolved && (unreadThreadIds.has(thread.id) || thread.unread);
  return {
    id: thread.id,
    itemType: "thread",
    anchor: thread.anchor,
    anchorKind: thread.anchor.kind,
    variant: "ask",
    status: isUnread ? "unread" : "open",
    isUnread,
    label: formatAnchorLabel(thread.anchor),
    snippet: summarizeThreadSnippet(thread, isUnread),
    replyCount: Math.max(0, thread.messages.length - 1),
    docTop: pos.top,
    docLeft: pos.left,
    createdAt: thread.createdAt,
  };
}

function comparePageComments(a: PageCommentEntry, b: PageCommentEntry): number {
  const aPage = a.anchorKind === "page" ? 0 : 1;
  const bPage = b.anchorKind === "page" ? 0 : 1;
  if (aPage !== bPage) return aPage - bPage;
  if (a.docTop !== b.docTop) return a.docTop - b.docTop;
  if (a.docLeft !== b.docLeft) return a.docLeft - b.docLeft;
  return a.createdAt.localeCompare(b.createdAt);
}

export function countCurrentRouteComments(opts: {
  readonly notes: readonly Note[];
  readonly threads: readonly Thread[];
  readonly currentRoute?: string;
  readonly artifactId?: string;
}): number {
  let count = 0;
  for (const note of opts.notes) {
    if (matchesCurrentRoute(note.anchor, opts.currentRoute, opts.artifactId)) {
      count += 1;
    }
  }
  for (const thread of opts.threads) {
    if (thread.resolved) continue;
    if (
      matchesCurrentRoute(thread.anchor, opts.currentRoute, opts.artifactId)
    ) {
      count += 1;
    }
  }
  return count;
}

export function collectPageComments(opts: {
  readonly notes: readonly Note[];
  readonly threads: readonly Thread[];
  readonly unreadThreadIds: ReadonlySet<string>;
  readonly currentRoute?: string;
  readonly artifactId?: string;
}): PageCommentEntry[] {
  const entries: PageCommentEntry[] = [];
  for (const note of opts.notes) {
    if (!matchesCurrentRoute(note.anchor, opts.currentRoute, opts.artifactId)) {
      continue;
    }
    entries.push(buildNoteEntry(note));
  }
  for (const thread of opts.threads) {
    if (thread.resolved) continue;
    if (
      !matchesCurrentRoute(thread.anchor, opts.currentRoute, opts.artifactId)
    ) {
      continue;
    }
    entries.push(buildThreadEntry(thread, opts.unreadThreadIds));
  }
  entries.sort(comparePageComments);
  return entries;
}
