/**
 * Fixed-geometry Floating Command Sheet: drag-resizable with Cmd/Ctrl+Shift+F
 * fullscreen toggle, search-first keyboard navigation (ArrowUp/Down, Ctrl+J/K,
 * Tab/Shift+Tab tabs, Enter open), calm underline tabs, latest live agent
 * update summary, expandable accordions, local artifact switcher, and
 * Snapshots disclosure footer.
 */
import type { KeyboardEvent, ReactElement } from "react";
import { useRef, useState } from "react";
import type {
  ArtifactIndexEntry,
  Attachment,
  DeliveryReceipt,
  FeedbackState,
} from "@pair/protocol/overlay-types";
import { useCommandSheetData } from "../hooks/useCommandSheetData.ts";
import { useHubSearch, type HubSearchState } from "../hooks/useHubSearch.ts";
import { useModalFocus } from "../hooks/useModalFocus.ts";
import { useSheetResize, type ResizeEdge } from "../hooks/useSheetResize.ts";
import { shouldShowRouteBadges } from "../route.ts";
import { isOriginRelativeHref } from "../state/notifications.ts";
import type { WakeRetryRequest } from "../transport.ts";
import { isCoarsePointer } from "../viewport.ts";
import {
  CommandSheetItem,
  type SheetAccordionItem,
} from "./CommandSheetItem.tsx";
import {
  ArtifactsTabList,
  collectSheetItems,
  CurationUndoBanner,
  filterArtifactsList,
  filterItemsByTab,
  handleSheetSearchKey,
  HubSearchHitsList,
  LiveUpdateSummary,
  matchesItemQuery,
  NamespaceFilterBar,
  SheetSearchBar,
  SnapshotsFooter,
  stepSheetTab,
  type CommandSheetTab,
} from "./CommandSheetParts.tsx";

export type { CommandSheetTab } from "./CommandSheetParts.tsx";

