/** Builds every Workbench row from hub threads, feedback, notifications, and pages. */
import type { SearchHit } from "@ryansaxe/pair-protocol";
import type {
  ArtifactIndexEntry,
  Note,
  Thread,
} from "@ryansaxe/pair-protocol/overlay-types";
import { formatAnchorLabel } from "../anchors.ts";
import {
  anchorMatchesRoute,
  buildArtifactRouteUrl,
  resolveAnchorRoute,
} from "../route.ts";
import { notificationMatchesThread } from "../state/notifications.ts";
import { findNoteOutcome } from "../store/reviewHelpers.ts";
import type { SearchSnapshot } from "./hubDataClient.ts";
import { safeHref } from "./hubPayloads.ts";
import type { CommandSheetProps } from "./useCommandSheet.ts";
import {
  summarizeLine,
  type JoinedThread,
  type RemoteEnrichedThread,
  type WorkbenchItem,
  type WorkbenchPageItem,
  type WorkbenchThreadItem,
} from "./workbenchModel.ts";
import type { WorkbenchState } from "./workbenchStore.ts";

type SheetInput = Pick<
  CommandSheetProps,
  | "artifactId"
  | "artifactTitle"
  | "scopeLabel"
  | "currentRoute"
  | "feedback"
  | "unreadThreadIds"
  | "notifications"
  | "remoteThreads"
  | "initialThreadId"
  | "initialNotificationId"
>;
type StateInput = Pick<
  WorkbenchState,
  "view" | "query" | "caret" | "localOnly" | "selectedKinds" | "stickyKeys"
>;

export interface DeriveWorkbenchInput extends SheetInput, StateInput {
  readonly namespace: string;
  readonly hubs: readonly ArtifactIndexEntry[];
  readonly search: SearchSnapshot;
}

const plainAnchorLabel = (anchor: Note["anchor"]): string =>
  formatAnchorLabel(anchor).replaceAll(/^[“”]+|[“”]+$/g, "");

const summarizeThread = (
  { title, messages }: Pick<RemoteEnrichedThread, "title" | "messages">,
  fallback: string,
): string => summarizeLine(title || messages[0]?.markdown || "", fallback);

const NO_SOURCE = { sourceLabel: null, sourceHref: null };

function describeRemoteThread(remote: RemoteEnrichedThread) {
  const { targetTitle, anchorLabel, anchorQuote, href } = remote;
  return {
    targetTitle,
    namespace: remote.namespace,
    options: remote.options,
    messages: remote.messages,
    activeStatusText: remote.activeStatusText,
    acknowledgedMessageId: remote.acknowledgedMessageId,
    updatedAt: remote.updatedAt,
    title: summarizeThread(remote, anchorQuote || anchorLabel || targetTitle),
    anchorRoute: remote.anchorRoute || null,
    anchorQuote: anchorQuote || null,
    ...(href.startsWith("/?inbox=1")
      ? NO_SOURCE
      : { sourceLabel: anchorLabel || targetTitle, sourceHref: href }),
  };
}

/** This page can hold newer messages than the last hub poll. */
function mergeLocalThread(
  details: ReturnType<typeof describeRemoteThread>,
  local: Thread,
) {
  const { anchor, messages, acknowledgedMessageId } = local;
  return {
    ...details,
    anchorRoute: anchor.route ?? details.anchorRoute,
    messages:
      messages.length >= details.messages.length ? messages : details.messages,
    acknowledgedMessageId:
      acknowledgedMessageId ?? details.acknowledgedMessageId,
  };
}

function describeLocalThread(local: Thread, input: DeriveWorkbenchInput) {
  const { artifactId, namespace } = input;
  const { anchor } = local;
  const targetTitle = input.artifactTitle || "Current page";
  const anchorRoute = resolveAnchorRoute(anchor, artifactId) ?? null;
  return {
    targetTitle,
    namespace,
    anchorRoute,
    options: local.options ?? [],
    messages: local.messages,
    acknowledgedMessageId: local.acknowledgedMessageId,
    updatedAt: local.updatedAt,
    title: summarizeThread(local, plainAnchorLabel(anchor)),
    anchorQuote: anchor.kind === "text" ? anchor.quote : null,
    ...(anchorRoute
      ? {
          sourceLabel: targetTitle,
          sourceHref: `${buildArtifactRouteUrl(artifactId, anchorRoute)}#thread=${encodeURIComponent(local.id)}`,
        }
      : NO_SOURCE),
  };
}

function describeThread(
  { remote, local }: JoinedThread,
  input: DeriveWorkbenchInput,
) {
  if (!remote) return describeLocalThread(local, input);
  const details = describeRemoteThread(remote);
  return local ? mergeLocalThread(details, local) : details;
}

