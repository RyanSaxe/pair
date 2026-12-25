/**
 * The one derivation from hub, feedback, and view state to what the list shows:
 * filter, sort, and group the items for the active view.
 */
import { anchorMatchesRoute, normalizeRoutePath } from "../route.ts";
import { countUnifiedInboxItems } from "../state/notifications.ts";
import {
  buildWorkbenchItems,
  toThreadItem,
  type DeriveWorkbenchInput,
} from "./workbenchItems.ts";
import {
  collectNamespaces,
  isNeedsAnswerItem,
  isWaitingOnAgentItem,
  isWaitingOnYouItem,
  parseWorkbenchQuery,
  summarizeUnifiedThreads,
  type ParsedWorkbenchQuery,
  type WorkbenchItem,
  type WorkbenchListSection,
} from "./workbenchModel.ts";
import { includeInitialThread } from "./workbenchNav.ts";

// ── Filter ──

function searchFields(item: WorkbenchItem): readonly (string | null)[] {
  switch (item.kind) {
    case "thread":
      return [
        item.anchorQuote,
        item.targetTitle,
        ...item.messages.map((msg) => msg.markdown),
        ...item.options.map((opt) => opt.label),
      ];
    case "notification":
      return [item.notification.summary];
    case "note":
      return [item.note.text, item.anchorQuote];
    case "page":
      return [item.snippet, item.targetId];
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
  return item.unread || stickyKeys.has(item.key) || isWaitingOnYouItem(item);
}

// ── Sort ──

type SortMode = "default" | "inbox" | "search";

function rankForInbox(item: WorkbenchItem, isSticky: boolean): number {
  if (isNeedsAnswerItem(item)) return 0;
  if (item.unread) return 1;
  if (isWaitingOnYouItem(item)) return 3;
  return isSticky ? 2 : 4;
}

function rankItem(
  item: WorkbenchItem,
  mode: SortMode,
  stickyKeys: ReadonlySet<string>,
): number {
  const isSticky = stickyKeys.has(item.key);
  if (mode === "inbox") return rankForInbox(item, isSticky);
  if (item.isPinned) return 0;
  if (mode === "default" && isNeedsAnswerItem(item)) return 1;
  return item.unread || isSticky ? 2 : 3;
}

function sortItems(
  items: readonly WorkbenchItem[],
  mode: SortMode,
  stickyKeys: ReadonlySet<string>,
): WorkbenchItem[] {
  return items
    .map((item) => ({ item, rank: rankItem(item, mode, stickyKeys) }))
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

function resolveSectionKey(
  item: WorkbenchItem,
  input: DeriveWorkbenchInput,
): SectionKey {
  if (input.view === "inbox") {
    return !item.unread && isWaitingOnYouItem(item) ? "waiting" : "unread";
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
  const titles: ReadonlyArray<readonly [SectionKey, string]> = [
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
    .map(([key, title]) => ({
      title,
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

/** The rows for this view before the scope and kind filters. */
function selectVisibleItems(
  allItems: readonly WorkbenchItem[],
  query: ParsedWorkbenchQuery,
  opts: { readonly input: DeriveWorkbenchInput; readonly isSearching: boolean },
): readonly WorkbenchItem[] {
  const { input, isSearching } = opts;
  let mode: SortMode = input.view === "inbox" ? "inbox" : "default";
  if (isSearching) mode = "search";
  const matching = allItems.filter(
    (item) => belongsInView(item, input) && matchesQuery(item, query),
  );
  return includeInitialThread({
    ...input,
    effectiveView: input.view,
    isSearching,
    allItems,
    visibleItems: sortItems(matching, mode, input.stickyKeys),
  });
}

export function deriveWorkbench(input: DeriveWorkbenchInput) {
  const { notifications, localOnly, selectedKinds } = input;
  const joined = summarizeUnifiedThreads({
    ...input,
    localThreads: input.feedback.threads,
  });
  const threads = joined.map((thread) => toThreadItem(thread, input));
  const allItems = buildWorkbenchItems(input, threads);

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
    inboxCount: countUnifiedInboxItems({ threads: joined, notifications }),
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
