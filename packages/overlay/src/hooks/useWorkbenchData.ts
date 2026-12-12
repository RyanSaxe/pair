/**
 * Unified data hook for the Split Command Workbench: merges cross-target
 * threads from `${hubBase}/__pair/api/threads`, local page threads & notes,
 * standalone notifications, and `${hubBase}/api/search` (or local artifact
 * index) into one clean, scope-aware list.
 */
import { useCallback, useEffect, useMemo, useState } from "react";
import type { NotificationItem, SearchHit } from "@ryansaxe/pair-protocol";
import type {
  ArtifactIndexEntry,
  Attachment,
  FeedbackState,
  SnapshotSummary,
  Thread,
} from "@ryansaxe/pair-protocol/overlay-types";
import { findNoteOutcome } from "../actions.ts";
import { formatAnchorLabel } from "../anchors.ts";
import { isOriginRelativeHref } from "../state/notifications.ts";
import {
  parseWorkbenchQuery,
  type ParsedWorkbenchQuery,
} from "../state/workbenchQuery.ts";
import { useCommandSheetData } from "./useCommandSheetData.ts";
import { useHubSearch } from "./useHubSearch.ts";
import {
  isWorkbenchItemPinned,
  parseEnrichedThread,
  parseEnrichedThreadsPayload,
  summarizeLine,
  type RemoteEnrichedThread,
  type WorkbenchItem,
  type WorkbenchMessage,
  type WorkbenchNoteItem,
  type WorkbenchNotificationItem,
  type WorkbenchPageItem,
  type WorkbenchThreadItem,
  type WorkbenchView,
} from "./workbenchTypes.ts";

export interface UseWorkbenchDataOptions {
  readonly artifactId: string;
  readonly artifactTitle: string;
  readonly apiBase: string;
  readonly hubBase: string;
  readonly namespace?: string;
  readonly revision: number;
  readonly feedback: FeedbackState;
  readonly unreadThreadIds: ReadonlySet<string>;
  readonly notifications: readonly NotificationItem[];
  readonly view: WorkbenchView;
  readonly searchScopeOverride?: WorkbenchView | null;
  readonly rawQuery: string;
  readonly caret: number;
  readonly stickyInboxKeys: ReadonlySet<string>;
}

export interface WorkbenchDataState {
  readonly parsedQuery: ParsedWorkbenchQuery;
  readonly visibleItems: readonly WorkbenchItem[];
  readonly allItems: readonly WorkbenchItem[];
  readonly inboxCount: number;
  readonly knownNamespaces: readonly string[];
  readonly snapshots: readonly SnapshotSummary[];
  readonly effectiveView: WorkbenchView;
  readonly sendCrossTargetReply: (input: {
    targetId: string;
    threadId: string;
    text: string;
    selectedOptionId?: string;
    attachments?: readonly Attachment[];
  }) => Promise<boolean>;
  readonly togglePin: (hit: SearchHit) => void;
  readonly togglePinByDocId: (docId: string, currentlyPinned: boolean) => void;
  readonly refreshThreads: () => void;
}

async function fetchCrossTargetThreads(
  hubBase: string,
): Promise<RemoteEnrichedThread[] | null> {
  try {
    const res = await fetch(`${hubBase}/__pair/api/threads`, {
      cache: "no-store",
    });
    if (!res.ok) return null;
    const raw: unknown = await res.json();
    return parseEnrichedThreadsPayload(raw);
  } catch {
    return null;
  }
}

function isNavigableSourceHref(href: string): boolean {
  if (!isOriginRelativeHref(href)) return false;
  return !href.startsWith("/?inbox=1");
}

function toWorkbenchMessages(messages: Thread["messages"]): WorkbenchMessage[] {
  return messages.map((msg) => ({
    id: msg.id,
    author: msg.author,
    text: msg.markdown,
    html: msg.html,
    selectedOptionId: msg.selectedOptionId,
    attachments: msg.attachments,
    createdAt: msg.createdAt,
  }));
}

