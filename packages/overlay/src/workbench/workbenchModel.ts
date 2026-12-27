import type { SearchHit, NotificationItem } from "@ryansaxe/pair-protocol";
import type {
  Attachment,
  Note,
  NoteOutcome,
  Thread,
  ThreadMessage,
  ThreadOption,
} from "@ryansaxe/pair-protocol/overlay-types";
import type { UnifiedInboxThreadInput } from "../state/notifications.ts";
import { isWakeDeliveryFailed } from "../store/optimisticFeedback.ts";

export {
  formatFullTimestamp,
  formatMessageTimestamp,
  formatShortAge,
} from "../state/storeUtils.ts";

interface TokenMatch {
  readonly raw: string;
  readonly value: string;
  readonly start: number;
  readonly end: number;
}

interface NamespaceTokenSpan extends TokenMatch {
  readonly unknown: boolean;
}

export interface MirrorSegment {
  readonly kind: "text" | "token";
  readonly text: string;
  readonly unknown: boolean;
}

export interface ParsedWorkbenchQuery {
  readonly raw: string;
  readonly searchText: string;
  readonly activeNamespace: string | null;
  readonly unknownNamespace: string | null;
  readonly token: NamespaceTokenSpan | null;
  readonly segments: readonly MirrorSegment[];
}

export interface NamespaceCompletionState {
  readonly tokenStart: number;
  readonly tokenEnd: number;
  readonly prefix: string;
  readonly matches: readonly string[];
  readonly unknownPrefix: string | null;
}

const NAMESPACE_TOKEN_RE = /(?:^|\s)(in:(\S*))/gi;

function findNamespaceTokens(raw: string): TokenMatch[] {
  return Array.from(raw.matchAll(NAMESPACE_TOKEN_RE), (hit) => {
    const [full, token = "", value = ""] = hit;
    const end = hit.index + full.length;
    return { raw: token, value, start: end - token.length, end };
  });
}

const collapseSpaces = (text: string): string =>
  text.replaceAll(/\s+/g, " ").trim();

const removeNamespaceTokens = (raw: string): string =>
  collapseSpaces(raw.replaceAll(NAMESPACE_TOKEN_RE, " "));

const matchPrefix = (namespaces: readonly string[], prefix: string): string[] =>
  namespaces.filter((ns) => ns.toLowerCase().startsWith(prefix.toLowerCase()));

const textSegment = (text: string): MirrorSegment => ({
  kind: "text",
  text,
  unknown: false,
});

/** A prefix still being typed is not unknown yet; one left behind is. */
function resolveNamespace(
  token: TokenMatch,
  knownNamespaces: readonly string[],
  caret: number | null,
) {
  const candidates = matchPrefix(knownNamespaces, token.value);
  const active =
    candidates.find((ns) => ns.length === token.value.length) ?? null;
  const caretInToken =
    caret !== null && caret >= token.start && caret <= token.end;
  const stillTyping = caretInToken && candidates.length > 0;
  return { active, unknown: token.value !== "" && !active && !stillTyping };
}

export function parseWorkbenchQuery(options: {
  readonly raw: string;
  readonly knownNamespaces: readonly string[];
  readonly caret?: number | null;
}): ParsedWorkbenchQuery {
  const { raw, knownNamespaces, caret = null } = options;
  const first = findNamespaceTokens(raw)[0];
  if (!first) {
    return {
      raw,
      searchText: raw.trim(),
      activeNamespace: null,
      unknownNamespace: null,
      token: null,
      segments: raw ? [textSegment(raw)] : [],
    };
  }
  const { active, unknown } = resolveNamespace(first, knownNamespaces, caret);
  const before = raw.slice(0, first.start);
  const after = raw.slice(first.end);
  const token: MirrorSegment = { kind: "token", text: first.raw, unknown };
  return {
    raw,
    searchText: `${before.trim()} ${after.trim()}`.trim(),
    activeNamespace: active,
    unknownNamespace: unknown ? first.value : null,
    token: { ...first, unknown },
    segments: [textSegment(before), token, textSegment(after)].filter(
      (seg) => seg.text,
    ),
  };
}

export function detectNamespaceCompletion(options: {
  readonly raw: string;
  readonly caret: number;
  readonly knownNamespaces: readonly string[];
}): NamespaceCompletionState | null {
  const { raw, caret, knownNamespaces } = options;
  const active = findNamespaceTokens(raw).find(
    (tok) => caret >= tok.start + "in:".length && caret <= tok.end,
  );
  if (!active) return null;
  const prefix = active.value;
  const matches = matchPrefix(knownNamespaces, prefix);
  const alreadyComplete =
    matches.length === 1 &&
    matches[0]?.length === prefix.length &&
    caret === active.end;
  if (alreadyComplete) return null;
  return {
    tokenStart: active.start,
    tokenEnd: active.end,
    prefix,
    matches,
    unknownPrefix: matches.length === 0 && prefix ? prefix : null,
  };
}

