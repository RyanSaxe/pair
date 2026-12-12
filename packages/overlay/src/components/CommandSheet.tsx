/**
 * Unified resizable Floating Command Sheet for Search (Cmd+K) and Notifications
 * (Bell): drag-resizable with Cmd/Ctrl+Shift+F fullscreen toggle, keyboard
 * navigation, calm underline scope tabs (All, Updates, Threads, Notes, Pages),
 * immediate unfiltered browsing + live search filtering, inline thread
 * expansion, and Snapshots footer.
 */
import type { KeyboardEvent, ReactElement } from "react";
import { useEffect, useRef, useState } from "react";
import type { NotificationItem } from "@ryansaxe/pair-protocol";
import type {
  ArtifactIndexEntry,
  Attachment,
  DeliveryReceipt,
  FeedbackState,
} from "@ryansaxe/pair-protocol/overlay-types";
import { useCommandSheetData } from "../hooks/useCommandSheetData.ts";
import { useHubSearch, type HubSearchState } from "../hooks/useHubSearch.ts";
import { useModalFocus } from "../hooks/useModalFocus.ts";
import { useSheetResize, type ResizeEdge } from "../hooks/useSheetResize.ts";
import { shouldShowRouteBadges } from "../route.ts";
import { isOriginRelativeHref } from "../state/notifications.ts";
import type { SheetInitialTab } from "../state/surface.ts";
import type { WakeRetryRequest } from "../transport.ts";
import { isCoarsePointer } from "../viewport.ts";
import type { SheetAccordionItem } from "./CommandSheetItem.tsx";
import {
  ArtifactsTabList,
  collectSheetItems,
  filterArtifactsList,
  filterItemsByTab,
  handleSheetSearchKey,
  HubSearchHitsList,
  LiveUpdateSummary,
  matchesItemQuery,
  matchesNotificationQuery,
  NamespaceFilterBar,
  SheetSearchBar,
  SnapshotsFooter,
  stepSheetTab,
  type CommandSheetTab,
} from "./CommandSheetParts.tsx";
import {
  buildGroupedThreadBuckets,
  resolveSheetEmptyText,
  SheetAccordionRows,
  SheetExtraResults,
  ThreadsTabBody,
  UpdatesTabBody,
  type GroupedThreadBucket,
} from "./CommandSheetSections.tsx";

export type { CommandSheetTab } from "./CommandSheetParts.tsx";

export interface CommandSheetProps {
  artifactId: string;
  artifactTitle: string;
  apiBase: string;
  hubBase?: string;
  namespace?: string;
  revisionHrefTemplate?: string;
  hideRevisionFooter?: boolean;
  initialTab?: SheetInitialTab;
  theme?: "light" | "dark";
  hasPrevious: boolean;
  revision: number;
  loadedRevision: number;
  feedback: FeedbackState;
  unreadThreadIds: ReadonlySet<string>;
  hereNotifications: readonly NotificationItem[];
  elsewhereNotifications: readonly NotificationItem[];
  notificationsLoaded: boolean;
  onMarkNotificationRead: (id: string) => void;
  onJumpNotification: (item: NotificationItem) => void;
  onClose: () => void;
  onSelectNote: (noteId: string) => void;
  onSelectThread: (threadId: string) => void;
  onDeleteNote?: (noteId: string) => void;
  onResolveThread: (threadId: string, resolved: boolean) => void;
  onAgreeThread?: (threadId: string, messageId: string | null) => void;
  onMarkThreadRead: (threadId: string) => void;
  onReplyThread: (
    threadId: string,
    markdown: string,
    attachments: Attachment[],
  ) => void;
  onUploadImage: (file: File) => Promise<Attachment | null>;
  onPreviewAttachment: (att: Attachment) => void;
  onRetryWake?: (
    req: WakeRetryRequest,
  ) => Promise<DeliveryReceipt | undefined> | void;
}

const SCRIM_DISMISS_GUARD_MS = 250;
const RESIZE_EDGES: readonly ResizeEdge[] = ["r", "l", "b", "br", "bl"];

