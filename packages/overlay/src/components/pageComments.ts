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
  return formatAttachmentFallback(note.attachments.length, "Note");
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
  const snippet = summarizeNoteSnippet(note);
  const fullText = note.text.replaceAll(/\s+/g, " ").trim();
  return {
    id: note.id,
    itemType: "note",
    anchor: note.anchor,
    anchorKind: note.anchor.kind,
    variant: resolveNoteVariant(note),
    status: isSent ? "sent" : "draft",
    isUnread: false,
    label: formatAnchorLabel(note.anchor),
    snippet,
    searchTexts: fullText ? [fullText] : [snippet],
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
  const snippet = summarizeThreadSnippet(thread, isUnread);
  const searchTexts = thread.messages
    .map((msg, idx) => {
      const cleaned = msg.markdown.replaceAll(/\s+/g, " ").trim();
      if (!cleaned) return "";
      return idx > 0 && msg.author === "agent" ? `Agent: ${cleaned}` : cleaned;
    })
    .filter((text) => text.length > 0);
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

function matchesAllTerms(haystack: string, terms: readonly string[]): boolean {
  const lower = haystack.toLowerCase();
  return terms.every((term) => lower.includes(term.toLowerCase()));
}

function pickMatchedSnippet(
  entry: PageCommentEntry,
  query: string,
  terms: readonly string[],
): { readonly snippet: string; readonly rank: number } {
  const labelLower = entry.label.toLowerCase();
  const snippetLower = entry.snippet.toLowerCase();
  const primaryMatch = terms.some((t) =>
    snippetLower.includes(t.toLowerCase()),
  );
  if (primaryMatch) {
    return { snippet: buildMatchExcerpt(entry.snippet, query, 46), rank: 0 };
  }
  const deeper = entry.searchTexts.find((text) =>
    terms.some((t) => text.toLowerCase().includes(t.toLowerCase())),
  );
  if (deeper) {
    return { snippet: buildMatchExcerpt(deeper, query, 46), rank: 1 };
  }
  const labelMatch = terms.some((t) => labelLower.includes(t.toLowerCase()));
  return { snippet: entry.snippet, rank: labelMatch ? 0 : 2 };
}

export function filterPageComments(
  entries: readonly PageCommentEntry[],
  rawQuery: string,
): PageCommentEntry[] {
  const query = rawQuery.trim();
  const terms = extractSearchTerms(query);
  if (terms.length === 0) return [...entries];
  const matched: Array<{ entry: PageCommentEntry; rank: number; idx: number }> =
    [];
  entries.forEach((entry, idx) => {
    const combined = `${entry.label} ${entry.snippet} ${entry.searchTexts.join(" ")}`;
    if (!matchesAllTerms(combined, terms)) return;
    const picked = pickMatchedSnippet(entry, query, terms);
    matched.push({
      entry:
        picked.snippet === entry.snippet
          ? entry
          : { ...entry, snippet: picked.snippet },
      rank: picked.rank,
      idx,
    });
  });
  matched.sort((a, b) => a.rank - b.rank || a.idx - b.idx);
  return matched.map((item) => item.entry);
}