function resolveRemoteTitle(remote: RemoteEnrichedThread): string {
  const fallback =
    remote.anchorQuote ?? remote.anchorLabel ?? remote.targetTitle ?? "Thread";
  const primary = remote.title ?? remote.messages[0]?.text ?? "";
  return summarizeLine(primary, fallback);
}

function isRemoteAsk(remote: RemoteEnrichedThread): boolean {
  return (
    remote.anchorType === "external" ||
    remote.messages[0]?.author === "agent" ||
    remote.options.length > 0
  );
}

function resolveRemoteSource(remote: RemoteEnrichedThread): {
  label: string | null;
  href: string | null;
} {
  if (!isNavigableSourceHref(remote.href)) return { label: null, href: null };
  return {
    label: remote.anchorLabel || remote.targetTitle,
    href: remote.href,
  };
}

function remoteThreadToItem(
  remote: RemoteEnrichedThread,
  localThread: Thread | undefined,
  ctx: {
    artifactId: string;
    unreadThreadIds: ReadonlySet<string>;
    pinnedDocIds: ReadonlySet<string>;
  },
): WorkbenchThreadItem {
  const isLocal = remote.targetId === ctx.artifactId;
  const resolved = localThread
    ? localThread.resolved
    : remote.state === "resolved";
  const unread =
    !resolved &&
    (remote.state === "unread" ||
      (isLocal && ctx.unreadThreadIds.has(remote.id)));
  const source = resolveRemoteSource(remote);
  const canLocateOnPage =
    isLocal && localThread !== undefined && localThread.anchor.kind !== "page";
  const pinDocId = `thread:${remote.targetId}:${remote.id}`;
  return {
    kind: "thread",
    key: pinDocId,
    threadId: remote.id,
    targetId: remote.targetId,
    isLocal,
    isExternal: remote.anchorType === "external",
    isAsk: isRemoteAsk(remote),
    title: resolveRemoteTitle(remote),
    namespace: remote.namespace,
    targetTitle: remote.targetTitle,
    sourceLabel: source.label,
    sourceHref: source.href,
    anchorQuote: remote.anchorQuote ?? null,
    canLocateOnPage,
    options: remote.options,
    messages: remote.messages,
    unread,
    resolved,
    isPinned: ctx.pinnedDocIds.has(pinDocId),
    pinDocId,
    agreedMessageId: localThread?.agreedMessageId,
    updatedAt: remote.updatedAt,
  };
}

function resolveLocalTitle(thread: Thread, anchorLabel: string): string {
  const primary = thread.title ?? thread.messages[0]?.markdown ?? "";
  return summarizeLine(primary, anchorLabel);
}

function localThreadToItem(
  thread: Thread,
  ctx: {
    artifactId: string;
    artifactTitle: string;
    namespace: string;
    unreadThreadIds: ReadonlySet<string>;
    pinnedDocIds: ReadonlySet<string>;
  },
): WorkbenchThreadItem {
  const options = thread.options ?? [];
  const isAsk = thread.messages[0]?.author === "agent" || options.length > 0;
  const anchorLabel = formatAnchorLabel(thread.anchor).replaceAll(
    /^[“”]+|[“”]+$/g,
    "",
  );
  const unread =
    !thread.resolved && (thread.unread || ctx.unreadThreadIds.has(thread.id));
  const pinDocId = `thread:${ctx.artifactId}:${thread.id}`;
  return {
    kind: "thread",
    key: pinDocId,
    threadId: thread.id,
    targetId: ctx.artifactId,
    isLocal: true,
    isExternal: false,
    isAsk,
    title: resolveLocalTitle(thread, anchorLabel),
    namespace: ctx.namespace,
    targetTitle: ctx.artifactTitle || "Current page",
    sourceLabel: null,
    sourceHref: null,
    anchorQuote: thread.anchor.kind === "text" ? thread.anchor.quote : null,
    canLocateOnPage: thread.anchor.kind !== "page",
    options,
    messages: toWorkbenchMessages(thread.messages),
    unread,
    resolved: thread.resolved,
    isPinned: ctx.pinnedDocIds.has(pinDocId),
    pinDocId,
    agreedMessageId: thread.agreedMessageId,
    updatedAt: thread.updatedAt,
  };
}