function isFullscreenShortcut(
  event: KeyboardEvent<HTMLDialogElement>,
): boolean {
  return (
    (event.metaKey || event.ctrlKey) &&
    event.shiftKey &&
    event.key.toLowerCase() === "f"
  );
}

function isTypingTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  return (
    target.tagName === "INPUT" ||
    target.tagName === "TEXTAREA" ||
    target.tagName === "SELECT" ||
    target.isContentEditable
  );
}

function scrollSelectedRowIntoView(dialog: HTMLDialogElement | null): void {
  if (!dialog) return;
  queueMicrotask(() => {
    const selected = dialog.querySelector('[data-selected="true"]');
    if (selected instanceof HTMLElement) {
      selected.scrollIntoView({ block: "nearest" });
    }
  });
}

function navigateSafe(href: string): void {
  window.location.assign(isOriginRelativeHref(href) ? href : "/");
}

function SheetItemsSection(props: {
  sheetProps: CommandSheetProps;
  tab: CommandSheetTab;
  needle: string;
  visibleItems: readonly SheetAccordionItem[];
  matchingArtifacts: readonly ArtifactIndexEntry[];
  hubSearch: HubSearchState;
  showHubInAll: boolean;
  artifactsLoaded: boolean;
  clampedIdx: number;
  expandedKey: string | null;
  replyHidden: boolean;
  showRoutes: boolean;
  onToggleExpand: (item: SheetAccordionItem, key: string) => void;
  onToggleReplyHidden: () => void;
}): ReactElement {
  const { sheetProps, hubSearch } = props;
  const latestReply = sheetProps.feedback.submissions
    .toReversed()
    .find((s) => s.reply)?.reply;
  const hubHits = props.showHubInAll ? hubSearch.hits : [];
  const hasAny =
    props.visibleItems.length > 0 ||
    props.matchingArtifacts.length > 0 ||
    hubHits.length > 0;
  const emptyText = resolveSheetEmptyText(
    props.tab,
    Boolean(props.needle || hubSearch.activeNamespace !== null),
    sheetProps.notificationsLoaded,
  );

  return (
    <>
      {latestReply && props.tab === "all" && (
        <LiveUpdateSummary
          reply={latestReply}
          feedback={sheetProps.feedback}
          revision={sheetProps.revision}
          loadedRevision={sheetProps.loadedRevision}
          hidden={props.replyHidden}
          onToggleHidden={props.onToggleReplyHidden}
          onJumpNote={sheetProps.onSelectNote}
        />
      )}
      {hasAny ? (
        <>
          <SheetAccordionRows
            items={props.visibleItems}
            sheetProps={sheetProps}
            clampedIdx={props.clampedIdx}
            expandedKey={props.expandedKey}
            showRoutes={props.showRoutes}
            onToggleExpand={props.onToggleExpand}
          />
          <SheetExtraResults
            hubHits={hubHits}
            matchingArtifacts={props.matchingArtifacts}
            artifactsLoaded={props.artifactsLoaded}
            artifactId={sheetProps.artifactId}
            query={props.needle}
            selectedIndex={props.clampedIdx}
            indexOffset={props.visibleItems.length}
            onTogglePin={hubSearch.togglePin}
          />
        </>
      ) : (
        <div className="cs-empty">{emptyText}</div>
      )}
    </>
  );
}

function activatePageRow(
  idx: number,
  hubSearch: HubSearchState,
  filteredArtifacts: readonly ArtifactIndexEntry[],
): void {
  if (hubSearch.available) {
    const hit = hubSearch.hits[idx];
    if (hit) navigateSafe(hit.document.href);
    return;
  }
  const entry = filteredArtifacts[idx];
  if (entry) window.location.assign(entry.url);
}

function buildSheetTabs(input: {
  allItems: readonly SheetAccordionItem[];
  updatesCount: number;
  pagesCount: number;
}): Array<{ id: CommandSheetTab; label: string; count: number }> {
  const threadsCount = input.allItems.filter(
    (item) => item.kind === "thread",
  ).length;
  const notesCount = input.allItems.filter(
    (item) => item.kind === "note",
  ).length;
  return [
    {
      id: "all",
      label: "All",
      count: input.allItems.length + input.pagesCount,
    },
    { id: "updates", label: "Updates", count: input.updatesCount },
    { id: "threads", label: "Threads", count: threadsCount },
    { id: "notes", label: "Notes", count: notesCount },
    { id: "pages", label: "Pages", count: input.pagesCount },
  ];
}