export function applyNamespaceCompletion(options: {
  readonly raw: string;
  readonly tokenStart: number;
  readonly tokenEnd: number;
  readonly namespace: string;
}): { readonly query: string; readonly caret: number } {
  const { raw, tokenStart, tokenEnd, namespace } = options;
  const before = removeNamespaceTokens(raw.slice(0, tokenStart));
  const after = removeNamespaceTokens(raw.slice(tokenEnd));
  const head = `${before ? `${before} ` : ""}in:${namespace} `;
  return { query: `${head}${after}`, caret: head.length };
}

export const hasNamespaceToken = (rawQuery: string): boolean =>
  findNamespaceTokens(rawQuery).length > 0;

export function setNamespaceInQuery(
  rawQuery: string,
  namespace: string | null,
): string {
  const text = removeNamespaceTokens(rawQuery);
  return namespace ? `in:${namespace} ${text}` : text;
}

export function collectNamespaces(options: {
  readonly hits: readonly SearchHit[];
  readonly activeNamespace: string | null;
  readonly knownNamespaces: readonly string[];
}): string[] {
  const names = new Set([
    ...options.knownNamespaces,
    ...options.hits.map((hit) => hit.document.namespace),
    options.activeNamespace ?? "",
  ]);
  names.delete("");
  return Array.from(names).toSorted((a, b) => a.localeCompare(b));
}

/**
 * Zero-layout-shift DOM search highlighting, match stepping, and excerpt
 * helpers shared across CommentsDrawer, ThreadMessages, and CommandSheet.
 */