function buildThreadItems(options: {
  remoteThreads: readonly RemoteEnrichedThread[];
  localThreads: readonly Thread[];
  artifactId: string;
  artifactTitle: string;
  defaultNamespace: string;
  unreadThreadIds: ReadonlySet<string>;
  pinnedDocIds: ReadonlySet<string>;
}): WorkbenchThreadItem[] {
  const localById = new Map(options.localThreads.map((t) => [t.id, t]));
  const seenKeys = new Set<string>();
  const items: WorkbenchThreadItem[] = [];

  for (const remote of options.remoteThreads) {
    const local =
      remote.targetId === options.artifactId
        ? localById.get(remote.id)
        : undefined;
    const item = remoteThreadToItem(remote, local, {
      artifactId: options.artifactId,
      unreadThreadIds: options.unreadThreadIds,
      pinnedDocIds: options.pinnedDocIds,
    });
    seenKeys.add(item.key);
    items.push(item);
  }

  for (const local of options.localThreads) {
    const key = `thread:${options.artifactId}:${local.id}`;
    if (seenKeys.has(key)) continue;
    items.push(
      localThreadToItem(local, {
        artifactId: options.artifactId,
        artifactTitle: options.artifactTitle,
        namespace: options.defaultNamespace,
        unreadThreadIds: options.unreadThreadIds,
        pinnedDocIds: options.pinnedDocIds,
      }),
    );
  }
  return items;
}

function notificationMatchesThread(
  notif: NotificationItem,
  threadIds: ReadonlySet<string>,
): boolean {
  for (const id of threadIds) {
    const encoded = encodeURIComponent(id);
    if (
      notif.href.endsWith(`#${id}`) ||
      notif.href.endsWith(`#${encoded}`) ||
      notif.href.includes(`#thread=${id}`) ||
      notif.href.includes(`#thread=${encoded}`) ||
      notif.href.includes(`thread=${id}`) ||
      notif.href.includes(`thread=${encoded}`)
    ) {
      return true;
    }
  }
  return false;
}

function buildNotificationItems(
  notifications: readonly NotificationItem[],
  threads: readonly WorkbenchThreadItem[],
): WorkbenchNotificationItem[] {
  const threadIds = new Set(threads.map((t) => t.threadId));
  const out: WorkbenchNotificationItem[] = [];
  for (const notif of notifications) {
    if (notificationMatchesThread(notif, threadIds)) continue;
    out.push({
      kind: "notification",
      key: `notif:${notif.id}`,
      notification: notif,
      title: notif.title,
      namespace: notif.namespace,
      unread: notif.unread,
      updatedAt: notif.createdAt,
    });
  }
  return out;
}

function buildNoteItems(
  feedback: FeedbackState,
  defaultNamespace: string,
): WorkbenchNoteItem[] {
  return feedback.notes.map((note) => {
    const anchorLabel = formatAnchorLabel(note.anchor);
    const quote = note.anchor.kind === "text" ? note.anchor.quote : anchorLabel;
    return {
      kind: "note",
      key: `note:${note.id}`,
      note,
      outcome: note.submittedIn
        ? findNoteOutcome(note.id, feedback.submissions)
        : null,
      title: summarizeLine(
        note.text,
        anchorLabel.replaceAll(/^[“”]+|[“”]+$/g, ""),
      ),
      anchorQuote: note.anchor.kind === "page" ? null : quote,
      namespace: defaultNamespace,
      unread: false,
      updatedAt: note.updatedAt,
    };
  });
}