function shouldShowNamespaceChips(
  tab: CommandSheetTab,
  hubSearch: HubSearchState,
): boolean {
  if (!hubSearch.available || (tab !== "all" && tab !== "pages")) {
    return false;
  }
  return hubSearch.activeNamespace !== null || hubSearch.namespaces.length > 0;
}

function PagesOrHubBody(props: {
  hubSearch: HubSearchState;
  filteredArtifacts: readonly ArtifactIndexEntry[];
  artifactsLoaded: boolean;
  currentArtifactId: string;
  query: string;
  clampedIdx: number;
}): ReactElement {
  if (props.hubSearch.available) {
    if (props.hubSearch.hits.length === 0) {
      return <div className="cs-empty">No matching pages.</div>;
    }
    return (
      <HubSearchHitsList
        hits={props.hubSearch.hits}
        currentArtifactId={props.currentArtifactId}
        selectedIndex={props.clampedIdx}
        query={props.query}
        onTogglePin={props.hubSearch.togglePin}
      />
    );
  }
  return (
    <ArtifactsTabList
      filtered={props.filteredArtifacts}
      loaded={props.artifactsLoaded}
      currentArtifactId={props.currentArtifactId}
      selectedIndex={props.clampedIdx}
    />
  );
}

interface SheetViewModel {
  needle: string;
  visibleItems: SheetAccordionItem[];
  hereUpdates: NotificationItem[];
  elsewhereUpdates: NotificationItem[];
  threadBuckets: GroupedThreadBucket[];
  orderedThreadItems: SheetAccordionItem[];
  filteredArtifacts: ArtifactIndexEntry[];
  allTabArtifacts: ArtifactIndexEntry[];
  showHubInAll: boolean;
  rowCount: number;
  clampedIdx: number;
  showNamespaceChips: boolean;
  tabs: Array<{ id: CommandSheetTab; label: string; count: number }>;
}

function computeTabRowCount(
  tab: CommandSheetTab,
  counts: {
    pages: number;
    updates: number;
    threads: number;
    visible: number;
    allExtra: number;
  },
): number {
  if (tab === "pages") return counts.pages;
  if (tab === "updates") return counts.updates;
  if (tab === "threads") return counts.threads;
  return counts.visible + counts.allExtra;
}

function deriveSheetViewModel(input: {
  props: CommandSheetProps;
  tab: CommandSheetTab;
  query: string;
  selectedIndex: number;
  remoteArtifacts: readonly ArtifactIndexEntry[];
  hubSearch: HubSearchState;
}): SheetViewModel {
  const { props, tab, query, selectedIndex, remoteArtifacts, hubSearch } =
    input;
  const allItems = collectSheetItems(props.feedback, props.unreadThreadIds);
  const needle = query.trim().toLowerCase();
  const filteredArtifacts = filterArtifactsList(
    remoteArtifacts,
    {
      currentArtifactId: props.artifactId,
      currentTitle: props.artifactTitle,
      revision: props.revision,
    },
    query,
  );
  const visibleItems = filterItemsByTab(allItems, tab).filter((item) =>
    matchesItemQuery(item, needle),
  );
  const hereUpdates = props.hereNotifications.filter((n) =>
    matchesNotificationQuery(n, needle),
  );
  const elsewhereUpdates = props.elsewhereNotifications.filter((n) =>
    matchesNotificationQuery(n, needle),
  );
  const threadBuckets =
    tab === "threads" ? buildGroupedThreadBuckets(visibleItems, props) : [];
  const orderedThreadItems = threadBuckets.flatMap((b) => b.items);
  const showHubInAll = tab === "all" && hubSearch.available;
  const allTabArtifacts =
    tab === "all" && !hubSearch.available ? filteredArtifacts : [];
  const pagesCount = hubSearch.available
    ? hubSearch.hits.length
    : filteredArtifacts.length;
  const allExtra = showHubInAll
    ? hubSearch.hits.length
    : allTabArtifacts.length;
  const updatesTabCount =
    hereUpdates.length + elsewhereUpdates.length + visibleItems.length;
  const rowCount = computeTabRowCount(tab, {
    pages: pagesCount,
    updates: updatesTabCount,
    threads: orderedThreadItems.length,
    visible: visibleItems.length,
    allExtra,
  });
  const clampedIdx =
    rowCount > 0 ? Math.min(Math.max(0, selectedIndex), rowCount - 1) : -1;
  const totalUnreadThreads = allItems.filter(
    (item) => item.kind === "thread" && item.unread,
  ).length;
  const totalUpdatesCount =
    props.hereNotifications.length +
    props.elsewhereNotifications.length +
    totalUnreadThreads;

  return {
    needle,
    visibleItems,
    hereUpdates,
    elsewhereUpdates,
    threadBuckets,
    orderedThreadItems,
    filteredArtifacts,
    allTabArtifacts,
    showHubInAll,
    rowCount,
    clampedIdx,
    showNamespaceChips: shouldShowNamespaceChips(tab, hubSearch),
    tabs: buildSheetTabs({
      allItems,
      updatesCount: totalUpdatesCount,
      pagesCount: hubSearch.available
        ? hubSearch.hits.length
        : Math.max(1, remoteArtifacts.length),
    }),
  };
}

