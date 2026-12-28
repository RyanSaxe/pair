import type { NotificationItem, SearchHit } from "@ryansaxe/pair-protocol";
import type {
  ArtifactIndexEntry,
  Note,
  Thread,
} from "@ryansaxe/pair-protocol/overlay-types";
import { formatAnchorLabel } from "../anchors.ts";
import { isSafeLinkHref } from "../lib/markdown.tsx";
import {
  anchorMatchesRoute,
  buildArtifactRouteUrl,
  resolveAnchorRoute,
  normalizeRoutePath,
} from "../route.ts";
import {
  coalesceActivity,
  countActionableActivity,
  hasActionableUpdate,
  type UpdateActivity,
} from "../state/notifications.ts";
import { readLiveClock } from "../state/liveClock.ts";
import {
  DEFAULT_STALE_WAIT_MINUTES,
  isQuietRunStale,
} from "../state/runStatus.ts";
import { findNoteOutcome } from "../store/anchorReveal.ts";
import { type SearchSnapshot, safeHref } from "./hubDataClient.ts";
import type { CommandSheetProps } from "./useCommandSheet.ts";
import { summarizeLine } from "./workbenchSnippets.ts";
import {
  type JoinedThread,
  type RemoteEnrichedThread,
  type WorkbenchItem,
  type WorkbenchPageItem,
  type WorkbenchThreadItem,
  collectNamespaces,
  isDeliveryFailedItem,
  isNeedsAnswerItem,
  isReviewAttentionItem,
  isWaitingOnAgentItem,
  isWaitingOnYouItem,
  parseWorkbenchQuery,
  summarizeUnifiedThreads,
  type ParsedWorkbenchQuery,
  type WorkbenchListSection,
} from "./workbenchModel.ts";
import { type WorkbenchState, includeInitialThread } from "./workbenchStore.ts";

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

interface DeriveWorkbenchInput extends SheetInput, StateInput {
  readonly namespace: string;
  readonly hubs: readonly ArtifactIndexEntry[];
  readonly search: SearchSnapshot;
  readonly staleRunMinutes?: number;
  readonly nowMs?: number;
  readonly staleAllowed?: boolean;
}

const plainAnchorLabel = (anchor: Note["anchor"]): string =>
  formatAnchorLabel(anchor).replaceAll(/^[“”]+|[“”]+$/g, "");

const summarizeThread = (
  { title, messages }: Pick<RemoteEnrichedThread, "title" | "messages">,
  fallback: string,
): string => summarizeLine(title || messages[0]?.markdown || "", fallback);

const NO_SOURCE = { sourceLabel: null, sourceHref: null, contextHref: null };

function resolveRemoteSource(remote: RemoteEnrichedThread) {
  const { targetTitle, anchorLabel, anchorHref, href } = remote;
  const contextHref =
    anchorHref && isSafeLinkHref(anchorHref) ? anchorHref : null;
  if (href.startsWith("/?inbox=1")) {
    return {
      sourceLabel: anchorLabel || (contextHref ? targetTitle : null),
      sourceHref: null,
      contextHref,
    };
  }
  return {
    sourceLabel: anchorLabel || targetTitle,
    sourceHref: href,
    contextHref,
  };
}

function describeRemoteThread(remote: RemoteEnrichedThread) {
  const { targetTitle, anchorLabel, anchorQuote } = remote;
  return {
    targetTitle,
    namespace: remote.namespace,
    options: remote.options,
    messages: remote.messages,
    totalMessageCount: remote.totalMessageCount,
    hasOlderMessages: remote.hasOlderMessages,
    activeStatusText: remote.activeStatusText,
    activeRunSteps: remote.activeRunSteps,
    acknowledgedMessageId: remote.acknowledgedMessageId,
    updatedAt: remote.updatedAt,
    title: summarizeThread(remote, anchorQuote || anchorLabel || targetTitle),
    anchorRoute: remote.anchorRoute || null,
    anchorQuote: anchorQuote || null,
    ...resolveRemoteSource(remote),
  };
}