export function extractSearchTerms(query: string): string[] {
  const seen = new Set<string>();
  const terms: string[] = [];
  for (const raw of query.trim().split(/[\s"()[\]*:]+/)) {
    const term = raw.trim();
    if (!term || /^(?:AND|OR|NOT)$/i.test(term)) continue;
    const key = term.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    terms.push(term);
  }
  return terms.toSorted((a, b) => b.length - a.length);
}

function buildSearchPattern(query: string): RegExp | null {
  const terms = extractSearchTerms(query);
  if (terms.length === 0) return null;
  const escaped = terms.map((v) => v.replaceAll(/[.*+?^${}()|[\]\\]/g, "\\$&"));
  return new RegExp(`(${escaped.join("|")})`, "gi");
}

interface SnippetSegment {
  readonly text: string;
  readonly match: boolean;
}

/** Splitting on a pattern with one group puts the matches at odd positions. */
const splitMatches = (text: string, pattern: RegExp): SnippetSegment[] =>
  text
    .split(pattern)
    .map((part, idx) => ({ text: part, match: idx % 2 === 1 }))
    .filter((seg) => seg.text);

function snapExcerptStart(
  text: string,
  start: number,
  hitIndex: number,
): number {
  if (start <= 0 || text[start - 1] === " ") return start;
  const nextSpace = text.indexOf(" ", start);
  return nextSpace !== -1 && nextSpace < hitIndex ? nextSpace + 1 : start;
}

export function buildMatchExcerpt(
  rawText: string,
  query: string,
  maxLen = 110,
): string {
  const text = rawText.replaceAll(/\s+/g, " ").trim();
  const pattern = buildSearchPattern(query);
  if (!pattern || text.length <= maxLen) return text;
  const hit = pattern.exec(text);
  if (!hit || hit.index < 0) return text;
  const end = Math.min(
    text.length,
    Math.max(0, hit.index - Math.floor(maxLen * 0.35)) + maxLen,
  );
  const start = snapExcerptStart(text, Math.max(0, end - maxLen), hit.index);
  return `${start > 0 ? "…" : ""}${text.slice(start, end).trim()}${end < text.length ? "…" : ""}`;
}

const SKIP_TAGS = new Set([
  "BUTTON",
  "INPUT",
  "TEXTAREA",
  "SELECT",
  "SCRIPT",
  "STYLE",
  "SVG",
]);

function shouldSkipTextNode(node: Text): boolean {
  const parent = node.parentElement;
  if (
    !parent ||
    parent.classList.contains("pair-hit") ||
    parent.closest("[data-no-search-hit='true']")
  ) {
    return true;
  }
  for (let cur: HTMLElement | null = parent; cur; cur = cur.parentElement) {
    if (SKIP_TAGS.has(cur.tagName)) return true;
  }
  return false;
}

function clearDomSearchHighlights(container: HTMLElement): void {
  for (const mark of container.querySelectorAll("mark.pair-hit")) {
    const parent = mark.parentNode;
    if (!parent) continue;
    parent.replaceChild(document.createTextNode(mark.textContent ?? ""), mark);
    parent.normalize();
  }
}

function wrapTextNodeMatches(textNode: Text, pattern: RegExp): number {
  const segments = splitMatches(textNode.data, pattern);
  const nodes = segments.map(({ text, match }) => {
    if (!match) return document.createTextNode(text);
    const mark = document.createElement("mark");
    mark.className = "pair-hit";
    mark.textContent = text;
    return mark;
  });
  const total = segments.filter((seg) => seg.match).length;
  if (total > 0) textNode.replaceWith(...nodes);
  return total;
}

export function setActiveDomHighlight(
  container: HTMLElement,
  index: number,
): HTMLElement | null {
  const marks = container.querySelectorAll("mark.pair-hit");
  if (marks.length === 0) return null;
  const clamped = ((index % marks.length) + marks.length) % marks.length;
  let activeEl: HTMLElement | null = null;
  marks.forEach((el, idx) => {
    if (idx === clamped && el instanceof HTMLElement) {
      el.setAttribute("data-active", "true");
      activeEl = el;
    } else {
      el.removeAttribute("data-active");
    }
  });
  return activeEl;
}

export function applyDomSearchHighlights(
  container: HTMLElement,
  query: string,
  activeIndex = 0,
): {
  readonly total: number;
  readonly activeEl: HTMLElement | null;
  readonly cleanup: () => void;
} {
  clearDomSearchHighlights(container);
  const pattern = buildSearchPattern(query);
  if (!pattern) return { total: 0, activeEl: null, cleanup: () => {} };
  const walker = document.createTreeWalker(container, NodeFilter.SHOW_TEXT);
  const textNodes: Text[] = [];
  while (walker.nextNode()) {
    const cur = walker.currentNode;
    if (cur instanceof Text && !shouldSkipTextNode(cur)) textNodes.push(cur);
  }
  let total = 0;
  for (const textNode of textNodes) {
    total += wrapTextNodeMatches(textNode, pattern);
  }
  return {
    total,
    activeEl: setActiveDomHighlight(container, activeIndex),
    cleanup: () => clearDomSearchHighlights(container),
  };
}

export function centerMatchInsideScroll(
  container: HTMLElement,
  activeEl: HTMLElement,
): void {
  const box = container.getBoundingClientRect();
  const hit = activeEl.getBoundingClientRect();
  if (box.height <= 0) return;
  const delta = hit.top - box.top - box.height / 2 + hit.height / 2;
  container.scrollTop = Math.max(0, container.scrollTop + delta);
}

const CTRL_STEP_KEYS: Readonly<Record<string, -1 | 1>> = { n: 1, p: -1 };

/** Ctrl+N and Ctrl+P, or the browser's own find keys: F3 and Ctrl/Cmd+G. */
export function matchStepDeltaForKey(ev: {
  readonly key: string;
  readonly ctrlKey: boolean;
  readonly metaKey: boolean;
  readonly altKey: boolean;
  readonly shiftKey: boolean;
}): -1 | 1 | 0 {
  if (ev.altKey) return 0;
  const key = ev.key.toLowerCase();
  const hasCommand = ev.metaKey || ev.ctrlKey;
  if (hasCommand ? key === "g" : key === "f3") return ev.shiftKey ? -1 : 1;
  return ev.ctrlKey && !ev.metaKey && !ev.shiftKey
    ? (CTRL_STEP_KEYS[key] ?? 0)
    : 0;
}

/** Uses the server's `[match]` marks, or finds the query when there are none. */
export function parseSnippetHighlights(
  snippet: string,
  query = "",
): SnippetSegment[] {
  const marked = splitMatches(snippet, /\[([^\]]*)\]/);
  const pattern = buildSearchPattern(query);
  if (pattern && !marked.some((seg) => seg.match)) {
    return splitMatches(snippet, pattern);
  }
  return marked.map(({ text, match }) => ({
    text: match ? text : text.replaceAll("[", ""),
    match,
  }));
}

export type WorkbenchView = "inbox" | "waiting" | "hubs" | "search";
export type OpenFilterMenu = "scope" | "kind" | "status" | null;

export const VIEWS: Readonly<
  Record<WorkbenchView, { label: string; back: string; placeholder: string }>
> = {
  inbox: { label: "Inbox", back: "Inbox", placeholder: "Filter inbox…" },
  waiting: {
    label: "Waiting on agent",
    back: "Waiting",
    placeholder: "Filter waiting…",
  },
  hubs: { label: "Hubs", back: "Hubs", placeholder: "Filter hubs…" },
  search: { label: "Search", back: "Search", placeholder: "Search…" },
};

/** Local and cross-target threads share the overlay's own message shape. */
export type WorkbenchMessage = ThreadMessage & { readonly ack?: boolean };

export interface RemoteEnrichedThread {
  readonly id: string;
  readonly targetId: string;
  readonly targetTitle: string;
  readonly namespace: string;
  readonly href: string;
  readonly title?: string;
  readonly state: "unread" | "replying" | "waiting" | "resolved";
  readonly anchorType: "text" | "element" | "region" | "page" | "external";
  readonly anchorRoute?: string;
  readonly anchorQuote?: string;
  readonly anchorLabel?: string;
  readonly anchorHref?: string;
  readonly activeStatusText?: string;
  readonly acknowledgedMessageId?: string;
  readonly options: readonly ThreadOption[];
  readonly messages: readonly WorkbenchMessage[];
  readonly totalMessageCount?: number;
  readonly hasOlderMessages?: boolean;
  readonly updatedAt: string;
}

interface WorkbenchItemBase {
  /** Pages pin under `docId`; every other item pins under its key. */
  readonly key: string;
  readonly targetId: string;
  readonly title: string;
  readonly namespace: string;
  readonly unread: boolean;
  readonly isPinned: boolean;
  readonly updatedAt: string;
}

export interface WorkbenchThreadItem extends WorkbenchItemBase {
  readonly kind: "thread";
  readonly typeLabel: "Ask" | "Thread";
  readonly threadId: string;
  readonly isLocal: boolean;
  readonly isExternal: boolean;
  readonly isOnCurrentRoute: boolean;
  readonly anchorRoute: string | null;
  readonly targetTitle: string;
  readonly sourceLabel: string | null;
  readonly sourceHref: string | null;
  readonly contextHref?: string | null;
  readonly anchorQuote: string | null;
  readonly options: readonly ThreadOption[];
  readonly messages: readonly WorkbenchMessage[];
  readonly totalMessageCount?: number;
  readonly hasOlderMessages?: boolean;
  readonly resolved: boolean;
  readonly activeStatusText?: string;
  readonly acknowledgedMessageId?: string;
  /** Explicitly linked notifications about this thread, newest first. */
  readonly updates: readonly NotificationItem[];
}

export interface WorkbenchNotificationItem extends WorkbenchItemBase {
  readonly kind: "notification";
  readonly typeLabel: "Update";
  /** The newest member of `updates`, which it also contains. */
  readonly notification: NotificationItem;
  readonly updates: readonly NotificationItem[];
}

export interface WorkbenchNoteItem extends WorkbenchItemBase {
  readonly kind: "note";
  readonly typeLabel: "Note";
  readonly note: Note;
  readonly outcome: NoteOutcome | null;
  readonly anchorQuote: string | null;
}

export interface WorkbenchPageItem extends WorkbenchItemBase {
  readonly kind: "page";
  readonly typeLabel: "Page";
  readonly docId: string;
  readonly subtitle: string;
  readonly snippet: string;
  readonly href: string;
  readonly isCurrent: boolean;
  readonly revision: number;
  readonly hubHit: SearchHit | null;
}

export type WorkbenchItem =
  | WorkbenchThreadItem
  | WorkbenchNotificationItem
  | WorkbenchNoteItem
  | WorkbenchPageItem;

export interface WorkbenchListSection {
  readonly title: string | null;
  readonly tone?: "warn";
  readonly items: readonly WorkbenchItem[];
}

export interface PageVersionEntry {
  readonly revision: number;
  readonly updatedAt: string;
  readonly summary: string;
  readonly href: string;
  readonly isLatest: boolean;
}

export interface PendingWorkbenchReply {
  readonly id: string;
  readonly targetId: string;
  readonly threadId: string;
  readonly text: string;
  readonly selectedOptionId?: string;
  readonly attachments?: readonly Attachment[];
  readonly status: "sending" | "failed";
  readonly createdAt: string;
}

export function patchWhere<T extends object>(
  list: readonly T[],
  matches: (item: T) => boolean,
  partial: Partial<T>,
): T[] {
  return list.map((item) => (matches(item) ? { ...item, ...partial } : item));
}

export function buildCanonicalPreviewSrc(
  href: string,
  theme?: "light" | "dark",
): string {
  const [base = href] = href.split("#", 1);
  const themePart = theme ? `&__pair_theme=${theme}` : "";
  return `${base}${base.includes("?") ? "&" : "?"}__pair_preview=1${themePart}`;
}

export function parseInboxLocationParams(search: string): {
  readonly openInbox: boolean;
  readonly threadId: string | null;
} {
  const params = new URLSearchParams(search);
  const openInbox = ["1", "true"].includes(params.get("inbox") ?? "");
  return {
    openInbox,
    threadId: (openInbox && params.get("thread")?.trim()) || null,
  };
}

// ── Whose turn it is ──

export const listItemUpdates = (
  item: WorkbenchItem,
): readonly NotificationItem[] =>
  item.kind === "thread" || item.kind === "notification" ? item.updates : [];

export const isReviewAttentionItem = (item: WorkbenchItem): boolean =>
  item.kind === "notification" && item.notification.attention === "review";

/** An agent spoke last with no reaction, or a review-attention item awaits action. */
export function isWaitingOnYouItem(item: WorkbenchItem): boolean {
  if (isReviewAttentionItem(item)) return true;
  if (item.kind !== "thread" || item.resolved) return false;
  const last = item.messages.at(-1);
  return last?.author === "agent" && !last.ack && !last.reactions?.length;
}

/** An unresolved thread whose latest reviewer message failed agent wake delivery. */
export function isDeliveryFailedItem(item: WorkbenchItem): boolean {
  if (item.kind !== "thread" || item.resolved) return false;
  return isWakeDeliveryFailed(item.messages.at(-1));
}

export const isWaitingOnAgentItem = (item: WorkbenchItem): boolean =>
  item.kind === "thread" &&
  !item.resolved &&
  item.messages.at(-1)?.author === "reviewer" &&
  !isWakeDeliveryFailed(item.messages.at(-1));

/** An unanswered question stays pinned until the reviewer replies at least once. */
export const isNeedsAnswerItem = (item: WorkbenchItem): boolean =>
  item.kind === "thread" &&
  item.typeLabel === "Ask" &&
  !item.resolved &&
  item.unread &&
  !item.messages.some((msg) => msg.author === "reviewer");

// ── Hub and local copies of a thread ──

export type JoinedThread = UnifiedInboxThreadInput &
  (
    | { readonly remote: RemoteEnrichedThread; readonly local?: Thread }
    | { readonly remote?: undefined; readonly local: Thread }
  );

function deriveThreadFlags(
  resolved: boolean,
  unread: boolean,
  last: ThreadMessage | WorkbenchMessage | undefined,
) {
  return {
    resolved,
    unread: !resolved && unread,
    hasDeliveryFailure: !resolved && isWakeDeliveryFailed(last),
  };
}

/** Lists every thread once; local feedback overrides polled hub state. */
export function summarizeUnifiedThreads(options: {
  readonly remoteThreads: readonly RemoteEnrichedThread[];
  readonly localThreads: readonly Thread[];
  readonly artifactId: string;
  readonly unreadThreadIds: ReadonlySet<string>;
}): JoinedThread[] {
  const { artifactId, unreadThreadIds } = options;
  const localOnly = new Map(options.localThreads.map((t) => [t.id, t]));
  const joined = options.remoteThreads.map((remote): JoinedThread => {
    const { id, targetId, state } = remote;
    const local = targetId === artifactId ? localOnly.get(id) : undefined;
    if (local) localOnly.delete(id);
    const resolved = local ? local.resolved : state === "resolved";
    const unread = local ? unreadThreadIds.has(id) : state === "unread";
    const last = (local ?? remote).messages.at(-1);
    return {
      id,
      targetId,
      ...deriveThreadFlags(resolved, unread, last),
      remote,
      local,
    };
  });
  for (const local of localOnly.values()) {
    const flags = deriveThreadFlags(
      local.resolved,
      unreadThreadIds.has(local.id),
      local.messages.at(-1),
    );
    joined.push({ id: local.id, targetId: artifactId, ...flags, local });
  }
  return joined;
}

// ── One-line summaries ──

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

const normalizeCompare = (text: string): string =>
  text.replaceAll(/\[|\]/g, "").replaceAll(/\s+/g, " ").trim().toLowerCase();

export function isDuplicateText(candidate: string, title: string): boolean {
  const normalized = normalizeCompare(candidate);
  return !normalized || normalized === normalizeCompare(title);
}

export function stripLeadingTitle(candidate: string, title: string): string {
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