function activateSheetItem(
  item: SheetAccordionItem | undefined,
  props: CommandSheetProps,
): void {
  if (!item) return;
  if (item.kind === "thread") props.onSelectThread(item.thread.id);
  else props.onSelectNote(item.note.id);
}

function activateUpdatesRow(
  idx: number,
  vm: SheetViewModel,
  props: CommandSheetProps,
): void {
  const allNotifs = [...vm.hereUpdates, ...vm.elsewhereUpdates];
  const notif = allNotifs[idx];
  if (notif) {
    props.onJumpNotification(notif);
    return;
  }
  activateSheetItem(vm.visibleItems[idx - allNotifs.length], props);
}

function isPlainKey(event: KeyboardEvent<HTMLDialogElement>): boolean {
  return !event.metaKey && !event.ctrlKey && !event.altKey;
}

function focusSearchOnKey(
  event: KeyboardEvent<HTMLDialogElement>,
  searchRef: { current: HTMLInputElement | null },
): boolean {
  if (!isPlainKey(event) || event.key.length !== 1) return false;
  if (event.key === "/") event.preventDefault();
  searchRef.current?.focus();
  return true;
}

function handleDialogKeyDown(
  event: KeyboardEvent<HTMLDialogElement>,
  ctx: {
    searchRef: { current: HTMLInputElement | null };
    onToggleFullscreen: () => void;
    onMoveSelection: (delta: number) => void;
    onActivateSelected: () => void;
  },
): void {
  if (isFullscreenShortcut(event)) {
    event.preventDefault();
    event.stopPropagation();
    ctx.onToggleFullscreen();
    return;
  }
  if (isTypingTarget(event.target) || focusSearchOnKey(event, ctx.searchRef)) {
    return;
  }
  if (event.key === "ArrowDown" || event.key === "ArrowUp") {
    event.preventDefault();
    ctx.onMoveSelection(event.key === "ArrowDown" ? 1 : -1);
  } else if (event.key === "Enter") {
    event.preventDefault();
    ctx.onActivateSelected();
  }
}

function activateSelectedRow(ctx: {
  tab: CommandSheetTab;
  vm: SheetViewModel;
  hubSearch: HubSearchState;
  props: CommandSheetProps;
}): void {
  const { tab, vm, hubSearch, props } = ctx;
  if (vm.clampedIdx < 0) return;
  if (tab === "pages") {
    activatePageRow(vm.clampedIdx, hubSearch, vm.filteredArtifacts);
    return;
  }
  if (tab === "updates") {
    activateUpdatesRow(vm.clampedIdx, vm, props);
    return;
  }
  if (tab === "threads") {
    activateSheetItem(vm.orderedThreadItems[vm.clampedIdx], props);
    return;
  }
  if (vm.clampedIdx >= vm.visibleItems.length) {
    activatePageRow(
      vm.clampedIdx - vm.visibleItems.length,
      hubSearch,
      vm.allTabArtifacts,
    );
    return;
  }
  activateSheetItem(vm.visibleItems[vm.clampedIdx], props);
}

