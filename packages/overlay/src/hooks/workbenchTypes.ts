/**
 * Shared workbench item models and safe payload parsers for `/__pair/api/threads`
 * and cross-target thread replies.
 */
import type { NotificationItem, SearchHit } from "@ryansaxe/pair-protocol";
import type {
  Attachment,
  Note,
  NoteOutcome,
  Thread,
  ThreadOption,
} from "@ryansaxe/pair-protocol/overlay-types";
import {
  isOriginRelativeHref,
  type UnifiedInboxThreadInput,
} from "../state/notifications.ts";

export type WorkbenchView = "inbox" | "everything";

export type WorkbenchItemTypeLabel =
  | "Ask"
  | "Thread"
  | "Proposal"
  | "Round"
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
  readonly selectedOptionId?: string;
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
  readonly updatedAt: string;
}

export interface WorkbenchNotificationItem {
  readonly kind: "notification";
  readonly typeLabel: "Proposal" | "Round" | "Update";
  readonly key: string;
  readonly notification: NotificationItem;
  readonly title: string;
  readonly namespace: string;
  readonly unread: boolean;
  readonly updatedAt: string;
}

export interface WorkbenchNoteItem {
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

function toRecord(raw: unknown): Record<string, unknown> | null {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    return null;
  }
  return { ...raw };
}

function str(rec: Record<string, unknown>, key: string): string | null {
  const val = rec[key];
  return typeof val === "string" && val.length > 0 ? val : null;
}

function parseThreadState(
  raw: unknown,
): "unread" | "replying" | "waiting" | "resolved" {
  if (
    raw === "unread" ||
    raw === "replying" ||
    raw === "waiting" ||
    raw === "resolved"
  ) {
    return raw;
  }
  return "waiting";
}

function parseAnchorType(
  raw: unknown,
): "text" | "element" | "region" | "page" | "external" {
  if (
    raw === "text" ||
    raw === "element" ||
    raw === "region" ||
    raw === "page" ||
    raw === "external"
  ) {
    return raw;
  }
  return "page";
}

function parseOption(raw: unknown): ThreadOption | null {
  const rec = toRecord(raw);
  if (!rec) return null;
  const id = str(rec, "id");
  const label = str(rec, "label");
  if (!id || !label) return null;
  const description = str(rec, "description") ?? undefined;
  return { id, label, ...(description ? { description } : {}) };
}

function optStr(rec: Record<string, unknown>, key: string): string | undefined {
  return str(rec, key) ?? undefined;
}

function parseList<T>(raw: unknown, parse: (item: unknown) => T | null): T[] {
  if (!Array.isArray(raw)) return [];
  return raw.map(parse).filter((item): item is T => item !== null);
}

function parseAnchorFields(rawAnchor: unknown): {
  anchorType: RemoteEnrichedThread["anchorType"];
  anchorRoute?: string;
  anchorQuote?: string;
  anchorLabel?: string;
  anchorSource?: string;
  anchorBranch?: string;
  anchorHref?: string;
} {
  const anchor = toRecord(rawAnchor) ?? {};
  return {
    anchorType: parseAnchorType(anchor.type),
    anchorRoute: optStr(anchor, "route"),
    anchorQuote: optStr(anchor, "quote"),
    anchorLabel: optStr(anchor, "label"),
    anchorSource: optStr(anchor, "source"),
    anchorBranch: optStr(anchor, "branch"),
    anchorHref: optStr(anchor, "href"),
  };
}

function parseAttachmentKind(
  rawKind: unknown,
  mimeType: string,
): "image" | "drawing" | "file" {
  if (rawKind === "drawing" || rawKind === "image" || rawKind === "file") {
    return rawKind;
  }
  return mimeType.startsWith("image/") ? "image" : "file";
}

function numField(
  rec: Record<string, unknown>,
  key: string,
): number | undefined {
  const val = rec[key];
  return typeof val === "number" ? val : undefined;
}

function firstStrField(
  rec: Record<string, unknown>,
  a: string,
  b: string,
): string | null {
  return str(rec, a) ?? str(rec, b);
}