export interface CommandSheetProps {
  artifactId: string;
  artifactTitle: string;
  apiBase: string;
  hubBase?: string;
  namespace?: string;
  theme?: "light" | "dark";
  hasPrevious: boolean;
  revision: number;
  loadedRevision: number;
  feedback: FeedbackState;
  unreadThreadIds: ReadonlySet<string>;
  onClose: () => void;
  onSelectNote: (noteId: string) => void;
  onSelectThread: (threadId: string) => void;
  onDeleteNote: (noteId: string) => void;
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

function itemRowKey(item: SheetAccordionItem): string {
  return item.kind === "thread" ? `t:${item.thread.id}` : `n:${item.note.id}`;
}

function isFullscreenShortcut(
  event: KeyboardEvent<HTMLDialogElement>,
): boolean {
  return (
    (event.metaKey || event.ctrlKey) &&
    event.shiftKey &&
    event.key.toLowerCase() === "f"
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

function resolveSheetEmptyText(
  tab: CommandSheetTab,
  hasFilter: boolean,
): string {
  if (!hasFilter) return "No items in this view yet.";
  return tab === "all"
    ? "No matching notes, threads, or search results."
    : "No matching notes or threads.";
}

function SheetExtraResults(props: {
  hubHits: HubSearchState["hits"];
  matchingArtifacts: readonly ArtifactIndexEntry[];
  artifactsLoaded: boolean;
  artifactId: string;
  query: string;
  selectedIndex: number;
  indexOffset: number;
  onTogglePin: HubSearchState["togglePin"];
  onExclude: HubSearchState["excludeHit"];
}): ReactElement | null {
  if (props.hubHits.length > 0) {
    return (
      <>
        <div className="cs-group-label">Search results</div>
        <HubSearchHitsList
          hits={props.hubHits}
          currentArtifactId={props.artifactId}
          selectedIndex={props.selectedIndex}
          indexOffset={props.indexOffset}
          query={props.query}
          onTogglePin={props.onTogglePin}
          onExclude={props.onExclude}
        />
      </>
    );
  }
  if (props.matchingArtifacts.length > 0) {
    return (
      <>
        <div className="cs-group-label">Artifacts</div>
        <ArtifactsTabList
          filtered={props.matchingArtifacts}
          loaded={props.artifactsLoaded}
          currentArtifactId={props.artifactId}
          selectedIndex={props.selectedIndex}
          indexOffset={props.indexOffset}
          hideFooter
        />
      </>
    );
  }
  return null;
}

function SheetItemsSection(props: {
  sheetProps: CommandSheetProps;
  tab: CommandSheetTab;
  needle: string;
  visibleItems: readonly SheetAccordionItem[];
  matchingArtifacts: readonly ArtifactIndexEntry[];
  hubSearch: HubSearchState;
  showHubHits: boolean;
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
  const hubHits = props.showHubHits ? hubSearch.hits : [];
  const hasAny =
    props.visibleItems.length > 0 ||
    props.matchingArtifacts.length > 0 ||
    hubHits.length > 0;
  const emptyText = resolveSheetEmptyText(
    props.tab,
    Boolean(props.needle || hubSearch.activeNamespace !== null),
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
          {props.visibleItems.map((item, idx) => {
            const key = itemRowKey(item);
            const itemStatus =
              item.kind === "thread" &&
              sheetProps.feedback.status?.targetId === item.thread.id
                ? sheetProps.feedback.status.text
                : undefined;
            return (
              <CommandSheetItem
                key={key}
                item={item}
                expanded={props.expandedKey === key}
                selected={idx === props.clampedIdx}
                apiBase={sheetProps.apiBase}
                theme={sheetProps.theme}
                showRoutes={props.showRoutes}
                statusText={itemStatus}
                onToggleExpand={() => props.onToggleExpand(item, key)}
                onLocate={() => {
                  if (item.kind === "thread") {
                    sheetProps.onSelectThread(item.thread.id);
                  } else {
                    sheetProps.onSelectNote(item.note.id);
                  }
                }}
                onDeleteNote={sheetProps.onDeleteNote}
                onResolveThread={sheetProps.onResolveThread}
                onAgreeThread={sheetProps.onAgreeThread}
                onReplyThread={sheetProps.onReplyThread}
                onUploadImage={sheetProps.onUploadImage}
                onPreviewAttachment={sheetProps.onPreviewAttachment}
                onRetryWake={sheetProps.onRetryWake}
              />
            );
          })}
          <SheetExtraResults
            hubHits={hubHits}
            matchingArtifacts={props.matchingArtifacts}
            artifactsLoaded={props.artifactsLoaded}
            artifactId={sheetProps.artifactId}
            query={props.needle}
            selectedIndex={props.clampedIdx}
            indexOffset={props.visibleItems.length}
            onTogglePin={hubSearch.togglePin}
            onExclude={hubSearch.excludeHit}
          />
        </>
      ) : (
        <div className="cs-empty">{emptyText}</div>
      )}
    </>
  );
}

function activateArtifactsRow(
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

function buildSheetTabs(
  allItems: readonly SheetAccordionItem[],
  remoteCount: number,
  hubSearch: HubSearchState,
): Array<{ id: CommandSheetTab; label: string; count: number }> {
  const unreadCount = allItems.filter(
    (item) => item.kind === "thread" && item.unread,
  ).length;
  const draftCount = allItems.filter(
    (item) => item.kind === "note" && !item.note.submittedIn,
  ).length;
  return [
    { id: "all", label: "All", count: allItems.length },
    { id: "unread", label: "Unread", count: unreadCount },
    { id: "drafts", label: "Drafts", count: draftCount },
    {
      id: "artifacts",
      label: "Artifacts",
      count: hubSearch.available
        ? hubSearch.hits.length
        : Math.max(1, remoteCount),
    },
  ];
}

function shouldShowHubInAll(
  tab: CommandSheetTab,
  needle: string,
  hubSearch: HubSearchState,
): boolean {
  if (tab !== "all" || !hubSearch.available) return false;
  return needle.length > 0 || hubSearch.activeNamespace !== null;
}

function shouldShowNamespaceChips(
  tab: CommandSheetTab,
  hubSearch: HubSearchState,
): boolean {
  if (!hubSearch.available || (tab !== "all" && tab !== "artifacts")) {
    return false;
  }
  return hubSearch.activeNamespace !== null || hubSearch.namespaces.length > 0;
}

function deriveSheetViewModel(input: {
  props: CommandSheetProps;
  tab: CommandSheetTab;
  query: string;
  selectedIndex: number;
  remoteArtifacts: readonly ArtifactIndexEntry[];
  hubSearch: HubSearchState;
}): {
  needle: string;
  visibleItems: SheetAccordionItem[];
  filteredArtifacts: ArtifactIndexEntry[];
  searchMatchingArtifacts: ArtifactIndexEntry[];
  showHubInAll: boolean;
  rowCount: number;
  clampedIdx: number;
  showNamespaceChips: boolean;
  tabs: Array<{ id: CommandSheetTab; label: string; count: number }>;
} {
  const { props, tab, query, selectedIndex, remoteArtifacts, hubSearch } =
    input;
  const allItems = collectSheetItems(props.feedback, props.unreadThreadIds);
  const filteredArtifacts = filterArtifactsList(
    remoteArtifacts,
    {
      currentArtifactId: props.artifactId,
      currentTitle: props.artifactTitle,
      revision: props.revision,
    },
    query,
  );
  const needle = query.trim().toLowerCase();
  const visibleItems = filterItemsByTab(allItems, tab).filter((item) =>
    matchesItemQuery(item, needle),
  );
  const showHubInAll = shouldShowHubInAll(tab, needle, hubSearch);
  const searchMatchingArtifacts =
    tab === "all" && needle.length > 0 && !showHubInAll
      ? filteredArtifacts
      : [];
  const artifactsCount = hubSearch.available
    ? hubSearch.hits.length
    : filteredArtifacts.length;
  const extraCount = showHubInAll
    ? hubSearch.hits.length
    : searchMatchingArtifacts.length;
  const rowCount =
    tab === "artifacts" ? artifactsCount : visibleItems.length + extraCount;
  const clampedIdx =
    rowCount > 0 ? Math.min(Math.max(0, selectedIndex), rowCount - 1) : -1;
  return {
    needle,
    visibleItems,
    filteredArtifacts,
    searchMatchingArtifacts,
    showHubInAll,
    rowCount,
    clampedIdx,
    showNamespaceChips: shouldShowNamespaceChips(tab, hubSearch),
    tabs: buildSheetTabs(allItems, remoteArtifacts.length, hubSearch),
  };
}

function ArtifactsOrHubBody(props: {
  hubSearch: HubSearchState;
  filteredArtifacts: readonly ArtifactIndexEntry[];
  artifactsLoaded: boolean;
  currentArtifactId: string;
  query: string;
  clampedIdx: number;
}): ReactElement {
  if (props.hubSearch.available) {
    if (props.hubSearch.hits.length === 0) {
      return <div className="cs-empty">No matching results.</div>;
    }
    return (
      <HubSearchHitsList
        hits={props.hubSearch.hits}
        currentArtifactId={props.currentArtifactId}
        selectedIndex={props.clampedIdx}
        query={props.query}
        onTogglePin={props.hubSearch.togglePin}
        onExclude={props.hubSearch.excludeHit}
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

export function CommandSheet(props: CommandSheetProps): ReactElement {
  const [tab, setTab] = useState<CommandSheetTab>("all");
  const [query, setQuery] = useState("");
  const [selectedIndex, setSelectedIndex] = useState(0);
  const [expandedKey, setExpandedKey] = useState<string | null>(null);
  const [replyHidden, setReplyHidden] = useState(false);
  const dialogRef = useRef<HTMLDialogElement | null>(null);
  const searchRef = useRef<HTMLInputElement | null>(null);
  const resize = useSheetResize(dialogRef);

  const openedAtRef = useModalFocus(dialogRef, {
    autoFocus: !isCoarsePointer(),
    restoreSelector: '[data-act="review"]',
  });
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

  const activateSelected = (): void => {
    if (vm.clampedIdx < 0) return;
    if (tab === "artifacts") {
      activateArtifactsRow(vm.clampedIdx, hubSearch, vm.filteredArtifacts);
      return;
    }
    if (vm.clampedIdx >= vm.visibleItems.length) {
      activateArtifactsRow(
        vm.clampedIdx - vm.visibleItems.length,
        hubSearch,
        vm.searchMatchingArtifacts,
      );
      return;
    }
    const item = vm.visibleItems[vm.clampedIdx];
    if (!item) return;
    if (item.kind === "thread") props.onSelectThread(item.thread.id);
    else props.onSelectNote(item.note.id);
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
        aria-label="Review command sheet"
        style={resize.style}
        tabIndex={-1}
        onKeyDown={(event) => {
          if (isFullscreenShortcut(event)) {
            event.preventDefault();
            event.stopPropagation();
            resize.toggleFullscreen();
          }
        }}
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
              onMoveSelection: (delta) => {
                setSelectedIndex((prev) =>
                  vm.rowCount > 0
                    ? (prev + delta + vm.rowCount) % vm.rowCount
                    : 0,
                );
                scrollSelectedRowIntoView(dialogRef.current);
              },
              onActivateSelected: activateSelected,
            })
          }
          onToggleFullscreen={resize.toggleFullscreen}
          onClose={props.onClose}
        />

        <div className="cs-tabs" role="tablist" aria-label="Filter feedback">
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
          {tab === "artifacts" ? (
            <ArtifactsOrHubBody
              hubSearch={hubSearch}
              filteredArtifacts={vm.filteredArtifacts}
              artifactsLoaded={remote.artifactsLoaded}
              currentArtifactId={props.artifactId}
              query={query}
              clampedIdx={vm.clampedIdx}
            />
          ) : (
            <SheetItemsSection
              sheetProps={props}
              tab={tab}
              needle={vm.needle}
              visibleItems={vm.visibleItems}
              matchingArtifacts={vm.searchMatchingArtifacts}
              hubSearch={hubSearch}
              showHubHits={vm.showHubInAll}
              artifactsLoaded={remote.artifactsLoaded}
              clampedIdx={vm.clampedIdx}
              expandedKey={expandedKey}
              replyHidden={replyHidden}
              showRoutes={shouldShowRouteBadges(props.feedback)}
              onToggleReplyHidden={() => setReplyHidden((prev) => !prev)}
              onToggleExpand={(item, key) => {
                const opening = expandedKey !== key;
                setExpandedKey(opening ? key : null);
                if (opening && item.kind === "thread" && item.unread) {
                  props.onMarkThreadRead(item.thread.id);
                }
              }}
            />
          )}
        </div>

        <CurationUndoBanner
          toast={hubSearch.undoToast}
          onUndo={hubSearch.undoCuration}
        />

        <SnapshotsFooter
          artifactId={props.artifactId}
          artifactTitle={props.artifactTitle}
          revision={props.revision}
          hasPrevious={props.hasPrevious}
          snapshots={remote.snapshots}
        />
      </dialog>
    </div>
  );
}