function SheetBodyContent(props: {
  sheetProps: CommandSheetProps;
  tab: CommandSheetTab;
  query: string;
  vm: SheetViewModel;
  hubSearch: HubSearchState;
  artifactsLoaded: boolean;
  expandedKey: string | null;
  replyHidden: boolean;
  onToggleReplyHidden: () => void;
  onToggleExpand: (item: SheetAccordionItem, key: string) => void;
}): ReactElement {
  const { sheetProps, tab, vm, hubSearch } = props;
  const showRoutes = shouldShowRouteBadges(sheetProps.feedback);
  const hasFilter = Boolean(vm.needle || hubSearch.activeNamespace !== null);
  if (tab === "pages") {
    return (
      <PagesOrHubBody
        hubSearch={hubSearch}
        filteredArtifacts={vm.filteredArtifacts}
        artifactsLoaded={props.artifactsLoaded}
        currentArtifactId={sheetProps.artifactId}
        query={props.query}
        clampedIdx={vm.clampedIdx}
      />
    );
  }
  if (tab === "updates") {
    return (
      <UpdatesTabBody
        sheetProps={sheetProps}
        here={vm.hereUpdates}
        elsewhere={vm.elsewhereUpdates}
        unreadThreads={vm.visibleItems}
        clampedIdx={vm.clampedIdx}
        expandedKey={props.expandedKey}
        showRoutes={showRoutes}
        hasFilter={hasFilter}
        onToggleExpand={props.onToggleExpand}
      />
    );
  }
  if (tab === "threads") {
    return (
      <ThreadsTabBody
        sheetProps={sheetProps}
        buckets={vm.threadBuckets}
        clampedIdx={vm.clampedIdx}
        expandedKey={props.expandedKey}
        showRoutes={showRoutes}
        hasFilter={hasFilter}
        onToggleExpand={props.onToggleExpand}
      />
    );
  }
  return (
    <SheetItemsSection
      sheetProps={sheetProps}
      tab={tab}
      needle={vm.needle}
      visibleItems={vm.visibleItems}
      matchingArtifacts={vm.allTabArtifacts}
      hubSearch={hubSearch}
      showHubInAll={vm.showHubInAll}
      artifactsLoaded={props.artifactsLoaded}
      clampedIdx={vm.clampedIdx}
      expandedKey={props.expandedKey}
      replyHidden={props.replyHidden}
      showRoutes={showRoutes}
      onToggleReplyHidden={props.onToggleReplyHidden}
      onToggleExpand={props.onToggleExpand}
    />
  );
}

