import {
  SEARCH_SNIPPET_MARK_CLOSE,
  SEARCH_SNIPPET_MARK_OPEN,
  type NotificationItem,
} from "@ryansaxe/pair-protocol";
import {
  buildSearchPattern,
  isDuplicateText,
  splitMatches,
  stripInlineMarkdown,
  stripLeadingTitle,
  summarizeLine,
  textMatchesSearchQuery,
  windowSnippetAroundMatch,
  type SnippetSegment,
  type WorkbenchItem,
  type WorkbenchThreadItem,
} from "./workbenchModel.ts";

const SNIPPET_MARK_RE = new RegExp(
  `${SEARCH_SNIPPET_MARK_OPEN}([^${SEARCH_SNIPPET_MARK_CLOSE}]*)${SEARCH_SNIPPET_MARK_CLOSE}`,
);

const stripSnippetMarks = (text: string): string =>
  text
    .replaceAll(SEARCH_SNIPPET_MARK_OPEN, "")
    .replaceAll(SEARCH_SNIPPET_MARK_CLOSE, "");

/** Uses the server's sentinel match marks, or finds the query when there are none. */
export function parseSnippetHighlights(
  snippet: string,
  query = "",
): SnippetSegment[] {
  const marked = splitMatches(snippet, SNIPPET_MARK_RE);
  const pattern = buildSearchPattern(query);
  if (pattern && !marked.some((seg) => seg.match)) {
    return splitMatches(stripSnippetMarks(snippet), pattern);
  }
  return marked.map(({ text, match }) => ({
    text: stripSnippetMarks(text),
    match,
  }));
}

/** Updates arriving at or after the thread's last message (older statuses fade away). */
export function listCurrentThreadUpdates(
  item: WorkbenchThreadItem,
): readonly NotificationItem[] {
  const lastReplyAt = item.messages.at(-1)?.createdAt ?? "";
  return item.updates.filter((update) => update.createdAt >= lastReplyAt);
}

function threadPreviewCandidates(
  item: WorkbenchThreadItem,
): readonly (string | null)[] {
  const newsSummary =
    listCurrentThreadUpdates(item).find((u) => !u.statusLabel)?.summary ?? null;
  return [
    newsSummary,
    item.messages.at(-1)?.markdown ?? null,
    item.messages[0]?.markdown ?? null,
    item.anchorQuote,
    item.options.map((opt) => opt.label).join(" · "),
    item.targetTitle,
  ];
}

function previewCandidates(item: WorkbenchItem): readonly (string | null)[] {
  switch (item.kind) {
    case "thread":
      return threadPreviewCandidates(item);
    case "note":
      return [item.anchorQuote, item.note.text];
    case "notification":
      return [item.notification.summary];
    case "page":
      // Sentinel marks indicate a full-text match, which says more than the subtitle.
      return item.snippet.includes(SEARCH_SNIPPET_MARK_OPEN)
        ? [item.snippet, item.subtitle]
        : [item.subtitle, item.snippet];
    default:
      return [];
  }
}

function formatRouteOrigin(route: string | null | undefined): string {
  if (!route) return "";
  const trimmed = route.replace(/\/+$/, "");
  const pageMatch = /\/p\/([^/?#]+)$/.exec(trimmed);
  const seg = pageMatch?.[1] ?? trimmed.split("/").at(-1) ?? "";
  if (!seg || seg === "index") return "";
  try {
    return decodeURIComponent(seg)
      .replace(/^r\d+-/, "")
      .replaceAll(/[-_]+/g, " ")
      .replace(/\b\w/g, (ch) => ch.toUpperCase());
  } catch {
    return seg;
  }
}

function resolveRowOrigin(
  item: WorkbenchItem,
  currentArtifactId: string,
): string {
  if (item.kind === "thread") {
    if (item.sourceLabel?.trim()) return item.sourceLabel.trim();
    const targetTitle = item.targetTitle.trim();
    if (!item.isLocal && targetTitle) return targetTitle;
    return formatRouteOrigin(item.anchorRoute) || targetTitle;
  }
  if (item.kind === "note") return formatRouteOrigin(item.note.anchor.route);
  if (item.kind === "notification" && item.targetId !== currentArtifactId) {
    return formatRouteOrigin(item.notification.href);
  }
  return "";
}

function cleanSnippetCandidate(
  raw: string,
  title: string,
  searchText: string,
): string {
  const trimmed = raw.trim();
  if (!trimmed) return "";
  const once = stripLeadingTitle(trimmed, title);
  const twice = stripLeadingTitle(once, title);
  const stripped = twice || once;
  const candidate =
    stripped && textMatchesSearchQuery(stripped, searchText)
      ? stripped
      : trimmed;
  return isDuplicateText(candidate, title) ? "" : candidate;
}

function searchSnippetSources(item: WorkbenchItem): readonly (string | null)[] {
  switch (item.kind) {
    case "thread":
      return [
        item.searchSnippet ?? null,
        ...item.messages.map((msg) => msg.markdown),
        item.anchorQuote,
        ...item.options.map((opt) => opt.label),
        ...item.updates.map((u) => u.summary),
      ];
    case "page":
      return [item.snippet, item.subtitle];
    case "note":
      return [item.note.text, item.anchorQuote];
    case "notification":
      return item.updates.map((u) => u.summary);
    default:
      return [];
  }
}

export function resolveSearchMatchSnippet(
  item: WorkbenchItem,
  searchText: string,
): string {
  for (const raw of searchSnippetSources(item)) {
    if (!raw || !textMatchesSearchQuery(raw, searchText)) continue;
    const isFts = raw.includes(SEARCH_SNIPPET_MARK_OPEN);
    const plain = isFts ? raw : stripInlineMarkdown(raw);
    const cleaned = cleanSnippetCandidate(plain, item.title, searchText);
    if (!cleaned) continue;
    return windowSnippetAroundMatch(cleaned, searchText);
  }
  return "";
}

/** Source (artifact or page) and the first preview that adds to the title. */
export function buildSubline(
  item: WorkbenchItem,
  currentArtifactId: string,
): { readonly origin: string; readonly preview: string } {
  const { title } = item;
  const rawOrigin = resolveRowOrigin(item, currentArtifactId);
  const origin =
    rawOrigin && !isDuplicateText(rawOrigin, title) ? rawOrigin : "";
  const preview =
    previewCandidates(item)
      .map((raw) => summarizeLine(stripLeadingTitle(raw ?? "", title), ""))
      .find(
        (line) =>
          !isDuplicateText(line, title) && !isDuplicateText(line, origin),
      ) ?? "";
  return { origin, preview };
}