function buildPageItems(options: {
  hubAvailable: boolean;
  hubHits: readonly SearchHit[];
  remoteArtifacts: readonly ArtifactIndexEntry[];
  artifactId: string;
  defaultNamespace: string;
  threadKeys: ReadonlySet<string>;
  pinnedDocIds: ReadonlySet<string>;
}): WorkbenchPageItem[] {
  if (options.hubAvailable) {
    const pages: WorkbenchPageItem[] = [];
    for (const hit of options.hubHits) {
      const { document: doc } = hit;
      if (doc.id.startsWith("thread:") && options.threadKeys.has(doc.id)) {
        continue;
      }
      const safeHref = isOriginRelativeHref(doc.href) ? doc.href : "/";
      pages.push({
        kind: "page",
        key: `page:${doc.id}`,
        docId: doc.id,
        pinDocId: doc.id,
        targetId: doc.targetId,
        title: doc.title,
        subtitle: doc.subtitle ?? null,
        snippet: hit.snippet || doc.subtitle || "",
        namespace: doc.namespace,
        href: safeHref,
        isCurrent: doc.targetId === options.artifactId,
        isPinned: doc.tier === "pinned" || options.pinnedDocIds.has(doc.id),
        revision: null,
        hubHit: hit,
        unread: false,
        updatedAt: doc.updatedAt,
      });
    }
    return pages;
  }

  return options.remoteArtifacts.map((entry) => ({
    kind: "page",
    key: `page:${entry.artifactId}`,
    docId: entry.artifactId,
    pinDocId: entry.artifactId,
    targetId: entry.artifactId,
    title: entry.title,
    subtitle: null,
    snippet: "",
    namespace: options.defaultNamespace,
    href: isOriginRelativeHref(entry.url) ? entry.url : "/",
    isCurrent: entry.artifactId === options.artifactId,
    isPinned: options.pinnedDocIds.has(entry.artifactId),
    revision: entry.revision,
    hubHit: null,
    unread: false,
    updatedAt: entry.updatedAt,
  }));
}

function matchesNamespaceFilter(
  item: WorkbenchItem,
  activeNamespace: string | null,
): boolean {
  if (!activeNamespace) return true;
  return item.namespace.toLowerCase() === activeNamespace.toLowerCase();
}

function threadMatchesNeedle(
  item: WorkbenchThreadItem,
  needle: string,
): boolean {
  if (item.anchorQuote?.toLowerCase().includes(needle)) return true;
  if (item.targetTitle.toLowerCase().includes(needle)) return true;
  if (item.messages.some((m) => m.text.toLowerCase().includes(needle))) {
    return true;
  }
  return item.options.some((o) => o.label.toLowerCase().includes(needle));
}

function matchesTextNeedle(item: WorkbenchItem, needle: string): boolean {
  if (!needle || item.title.toLowerCase().includes(needle)) return true;
  if (item.kind === "thread") return threadMatchesNeedle(item, needle);
  if (item.kind === "notification") {
    return item.notification.summary.toLowerCase().includes(needle);
  }
  if (item.kind === "note") {
    return (
      item.note.text.toLowerCase().includes(needle) ||
      Boolean(item.anchorQuote?.toLowerCase().includes(needle))
    );
  }
  return (
    item.hubHit !== null ||
    item.snippet.toLowerCase().includes(needle) ||
    item.targetId.toLowerCase().includes(needle)
  );
}

function isInboxItem(
  item: WorkbenchItem,
  stickyKeys: ReadonlySet<string>,
): boolean {
  if (stickyKeys.has(item.key)) return true;
  if (item.kind === "thread") {
    return !item.resolved && (item.unread || item.isAsk);
  }
  if (item.kind === "notification") return item.unread;
  return false;
}

function threadPriority(item: WorkbenchThreadItem): number {
  if (item.unread) return 0;
  if (item.isAsk && !item.resolved) return 1;
  return item.resolved ? 6 : 3;
}