export function toThreadItem(
  thread: JoinedThread,
  input: DeriveWorkbenchInput,
): WorkbenchThreadItem {
  const { id, targetId, resolved, unread, local, remote } = thread;
  const details = describeThread(thread, input);
  const key = `thread:${targetId}:${id}`;
  const isExternal = remote?.anchorType === "external";
  const agentStarted = details.messages[0]?.author === "agent";
  const isAsk =
    details.options.length > 0 || (agentStarted && (isExternal || !resolved));
  return {
    kind: "thread",
    typeLabel: isAsk ? "Ask" : "Thread",
    key,
    threadId: id,
    targetId,
    resolved,
    unread,
    isExternal,
    isLocal: targetId === input.artifactId,
    isOnCurrentRoute:
      local !== undefined &&
      anchorMatchesRoute(local.anchor, input.currentRoute, input.artifactId),
    isPinned: input.search.pinnedDocIds.has(key),
    ...details,
  };
}

function buildNotificationItems(
  input: DeriveWorkbenchInput,
  threadIds: ReadonlySet<string>,
): WorkbenchItem[] {
  return input.notifications
    .filter((notif) => !notificationMatchesThread(notif, threadIds))
    .map((notification) => {
      const key = `notif:${notification.id}`;
      return {
        kind: "notification",
        typeLabel: "Update",
        key,
        targetId: notification.targetId,
        notification,
        title: notification.title,
        namespace: notification.namespace,
        unread: notification.unread,
        isPinned: input.search.pinnedDocIds.has(key),
        updatedAt: notification.createdAt,
      };
    });
}

function toNoteItem(note: Note, input: DeriveWorkbenchInput): WorkbenchItem {
  const { anchor } = note;
  const key = `note:${note.id}`;
  const quote =
    anchor.kind === "text" ? anchor.quote : formatAnchorLabel(anchor);
  return {
    kind: "note",
    typeLabel: "Note",
    key,
    targetId: input.artifactId,
    note,
    outcome: note.submittedIn
      ? findNoteOutcome(note.id, input.feedback.submissions)
      : null,
    title: summarizeLine(note.text, plainAnchorLabel(anchor)),
    anchorQuote: anchor.kind === "page" ? null : quote,
    namespace: input.namespace,
    unread: false,
    isPinned: input.search.pinnedDocIds.has(key),
    updatedAt: note.updatedAt,
  };
}

function toHubPageItem(
  hub: ArtifactIndexEntry,
  input: DeriveWorkbenchInput,
): WorkbenchPageItem {
  const { artifactId: docId, title, url: href, revision, updatedAt } = hub;
  return {
    kind: "page",
    typeLabel: "Page",
    key: `page:${docId}`,
    docId,
    targetId: docId,
    title,
    subtitle: "",
    snippet: "",
    namespace: input.namespace,
    href,
    isCurrent: docId === input.artifactId,
    isPinned: input.search.pinnedDocIds.has(docId),
    revision,
    hubHit: null,
    unread: false,
    updatedAt,
  };
}

function toSearchPageItem(
  hubHit: SearchHit,
  input: DeriveWorkbenchInput,
): WorkbenchPageItem {
  const { id: docId, targetId, subtitle = "", ...doc } = hubHit.document;
  const hub = input.hubs.find((entry) => entry.artifactId === targetId);
  return {
    kind: "page",
    typeLabel: "Page",
    key: `page:${docId}`,
    docId,
    targetId,
    title: doc.title,
    subtitle,
    snippet: hubHit.snippet || subtitle,
    namespace: doc.namespace,
    href: safeHref(doc.href),
    isCurrent: targetId === input.artifactId,
    isPinned: input.search.pinnedDocIds.has(docId),
    revision: hub?.revision ?? 1,
    hubHit,
    unread: false,
    updatedAt: doc.updatedAt,
  };
}

export function buildWorkbenchItems(
  input: DeriveWorkbenchInput,
  threads: readonly WorkbenchThreadItem[],
): WorkbenchItem[] {
  const { search, hubs, feedback } = input;
  const threadKeys = new Set(threads.map((t) => t.key));
  return [
    ...threads,
    ...buildNotificationItems(input, new Set(threads.map((t) => t.threadId))),
    ...feedback.notes.map((note) => toNoteItem(note, input)),
    ...(search.available
      ? search.hits
          .filter((hit) => !threadKeys.has(hit.document.id))
          .map((hit) => toSearchPageItem(hit, input))
      : hubs.map((hub) => toHubPageItem(hub, input))),
  ];
}
