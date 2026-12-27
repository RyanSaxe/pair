import type { NotificationItem } from "@ryansaxe/pair-protocol";
import {
  isDuplicateText,
  stripInlineMarkdown,
  stripLeadingTitle,
  summarizeLine,
  textMatchesSearchQuery,
  windowSnippetAroundMatch,
  type WorkbenchItem,
  type WorkbenchThreadItem,
} from "./workbenchModel.ts";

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
      // Brackets mark a full-text match, which says more than the subtitle.
      return item.snippet.includes("[")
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
    const isFts = raw.includes("[");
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
