/**
 * Pure domain types, query/snippet parsing, filtering, sorting, and section
 * grouping for the Split Command Workbench.
 */
import type { NotificationItem, SearchHit } from "@ryansaxe/pair-protocol";
import type {
  Attachment,
  DeliveryReceipt,
  Note,
  NoteOutcome,
  SourceRef,
  StepRef,
  Thread,
  ThreadOption,
} from "@ryansaxe/pair-protocol/overlay-types";
import { anchorMatchesRoute, normalizeRoutePath } from "../route.ts";
import type { UnifiedInboxThreadInput } from "../state/notifications.ts";
export { parseSnippetHighlights } from "./domHighlight.ts";

export {
  formatCompactAge,
  formatFullTimestamp,
  formatMessageTimestamp,
  formatRelativeAge,
  formatShortAge,
} from "../state/timeFormat.ts";

// ── Domain Types ──

export type WorkbenchView = "inbox" | "waiting" | "hubs" | "search";
export type WorkbenchFocusZone = "search" | "list" | "pane";
export type WorkbenchSortMode = "default" | "inbox" | "search";
export type WorkbenchDistance = "here" | "scope" | "elsewhere";
export type OpenFilterMenu = "scope" | "kind" | "status" | null;

export type WorkbenchItemTypeLabel =
  | "Ask"
  | "Thread"
  | "Proposal"
  | "Update"
  | "Note"
  | "Page";

export interface WorkbenchMessage {
  readonly id: string;
  readonly author: "reviewer" | "agent";
  readonly text: string;
  readonly html?: string;
  readonly tsx?: string;
  readonly ack?: boolean;
  readonly agreed?: boolean;
  readonly reactions?: string[];
  readonly selectedOptionId?: string;
  readonly delivery?: DeliveryReceipt;
  readonly sources?: readonly SourceRef[];
  readonly steps?: readonly StepRef[];
  readonly attachments: readonly Attachment[];
  readonly createdAt: string;
}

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
  readonly anchorSource?: string;
  readonly anchorBranch?: string;
  readonly anchorHref?: string;
  readonly agreedMessageId?: string;
  readonly activeStatusText?: string;
  readonly acknowledgedMessageId?: string;
  readonly revision: number | null;
  readonly options: readonly ThreadOption[];
  readonly messages: readonly WorkbenchMessage[];
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface WorkbenchThreadItem {
  readonly kind: "thread";
  readonly typeLabel: "Ask" | "Thread";
  readonly key: string;
  readonly threadId: string;
  readonly targetId: string;
  readonly isLocal: boolean;
  readonly isExternal: boolean;
  readonly isAsk: boolean;
  readonly isOnCurrentRoute: boolean;
  readonly anchorRoute: string | null;
  readonly title: string;
  readonly namespace: string;
  readonly targetTitle: string;
  readonly sourceLabel: string | null;
  readonly sourceHref: string | null;
  readonly anchorQuote: string | null;
  readonly canLocateOnPage: boolean;
  readonly options: readonly ThreadOption[];
  readonly messages: readonly WorkbenchMessage[];
  readonly unread: boolean;
  readonly resolved: boolean;
  readonly isPinned: boolean;
  readonly pinDocId: string;
  readonly revision: number | null;
  readonly agreedMessageId?: string;
  readonly activeStatusText?: string;
  readonly acknowledgedMessageId?: string;
  readonly updatedAt: string;
}

export interface WorkbenchNotificationItem {
  readonly isPinned?: boolean;
  readonly kind: "notification";
  readonly typeLabel: "Proposal" | "Update";
  readonly key: string;
  readonly notification: NotificationItem;
  readonly title: string;
  readonly namespace: string;
  readonly unread: boolean;
  readonly updatedAt: string;
}

export interface WorkbenchNoteItem {
  readonly isPinned?: boolean;
  readonly kind: "note";
  readonly typeLabel: "Note";
  readonly key: string;
  readonly note: Note;
  readonly outcome: NoteOutcome | null;
  readonly title: string;
  readonly anchorQuote: string | null;
  readonly namespace: string;
  readonly unread: false;
  readonly updatedAt: string;
}

