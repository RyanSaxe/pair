import { useState, type RefObject } from "react";
import {
  SEARCH_SNIPPET_MARK_CLOSE,
  SEARCH_SNIPPET_MARK_OPEN,
  type NotificationItem,
} from "@ryansaxe/pair-protocol";
import type {
  FeedbackState,
  ThreadOption,
} from "@ryansaxe/pair-protocol/overlay-types";
import { useElementEvent } from "../hooks/useDomPrimitives.ts";
import {
  activeThreadError,
  activeThreadStatus,
  isWakeDeliveryFailed,
  resolveVisibleStatusText,
} from "../state/runStatus.ts";
import { reconcileDeliveredReplyAliases } from "../state/threadStore.ts";
import {
  buildSearchPattern,
  splitMatches,
  textMatchesSearchQuery,
  windowSnippetAroundMatch,
  type PendingWorkbenchReply,
  type SnippetSegment,
  type WorkbenchItem,
  type WorkbenchListSection,
  type WorkbenchMessage,
  type WorkbenchThreadItem,
} from "./workbenchModel.ts";

export function resolveActiveThreadOptions(thread: {
  readonly resolved?: boolean;
  readonly options?: readonly ThreadOption[];
  readonly messages: readonly {
    readonly author: "reviewer" | "agent";
    readonly selectedOptionId?: string;
  }[];
  readonly hasOlderMessages?: boolean;
  readonly hasPendingReply?: boolean;
}): readonly ThreadOption[] {
  if (
    thread.resolved ||
    !thread.options?.length ||
    thread.hasOlderMessages ||
    thread.hasPendingReply
  ) {
    return [];
  }
  const answered = thread.messages.some(
    (msg) => msg.author === "reviewer" || Boolean(msg.selectedOptionId),
  );
  return answered ? [] : thread.options;
}

