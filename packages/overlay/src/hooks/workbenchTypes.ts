/**
 * Shared workbench item models and safe payload parsers for `/__pair/api/threads`
 * and cross-target thread replies.
 */
import type { NotificationItem, SearchHit } from "@ryansaxe/pair-protocol";
import type {
  Attachment,
  Note,
  NoteOutcome,
  ThreadOption,
} from "@ryansaxe/pair-protocol/overlay-types";
import { isOriginRelativeHref } from "../state/notifications.ts";

export type WorkbenchView = "inbox" | "everything";

export interface WorkbenchMessage {
  readonly id: string;
  readonly author: "reviewer" | "agent";
  readonly text: string;
  readonly html?: string;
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
  readonly anchorQuote?: string;
  readonly anchorLabel?: string;
  readonly anchorSource?: string;
  readonly anchorBranch?: string;
  readonly anchorHref?: string;
  readonly options: readonly ThreadOption[];
  readonly messages: readonly WorkbenchMessage[];
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface WorkbenchThreadItem {
  readonly kind: "thread";
  readonly key: string;
  readonly threadId: string;
  readonly targetId: string;
  readonly isLocal: boolean;
  readonly isExternal: boolean;
  readonly isAsk: boolean;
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
  readonly agreedMessageId?: string;
  readonly updatedAt: string;
}

export interface WorkbenchNotificationItem {
  readonly kind: "notification";
  readonly key: string;
  readonly notification: NotificationItem;
  readonly title: string;
  readonly namespace: string;
  readonly unread: boolean;
  readonly updatedAt: string;
}

export interface WorkbenchNoteItem {
  readonly kind: "note";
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
  anchorQuote?: string;
  anchorLabel?: string;
  anchorSource?: string;
  anchorBranch?: string;
  anchorHref?: string;
} {
  const anchor = toRecord(rawAnchor) ?? {};
  return {
    anchorType: parseAnchorType(anchor.type),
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
    selectedOptionId: optStr(rec, "selectedOptionId"),
    attachments: parseList(rec.attachments, parseAttachment),
    createdAt: str(rec, "createdAt") ?? new Date().toISOString(),
  };
}

export function parseEnrichedThread(raw: unknown): RemoteEnrichedThread | null {
  const rec = toRecord(raw);
  if (!rec) return null;
  const id = str(rec, "id");
  const targetId = str(rec, "targetId");
  if (!id || !targetId) return null;
  const rawHref = str(rec, "href") ?? "/";
  const safeHref = isOriginRelativeHref(rawHref) ? rawHref : "/";
  const now = new Date().toISOString();
  return {
    id,
    targetId,
    targetTitle: str(rec, "targetTitle") ?? targetId,
    namespace: str(rec, "namespace") ?? "default",
    href: safeHref,
    title: optStr(rec, "title"),
    state: parseThreadState(rec.state),
    ...parseAnchorFields(rec.anchor),
    options: parseList(rec.options, parseOption),
    messages: parseList(rec.messages, parseMessage),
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

export function summarizeLine(text: string, fallback: string): string {
  const line =
    text
      .split(/\r?\n/)
      .map((s) => s.trim())
      .find((s) => s.length > 0) ?? fallback;
  return line.length > 88 ? `${line.slice(0, 87).trimEnd()}…` : line;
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

function buildThreadSubline(
  item: WorkbenchThreadItem,
  scopedNamespace: string | null,
): string {
  const parts: string[] = [];
  if (shouldShowNamespace(item.namespace, scopedNamespace)) {
    parts.push(item.namespace);
  }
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
  if (preview && !isDuplicateText(preview, item.namespace)) {
    parts.push(preview);
  }
  return parts.join(" · ");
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
  const parts: string[] = [];
  if (item.kind === "note") {
    parts.push(
      shouldShowNamespace(item.namespace, scopedNamespace)
        ? item.namespace
        : "Note",
    );
    const preview = pickDistinctPreview(
      [item.anchorQuote, item.note.text],
      item.title,
    );
    if (preview) parts.push(preview);
    return parts.join(" · ");
  }
  if (shouldShowNamespace(item.namespace, scopedNamespace)) {
    parts.push(item.namespace);
  }
  const preview = pickDistinctPreview(
    previewCandidatesForPageOrNotif(item),
    item.title,
  );
  if (preview && !isDuplicateText(preview, item.namespace)) {
    parts.push(preview);
  }
  return parts.join(" · ");
}