export interface WorkbenchPageItem {
  readonly kind: "page";
  readonly typeLabel: "Page";
  readonly key: string;
  readonly docId: string;
  readonly pinDocId: string;
  readonly targetId: string;
  readonly title: string;
  readonly subtitle: string | null;
  readonly snippet: string;
  readonly namespace: string;
  readonly href: string;
  readonly isCurrent: boolean;
  readonly isPinned: boolean;
  readonly revision: number | null;
  readonly hubHit: SearchHit | null;
  readonly unread: false;
  readonly updatedAt: string;
}

export type WorkbenchItem =
  | WorkbenchThreadItem
  | WorkbenchNotificationItem
  | WorkbenchNoteItem
  | WorkbenchPageItem;

export interface WorkbenchListSection {
  readonly title: string | null;
  readonly items: readonly WorkbenchItem[];
}

export interface WorkbenchDistanceContext {
  readonly artifactId: string;
  readonly currentRoute: string;
  readonly scopeLabel?: string;
}

export interface WorkbenchFilterState {
  readonly localOnly: boolean;
  readonly selectedKinds: readonly string[];
}

export interface KindCountOption {
  readonly label: string;
  readonly plural: string;
  readonly count: number;
}

export interface PageVersionEntry {
  readonly revision: number;
  readonly updatedAt: string;
  readonly summary: string;
  readonly href: string;
  readonly isLatest: boolean;
}

export interface PendingWorkbenchReplyPayload {
  readonly targetId: string;
  readonly threadId: string;
  readonly text: string;
  readonly selectedOptionId?: string;
  readonly attachments?: readonly Attachment[];
}

export interface PendingWorkbenchReply extends PendingWorkbenchReplyPayload {
  readonly id: string;
  readonly status: "sending" | "failed";
  readonly createdAt: string;
}