function itemPriority(item: WorkbenchItem): number {
  if (item.kind === "thread") return threadPriority(item);
  if (item.kind === "notification") return item.unread ? 2 : 6;
  if (item.kind === "note") return 4;
  return 5;
}

export function sortWorkbenchItems(
  items: readonly WorkbenchItem[],
): WorkbenchItem[] {
  return items.toSorted((a, b) => {
    const pinA = isWorkbenchItemPinned(a) ? 0 : 1;
    const pinB = isWorkbenchItemPinned(b) ? 0 : 1;
    if (pinA !== pinB) return pinA - pinB;
    const pa = itemPriority(a);
    const pb = itemPriority(b);
    if (pa !== pb) return pa - pb;
    return b.updatedAt.localeCompare(a.updatedAt);
  });
}

function collectKnownNamespaces(input: {
  defaultNamespace: string;
  hubNamespaces: readonly string[];
  threads: readonly WorkbenchThreadItem[];
  notifications: readonly NotificationItem[];
}): string[] {
  const set = new Set<string>();
  if (input.defaultNamespace) set.add(input.defaultNamespace);
  for (const ns of input.hubNamespaces) {
    if (ns) set.add(ns);
  }
  for (const thread of input.threads) {
    if (thread.namespace) set.add(thread.namespace);
  }
  for (const notif of input.notifications) {
    if (notif.namespace) set.add(notif.namespace);
  }
  return Array.from(set).toSorted((a, b) => a.localeCompare(b));
}