function parseAttachment(raw: unknown): Attachment | null {
  const rec = toRecord(raw);
  if (!rec) return null;
  const id = str(rec, "id");
  const fileName = firstStrField(rec, "fileName", "name");
  if (!id || !fileName) return null;
  const mimeType = str(rec, "mimeType") ?? "application/octet-stream";
  const filePath = firstStrField(rec, "filePath", "path") ?? "";
  const out: Attachment = {
    id,
    kind: parseAttachmentKind(rec.kind, mimeType),
    mimeType,
    fileName,
    filePath,
    bytes: numField(rec, "bytes"),
    width: numField(rec, "width") ?? 0,
    height: numField(rec, "height") ?? 0,
  };
  return rec.scene === undefined ? out : { ...out, scene: rec.scene };
}

function parseMessage(raw: unknown): WorkbenchMessage | null {
  const rec = toRecord(raw);
  if (!rec) return null;
  const id = str(rec, "id");
  if (!id) return null;
  return {
    id,
    author: rec.author === "agent" ? "agent" : "reviewer",
    text: str(rec, "text") ?? str(rec, "markdown") ?? "",
    html: optStr(rec, "html"),
    tsx: optStr(rec, "tsx"),
    ...(rec.ack === true ? { ack: true } : {}),
    ...(rec.agreed === true ? { agreed: true } : {}),
    selectedOptionId: optStr(rec, "selectedOptionId"),
    attachments: parseList(rec.attachments, parseAttachment),
    createdAt: str(rec, "createdAt") ?? new Date().toISOString(),
  };
}

function findAgreedMessageId(
  rec: Record<string, unknown>,
  messages: readonly WorkbenchMessage[],
): string | undefined {
  const direct = optStr(rec, "agreedMessageId");
  if (direct) return direct;
  return messages.toReversed().find((msg) => msg.agreed)?.id;
}

export function readOptionalRevision(obj: object | undefined): number | null {
  if (!obj) return null;
  const val: unknown = Reflect.get(obj, "revision");
  return typeof val === "number" && Number.isInteger(val) && val > 0
    ? val
    : null;
}

function resolveEnrichedRevision(
  rec: Record<string, unknown>,
  rawHref: string,
): number | null {
  return readOptionalRevision(rec) ?? parseRevisionFromHref(rawHref);
}

export function parseEnrichedThread(raw: unknown): RemoteEnrichedThread | null {
  const rec = toRecord(raw);
  if (!rec) return null;
  const id = str(rec, "id");
  const targetId = str(rec, "targetId");
  if (!id || !targetId) return null;
  const rawHref = str(rec, "href") ?? "/";
  const now = new Date().toISOString();
  const messages = parseList(rec.messages, parseMessage);
  return {
    id,
    targetId,
    targetTitle: str(rec, "targetTitle") ?? targetId,
    namespace: str(rec, "namespace") ?? "default",
    href: isOriginRelativeHref(rawHref) ? rawHref : "/",
    title: optStr(rec, "title"),
    state: parseThreadState(rec.state),
    ...parseAnchorFields(rec.anchor),
    agreedMessageId: findAgreedMessageId(rec, messages),
    revision: resolveEnrichedRevision(rec, rawHref),
    options: parseList(rec.options, parseOption),
    messages,
    createdAt: str(rec, "createdAt") ?? now,
    updatedAt: str(rec, "updatedAt") ?? now,
  };
}

export function parseEnrichedThreadsPayload(
  raw: unknown,
): RemoteEnrichedThread[] | null {
  const rec = toRecord(raw);
  const list = Array.isArray(raw) ? raw : rec?.threads;
  if (!Array.isArray(list)) return null;
  return list
    .map(parseEnrichedThread)
    .filter((item): item is RemoteEnrichedThread => item !== null);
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
  const rawLine =
    text
      .split(/\r?\n/)
      .map((s) => s.trim())
      .find((s) => s.length > 0) ?? fallback;
  const line = stripInlineMarkdown(rawLine).trim() || fallback;
  return line.length > 88 ? `${line.slice(0, 87).trimEnd()}…` : line;
}

export function formatMessageTimestamp(
  iso: string,
  now: Date = new Date(),
): string {
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return "";
  const date = new Date(ms);
  const sameYear = date.getFullYear() === now.getFullYear();
  const sameDay =
    sameYear &&
    date.getMonth() === now.getMonth() &&
    date.getDate() === now.getDate();
  if (sameDay) {
    return new Intl.DateTimeFormat(undefined, {
      hour: "numeric",
      minute: "2-digit",
    }).format(date);
  }
  return new Intl.DateTimeFormat(undefined, {
    month: "short",
    day: "numeric",
    ...(sameYear ? {} : { year: "numeric" }),
    hour: "numeric",
    minute: "2-digit",
  }).format(date);
}

