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
import { collapseSpace } from "../lib/dom.ts";
import { anchorMatchesRoute } from "../route.ts";
import {
  buildMatchExcerpt,
  extractSearchTerms,
} from "../workbench/domHighlight.ts";

type PageCommentStatus = "draft" | "unread" | "open" | "sent";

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

interface RouteScope {
  readonly currentRoute?: string;
  readonly artifactId?: string;
}

export const matchesRoute = (
  anchor: Anchor,
  { currentRoute, artifactId }: RouteScope,
): boolean =>
  currentRoute === undefined ||
  anchorMatchesRoute(anchor, currentRoute, artifactId);

export function noteVariant(note: Note): "note" | "done" | "draft" {
  if (note.draft) return "draft";
  return note.submittedIn ? "done" : "note";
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

function attachmentFallback(count: number, emptyLabel: string): string {
  if (count === 1) return "1 attachment";
  return count > 1 ? `${count} attachments` : emptyLabel;
}

function summarizeThreadSnippet(thread: Thread, isUnread: boolean): string {
  const first = thread.messages[0];
  const last = thread.messages.at(-1);
  const msg = isUnread && last ? last : (first ?? last);
  if (!msg) return "Open thread";
  const raw = collapseSpace(msg.markdown);
  if (raw.length > 0) {
    const isAgentReply =
      isUnread && msg === last && last !== first && last.author === "agent";
    return isAgentReply ? `Agent: ${raw}` : raw;
  }
  return attachmentFallback(msg.attachments.length, "Open thread");
}

function buildNoteCommentEntry(note: Note): PageCommentEntry {
  const pos = measureDocumentPos(note.anchor);
  const fullText = collapseSpace(note.text);
  const snippet =
    fullText || attachmentFallback(note.attachments.length, "Note");
  return {
    id: note.id,
    itemType: "note",
    anchor: note.anchor,
    anchorKind: note.anchor.kind,
    variant: noteVariant(note),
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
      const cleaned = collapseSpace(msg.markdown);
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

interface CommentSource extends RouteScope {
  readonly notes: readonly Note[];
  readonly threads: readonly Thread[];
}

function onCurrentRoute(source: CommentSource) {
  return {
    notes: source.notes.filter((n) => matchesRoute(n.anchor, source)),
    threads: source.threads.filter(
      (t) => !t.resolved && matchesRoute(t.anchor, source),
    ),
  };
}

export function countCurrentRouteComments(source: CommentSource): number {
  const { notes, threads } = onCurrentRoute(source);
  return notes.length + threads.length;
}

const pageFirst = (entry: PageCommentEntry): number =>
  entry.anchorKind === "page" ? 0 : 1;

export function collectPageComments(
  source: CommentSource & { readonly unreadThreadIds: ReadonlySet<string> },
): PageCommentEntry[] {
  const { notes, threads } = onCurrentRoute(source);
  return [
    ...notes.map(buildNoteCommentEntry),
    ...threads.map((t) => buildThreadCommentEntry(t, source.unreadThreadIds)),
  ].toSorted(
    (a, b) =>
      pageFirst(a) - pageFirst(b) ||
      a.docTop - b.docTop ||
      a.docLeft - b.docLeft ||
      a.createdAt.localeCompare(b.createdAt),
  );
}

const has = (text: string, term: string): boolean =>
  text.toLowerCase().includes(term);

/** The excerpt that shows why an entry matched, best matches ranked first. */
function rankMatch(
  entry: PageCommentEntry,
  query: string,
  terms: readonly string[],
): { readonly entry: PageCommentEntry; readonly rank: number } | null {
  const hasAny = (text: string): boolean => terms.some((t) => has(text, t));
  const combined = [entry.label, entry.snippet, ...entry.searchTexts].join(" ");
  if (!terms.every((t) => has(combined, t))) return null;
  const inSnippet = hasAny(entry.snippet);
  const matched = inSnippet ? entry.snippet : entry.searchTexts.find(hasAny);
  if (matched === undefined) {
    return { entry, rank: hasAny(entry.label) ? 0 : 2 };
  }
  const snippet = buildMatchExcerpt(matched, query, 46);
  return { entry: { ...entry, snippet }, rank: inSnippet ? 0 : 1 };
}

export function filterPageComments(
  entries: readonly PageCommentEntry[],
  rawQuery: string,
): PageCommentEntry[] {
  const query = rawQuery.trim();
  const terms = extractSearchTerms(query).map((t) => t.toLowerCase());
  if (terms.length === 0) return [...entries];
  return entries
    .map((entry) => rankMatch(entry, query, terms))
    .filter((match) => match !== null)
    .toSorted((a, b) => a.rank - b.rank)
    .map((match) => match.entry);
}