/** This page can hold newer messages than the last hub poll. */
function mergeLocalThread(
  details: ReturnType<typeof describeRemoteThread>,
  local: Thread,
) {
  const { anchor, messages, acknowledgedMessageId } = local;
  const preferLocal = messages.length >= details.messages.length;
  return {
    ...details,
    anchorRoute: anchor.route ?? details.anchorRoute,
    messages: preferLocal ? messages : details.messages,
    totalMessageCount: preferLocal
      ? (local.totalMessageCount ?? details.totalMessageCount)
      : details.totalMessageCount,
    hasOlderMessages: preferLocal
      ? Boolean(local.hasOlderMessages)
      : Boolean(details.hasOlderMessages),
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
    totalMessageCount: local.totalMessageCount,
    hasOlderMessages: local.hasOlderMessages,
    acknowledgedMessageId: local.acknowledgedMessageId,
    updatedAt: local.updatedAt,
    title: summarizeThread(local, plainAnchorLabel(anchor)),
    anchorQuote: anchor.kind === "text" ? anchor.quote : null,
    ...(anchorRoute
      ? {
          sourceLabel: targetTitle,
          sourceHref: `${buildArtifactRouteUrl(artifactId, anchorRoute)}#thread=${encodeURIComponent(local.id)}`,
          contextHref: null,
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

function isAskThread(
  details: ReturnType<typeof describeThread>,
  isExternal: boolean,
  resolved: boolean,
): boolean {
  if (details.options.length > 0) return true;
  return details.messages[0]?.author === "agent" && (isExternal || !resolved);
}

function toThreadItem(
  entry: {
    readonly thread: JoinedThread;
    readonly updates: readonly NotificationItem[];
    readonly searchSnippet?: string;
  },
  input: DeriveWorkbenchInput,
): WorkbenchThreadItem {
  const { thread, updates, searchSnippet } = entry;
  const { id, targetId, resolved, local, remote } = thread;
  const details = describeThread(thread, input);
  const latestUpdate = updates[0]?.createdAt ?? "";
  const key = `thread:${targetId}:${id}`;
  const isExternal = remote?.anchorType === "external";
  return {
    kind: "thread",
    typeLabel: isAskThread(details, isExternal, resolved) ? "Ask" : "Thread",
    key,
    threadId: id,
    targetId,
    resolved,
    unread: thread.unread || hasActionableUpdate(updates),
    isExternal,
    isLocal: targetId === input.artifactId,
    isOnCurrentRoute:
      local !== undefined &&
      anchorMatchesRoute(local.anchor, input.currentRoute, input.artifactId),
    isPinned: input.search.pinnedDocIds.has(key),
    ...(searchSnippet ? { searchSnippet } : {}),
    updates,
    ...details,
    updatedAt:
      latestUpdate > details.updatedAt ? latestUpdate : details.updatedAt,
  };
}

/** Keeps a row's selection and place when more linked updates join its group. */
function activityKey(
  updates: readonly NotificationItem[],
  { targetId, groupKey, attention }: NotificationItem,
): string {
  if (!groupKey) return `notif:${updates.at(-1)?.id ?? ""}`;
  return attention === "review"
    ? `activity:${targetId}:${groupKey}:review`
    : `activity:${targetId}:${groupKey}`;
}

function buildNotificationItems(
  input: DeriveWorkbenchInput,
  activities: readonly UpdateActivity[],
): WorkbenchItem[] {
  return activities.map(({ latest, updates }) => {
    const key = activityKey(updates, latest);
    const named = updates.find((update) => update.statusLabel) ?? latest;
    return {
      kind: "notification",
      typeLabel: "Update",
      key,
      targetId: latest.targetId,
      notification: latest,
      updates,
      title: named.title,
      namespace: latest.namespace,
      unread: hasActionableUpdate(updates),
      isPinned: input.search.pinnedDocIds.has(key),
      updatedAt: latest.createdAt,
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

function buildWorkbenchItems(
  input: DeriveWorkbenchInput,
  threads: readonly WorkbenchThreadItem[],
  standalone: readonly UpdateActivity[],
): WorkbenchItem[] {
  const { search, hubs, feedback } = input;
  const threadKeys = new Set(threads.map((t) => t.key));
  return [
    ...threads,
    ...buildNotificationItems(input, standalone),
    ...feedback.notes.map((note) => toNoteItem(note, input)),
    ...(search.available
      ? search.hits
          .filter((hit) => !threadKeys.has(hit.document.id))
          .map((hit) => toSearchPageItem(hit, input))
      : hubs.map((hub) => toHubPageItem(hub, input))),
  ];
}

// ── Filter ──

function searchFields(item: WorkbenchItem): readonly (string | null)[] {
  switch (item.kind) {
    case "thread":
      return [
        item.anchorQuote,
        item.targetTitle,
        ...item.messages.map((msg) => msg.markdown),
        ...item.options.map((opt) => opt.label),
        ...item.updates.flatMap((update) => [update.title, update.summary]),
      ];
    case "notification":
      return item.updates.flatMap((update) => [update.title, update.summary]);
    case "note":
      return [item.note.text, item.anchorQuote];
    case "page":
      return [item.snippet, item.targetId];
    default:
      return [];
  }
}

function matchesQuery(item: WorkbenchItem, query: ParsedWorkbenchQuery) {
  if (query.unknownNamespace !== null) return false;
  const { activeNamespace } = query;
  if (
    activeNamespace &&
    item.namespace.toLowerCase() !== activeNamespace.toLowerCase()
  ) {
    return false;
  }
  const needle = query.searchText.toLowerCase();
  // The hub already matched its own hits, possibly on text it did not return.
  if (!needle || (item.kind === "page" && item.hubHit)) return true;
  return [item.title, ...searchFields(item)].some((field) =>
    field?.toLowerCase().includes(needle),
  );
}

function belongsInView(
  item: WorkbenchItem,
  { view, stickyKeys }: DeriveWorkbenchInput,
): boolean {
  if (view === "waiting") return isWaitingOnAgentItem(item);
  if (view !== "inbox") return true;
  if (item.kind === "thread" && item.resolved) return false;
  return (
    isDeliveryFailedItem(item) ||
    item.unread ||
    stickyKeys.has(item.key) ||
    isWaitingOnYouItem(item)
  );
}

function parseTimestampMs(iso: string | undefined): number {
  if (!iso) return 0;
  const ms = Date.parse(iso);
  return Number.isFinite(ms) ? ms : 0;
}

export function resolveWaitingLastActivityMs(
  item: WorkbenchThreadItem,
  feedback: DeriveWorkbenchInput["feedback"],
): number {
  const run = feedback.runs?.[`thread:${item.threadId}`];
  const localRunIso =
    run?.state === "running" && item.targetId === feedback.artifactId
      ? run.updatedAt
      : undefined;
  return Math.max(
    parseTimestampMs(item.updatedAt),
    parseTimestampMs(localRunIso),
    parseTimestampMs(item.activeRunSteps?.at(-1)?.at),
  );
}

export function isStalledWaitingItem(
  item: WorkbenchItem,
  opts: {
    readonly feedback: DeriveWorkbenchInput["feedback"];
    readonly staleRunMinutes?: number;
    readonly nowMs?: number;
    readonly staleAllowed?: boolean;
  },
): boolean {
  if (!isWaitingOnAgentItem(item) || item.kind !== "thread") return false;
  const live = readLiveClock();
  const clock = {
    ...live,
    nowMs: opts.nowMs ?? live.nowMs,
    staleAllowed: opts.staleAllowed ?? live.staleAllowed,
  };
  return isQuietRunStale({
    lastActivityMs: resolveWaitingLastActivityMs(item, opts.feedback),
    staleRunMinutes: opts.staleRunMinutes ?? DEFAULT_STALE_WAIT_MINUTES,
    clock,
  });
}

// ── Sort ──

type SortMode = "default" | "inbox" | "waiting" | "search";

function rankForInbox(item: WorkbenchItem, isSticky: boolean): number {
  if (isDeliveryFailedItem(item)) return 0;
  if (isNeedsAnswerItem(item)) return 1;
  if (isReviewAttentionItem(item)) return 3;
  if (item.unread || isSticky) return 2;
  if (isWaitingOnYouItem(item)) return 4;
  return 5;
}

function rankItem(
  item: WorkbenchItem,
  mode: SortMode,
  input: DeriveWorkbenchInput,
): number {
  const isSticky = input.stickyKeys.has(item.key);
  if (mode === "inbox") return rankForInbox(item, isSticky);
  if (mode === "waiting") return isStalledWaitingItem(item, input) ? 0 : 1;
  if (item.isPinned) return 0;
  if (mode === "default" && isNeedsAnswerItem(item)) return 1;
  return item.unread || isSticky ? 2 : 3;
}

function sortItems(
  items: readonly WorkbenchItem[],
  mode: SortMode,
  input: DeriveWorkbenchInput,
): WorkbenchItem[] {
  return items
    .map((item) => ({ item, rank: rankItem(item, mode, input) }))
    .toSorted((a, b) => {
      // Search keeps the hub's relevance order inside each rank.
      if (a.rank !== b.rank || mode === "search") return a.rank - b.rank;
      const pinned = Number(b.item.isPinned) - Number(a.item.isPinned);
      return pinned || b.item.updatedAt.localeCompare(a.item.updatedAt);
    })
    .map(({ item }) => item);
}

// ── Group ──

type SectionKey =
  | "failed"
  | "stalled"
  | "in_progress"
  | "unread"
  | "waiting"
  | "pinned"
  | "here"
  | "scope"
  | "elsewhere";

function isOnCurrentPage(
  item: WorkbenchItem,
  { artifactId, currentRoute }: DeriveWorkbenchInput,
): boolean {
  if (item.kind === "thread") return item.isOnCurrentRoute && !item.isExternal;
  if (item.kind === "note") {
    return anchorMatchesRoute(item.note.anchor, currentRoute, artifactId);
  }
  const href = item.kind === "page" ? item.href : item.notification.href;
  return (
    normalizeRoutePath(href, artifactId) ===
    normalizeRoutePath(currentRoute, artifactId)
  );
}

function resolveInboxSectionKey(
  item: WorkbenchItem,
  stickyKeys: ReadonlySet<string>,
): SectionKey {
  if (isDeliveryFailedItem(item)) return "failed";
  if (isReviewAttentionItem(item)) return "waiting";
  const keepInUnread =
    item.unread || stickyKeys.has(item.key) || !isWaitingOnYouItem(item);
  return keepInUnread ? "unread" : "waiting";
}

function resolveSectionKey(
  item: WorkbenchItem,
  input: DeriveWorkbenchInput,
): SectionKey {
  if (input.view === "inbox") {
    return resolveInboxSectionKey(item, input.stickyKeys);
  }
  if (input.view === "waiting") {
    return isStalledWaitingItem(item, input) ? "stalled" : "in_progress";
  }
  if (input.view === "search" && item.isPinned) return "pinned";
  if (item.targetId !== input.artifactId) return "elsewhere";
  return isOnCurrentPage(item, input) ? "here" : "scope";
}

function groupSections(
  items: readonly WorkbenchItem[],
  input: DeriveWorkbenchInput,
): WorkbenchListSection[] {
  const scope = input.scopeLabel?.trim() || "page";
  const titles: ReadonlyArray<readonly [SectionKey, string, "warn"?]> = [
    ["failed", "Needs retry", "warn"],
    ["stalled", "May be stalled", "warn"],
    ["in_progress", "In progress"],
    ["unread", "Unread"],
    ["waiting", "Waiting on you"],
    ["pinned", "Pinned"],
    ["here", "This page"],
    ["scope", `This ${scope.toLowerCase() === "page" ? "target" : scope}`],
    ["elsewhere", "Elsewhere"],
  ];
  const keyed = items.map((item) => ({
    item,
    key: resolveSectionKey(item, input),
  }));
  return titles
    .map(([key, title, tone]) => ({
      title,
      tone,
      items: keyed.filter((e) => e.key === key).map((e) => e.item),
    }))
    .filter((section) => section.items.length > 0);
}

const KIND_ORDER = ["Thread", "Ask", "Note", "Page", "Update"] as const;

export const pluralizeKind = (label: string): string =>
  label === "Ask" ? "Questions" : `${label}s`;

function countKinds(items: readonly WorkbenchItem[]) {
  return KIND_ORDER.map((label) => ({
    label,
    count: items.filter((item) => item.typeLabel === label).length,
  })).filter((kind) => kind.count > 0);
}

function resolveSortMode(
  view: DeriveWorkbenchInput["view"],
  isSearching: boolean,
): SortMode {
  if (isSearching) return "search";
  if (view === "inbox") return "inbox";
  if (view === "waiting") return "waiting";
  return "default";
}

/** The rows for this view before the scope and kind filters. */
function selectVisibleItems(
  allItems: readonly WorkbenchItem[],
  query: ParsedWorkbenchQuery,
  opts: { readonly input: DeriveWorkbenchInput; readonly isSearching: boolean },
): readonly WorkbenchItem[] {
  const { input, isSearching } = opts;
  const mode = resolveSortMode(input.view, isSearching);
  const matching = allItems.filter(
    (item) => belongsInView(item, input) && matchesQuery(item, query),
  );
  return includeInitialThread({
    ...input,
    effectiveView: input.view,
    isSearching,
    allItems,
    visibleItems: sortItems(matching, mode, input),
  });
}

export function deriveWorkbench(input: DeriveWorkbenchInput) {
  const { notifications, localOnly, selectedKinds } = input;
  const joined = summarizeUnifiedThreads({
    ...input,
    localThreads: input.feedback.threads,
  });
  const activity = coalesceActivity({ threads: joined, notifications });
  const searchSnippetsById = new Map(
    input.search.hits.map((hit) => [hit.document.id, hit.snippet]),
  );
  const threads = activity.threads.map(({ thread, updates }) =>
    toThreadItem(
      {
        thread,
        updates,
        searchSnippet: searchSnippetsById.get(
          `thread:${thread.targetId}:${thread.id}`,
        ),
      },
      input,
    ),
  );
  const allItems = buildWorkbenchItems(input, threads, activity.standalone);

  const knownNamespaces = collectNamespaces({
    hits: [],
    activeNamespace: input.namespace,
    knownNamespaces: [
      ...input.search.namespaces,
      ...[...threads, ...notifications].map((entry) => entry.namespace),
    ],
  });
  const parsedQuery = parseWorkbenchQuery({
    raw: input.query,
    knownNamespaces,
    caret: input.caret,
  });
  const { searchText, activeNamespace, unknownNamespace } = parsedQuery;
  const isSearching = Boolean(
    searchText || activeNamespace || unknownNamespace,
  );
  const hasActiveFilters = localOnly || selectedKinds.length > 0;
  const isFiltered = isSearching || hasActiveFilters;

  const scoped = selectVisibleItems(allItems, parsedQuery, {
    input,
    isSearching,
  }).filter((item) => !localOnly || item.targetId === input.artifactId);
  const items = scoped.filter(
    ({ typeLabel }) =>
      selectedKinds.length === 0 || selectedKinds.includes(typeLabel),
  );

  return {
    parsedQuery,
    knownNamespaces,
    allItems,
    isSearching,
    hasActiveFilters,
    isFiltered,
    inboxCount: countActionableActivity({ threads: joined, notifications }),
    waitingCount: threads.filter(isWaitingOnAgentItem).length,
    scopedCount: scoped.length,
    kindCounts: countKinds(scoped),
    sections:
      isFiltered && items.length > 0
        ? [{ title: null, items }]
        : groupSections(items, input),
    /** Rows keep their order until one of these changes. */
    orderEpochKey: [
      input.view,
      searchText,
      activeNamespace,
      unknownNamespace,
      localOnly,
      ...selectedKinds,
    ].join("|"),
  };
}