export function formatFullTimestamp(iso: string): string {
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return "";
  return new Intl.DateTimeFormat(undefined, {
    dateStyle: "medium",
    timeStyle: "short",
  }).format(new Date(ms));
}

export function formatShortAge(iso: string): string {
  if (!iso) return "";
  const diffMs = Date.now() - Date.parse(iso);
  if (!Number.isFinite(diffMs) || diffMs < 60_000) return "just now";
  const mins = Math.floor(diffMs / 60_000);
  if (mins < 60) return `${mins}m`;
  const hrs = Math.floor(mins / 60);
  if (hrs < 24) return `${hrs}h`;
  return `${Math.floor(hrs / 24)}d`;
}

export function formatCompactAge(iso: string): string {
  if (!iso) return "";
  const diffMs = Date.now() - Date.parse(iso);
  if (!Number.isFinite(diffMs) || diffMs < 60_000) return "now";
  const mins = Math.floor(diffMs / 60_000);
  if (mins < 60) return `${mins}m`;
  const hrs = Math.floor(mins / 60);
  if (hrs < 24) return `${hrs}h`;
  return `${Math.floor(hrs / 24)}d`;
}

export function isWorkbenchItemPinned(item: WorkbenchItem): boolean {
  return (item.kind === "thread" || item.kind === "page") && item.isPinned;
}

export function getWorkbenchItemPinDocId(item: WorkbenchItem): string | null {
  if (item.kind === "thread" || item.kind === "page") return item.pinDocId;
  return null;
}

function normalizeForCompare(text: string): string {
  return text
    .replaceAll(/\[|\]/g, "")
    .replaceAll(/\s+/g, " ")
    .trim()
    .toLowerCase();
}

function isDuplicateText(candidate: string, title: string): boolean {
  const a = normalizeForCompare(candidate);
  const b = normalizeForCompare(title);
  return a.length === 0 || a === b;
}

function stripLeadingTitle(candidate: string, title: string): string {
  const cleanTitle = title.trim();
  if (!cleanTitle) return candidate.trim();
  const trimmed = candidate.trim();
  if (!trimmed.toLowerCase().startsWith(cleanTitle.toLowerCase())) {
    return trimmed;
  }
  const rest = trimmed.slice(cleanTitle.length).replace(/^[\s:·—–-]+/, "");
  return rest.trim();
}

function pickDistinctPreview(
  candidates: readonly (string | null | undefined)[],
  title: string,
): string {
  for (const raw of candidates) {
    if (!raw) continue;
    const stripped = stripLeadingTitle(raw, title);
    const line = summarizeLine(stripped, "");
    if (!isDuplicateText(line, title)) return line;
  }
  return "";
}

function shouldShowNamespace(
  namespace: string,
  scopedNamespace: string | null,
): boolean {
  if (!namespace || namespace === "default") return false;
  if (!scopedNamespace) return true;
  return namespace.toLowerCase() !== scopedNamespace.toLowerCase();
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

export function cleanPagePreviewSnippet(
  snippet: string,
  title: string,
): string {
  const stripped = stripLeadingTitle(snippet, title);
  const cleaned = stripped.replace(/\s+\.{3}$/, "…").trim();
  return isDuplicateText(cleaned, title) ? "" : cleaned;
}

function parseRevisionFromText(text: string | undefined): number | null {
  if (!text) return null;
  const match = /\b(?:rev|round)\s+(\d+)\b/i.exec(text);
  if (!match?.[1]) return null;
  const num = Number.parseInt(match[1], 10);
  return Number.isFinite(num) && num > 0 ? num : null;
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
  return parseRevisionFromText(doc.subtitle) ?? parseRevisionFromHref(doc.href);
}

export function applyOptimisticRemotePatch(
  existing: RemoteEnrichedThread,
  input: {
    unread?: boolean;
    agreedMessageId?: string | null;
    resolved?: boolean;
  },
): RemoteEnrichedThread {
  let nextState = existing.state;
  let agreedMessageId = existing.agreedMessageId;
  let messages = existing.messages;
  if (input.agreedMessageId !== undefined) {
    agreedMessageId = input.agreedMessageId ?? undefined;
    nextState = input.agreedMessageId ? "resolved" : "waiting";
    messages = existing.messages.map((msg) => ({
      ...msg,
      agreed: input.agreedMessageId === msg.id ? true : undefined,
    }));
  } else if (input.resolved !== undefined) {
    nextState = input.resolved ? "resolved" : "waiting";
  } else if (input.unread === false && existing.state === "unread") {
    nextState = "waiting";
  }
  return { ...existing, state: nextState, agreedMessageId, messages };
}

export function resolveNotificationTypeLabel(
  notif: Pick<NotificationItem, "category" | "title">,
): "Proposal" | "Round" | "Update" {
  if (notif.category === "proposal" || notif.title.startsWith("Proposal:")) {
    return "Proposal";
  }
  if (notif.category === "round") {
    return "Round";
  }
  return "Update";
}

export interface WorkbenchListSection {
  readonly title: string | null;
  readonly items: readonly WorkbenchItem[];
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
    const unread = !local.resolved && options.unreadThreadIds.has(local.id);
    out.push({
      id: local.id,
      targetId: options.artifactId,
      resolved: local.resolved,
      unread,
    });
  }
  return out;
}