export interface NamespaceTokenSpan {
  readonly raw: string;
  readonly value: string;
  readonly start: number;
  readonly end: number;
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

export interface InboxLocationParams {
  readonly openInbox: boolean;
  readonly threadId: string | null;
}

export function buildCanonicalPreviewSrc(
  href: string,
  theme?: "light" | "dark",
): string {
  const [base = href] = href.split("#", 2);
  const sep = base.includes("?") ? "&" : "?";
  const themePart = theme ? `&__pair_theme=${theme}` : "";
  return `${base}${sep}__pair_preview=1${themePart}`;
}

// ── Query, Namespace Completion & Snippet Highlights ──

const IN_TOKEN_RE = /(?:^|\s)(in:([^\s]*))/gi;

interface RawTokenMatch {
  readonly raw: string;
  readonly value: string;
  readonly start: number;
  readonly end: number;
}

function findNamespaceTokens(raw: string): RawTokenMatch[] {
  const tokens: RawTokenMatch[] = [];
  IN_TOKEN_RE.lastIndex = 0;
  for (const hit of raw.matchAll(IN_TOKEN_RE)) {
    const full = hit[0];
    const tokenText = hit[1];
    if (!tokenText) continue;
    const start = hit.index + (full.length - tokenText.length);
    tokens.push({
      raw: tokenText,
      value: hit[2] ?? "",
      start,
      end: start + tokenText.length,
    });
  }
  return tokens;
}

function findExactNamespace(
  value: string,
  knownNamespaces: readonly string[],
): string | null {
  if (!value) return null;
  const lower = value.toLowerCase();
  return knownNamespaces.find((ns) => ns.toLowerCase() === lower) ?? null;
}

function buildMirrorSegments(
  raw: string,
  token: NamespaceTokenSpan | null,
): MirrorSegment[] {
  if (!raw) return [];
  if (!token) return [{ kind: "text", text: raw, unknown: false }];
  const segments: MirrorSegment[] = [];
  if (token.start > 0) {
    segments.push({
      kind: "text",
      text: raw.slice(0, token.start),
      unknown: false,
    });
  }
  segments.push({
    kind: "token",
    text: raw.slice(token.start, token.end),
    unknown: token.unknown,
  });
  if (token.end < raw.length) {
    segments.push({
      kind: "text",
      text: raw.slice(token.end),
      unknown: false,
    });
  }
  return segments;
}

function isTypingValidPrefix(
  token: RawTokenMatch,
  knownNamespaces: readonly string[],
  caret: number | null,
): boolean {
  if (!token.value || caret === null) return false;
  if (caret < token.start || caret > token.end) return false;
  const lower = token.value.toLowerCase();
  return knownNamespaces.some((ns) => ns.toLowerCase().startsWith(lower));
}

function stripTokenSpan(raw: string, token: RawTokenMatch): string {
  const before = raw.slice(0, token.start).trim();
  const after = raw.slice(token.end).trim();
  return before && after ? `${before} ${after}` : before || after;
}

export function parseWorkbenchQuery(options: {
  readonly raw: string;
  readonly knownNamespaces: readonly string[];
  readonly caret?: number | null;
}): ParsedWorkbenchQuery {
  const { raw, knownNamespaces, caret = null } = options;
  const first = findNamespaceTokens(raw)[0] ?? null;
  if (!first) {
    return {
      raw,
      searchText: raw.trim(),
      activeNamespace: null,
      unknownNamespace: null,
      token: null,
      segments: buildMirrorSegments(raw, null),
    };
  }
  const exact = findExactNamespace(first.value, knownNamespaces);
  const unknown =
    first.value.length > 0 &&
    exact === null &&
    !isTypingValidPrefix(first, knownNamespaces, caret);
  const token: NamespaceTokenSpan = { ...first, unknown };
  return {
    raw,
    searchText: stripTokenSpan(raw, first),
    activeNamespace: exact,
    unknownNamespace: unknown ? first.value : null,
    token,
    segments: buildMirrorSegments(raw, token),
  };
}

export function detectNamespaceCompletion(options: {
  readonly raw: string;
  readonly caret: number;
  readonly knownNamespaces: readonly string[];
}): NamespaceCompletionState | null {
  const { raw, caret, knownNamespaces } = options;
  const active = findNamespaceTokens(raw).find(
    (tok) => caret >= tok.start + 3 && caret <= tok.end,
  );
  if (!active) return null;
  const prefix = active.value;
  const lower = prefix.toLowerCase();
  const matches = knownNamespaces.filter((ns) =>
    ns.toLowerCase().startsWith(lower),
  );
  if (
    matches.length === 1 &&
    matches[0]?.toLowerCase() === lower &&
    caret === active.end
  ) {
    return null;
  }
  return {
    tokenStart: active.start,
    tokenEnd: active.end,
    prefix,
    matches,
    unknownPrefix: matches.length === 0 && prefix.length > 0 ? prefix : null,
  };
}

export function applyNamespaceCompletion(options: {
  readonly raw: string;
  readonly tokenStart: number;
  readonly tokenEnd: number;
  readonly namespace: string;
}): { readonly query: string; readonly caret: number } {
  const { raw, tokenStart, tokenEnd, namespace } = options;
  const before = raw
    .slice(0, tokenStart)
    .replace(IN_TOKEN_RE, " ")
    .trimStart()
    .replace(/\s+$/, "");
  const after = raw
    .slice(tokenEnd)
    .replace(IN_TOKEN_RE, " ")
    .replace(/^\s+/, "");
  const inserted = `in:${namespace}`;
  const prefix = before.length > 0 ? `${before} ` : "";
  const suffix = after.length > 0 ? ` ${after}` : " ";
  return {
    query: `${prefix}${inserted}${suffix}`,
    caret: prefix.length + inserted.length + 1,
  };
}

export function parseInboxLocationParams(search: string): InboxLocationParams {
  if (!search) return { openInbox: false, threadId: null };
  const params = new URLSearchParams(search);
  const inboxParam = params.get("inbox");
  const openInbox = inboxParam === "1" || inboxParam === "true";
  return {
    openInbox,
    threadId: openInbox ? params.get("thread")?.trim() || null : null,
  };
}

export function isParsedQueryActive(parsed: {
  readonly searchText: string;
  readonly activeNamespace: string | null;
  readonly unknownNamespace: string | null;
}): boolean {
  return (
    parsed.searchText.length > 0 ||
    parsed.activeNamespace !== null ||
    parsed.unknownNamespace !== null
  );
}

export function hasNamespaceToken(rawQuery: string): boolean {
  return /(?:^|\s)in:/i.test(rawQuery);
}

export function setNamespaceInQuery(
  rawQuery: string,
  namespace: string | null,
): string {
  const stripped = rawQuery
    .replace(/(?:^|\s)in:[^\s]*/gi, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (!namespace) return stripped;
  return stripped ? `in:${namespace} ${stripped}` : `in:${namespace}`;
}

export function collectNamespaces(options: {
  readonly hits: readonly SearchHit[];
  readonly activeNamespace: string | null;
  readonly knownNamespaces: readonly string[];
}): string[] {
  const set = new Set<string>(options.knownNamespaces.filter(Boolean));
  for (const hit of options.hits) {
    if (hit.document.namespace) set.add(hit.document.namespace);
  }
  if (options.activeNamespace) set.add(options.activeNamespace);
  return Array.from(set).toSorted((a, b) => a.localeCompare(b));
}

// ── Filters & Item Predicates ──

const PLURAL_LABELS: Readonly<Record<string, string>> = { Ask: "Questions" };
const KIND_ORDER = ["Thread", "Ask", "Note", "Page"];

export const pluralizeKind = (label: string): string =>
  PLURAL_LABELS[label] ?? `${label}s`;

export function isItemInLocalScope(
  item: WorkbenchItem,
  artifactId: string,
): boolean {
  if (item.kind === "note") return true;
  if (item.kind === "thread") {
    return item.isLocal || item.targetId === artifactId;
  }
  if (item.kind === "page") return item.targetId === artifactId;
  return item.notification.targetId === artifactId;
}

export function filterItemsByScope(
  items: readonly WorkbenchItem[],
  localOnly: boolean,
  artifactId: string,
): WorkbenchItem[] {
  return localOnly
    ? items.filter((item) => isItemInLocalScope(item, artifactId))
    : [...items];
}

export function filterWorkbenchItems(
  items: readonly WorkbenchItem[],
  filter: WorkbenchFilterState,
  artifactId: string,
): WorkbenchItem[] {
  const scoped = filterItemsByScope(items, filter.localOnly, artifactId);
  if (filter.selectedKinds.length === 0) return scoped;
  const allowed = new Set(filter.selectedKinds);
  return scoped.filter((item) => allowed.has(item.typeLabel));
}

export function collectKindCounts(
  items: readonly WorkbenchItem[],
): KindCountOption[] {
  const counts = new Map<string, number>();
  for (const item of items) {
    counts.set(item.typeLabel, (counts.get(item.typeLabel) ?? 0) + 1);
  }
  return Array.from(counts.keys())
    .toSorted((a, b) => {
      const ia = KIND_ORDER.indexOf(a);
      const ib = KIND_ORDER.indexOf(b);
      if (ia !== -1 && ib !== -1) return ia - ib;
      if (ia !== -1) return -1;
      if (ib !== -1) return 1;
      return a.localeCompare(b);
    })
    .map((label) => ({
      label,
      plural: pluralizeKind(label),
      count: counts.get(label) ?? 0,
    }));
}

export function isWaitingOnYouMessages(
  messages: readonly {
    readonly id: string;
    readonly author: "reviewer" | "agent";
    readonly ack?: boolean;
    readonly reactions?: readonly string[];
  }[],
  agreedMessageId?: string,
): boolean {
  const last = messages.at(-1);
  if (!last || last.author !== "agent" || last.ack === true) return false;
  if (agreedMessageId && agreedMessageId === last.id) return false;
  return !last.reactions || last.reactions.length === 0;
}

export const isWorkbenchItemPinned = (item: WorkbenchItem): boolean =>
  Boolean(item.isPinned);

export const getWorkbenchItemPinDocId = (item: WorkbenchItem): string | null =>
  item.kind === "thread" || item.kind === "page" ? item.pinDocId : item.key;

export function isNeedsAnswerItem(item: WorkbenchItem): boolean {
  return (
    item.kind === "thread" &&
    item.typeLabel === "Ask" &&
    !item.resolved &&
    item.unread &&
    item.messages.at(-1)?.author !== "reviewer"
  );
}

export function isWaitingOnYouItem(item: WorkbenchItem): boolean {
  if (item.kind !== "thread" || item.resolved) return false;
  return isWaitingOnYouMessages(item.messages, item.agreedMessageId);
}

export function isWaitingOnAgentItem(item: WorkbenchItem): boolean {
  return (
    item.kind === "thread" &&
    !item.resolved &&
    item.messages.at(-1)?.author === "reviewer"
  );
}

// ── Text Summarization, Revisions, Sorting & Section Grouping ──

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
  const rawLine =
    text
      .split(/\r?\n/)
      .map((s) => s.trim())
      .find((s) => s.length > 0) ?? fallback;
  const line = stripInlineMarkdown(rawLine).trim() || fallback;
  return line.length > 88 ? `${line.slice(0, 87).trimEnd()}…` : line;
}

const normalizeCompare = (text: string): string =>
  text.replaceAll(/\[|\]/g, "").replaceAll(/\s+/g, " ").trim().toLowerCase();

export const isDuplicateText = (candidate: string, title: string): boolean => {
  const a = normalizeCompare(candidate);
  return a.length === 0 || a === normalizeCompare(title);
};

export function stripLeadingTitle(candidate: string, title: string): string {
  const cleanTitle = title.trim();
  const trimmed = candidate.trim();
  if (
    !cleanTitle ||
    !trimmed.toLowerCase().startsWith(cleanTitle.toLowerCase())
  ) {
    return trimmed;
  }
  return trimmed
    .slice(cleanTitle.length)
    .replace(/^[\s:·—–-]+/, "")
    .trim();
}

export function cleanPagePreviewSnippet(
  snippet: string,
  title: string,
): string {
  const cleaned = stripLeadingTitle(snippet, title)
    .replace(/\s+\.{3}$/, "…")
    .trim();
  return isDuplicateText(cleaned, title) ? "" : cleaned;
}

export function readOptionalRevision(obj: object | undefined): number | null {
  if (!obj) return null;
  const val: unknown = Reflect.get(obj, "revision");
  return typeof val === "number" && Number.isInteger(val) && val > 0
    ? val
    : null;
}

export function parseRevisionFromHref(href: string): number | null {
  const match = /(?:\/rev\/|\/r\/)(\d+)(?:\/|$|\?|#)/.exec(href);
  if (!match?.[1]) return null;
  const num = Number.parseInt(match[1], 10);
  return Number.isFinite(num) && num > 0 ? num : null;
}

export function resolveHubHitRevision(
  doc: Pick<SearchHit["document"], "targetId" | "subtitle" | "href">,
  artifactRevById: ReadonlyMap<string, number>,
): number | null {
  const byTarget = artifactRevById.get(doc.targetId);
  if (byTarget !== undefined) return byTarget;
  const textMatch = doc.subtitle
    ? /\b(?:rev|round)\s+(\d+)\b/i.exec(doc.subtitle)
    : null;
  if (textMatch?.[1]) {
    const num = Number.parseInt(textMatch[1], 10);
    if (Number.isFinite(num) && num > 0) return num;
  }
  return parseRevisionFromHref(doc.href);
}

export function resolveThreadTypeLabel(options: {
  readonly isExternal: boolean;
  readonly firstAuthor?: "reviewer" | "agent";
  readonly optionCount: number;
  readonly resolved: boolean;
}): "Ask" | "Thread" {
  if (options.optionCount > 0) return "Ask";
  if (options.isExternal && options.firstAuthor === "agent") return "Ask";
  if (!options.resolved && options.firstAuthor === "agent") return "Ask";
  return "Thread";
}

export function resolveNotificationTypeLabel(
  notif: Pick<NotificationItem, "category" | "title">,
): "Proposal" | "Update" {
  return notif.category === "proposal" || notif.title.startsWith("Proposal:")
    ? "Proposal"
    : "Update";
}

export function applyOptimisticRemotePatch(
  existing: RemoteEnrichedThread,
  input: { readonly unread?: boolean; readonly resolved?: boolean },
): RemoteEnrichedThread {
  let nextState = existing.state;
  if (input.resolved !== undefined) {
    nextState = input.resolved ? "resolved" : "waiting";
  } else if (input.unread === false && existing.state === "unread") {
    nextState = "waiting";
  }
  return { ...existing, state: nextState };
}

export function summarizeUnifiedThreads(options: {
  readonly remoteThreads: readonly RemoteEnrichedThread[];
  readonly localThreads: readonly Thread[];
  readonly artifactId: string;
  readonly unreadThreadIds: ReadonlySet<string>;
}): UnifiedInboxThreadInput[] {
  const localById = new Map(options.localThreads.map((t) => [t.id, t]));
  const seen = new Set<string>();
  const out: UnifiedInboxThreadInput[] = [];
  for (const remote of options.remoteThreads) {
    seen.add(`${remote.targetId}:${remote.id}`);
    const local =
      remote.targetId === options.artifactId
        ? localById.get(remote.id)
        : undefined;
    const resolved = local ? local.resolved : remote.state === "resolved";
    const unread =
      !resolved &&
      (local
        ? options.unreadThreadIds.has(local.id)
        : remote.state === "unread");
    out.push({ id: remote.id, targetId: remote.targetId, resolved, unread });
  }
  for (const local of options.localThreads) {
    if (seen.has(`${options.artifactId}:${local.id}`)) continue;
    out.push({
      id: local.id,
      targetId: options.artifactId,
      resolved: local.resolved,
      unread: !local.resolved && options.unreadThreadIds.has(local.id),
    });
  }
  return out;
}

const isStickyUnread = (
  item: WorkbenchItem,
  stickyKeys?: ReadonlySet<string>,
): boolean => item.unread || Boolean(stickyKeys?.has(item.key));

function defaultRank(
  item: WorkbenchItem,
  stickyKeys?: ReadonlySet<string>,
): number {
  if (isWorkbenchItemPinned(item)) return 0;
  if (item.unread && isNeedsAnswerItem(item)) return 1;
  if (isStickyUnread(item, stickyKeys)) return 2;
  return 3;
}

function inboxBucketRank(
  item: WorkbenchItem,
  stickyKeys?: ReadonlySet<string>,
): number {
  if (isNeedsAnswerItem(item)) return 0;
  if (item.unread) return 1;
  if (stickyKeys?.has(item.key) && !isWaitingOnYouItem(item)) return 2;
  return isWaitingOnYouItem(item) ? 3 : 4;
}

export function sortWorkbenchItems(
  items: readonly WorkbenchItem[],
  options?: {
    readonly mode?: WorkbenchSortMode;
    readonly stickyKeys?: ReadonlySet<string>;
  },
): WorkbenchItem[] {
  const mode = options?.mode ?? "default";
  const sticky = options?.stickyKeys;
  if (mode === "search") {
    const pinned: WorkbenchItem[] = [];
    const unread: WorkbenchItem[] = [];
    const read: WorkbenchItem[] = [];
    for (const item of items) {
      if (isWorkbenchItemPinned(item)) pinned.push(item);
      else if (isStickyUnread(item, sticky)) unread.push(item);
      else read.push(item);
    }
    return [...pinned, ...unread, ...read];
  }
  if (mode === "inbox") {
    return items.toSorted((a, b) => {
      const rankDiff = inboxBucketRank(a, sticky) - inboxBucketRank(b, sticky);
      if (rankDiff !== 0) return rankDiff;
      const pinDiff =
        (isWorkbenchItemPinned(a) ? 0 : 1) - (isWorkbenchItemPinned(b) ? 0 : 1);
      return pinDiff === 0 ? b.updatedAt.localeCompare(a.updatedAt) : pinDiff;
    });
  }
  return items.toSorted((a, b) => {
    const rankDiff = defaultRank(a, sticky) - defaultRank(b, sticky);
    return rankDiff === 0 ? b.updatedAt.localeCompare(a.updatedAt) : rankDiff;
  });
}

function resolveThreadDistance(
  item: WorkbenchThreadItem,
  artifactId: string,
): WorkbenchDistance {
  if (item.isLocal && !item.isExternal && item.isOnCurrentRoute) return "here";
  return item.isLocal || item.targetId === artifactId ? "scope" : "elsewhere";
}

function resolveHrefDistance(
  sameTarget: boolean,
  href: string,
  ctx: { readonly curRoute: string; readonly artifactId: string },
): WorkbenchDistance {
  if (!sameTarget) return "elsewhere";
  return normalizeRoutePath(href, ctx.artifactId) === ctx.curRoute
    ? "here"
    : "scope";
}

export function resolveItemDistance(
  item: WorkbenchItem,
  ctx: Pick<WorkbenchDistanceContext, "artifactId" | "currentRoute">,
): WorkbenchDistance {
  const curRoute = normalizeRoutePath(ctx.currentRoute, ctx.artifactId);
  if (item.kind === "note") {
    return anchorMatchesRoute(item.note.anchor, curRoute, ctx.artifactId)
      ? "here"
      : "scope";
  }
  if (item.kind === "thread") {
    return resolveThreadDistance(item, ctx.artifactId);
  }
  if (item.kind === "page") {
    return resolveHrefDistance(
      item.isCurrent || item.targetId === ctx.artifactId,
      item.href,
      { curRoute, artifactId: ctx.artifactId },
    );
  }
  return resolveHrefDistance(
    item.notification.targetId === ctx.artifactId,
    item.notification.href,
    { curRoute, artifactId: ctx.artifactId },
  );
}

function groupByDistance(
  items: readonly WorkbenchItem[],
  view: WorkbenchView,
  ctx: WorkbenchDistanceContext,
): WorkbenchListSection[] {
  const buckets: Record<"pinned" | WorkbenchDistance, WorkbenchItem[]> = {
    pinned: [],
    here: [],
    scope: [],
    elsewhere: [],
  };
  for (const item of items) {
    const key =
      view === "search" && isWorkbenchItemPinned(item)
        ? "pinned"
        : resolveItemDistance(item, ctx);
    buckets[key].push(item);
  }
  const rawScope = ctx.scopeLabel?.trim() ?? "";
  const scopeTitle =
    rawScope && rawScope.toLowerCase() !== "page"
      ? `This ${rawScope}`
      : "This target";
  const defs: ReadonlyArray<[string, readonly WorkbenchItem[]]> = [
    ["Pinned", buckets.pinned],
    ["This page", buckets.here],
    [scopeTitle, buckets.scope],
    ["Elsewhere", buckets.elsewhere],
  ];
  return defs
    .filter(([, list]) => list.length > 0)
    .map(([title, list]) => ({ title, items: list }));
}

function groupInboxSections(
  items: readonly WorkbenchItem[],
): WorkbenchListSection[] {
  const unread = items.filter(
    (item) => item.unread || !isWaitingOnYouItem(item),
  );
  const waiting = items.filter(
    (item) => !item.unread && isWaitingOnYouItem(item),
  );
  const sections: WorkbenchListSection[] = [];
  if (unread.length > 0) sections.push({ title: "Unread", items: unread });
  if (waiting.length > 0) {
    sections.push({ title: "Waiting on you", items: waiting });
  }
  return sections;
}

export function groupWorkbenchListSections(
  items: readonly WorkbenchItem[],
  options: {
    readonly view: WorkbenchView;
    readonly isSearching: boolean;
    readonly distance?: WorkbenchDistanceContext;
  },
): WorkbenchListSection[] {
  if (items.length === 0) return [];
  if (options.isSearching) return [{ title: null, items }];
  if (options.view === "inbox") return groupInboxSections(items);
  return options.distance
    ? groupByDistance(items, options.view, options.distance)
    : [{ title: null, items }];
}
