/**
 * Workbench domain types shared by the hub client, derivation, and UI, plus the
 * small text and thread helpers they have in common.
 */
import type { NotificationItem, SearchHit } from "@ryansaxe/pair-protocol";
import type {
  Attachment,
  Note,
  NoteOutcome,
  Thread,
  ThreadMessage,
  ThreadOption,
} from "@ryansaxe/pair-protocol/overlay-types";
import type { UnifiedInboxThreadInput } from "../state/notifications.ts";

export {
  formatFullTimestamp,
  formatMessageTimestamp,
} from "../state/timeFormat.ts";
export * from "./workbenchQuery.ts";

export type WorkbenchView = "inbox" | "waiting" | "hubs" | "search";
export type OpenFilterMenu = "scope" | "kind" | "status" | null;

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
  readonly activeStatusText?: string;
  readonly acknowledgedMessageId?: string;
  readonly options: readonly ThreadOption[];
  readonly messages: readonly WorkbenchMessage[];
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
  readonly anchorQuote: string | null;
  readonly options: readonly ThreadOption[];
  readonly messages: readonly WorkbenchMessage[];
  readonly resolved: boolean;
  readonly activeStatusText?: string;
  readonly acknowledgedMessageId?: string;
}

export interface WorkbenchNotificationItem extends WorkbenchItemBase {
  readonly kind: "notification";
  readonly typeLabel: "Update";
  readonly notification: NotificationItem;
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

/** An agent spoke last, and the reviewer has not reacted to it. */
export function isWaitingOnYouItem(item: WorkbenchItem): boolean {
  if (item.kind !== "thread" || item.resolved) return false;
  const last = item.messages.at(-1);
  return last?.author === "agent" && !last.ack && !last.reactions?.length;
}

export const isWaitingOnAgentItem = (item: WorkbenchItem): boolean =>
  item.kind === "thread" &&
  !item.resolved &&
  item.messages.at(-1)?.author === "reviewer";

export const isNeedsAnswerItem = (item: WorkbenchItem): boolean =>
  item.kind === "thread" &&
  item.typeLabel === "Ask" &&
  !item.resolved &&
  item.unread &&
  item.messages.at(-1)?.author !== "reviewer";

// ── Hub and local copies of a thread ──

export type JoinedThread = UnifiedInboxThreadInput &
  (
    | { readonly remote: RemoteEnrichedThread; readonly local?: Thread }
    | { readonly remote?: undefined; readonly local: Thread }
  );

/**
 * Lists every thread once. This page's own feedback is newer than the polled
 * hub copy, so it decides the resolved and unread state.
 */
export function summarizeUnifiedThreads(options: {
  readonly remoteThreads: readonly RemoteEnrichedThread[];
  readonly localThreads: readonly Thread[];
  readonly artifactId: string;
  readonly unreadThreadIds: ReadonlySet<string>;
}): JoinedThread[] {
  const { artifactId, unreadThreadIds } = options;
  const localOnly = new Map(options.localThreads.map((t) => [t.id, t]));
  const localState = ({ id, resolved }: Thread) => ({
    resolved,
    unread: !resolved && unreadThreadIds.has(id),
  });
  const joined = options.remoteThreads.map((remote): JoinedThread => {
    const { id, targetId, state } = remote;
    const local = targetId === artifactId ? localOnly.get(id) : undefined;
    if (local) localOnly.delete(id);
    const { resolved, unread } = local
      ? localState(local)
      : { resolved: state === "resolved", unread: state === "unread" };
    return { id, targetId, resolved, unread, remote, local };
  });
  for (const local of localOnly.values()) {
    const { resolved, unread } = localState(local);
    joined.push({
      id: local.id,
      targetId: artifactId,
      resolved,
      unread,
      local,
    });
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

export function cleanPagePreviewSnippet(
  snippet: string,
  title: string,
): string {
  const cleaned = stripLeadingTitle(snippet, title)
    .replace(/\s+\.{3}$/, "…")
    .trim();
  return isDuplicateText(cleaned, title) ? "" : cleaned;
}