export function isNeedsAnswerItem(item: WorkbenchItem): boolean {
  if (item.kind !== "thread" || item.typeLabel !== "Ask") return false;
  if (item.resolved || !item.unread) return false;
  return item.messages.at(-1)?.author !== "reviewer";
}

export type WorkbenchSortMode = "default" | "inbox" | "search";

function isStickyUnread(
  item: WorkbenchItem,
  stickyKeys?: ReadonlySet<string>,
): boolean {
  return item.unread || Boolean(stickyKeys?.has(item.key));
}

function defaultGroupRank(
  item: WorkbenchItem,
  stickyKeys?: ReadonlySet<string>,
): number {
  if (isWorkbenchItemPinned(item)) return 0;
  if (isStickyUnread(item, stickyKeys)) return 1;
  return 2;
}

function defaultSubRank(
  item: WorkbenchItem,
  stickyKeys?: ReadonlySet<string>,
): number {
  if (item.unread && isNeedsAnswerItem(item)) return 0;
  if (isStickyUnread(item, stickyKeys)) return 1;
  return 2;
}

function compareDefaultItems(
  a: WorkbenchItem,
  b: WorkbenchItem,
  stickyKeys?: ReadonlySet<string>,
): number {
  const ga = defaultGroupRank(a, stickyKeys);
  const gb = defaultGroupRank(b, stickyKeys);
  if (ga !== gb) return ga - gb;
  const sa = defaultSubRank(a, stickyKeys);
  const sb = defaultSubRank(b, stickyKeys);
  if (sa !== sb) return sa - sb;
  return b.updatedAt.localeCompare(a.updatedAt);
}

function compareInboxItems(
  a: WorkbenchItem,
  b: WorkbenchItem,
  stickyKeys?: ReadonlySet<string>,
): number {
  const askA = isNeedsAnswerItem(a) ? 0 : 1;
  const askB = isNeedsAnswerItem(b) ? 0 : 1;
  if (askA !== askB) return askA - askB;
  const pinA = isWorkbenchItemPinned(a) ? 0 : 1;
  const pinB = isWorkbenchItemPinned(b) ? 0 : 1;
  if (pinA !== pinB) return pinA - pinB;
  const unA = isStickyUnread(a, stickyKeys) ? 0 : 1;
  const unB = isStickyUnread(b, stickyKeys) ? 0 : 1;
  if (unA !== unB) return unA - unB;
  return b.updatedAt.localeCompare(a.updatedAt);
}

function sortSearchItems(
  items: readonly WorkbenchItem[],
  stickyKeys?: ReadonlySet<string>,
): WorkbenchItem[] {
  const pinned: WorkbenchItem[] = [];
  const unread: WorkbenchItem[] = [];
  const read: WorkbenchItem[] = [];
  for (const item of items) {
    if (isWorkbenchItemPinned(item)) pinned.push(item);
    else if (isStickyUnread(item, stickyKeys)) unread.push(item);
    else read.push(item);
  }
  return [...pinned, ...unread, ...read];
}

