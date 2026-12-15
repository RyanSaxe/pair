/**
 * Unified data hook for the Split Command Workbench: merges cross-target
 * threads from `${hubBase}/__pair/api/threads`, local page threads & notes,
 * standalone notifications, and `${hubBase}/api/search` (or local artifact
 * index) into one clean, scope-aware list.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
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
import {
  anchorMatchesRoute,
  buildArtifactRouteUrl,
  resolveAnchorRoute,
} from "../route.ts";
import {
  countUnifiedInboxItems,
  isOriginRelativeHref,
  notificationMatchesThread,
} from "../state/notifications.ts";
import {
  parseWorkbenchQuery,
  type ParsedWorkbenchQuery,
} from "../state/workbenchQuery.ts";
import { resolveTargetApiBase } from "../transport.ts";
import { useCommandSheetData } from "./useCommandSheetData.ts";
import { useHubSearch } from "./useHubSearch.ts";
import {
  applyOptimisticRemotePatch,
  isNeedsAnswerItem,
  isWorkbenchItemPinned,
  parseEnrichedThread,
  parseEnrichedThreadsPayload,
  parseRevisionFromHref,
  readOptionalRevision,
  resolveHubHitRevision,
  resolveNotificationTypeLabel,
  resolveThreadTypeLabel,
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
  readonly currentRoute: string;
  readonly revision: number;
  readonly feedback: FeedbackState;
  readonly unreadThreadIds: ReadonlySet<string>;
  readonly notifications: readonly NotificationItem[];
  readonly remoteThreads?: readonly RemoteEnrichedThread[];
  readonly onUpsertRemoteThread?: (thread: RemoteEnrichedThread) => void;
  readonly onRefreshRemoteThreads?: () => void;
  readonly view: WorkbenchView;
  readonly searchScopeOverride?: WorkbenchView | null;
  readonly rawQuery: string;
  readonly caret: number;
  readonly stickyInboxKeys: ReadonlySet<string>;
}

export interface CrossTargetReplyResult {
  readonly ok: boolean;
  readonly notFound?: boolean;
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
  }) => Promise<CrossTargetReplyResult>;
  readonly patchCrossTargetThread: (input: {
    targetId: string;
    threadId: string;
    unread?: boolean;
    agreedMessageId?: string | null;
    resolved?: boolean;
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
    tsx: msg.tsx,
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

function computeRemoteThreadFlags(
  remote: RemoteEnrichedThread,
  localThread: Thread | undefined,
  ctx: {
    artifactId: string;
    currentRoute: string;
    unreadThreadIds: ReadonlySet<string>;
  },
): {
  isLocal: boolean;
  isExternal: boolean;
  resolved: boolean;
  unread: boolean;
  isOnCurrentRoute: boolean;
  canLocateOnPage: boolean;
  typeLabel: "Ask" | "Thread";
} {
  const isLocal = remote.targetId === ctx.artifactId;
  const isExternal = remote.anchorType === "external";
  const resolved = localThread
    ? localThread.resolved
    : remote.state === "resolved";
  const unread =
    !resolved &&
    (localThread
      ? ctx.unreadThreadIds.has(localThread.id)
      : remote.state === "unread");
  const isOnCurrentRoute =
    isLocal &&
    localThread !== undefined &&
    anchorMatchesRoute(localThread.anchor, ctx.currentRoute, ctx.artifactId);
  const typeLabel = resolveThreadTypeLabel({
    isExternal,
    firstAuthor: remote.messages[0]?.author,
    optionCount: remote.options.length,
    resolved,
  });
  return {
    isLocal,
    isExternal,
    resolved,
    unread,
    isOnCurrentRoute,
    canLocateOnPage: isOnCurrentRoute && !isExternal,
    typeLabel,
  };
}

function remoteThreadToItem(
  remote: RemoteEnrichedThread,
  localThread: Thread | undefined,
  ctx: {
    artifactId: string;
    currentRoute: string;
    unreadThreadIds: ReadonlySet<string>;
    pinnedDocIds: ReadonlySet<string>;
  },
): WorkbenchThreadItem {
  const flags = computeRemoteThreadFlags(remote, localThread, ctx);
  const source = resolveRemoteSource(remote);
  const anchorRoute = localThread?.anchor.route ?? remote.anchorRoute ?? null;
  const pinDocId = `thread:${remote.targetId}:${remote.id}`;
  return {
    kind: "thread",
    typeLabel: flags.typeLabel,
    key: pinDocId,
    threadId: remote.id,
    targetId: remote.targetId,
    isLocal: flags.isLocal,
    isExternal: flags.isExternal,
    isAsk: flags.typeLabel === "Ask",
    isOnCurrentRoute: flags.isOnCurrentRoute,
    anchorRoute,
    title: resolveRemoteTitle(remote),
    namespace: remote.namespace,
    targetTitle: remote.targetTitle,
    sourceLabel: source.label,
    sourceHref: source.href,
    anchorQuote: remote.anchorQuote ?? null,
    canLocateOnPage: flags.canLocateOnPage,
    options: remote.options,
    messages: remote.messages,
    unread: flags.unread,
    resolved: flags.resolved,
    isPinned: ctx.pinnedDocIds.has(pinDocId),
    pinDocId,
    revision:
      readOptionalRevision(localThread) ??
      remote.revision ??
      (anchorRoute ? parseRevisionFromHref(anchorRoute) : null),
    agreedMessageId: localThread?.agreedMessageId ?? remote.agreedMessageId,
    updatedAt: remote.updatedAt,
  };
}

function resolveLocalTitle(thread: Thread, anchorLabel: string): string {
  const primary = thread.title ?? thread.messages[0]?.markdown ?? "";
  return summarizeLine(primary, anchorLabel);
}

function resolveLocalThreadSource(
  thread: Thread,
  artifactId: string,
  targetTitle: string,
): {
  anchorRoute: string | null;
  sourceHref: string | null;
  sourceLabel: string | null;
} {
  const anchorRoute = resolveAnchorRoute(thread.anchor, artifactId) ?? null;
  if (!anchorRoute) {
    return { anchorRoute: null, sourceHref: null, sourceLabel: null };
  }
  return {
    anchorRoute,
    sourceHref: `${buildArtifactRouteUrl(artifactId, anchorRoute)}#thread=${encodeURIComponent(thread.id)}`,
    sourceLabel: targetTitle,
  };
}

function localThreadToItem(
  thread: Thread,
  ctx: {
    artifactId: string;
    artifactTitle: string;
    currentRoute: string;
    namespace: string;
    revision: number;
    unreadThreadIds: ReadonlySet<string>;
    pinnedDocIds: ReadonlySet<string>;
  },
): WorkbenchThreadItem {
  const options = thread.options ?? [];
  const typeLabel = resolveThreadTypeLabel({
    isExternal: false,
    firstAuthor: thread.messages[0]?.author,
    optionCount: options.length,
    resolved: thread.resolved,
  });
  const anchorLabel = formatAnchorLabel(thread.anchor).replaceAll(
    /^[“”]+|[“”]+$/g,
    "",
  );
  const unread = !thread.resolved && ctx.unreadThreadIds.has(thread.id);
  const isOnCurrentRoute = anchorMatchesRoute(
    thread.anchor,
    ctx.currentRoute,
    ctx.artifactId,
  );
  const targetTitle = ctx.artifactTitle || "Current page";
  const source = resolveLocalThreadSource(thread, ctx.artifactId, targetTitle);
  const pinDocId = `thread:${ctx.artifactId}:${thread.id}`;
  return {
    kind: "thread",
    typeLabel,
    key: pinDocId,
    threadId: thread.id,
    targetId: ctx.artifactId,
    isLocal: true,
    isExternal: false,
    isAsk: typeLabel === "Ask",
    isOnCurrentRoute,
    anchorRoute: source.anchorRoute,
    title: resolveLocalTitle(thread, anchorLabel),
    namespace: ctx.namespace,
    targetTitle,
    sourceLabel: source.sourceLabel,
    sourceHref: source.sourceHref,
    anchorQuote: thread.anchor.kind === "text" ? thread.anchor.quote : null,
    canLocateOnPage: isOnCurrentRoute,
    options,
    messages: toWorkbenchMessages(thread.messages),
    unread,
    resolved: thread.resolved,
    isPinned: ctx.pinnedDocIds.has(pinDocId),
    pinDocId,
    revision:
      readOptionalRevision(thread) ??
      (source.anchorRoute ? parseRevisionFromHref(source.anchorRoute) : null) ??
      ctx.revision,
    agreedMessageId: thread.agreedMessageId,
    updatedAt: thread.updatedAt,
  };
}

function buildThreadItems(options: {
  remoteThreads: readonly RemoteEnrichedThread[];
  localThreads: readonly Thread[];
  artifactId: string;
  artifactTitle: string;
  currentRoute: string;
  defaultNamespace: string;
  revision: number;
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
      currentRoute: options.currentRoute,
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
        currentRoute: options.currentRoute,
        namespace: options.defaultNamespace,
        revision: options.revision,
        unreadThreadIds: options.unreadThreadIds,
        pinnedDocIds: options.pinnedDocIds,
      }),
    );
  }
  return items;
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
      typeLabel: resolveNotificationTypeLabel(notif),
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
      typeLabel: "Note",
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
    const artifactRevById = new Map(
      options.remoteArtifacts.map((entry) => [
        entry.artifactId,
        entry.revision,
      ]),
    );
    const pages: WorkbenchPageItem[] = [];
    for (const hit of options.hubHits) {
      const { document: doc } = hit;
      if (doc.id.startsWith("thread:") && options.threadKeys.has(doc.id)) {
        continue;
      }
      const safeHref = isOriginRelativeHref(doc.href) ? doc.href : "/";
      pages.push({
        kind: "page",
        typeLabel: "Page",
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
        revision: resolveHubHitRevision(doc, artifactRevById),
        hubHit: hit,
        unread: false,
        updatedAt: doc.updatedAt,
      });
    }
    return pages;
  }

  return options.remoteArtifacts.map((entry) => ({
    kind: "page",
    typeLabel: "Page",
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
    return !item.resolved && item.unread;
  }
  if (item.kind === "notification") return item.unread;
  return false;
}

export type WorkbenchSortMode = "default" | "inbox" | "search";

function defaultGroupRank(item: WorkbenchItem): number {
  if (isWorkbenchItemPinned(item)) return 0;
  if (item.unread) return 1;
  return 2;
}

function defaultSubRank(item: WorkbenchItem): number {
  if (item.unread && isNeedsAnswerItem(item)) return 0;
  if (item.unread) return 1;
  return 2;
}

function compareDefaultItems(a: WorkbenchItem, b: WorkbenchItem): number {
  const ga = defaultGroupRank(a);
  const gb = defaultGroupRank(b);
  if (ga !== gb) return ga - gb;
  const sa = defaultSubRank(a);
  const sb = defaultSubRank(b);
  if (sa !== sb) return sa - sb;
  return b.updatedAt.localeCompare(a.updatedAt);
}

function compareInboxItems(a: WorkbenchItem, b: WorkbenchItem): number {
  const askA = isNeedsAnswerItem(a) ? 0 : 1;
  const askB = isNeedsAnswerItem(b) ? 0 : 1;
  if (askA !== askB) return askA - askB;
  const pinA = isWorkbenchItemPinned(a) ? 0 : 1;
  const pinB = isWorkbenchItemPinned(b) ? 0 : 1;
  if (pinA !== pinB) return pinA - pinB;
  const unA = a.unread ? 0 : 1;
  const unB = b.unread ? 0 : 1;
  if (unA !== unB) return unA - unB;
  return b.updatedAt.localeCompare(a.updatedAt);
}

function sortSearchItems(items: readonly WorkbenchItem[]): WorkbenchItem[] {
  const pinned: WorkbenchItem[] = [];
  const unread: WorkbenchItem[] = [];
  const read: WorkbenchItem[] = [];
  for (const item of items) {
    if (isWorkbenchItemPinned(item)) pinned.push(item);
    else if (item.unread) unread.push(item);
    else read.push(item);
  }
  return [...pinned, ...unread, ...read];
}

export function sortWorkbenchItems(
  items: readonly WorkbenchItem[],
  options?: { readonly mode?: WorkbenchSortMode },
): WorkbenchItem[] {
  const mode = options?.mode ?? "default";
  if (mode === "search") return sortSearchItems(items);
  if (mode === "inbox") return items.toSorted(compareInboxItems);
  return items.toSorted(compareDefaultItems);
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

function buildThreadPatchPayload(input: {
  unread?: boolean;
  agreedMessageId?: string | null;
  resolved?: boolean;
}): Record<string, unknown> {
  const payload: Record<string, unknown> = {};
  if (input.unread !== undefined) payload.unread = input.unread;
  if (input.agreedMessageId !== undefined) {
    payload.agreedMessageId = input.agreedMessageId;
  }
  if (input.resolved !== undefined) payload.resolved = input.resolved;
  return payload;
}

async function sendThreadPatchRequest(
  url: string,
  payload: Record<string, unknown>,
): Promise<{ ok: boolean; thread: RemoteEnrichedThread | null }> {
  try {
    const res = await fetch(url, {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(payload),
    });
    if (!res.ok) return { ok: false, thread: null };
    const body: unknown = await res.json();
    const raw =
      typeof body === "object" && body !== null
        ? Reflect.get(body, "enrichedThread")
        : null;
    return { ok: true, thread: parseEnrichedThread(raw) };
  } catch {
    return { ok: false, thread: null };
  }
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
    currentRoute,
    revision,
    feedback,
    unreadThreadIds,
    notifications,
    remoteThreads: sharedRemoteThreads,
    onUpsertRemoteThread,
    onRefreshRemoteThreads,
    view,
    searchScopeOverride = null,
    rawQuery,
    caret,
    stickyInboxKeys,
  } = options;
  const defaultNamespace = namespace ?? "default";
  const [localRemoteThreads, setLocalRemoteThreads] = useState<
    RemoteEnrichedThread[]
  >([]);
  const useSharedThreads = sharedRemoteThreads !== undefined;
  const remoteThreads = useSharedThreads
    ? sharedRemoteThreads
    : localRemoteThreads;
  const remoteThreadsRef = useRef(remoteThreads);
  useEffect(() => {
    remoteThreadsRef.current = remoteThreads;
  }, [remoteThreads]);

  const refreshThreads = useCallback((): void => {
    if (onRefreshRemoteThreads) {
      onRefreshRemoteThreads();
      return;
    }
    void fetchCrossTargetThreads(hubBase).then((list) => {
      if (list) setLocalRemoteThreads(list);
    });
  }, [hubBase, onRefreshRemoteThreads]);

  const refreshSignal = feedback.lastEventId;

  useEffect(() => {
    if (useSharedThreads || refreshSignal < 0) return undefined;
    let active = true;
    void fetchCrossTargetThreads(hubBase).then((list) => {
      if (active && list) setLocalRemoteThreads(list);
    });
    return (): void => {
      active = false;
    };
  }, [useSharedThreads, hubBase, refreshSignal]);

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

  const applyUpsertThread = useCallback(
    (parsed: RemoteEnrichedThread): void => {
      if (onUpsertRemoteThread) {
        onUpsertRemoteThread(parsed);
        return;
      }
      setLocalRemoteThreads((prev) => {
        const exists = prev.some(
          (t) => t.id === parsed.id && t.targetId === parsed.targetId,
        );
        return exists
          ? prev.map((t) =>
              t.id === parsed.id && t.targetId === parsed.targetId ? parsed : t,
            )
          : [parsed, ...prev];
      });
    },
    [onUpsertRemoteThread],
  );

  const sendCrossTargetReply = useCallback(
    async (input: {
      targetId: string;
      threadId: string;
      text: string;
      selectedOptionId?: string;
      attachments?: readonly Attachment[];
    }): Promise<CrossTargetReplyResult> => {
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
        if (res.status === 404) return { ok: false, notFound: true };
        if (!res.ok) return { ok: false };
        const body: unknown = await res.json();
        const rawThread =
          typeof body === "object" && body !== null
            ? Reflect.get(body, "thread")
            : null;
        const parsed = parseEnrichedThread(rawThread);
        if (parsed) {
          applyUpsertThread(parsed);
        } else {
          refreshThreads();
        }
        return { ok: true };
      } catch {
        return { ok: false };
      }
    },
    [hubBase, applyUpsertThread, refreshThreads],
  );

  const patchCrossTargetThread = useCallback(
    async (input: {
      targetId: string;
      threadId: string;
      unread?: boolean;
      agreedMessageId?: string | null;
      resolved?: boolean;
    }): Promise<boolean> => {
      const existing = remoteThreadsRef.current.find(
        (t) => t.id === input.threadId && t.targetId === input.targetId,
      );
      if (existing) {
        applyUpsertThread(applyOptimisticRemotePatch(existing, input));
      }
      const base = resolveTargetApiBase(apiBase, input.targetId);
      const url = `${base}/threads/${encodeURIComponent(input.threadId)}`;
      const result = await sendThreadPatchRequest(
        url,
        buildThreadPatchPayload(input),
      );
      if (!result.ok) {
        if (existing) applyUpsertThread(existing);
        return false;
      }
      if (result.thread) applyUpsertThread(result.thread);
      refreshThreads();
      return true;
    },
    [apiBase, applyUpsertThread, refreshThreads],
  );

  const threadItems = useMemo(
    () =>
      buildThreadItems({
        remoteThreads,
        localThreads: feedback.threads,
        artifactId,
        artifactTitle,
        currentRoute,
        defaultNamespace,
        revision,
        unreadThreadIds,
        pinnedDocIds: hubSearch.pinnedDocIds,
      }),
    [
      remoteThreads,
      feedback.threads,
      artifactId,
      artifactTitle,
      currentRoute,
      defaultNamespace,
      revision,
      unreadThreadIds,
      hubSearch.pinnedDocIds,
    ],
  );

  const rawItems = useMemo(() => {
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
    return [...threadItems, ...notifItems, ...noteItems, ...pageItems];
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

  const allItems = useMemo(() => sortWorkbenchItems(rawItems), [rawItems]);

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
      countUnifiedInboxItems({
        threads: threadItems.map((t) => ({
          id: t.threadId,
          targetId: t.targetId,
          resolved: t.resolved,
          unread: t.unread,
        })),
        notifications,
      }),
    [threadItems, notifications],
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
    const source = isSearching ? rawItems : allItems;
    const scoped =
      effectiveView === "inbox"
        ? source.filter((item) => isInboxItem(item, stickyInboxKeys))
        : source;
    const filtered = scoped.filter(
      (item) =>
        matchesNamespaceFilter(item, parsedQuery.activeNamespace) &&
        matchesTextNeedle(item, needle),
    );
    if (isSearching) return sortWorkbenchItems(filtered, { mode: "search" });
    if (effectiveView === "inbox") {
      return sortWorkbenchItems(filtered, { mode: "inbox" });
    }
    return filtered;
  }, [
    rawItems,
    allItems,
    isSearching,
    effectiveView,
    parsedQuery,
    stickyInboxKeys,
  ]);

  return {
    parsedQuery,
    visibleItems,
    allItems,
    inboxCount,
    knownNamespaces,
    snapshots: remote.snapshots,
    effectiveView,
    sendCrossTargetReply,
    patchCrossTargetThread,
    togglePin: hubSearch.togglePin,
    togglePinByDocId: hubSearch.togglePinByDocId,
    refreshThreads,
  };
}
