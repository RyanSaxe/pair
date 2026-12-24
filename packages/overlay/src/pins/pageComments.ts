/**
 * Collects, sorts, counts, and filters comments (notes and open threads) on
 * the current route in vertical document order, with whole-page notes first.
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
import {
  buildMatchExcerpt,
  extractSearchTerms,
} from "../workbench/domHighlight.ts";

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
  readonly searchTexts: readonly string[];
  readonly replyCount: number;
  readonly docTop: number;
  readonly docLeft: number;
  readonly createdAt: string;
}

const matchesRoute = (
  anchor: Anchor,
  currentRoute?: string,
  artifactId?: string,
): boolean =>
  currentRoute === undefined ||
  anchorMatchesRoute(anchor, currentRoute, artifactId);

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

function attachmentFallback(count: number, emptyLabel: string): string {
  if (count === 1) return "1 attachment";
  return count > 1 ? `${count} attachments` : emptyLabel;
}

function summarizeThreadSnippet(thread: Thread, isUnread: boolean): string {
  const first = thread.messages[0];
  const last = thread.messages.at(-1);
  const msg = isUnread && last ? last : (first ?? last);
  if (!msg) return "Open thread";
  const raw = msg.markdown.replaceAll(/\s+/g, " ").trim();
  if (raw.length > 0) {
    const isAgentReply =
      isUnread && msg === last && last !== first && last.author === "agent";
    return isAgentReply ? `Agent: ${raw}` : raw;
  }
  return attachmentFallback(msg.attachments.length, "Open thread");
}

function buildNoteCommentEntry(note: Note): PageCommentEntry {
  const pos = measureDocumentPos(note.anchor);
  const fullText = note.text.replaceAll(/\s+/g, " ").trim();
  const snippet =
    fullText || attachmentFallback(note.attachments.length, "Note");
  let variant: "note" | "done" | "draft" = "note";
  if (note.draft) variant = "draft";
  else if (note.submittedIn) variant = "done";
  return {
    id: note.id,
    itemType: "note",
    anchor: note.anchor,
    anchorKind: note.anchor.kind,
    variant,
    status: note.submittedIn ? "sent" : "draft",
    isUnread: false,
    label: formatAnchorLabel(note.anchor),
    snippet,
    searchTexts: [fullText || snippet],
    replyCount: 0,
    docTop: pos.top,
    docLeft: pos.left,
    createdAt: note.createdAt,
  };
}

function buildThreadCommentEntry(
  thread: Thread,
  unreadThreadIds: ReadonlySet<string>,
): PageCommentEntry {
  const pos = measureDocumentPos(thread.anchor);
  const isUnread = unreadThreadIds.has(thread.id) || thread.unread;
  const snippet = summarizeThreadSnippet(thread, isUnread);
  const searchTexts = thread.messages
    .map((msg, idx) => {
      const cleaned = msg.markdown.replaceAll(/\s+/g, " ").trim();
      if (!cleaned) return "";
      return idx > 0 && msg.author === "agent" ? `Agent: ${cleaned}` : cleaned;
    })
    .filter(Boolean);
  return {
    id: thread.id,
    itemType: "thread",
    anchor: thread.anchor,
    anchorKind: thread.anchor.kind,
    variant: "ask",
    status: isUnread ? "unread" : "open",
    isUnread,
    label: formatAnchorLabel(thread.anchor),
    snippet,
    searchTexts: searchTexts.length > 0 ? searchTexts : [snippet],
    replyCount: Math.max(0, thread.messages.length - 1),
    docTop: pos.top,
    docLeft: pos.left,
    createdAt: thread.createdAt,
  };
}

export function countCurrentRouteComments(opts: {
  readonly notes: readonly Note[];
  readonly threads: readonly Thread[];
  readonly currentRoute?: string;
  readonly artifactId?: string;
}): number {
  let count = 0;
  for (const note of opts.notes) {
    if (matchesRoute(note.anchor, opts.currentRoute, opts.artifactId)) {
      count += 1;
    }
  }
  for (const thread of opts.threads) {
    if (
      !thread.resolved &&
      matchesRoute(thread.anchor, opts.currentRoute, opts.artifactId)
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
    if (matchesRoute(note.anchor, opts.currentRoute, opts.artifactId)) {
      entries.push(buildNoteCommentEntry(note));
    }
  }
  for (const thread of opts.threads) {
    if (
      !thread.resolved &&
      matchesRoute(thread.anchor, opts.currentRoute, opts.artifactId)
    ) {
      entries.push(buildThreadCommentEntry(thread, opts.unreadThreadIds));
    }
  }
  entries.sort((a, b) => {
    const ap = a.anchorKind === "page" ? 0 : 1;
    const bp = b.anchorKind === "page" ? 0 : 1;
    return (
      ap - bp ||
      a.docTop - b.docTop ||
      a.docLeft - b.docLeft ||
      a.createdAt.localeCompare(b.createdAt)
    );
  });
  return entries;
}

export function filterPageComments(
  entries: readonly PageCommentEntry[],
  rawQuery: string,
): PageCommentEntry[] {
  const query = rawQuery.trim();
  const terms = extractSearchTerms(query);
  if (terms.length === 0) return [...entries];
  const lowerTerms = terms.map((t) => t.toLowerCase());
  const matched: Array<{ entry: PageCommentEntry; rank: number; idx: number }> =
    [];
  entries.forEach((entry, idx) => {
    const combined =
      `${entry.label} ${entry.snippet} ${entry.searchTexts.join(" ")}`.toLowerCase();
    if (!lowerTerms.every((t) => combined.includes(t))) return;
    let snippet = entry.snippet;
    let rank = 2;
    if (lowerTerms.some((t) => entry.snippet.toLowerCase().includes(t))) {
      snippet = buildMatchExcerpt(entry.snippet, query, 46);
      rank = 0;
    } else {
      const deeper = entry.searchTexts.find((txt) =>
        lowerTerms.some((t) => txt.toLowerCase().includes(t)),
      );
      if (deeper) {
        snippet = buildMatchExcerpt(deeper, query, 46);
        rank = 1;
      } else if (
        lowerTerms.some((t) => entry.label.toLowerCase().includes(t))
      ) {
        rank = 0;
      }
    }
    matched.push({
      entry: snippet === entry.snippet ? entry : { ...entry, snippet },
      rank,
      idx,
    });
  });
  matched.sort((a, b) => a.rank - b.rank || a.idx - b.idx);
  return matched.map((m) => m.entry);
}