export function useWorkbenchData(
  options: UseWorkbenchDataOptions,
): WorkbenchDataState {
  const {
    artifactId,
    artifactTitle,
    apiBase,
    hubBase,
    namespace,
    revision,
    feedback,
    unreadThreadIds,
    notifications,
    view,
    searchScopeOverride = null,
    rawQuery,
    caret,
    stickyInboxKeys,
  } = options;
  const defaultNamespace = namespace ?? "default";
  const [remoteThreads, setRemoteThreads] = useState<RemoteEnrichedThread[]>(
    [],
  );

  const refreshThreads = useCallback((): void => {
    void fetchCrossTargetThreads(hubBase).then((list) => {
      if (list) setRemoteThreads(list);
    });
  }, [hubBase]);

  const refreshSignal = feedback.lastEventId;

  useEffect(() => {
    if (refreshSignal < 0) return undefined;
    let active = true;
    void fetchCrossTargetThreads(hubBase).then((list) => {
      if (active && list) setRemoteThreads(list);
    });
    return (): void => {
      active = false;
    };
  }, [hubBase, refreshSignal]);

  const remote = useCommandSheetData(apiBase, revision);
  const prelimQuery = useMemo(
    () =>
      parseWorkbenchQuery({
        raw: rawQuery,
        knownNamespaces: [],
        caret,
      }),
    [rawQuery, caret],
  );
  const hubSearch = useHubSearch({
    hubBase,
    query: prelimQuery.searchText,
    namespace: prelimQuery.token?.value || null,
    defaultNamespace: namespace,
  });

  const sendCrossTargetReply = useCallback(
    async (input: {
      targetId: string;
      threadId: string;
      text: string;
      selectedOptionId?: string;
      attachments?: readonly Attachment[];
    }): Promise<boolean> => {
      const url = `${hubBase}/__pair/api/threads/${encodeURIComponent(input.targetId)}/${encodeURIComponent(input.threadId)}/reply`;
      try {
        const res = await fetch(url, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            text: input.text,
            ...(input.selectedOptionId
              ? { selectedOptionId: input.selectedOptionId }
              : {}),
            ...(input.attachments && input.attachments.length > 0
              ? { attachments: input.attachments }
              : {}),
          }),
        });
        if (!res.ok) return false;
        const body: unknown = await res.json();
        const rawThread =
          typeof body === "object" && body !== null
            ? Reflect.get(body, "thread")
            : null;
        const parsed = parseEnrichedThread(rawThread);
        if (parsed) {
          setRemoteThreads((prev) => {
            const exists = prev.some(
              (t) => t.id === parsed.id && t.targetId === parsed.targetId,
            );
            return exists
              ? prev.map((t) =>
                  t.id === parsed.id && t.targetId === parsed.targetId
                    ? parsed
                    : t,
                )
              : [parsed, ...prev];
          });
        } else {
          refreshThreads();
        }
        return true;
      } catch {
        return false;
      }
    },
    [hubBase, refreshThreads],
  );

  const threadItems = useMemo(
    () =>
      buildThreadItems({
        remoteThreads,
        localThreads: feedback.threads,
        artifactId,
        artifactTitle,
        defaultNamespace,
        unreadThreadIds,
        pinnedDocIds: hubSearch.pinnedDocIds,
      }),
    [
      remoteThreads,
      feedback.threads,
      artifactId,
      artifactTitle,
      defaultNamespace,
      unreadThreadIds,
      hubSearch.pinnedDocIds,
    ],
  );

  const allItems = useMemo(() => {
    const threadKeys = new Set(threadItems.map((t) => t.key));
    const notifItems = buildNotificationItems(notifications, threadItems);
    const noteItems = buildNoteItems(feedback, defaultNamespace);
    const pageItems = buildPageItems({
      hubAvailable: hubSearch.available,
      hubHits: hubSearch.hits,
      remoteArtifacts: remote.artifacts,
      artifactId,
      defaultNamespace,
      threadKeys,
      pinnedDocIds: hubSearch.pinnedDocIds,
    });
    return sortWorkbenchItems([
      ...threadItems,
      ...notifItems,
      ...noteItems,
      ...pageItems,
    ]);
  }, [
    threadItems,
    notifications,
    feedback,
    defaultNamespace,
    hubSearch.available,
    hubSearch.hits,
    hubSearch.pinnedDocIds,
    remote.artifacts,
    artifactId,
  ]);

  const knownNamespaces = useMemo(
    () =>
      collectKnownNamespaces({
        defaultNamespace,
        hubNamespaces: hubSearch.namespaces,
        threads: threadItems,
        notifications,
      }),
    [defaultNamespace, hubSearch.namespaces, threadItems, notifications],
  );

  const parsedQuery = useMemo(
    () =>
      parseWorkbenchQuery({
        raw: rawQuery,
        knownNamespaces,
        caret,
      }),
    [rawQuery, knownNamespaces, caret],
  );

  const inboxCount = useMemo(
    () =>
      allItems.filter(
        (item) =>
          (item.kind === "thread" && !item.resolved && item.unread) ||
          (item.kind === "notification" && item.unread),
      ).length,
    [allItems],
  );

  const isSearching =
    parsedQuery.searchText.length > 0 ||
    parsedQuery.activeNamespace !== null ||
    parsedQuery.unknownNamespace !== null;
  const effectiveView: WorkbenchView = isSearching
    ? (searchScopeOverride ?? "everything")
    : view;

  const visibleItems = useMemo(() => {
    if (parsedQuery.unknownNamespace !== null) return [];
    const needle = parsedQuery.searchText.toLowerCase();
    const base =
      effectiveView === "inbox"
        ? allItems.filter((item) => isInboxItem(item, stickyInboxKeys))
        : allItems;
    return base.filter(
      (item) =>
        matchesNamespaceFilter(item, parsedQuery.activeNamespace) &&
        matchesTextNeedle(item, needle),
    );
  }, [allItems, effectiveView, parsedQuery, stickyInboxKeys]);

  return {
    parsedQuery,
    visibleItems,
    allItems,
    inboxCount,
    knownNamespaces,
    snapshots: remote.snapshots,
    effectiveView,
    sendCrossTargetReply,
    togglePin: hubSearch.togglePin,
    togglePinByDocId: hubSearch.togglePinByDocId,
    refreshThreads,
  };
}