export function CommandSheet(props: CommandSheetProps): ReactElement {
  const initialTab = props.initialTab ?? "all";
  const [tab, setTab] = useState<CommandSheetTab>(initialTab);
  const [query, setQuery] = useState("");
  const [selectedIndex, setSelectedIndex] = useState(0);
  const [expandedKey, setExpandedKey] = useState<string | null>(null);
  const [replyHidden, setReplyHidden] = useState(false);
  const dialogRef = useRef<HTMLDialogElement | null>(null);
  const searchRef = useRef<HTMLInputElement | null>(null);
  const resize = useSheetResize(dialogRef);

  const shouldFocusSearch = initialTab !== "updates" && !isCoarsePointer();
  const openedAtRef = useModalFocus(dialogRef, {
    autoFocus: shouldFocusSearch,
    restoreSelector:
      initialTab === "updates" ? '[data-act="bell"]' : '[data-act="review"]',
  });

  useEffect(() => {
    if (initialTab === "updates" && !isCoarsePointer()) {
      dialogRef.current?.focus({ preventScroll: true });
    }
  }, [initialTab]);

  const remote = useCommandSheetData(props.apiBase, props.revision);
  const hubSearch = useHubSearch({
    hubBase: props.hubBase ?? "",
    query,
    defaultNamespace: props.namespace,
  });
  const vm = deriveSheetViewModel({
    props,
    tab,
    query,
    selectedIndex,
    remoteArtifacts: remote.artifacts,
    hubSearch,
  });

  const moveSelection = (delta: number): void => {
    setSelectedIndex((prev) =>
      vm.rowCount > 0 ? (prev + delta + vm.rowCount) % vm.rowCount : 0,
    );
    scrollSelectedRowIntoView(dialogRef.current);
  };

  const activateSelected = (): void => {
    activateSelectedRow({ tab, vm, hubSearch, props });
  };

  const toggleExpand = (item: SheetAccordionItem, key: string): void => {
    const opening = expandedKey !== key;
    setExpandedKey(opening ? key : null);
    if (opening && item.kind === "thread" && item.unread) {
      props.onMarkThreadRead(item.thread.id);
    }
  };

  return (
    <div
      className="sheet-scrim"
      role="presentation"
      onClick={(e) => {
        if (
          e.target === e.currentTarget &&
          performance.now() - openedAtRef.current >= SCRIM_DISMISS_GUARD_MS
        ) {
          props.onClose();
        }
      }}
    >
      <dialog
        ref={dialogRef}
        open
        className="sheet"
        data-fullscreen={resize.fullscreen ? "true" : undefined}
        aria-modal="true"
        aria-label="Search and notifications"
        style={resize.style}
        tabIndex={-1}
        onKeyDown={(event) =>
          handleDialogKeyDown(event, {
            searchRef,
            onToggleFullscreen: resize.toggleFullscreen,
            onMoveSelection: moveSelection,
            onActivateSelected: activateSelected,
          })
        }
      >
        {RESIZE_EDGES.map((edge) => (
          <div
            key={edge}
            className={`cs-resize cs-resize-${edge}`}
            onPointerDown={(ev) => resize.startResize(edge, ev)}
          />
        ))}
        <SheetSearchBar
          searchRef={searchRef}
          query={query}
          onQueryChange={(next) => {
            setQuery(next);
            setSelectedIndex(0);
          }}
          onKeyDown={(ev) =>
            handleSheetSearchKey(ev, {
              rowCount: vm.rowCount,
              onCycleTab: (delta) => {
                setTab((prev) => stepSheetTab(prev, delta));
                setSelectedIndex(0);
              },
              onMoveSelection: moveSelection,
              onActivateSelected: activateSelected,
            })
          }
          onToggleFullscreen={resize.toggleFullscreen}
          onClose={props.onClose}
        />

        <div className="cs-tabs" role="tablist" aria-label="Filter items">
          {vm.tabs.map((entry) => (
            <button
              key={entry.id}
              type="button"
              role="tab"
              className={tab === entry.id ? "cs-tab active" : "cs-tab"}
              aria-selected={tab === entry.id}
              onClick={() => {
                setTab(entry.id);
                setSelectedIndex(0);
              }}
            >
              <span>{entry.label}</span>
              <span className="cs-tab-cnt">{entry.count}</span>
            </button>
          ))}
        </div>

        {vm.showNamespaceChips && (
          <NamespaceFilterBar
            namespaces={hubSearch.namespaces}
            activeNamespace={hubSearch.activeNamespace}
            onSelect={(ns) => {
              hubSearch.setActiveNamespace(ns);
              setSelectedIndex(0);
            }}
          />
        )}

        <div className="cs-body">
          <SheetBodyContent
            sheetProps={props}
            tab={tab}
            query={query}
            vm={vm}
            hubSearch={hubSearch}
            artifactsLoaded={remote.artifactsLoaded}
            expandedKey={expandedKey}
            replyHidden={replyHidden}
            onToggleReplyHidden={() => setReplyHidden((prev) => !prev)}
            onToggleExpand={toggleExpand}
          />
        </div>

        <SnapshotsFooter
          artifactId={props.artifactId}
          artifactTitle={props.artifactTitle}
          revision={props.revision}
          hasPrevious={props.hasPrevious}
          revisionHrefTemplate={props.revisionHrefTemplate}
          hideRevisionFooter={props.hideRevisionFooter}
          snapshots={remote.snapshots}
        />
      </dialog>
    </div>
  );
}