function stripInlineMarkdown(text: string): string {
  return text
    .replaceAll(/`+([^`\n]*)`+/g, "$1")
    .replaceAll(/!?\[([^\]\n]+)\]\([^)\n]+\)/g, "$1")
    .replaceAll(/\*\*\*([^\s\n](?:[^\n]*?[^\s\n])?)\*\*\*/g, "$1")
    .replaceAll(/\*\*([^\s\n](?:[^\n]*?[^\s\n])?)\*\*/g, "$1")
    .replaceAll(
      /(^|[^\w])__([^\s_\n](?:[^_\n]*[^\s_\n])?)__(?=$|[^\w])/g,
      "$1$2",
    )
    .replaceAll(/~~([^\s~\n](?:[^~\n]*[^\s~\n])?)~~/g, "$1")
    .replaceAll(/\*([^\s*\n](?:[^*\n]*[^\s*\n])?)\*/g, "$1")
    .replaceAll(
      /(^|[^\w])_([^\s_\n](?:[^_\n]*[^\s_\n])?)_(?=$|[^\w])/g,
      "$1$2",
    );
}

export function summarizeLine(text: string, fallback: string): string {
  const firstLine = text.split(/\r?\n/).find((line) => line.trim()) ?? fallback;
  const line = stripInlineMarkdown(firstLine.trim()).trim() || fallback;
  return line.length > 88 ? `${line.slice(0, 87).trimEnd()}…` : line;
}

const stripSnippetMarks = (text: string): string =>
  text
    .replaceAll(SEARCH_SNIPPET_MARK_OPEN, "")
    .replaceAll(SEARCH_SNIPPET_MARK_CLOSE, "");

const normalizeCompare = (text: string): string =>
  stripSnippetMarks(text).replaceAll(/\s+/g, " ").trim().toLowerCase();

function isDuplicateText(candidate: string, title: string): boolean {
  const normalized = normalizeCompare(candidate);
  return !normalized || normalized === normalizeCompare(title);
}

function stripLeadingTitle(candidate: string, title: string): string {
  const text = candidate.trim();
  const prefix = title.trim();
  if (!prefix || !text.toLowerCase().startsWith(prefix.toLowerCase())) {
    return text;
  }
  return text
    .slice(prefix.length)
    .replace(/^[\s:·—–-]+/, "")
    .trim();
}

export function cleanPagePreviewSnippet(
  snippet: string,
  title: string,
): string {
  const cleaned = stripLeadingTitle(stripSnippetMarks(snippet), title)
    .replace(/\s+\.{3}$/, "…")
    .trim();
  return isDuplicateText(cleaned, title) ? "" : cleaned;
}

const SNIPPET_MARK_RE = new RegExp(
  `${SEARCH_SNIPPET_MARK_OPEN}([^${SEARCH_SNIPPET_MARK_CLOSE}]*)${SEARCH_SNIPPET_MARK_CLOSE}`,
);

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

const threadPreviewCandidates = (
  item: WorkbenchThreadItem,
): readonly (string | null)[] => [
  listCurrentThreadUpdates(item).find((u) => !u.statusLabel)?.summary ?? null,
  item.messages.at(-1)?.markdown ?? null,
  item.messages[0]?.markdown ?? null,
  item.anchorQuote,
  item.options.map((opt) => opt.label).join(" · "),
  item.targetTitle,
];

function previewCandidates(item: WorkbenchItem): readonly (string | null)[] {
  if (item.kind === "thread") return threadPreviewCandidates(item);
  if (item.kind === "note") return [item.anchorQuote, item.note.text];
  if (item.kind === "notification") return [item.notification.summary];
  return item.snippet.includes(SEARCH_SNIPPET_MARK_OPEN)
    ? [item.snippet, item.subtitle]
    : [item.subtitle, item.snippet];
}

function formatRouteOrigin(route: string | null | undefined): string {
  if (!route) return "";
  const trimmed = route.replace(/\/+$/, "");
  const seg =
    /\/p\/([^/?#]+)$/.exec(trimmed)?.[1] ?? trimmed.split("/").at(-1) ?? "";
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

function searchSnippetSources(item: WorkbenchItem): readonly (string | null)[] {
  if (item.kind === "thread") {
    return [
      item.searchSnippet ?? null,
      ...item.messages.map((msg) => msg.markdown),
      item.anchorQuote,
      ...item.options.map((opt) => opt.label),
      ...item.updates.map((u) => u.summary),
    ];
  }
  if (item.kind === "page") return [item.snippet, item.subtitle];
  if (item.kind === "note") return [item.note.text, item.anchorQuote];
  return item.updates.map((u) => u.summary);
}

export function resolveSearchMatchSnippet(
  item: WorkbenchItem,
  searchText: string,
): string {
  for (const raw of searchSnippetSources(item)) {
    if (!raw || !textMatchesSearchQuery(raw, searchText)) continue;
    const plain = raw.includes(SEARCH_SNIPPET_MARK_OPEN)
      ? raw
      : stripInlineMarkdown(raw);
    const trimmed = plain.trim();
    if (!trimmed) continue;
    const once = stripLeadingTitle(trimmed, item.title);
    const stripped = stripLeadingTitle(once, item.title) || once;
    const candidate =
      stripped && textMatchesSearchQuery(stripped, searchText)
        ? stripped
        : trimmed;
    if (!isDuplicateText(candidate, item.title)) {
      return windowSnippetAroundMatch(candidate, searchText);
    }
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

// ── Progressive row windowing ──

const INITIAL_VISIBLE_ROWS = 40;
const ROW_CHUNK_SIZE = 40;
const LOAD_MORE_THRESHOLD_PX = 900;

export function sliceSectionsToLimit(
  sections: readonly WorkbenchListSection[],
  limit: number,
): readonly WorkbenchListSection[] {
  let remaining = Math.max(0, limit);
  const out: WorkbenchListSection[] = [];
  for (const section of sections) {
    if (remaining <= 0) break;
    if (section.items.length <= remaining) {
      out.push(section);
      remaining -= section.items.length;
      continue;
    }
    out.push({ ...section, items: section.items.slice(0, remaining) });
    remaining = 0;
  }
  return out;
}

export function useProgressiveRowWindow(opts: {
  readonly scrollRef: RefObject<HTMLElement | null>;
  readonly resetKey: string;
  readonly totalCount: number;
  readonly selectedIndex: number;
}): number {
  const { scrollRef, resetKey, totalCount, selectedIndex } = opts;
  const [windowState, setWindowState] = useState(() => ({
    key: resetKey,
    limit: INITIAL_VISIBLE_ROWS,
  }));
  const baseLimit =
    windowState.key === resetKey ? windowState.limit : INITIAL_VISIBLE_ROWS;
  const visibleLimit = Math.min(
    totalCount,
    selectedIndex >= 0 ? Math.max(baseLimit, selectedIndex + 20) : baseLimit,
  );

  useElementEvent({
    ref: scrollRef,
    type: "scroll",
    enabled: visibleLimit < totalCount,
    handler: () => {
      const el = scrollRef.current;
      if (
        !el ||
        el.scrollHeight - el.scrollTop - el.clientHeight >
          LOAD_MORE_THRESHOLD_PX
      ) {
        return;
      }
      setWindowState((prev) => {
        const cur = prev.key === resetKey ? prev.limit : INITIAL_VISIBLE_ROWS;
        const next = Math.min(
          totalCount,
          Math.max(cur, visibleLimit) + ROW_CHUNK_SIZE,
        );
        return prev.key === resetKey && prev.limit === next
          ? prev
          : { key: resetKey, limit: next };
      });
    },
  });

  return visibleLimit;
}

// ── Thread live derivation for Workbench detail pane ──

export interface ThreadLiveState {
  readonly rawStatusText?: string;
  readonly statusText?: string;
  readonly runError?: string;
  readonly unsent: readonly PendingWorkbenchReply[];
  readonly undelivered?: WorkbenchMessage;
}

export function deriveThreadLiveState(
  item: WorkbenchThreadItem,
  feedback: FeedbackState,
  pending: readonly PendingWorkbenchReply[],
): ThreadLiveState {
  const { artifactId, status, runs, threads } = feedback;
  const local = threads.find((t) => t.id === item.threadId);
  const target = local ? { kind: "thread" as const, thread: local } : null;
  const rawStatusText = target
    ? activeThreadStatus(target, status, { artifactId, runs })
    : item.activeStatusText;
  const runError = target
    ? activeThreadError(target, status, { artifactId, runs })
    : undefined;
  const unsent = reconcileDeliveredReplyAliases({
    targetId: item.targetId,
    threadId: item.threadId,
    messages: item.messages,
    pending,
  });
  const last = unsent.length === 0 ? item.messages.at(-1) : undefined;
  const isAck =
    last?.author === "reviewer" && last.id === item.acknowledgedMessageId;
  return {
    rawStatusText,
    statusText: resolveVisibleStatusText(item.messages, rawStatusText),
    runError,
    unsent,
    undelivered: !isAck && isWakeDeliveryFailed(last) ? last : undefined,
  };
}

export function findOpeningMessage(
  item: WorkbenchThreadItem,
): WorkbenchMessage | undefined {
  const first = item.messages[0];
  const text = first?.markdown.trim();
  return item.typeLabel === "Ask" && text && text !== item.title.trim()
    ? first
    : undefined;
}