export function sortWorkbenchItems(
  items: readonly WorkbenchItem[],
  options?: {
    readonly mode?: WorkbenchSortMode;
    readonly stickyKeys?: ReadonlySet<string>;
  },
): WorkbenchItem[] {
  const mode = options?.mode ?? "default";
  const stickyKeys = options?.stickyKeys;
  if (mode === "search") return sortSearchItems(items, stickyKeys);
  if (mode === "inbox") {
    return items.toSorted((a, b) => compareInboxItems(a, b, stickyKeys));
  }
  return items.toSorted((a, b) => compareDefaultItems(a, b, stickyKeys));
}

export function groupWorkbenchListSections(
  items: readonly WorkbenchItem[],
  options: {
    readonly view: WorkbenchView;
    readonly isSearching: boolean;
    readonly stickyKeys?: ReadonlySet<string>;
  },
): WorkbenchListSection[] {
  if (items.length === 0) return [];
  if (options.isSearching) return [{ title: null, items }];

  if (options.view === "inbox") {
    const needsAnswer = items.filter(isNeedsAnswerItem);
    const otherInbox = items.filter((item) => !isNeedsAnswerItem(item));
    if (needsAnswer.length === 0) return [{ title: null, items }];
    if (otherInbox.length === 0) {
      return [{ title: "Needs answer", items: needsAnswer }];
    }
    return [
      { title: "Needs answer", items: needsAnswer },
      { title: "Unread", items: otherInbox },
    ];
  }

  const isUnreadSlot = (item: WorkbenchItem): boolean =>
    item.unread || Boolean(options.stickyKeys?.has(item.key));
  const pinned = items.filter(isWorkbenchItemPinned);
  const unread = items.filter(
    (item) => !isWorkbenchItemPinned(item) && isUnreadSlot(item),
  );
  const recent = items.filter(
    (item) => !isWorkbenchItemPinned(item) && !isUnreadSlot(item),
  );
  const sections: WorkbenchListSection[] = [];
  if (pinned.length > 0) sections.push({ title: "Pinned", items: pinned });
  if (unread.length > 0) sections.push({ title: "Unread", items: unread });
  if (recent.length > 0) sections.push({ title: "Recent", items: recent });
  if (sections.length <= 1) return [{ title: null, items }];
  return sections;
}

function formatSublineParts(
  item: {
    readonly typeLabel: WorkbenchItemTypeLabel;
    readonly namespace: string;
  },
  scopedNamespace: string | null,
  preview: string,
): string {
  const parts: string[] = [item.typeLabel];
  if (
    shouldShowNamespace(item.namespace, scopedNamespace) &&
    !isDuplicateText(item.namespace, item.typeLabel)
  ) {
    parts.push(item.namespace);
  }
  if (
    preview &&
    !isDuplicateText(preview, item.namespace) &&
    !isDuplicateText(preview, item.typeLabel)
  ) {
    parts.push(preview);
  }
  return parts.join(" · ");
}

function buildThreadSubline(
  item: WorkbenchThreadItem,
  scopedNamespace: string | null,
): string {
  const latestMsg =
    item.messages.length > 1 ? item.messages.at(-1)?.text : undefined;
  const firstMsg = item.messages[0]?.text;
  const optionsText =
    item.options.length > 0
      ? item.options.map((opt) => opt.label).join(" · ")
      : undefined;
  const preview = pickDistinctPreview(
    [latestMsg, firstMsg, item.anchorQuote, optionsText, item.targetTitle],
    item.title,
  );
  return formatSublineParts(item, scopedNamespace, preview);
}

function previewCandidatesForPageOrNotif(
  item: WorkbenchPageItem | WorkbenchNotificationItem,
): readonly (string | null | undefined)[] {
  if (item.kind === "notification") return [item.notification.summary];
  return item.snippet.includes("[")
    ? [item.snippet, item.subtitle]
    : [item.subtitle, item.snippet];
}

export function buildRowSubline(
  item: WorkbenchItem,
  scopedNamespace: string | null,
): string {
  if (item.kind === "thread") return buildThreadSubline(item, scopedNamespace);
  if (item.kind === "note") {
    const preview = pickDistinctPreview(
      [item.anchorQuote, item.note.text],
      item.title,
    );
    return formatSublineParts(item, scopedNamespace, preview);
  }
  const preview = pickDistinctPreview(
    previewCandidatesForPageOrNotif(item),
    item.title,
  );
  return formatSublineParts(item, scopedNamespace, preview);
}
