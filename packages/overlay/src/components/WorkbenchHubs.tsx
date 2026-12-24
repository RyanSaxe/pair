/**
 * Hubs tab list and controller inside the Bell/Search CommandSheet workbench.
 * Exact Workbench Parity: zero traffic-light dots, shared 34px left rail
 * (`8px` `.cw-unread-gutter` + `14px` monochrome kind icon), single quiet
 * trailing token, and live unseen-update tracking.
 */
import type { ReactElement, RefObject } from "react";
import {
  Fragment,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { Archive, Check, FileText, Globe, Layers } from "lucide-react";
import type { ArtifactIndexEntry } from "@ryansaxe/pair-protocol/overlay-types";
import {
  formatHubPaneKindLabel,
  formatHubSubtitle,
  groupHubEntries,
  isHubCollectionEntry,
  isHubWorking,
  pickInitialHubSelection,
  resolveHubLiveness,
  useHubIndex,
  type HubGroups,
} from "../hooks/useHubIndex.ts";
import { useListFlip } from "../hooks/useMotionPrimitives.ts";
import { formatCompactAge } from "../hooks/workbenchTypes.ts";
import {
  computeHubUnseenDelta,
  computeTotalHubUnseenCount,
  markAllHubsSeen,
  useHubSeenMap,
  useRecordCurrentHubSeen,
  type HubUnseenDelta,
} from "../state/hubSeen.ts";
import { isOriginRelativeHref } from "../state/notifications.ts";
import { isCoarsePointer } from "../viewport.ts";
import {
  WorkbenchHubFilterBar,
  type HubKindCountOption,
  type HubStatusFilter,
  type OpenHubFilterMenu,
} from "./WorkbenchFilterBar.tsx";
import {
  WorkbenchHubPane,
  type HubArchiveToast,
  type WorkbenchHubPaneProps,
} from "./WorkbenchHubPane.tsx";

export { WorkbenchHubPane };
export type { HubArchiveToast, WorkbenchHubPaneProps };

const EMPTY_UNSEEN_PAGES: ReadonlySet<string> = new Set();

function preventFinePointerFocus(ev: { preventDefault: () => void }): void {
  if (!isCoarsePointer()) ev.preventDefault();
}

function HubKindIcon(props: {
  readonly item: ArtifactIndexEntry;
  readonly isArchived: boolean;
}): ReactElement {
  if (props.isArchived) return <Archive size={14} />;
  if (props.item.format === "proxy") return <Globe size={14} />;
  if (isHubCollectionEntry(props.item)) return <Layers size={14} />;
  return <FileText size={14} />;
}

function HubRowTrail(props: {
  readonly item: ArtifactIndexEntry;
}): ReactElement | null {
  const { unreadCount, draftCount } = props.item;
  if (unreadCount > 0) {
    const label = unreadCount === 1 ? "1 reply" : `${unreadCount} replies`;
    return <span className="cw-hub-trail">{label}</span>;
  }
  if (draftCount > 0) {
    const label = draftCount === 1 ? "1 draft" : `${draftCount} drafts`;
    return <span className="cw-hub-trail">{label}</span>;
  }
  return null;
}

function HubRowSubline(props: {
  readonly item: ArtifactIndexEntry;
  readonly delta: HubUnseenDelta;
  readonly working: boolean;
  readonly subtitle: string;
}): ReactElement {
  const { item, delta, working, subtitle } = props;
  if (working) {
    const runCount = item.activeRunCount ?? 1;
    const prefix = runCount > 1 ? `${runCount} working` : "Working";
    const step = item.statusText?.trim();
    return (
      <span className="cw-row-sub">
        <span className="working cw-hub-working-tag">{prefix}</span>
        {step && (
          <>
            {" · "}
            <span>{step}</span>
          </>
        )}
      </span>
    );
  }
  if (delta.deltaLabel) {
    return (
      <span className="cw-row-sub">
        <span className="cw-hub-delta">{delta.deltaLabel}</span>
        {" · "}
        <span>{subtitle}</span>
      </span>
    );
  }
  return <span className="cw-row-sub">{subtitle}</span>;
}

export interface WorkbenchHubListProps {
  readonly groups: HubGroups;
  readonly loaded: boolean;
  readonly currentArtifactId: string;
  readonly selectedHubId: string | null;
  readonly isSearching: boolean;
  readonly getDelta: (item: ArtifactIndexEntry) => HubUnseenDelta;
  readonly onSelectHub: (
    item: ArtifactIndexEntry,
    fromPointer: boolean,
  ) => void;
  readonly onOpenHub: (item: ArtifactIndexEntry) => void;
}

function WorkbenchHubRow(props: {
  readonly item: ArtifactIndexEntry;
  readonly delta: HubUnseenDelta;
  readonly isCurrent: boolean;
  readonly selected: boolean;
  readonly onSelect: () => void;
  readonly onOpen: () => void;
}): ReactElement {
  const { item, delta } = props;
  const liveness = resolveHubLiveness(item);
  const isArchived = liveness === "archived";
  const isMuted = liveness !== "live";
  const working = isHubWorking(item);
  const age = formatCompactAge(item.updatedAt);
  const subtitle = formatHubSubtitle(item);
  const hasUnseen = delta.deltaCount > 0;

  return (
    <button
      type="button"
      role="tab"
      className="cw-row cw-hub-row"
      aria-selected={props.selected}
      data-flip-key={item.artifactId}
      data-unread={hasUnseen ? "" : undefined}
      data-muted={isMuted ? "" : undefined}
      data-hub-id={item.artifactId}
      title={item.title}
      onMouseDown={preventFinePointerFocus}
      onClick={props.onSelect}
      onDoubleClick={props.onOpen}
    >
      <span className="cw-row-top">
        <span className="cw-unread-gutter" aria-hidden="true">
          {hasUnseen && <span className="cw-dot" />}
        </span>
        <span className="ic" aria-hidden="true">
          <HubKindIcon item={item} isArchived={isArchived} />
        </span>
        <span className="cw-row-t">{item.title}</span>
        <span className="cw-row-end">
          {age && <span className="cw-row-age">{age}</span>}
          {props.isCurrent && (
            <Check
              size={11}
              className="cw-hub-cur-ic"
              aria-label="Current hub"
            />
          )}
        </span>
      </span>
      <span className="cw-row-bottom">
        <HubRowSubline
          item={item}
          delta={delta}
          working={working}
          subtitle={subtitle}
        />
        <HubRowTrail item={item} />
      </span>
    </button>
  );
}

function resolveHubEmptyLabel(loaded: boolean, isSearching: boolean): string {
  if (!loaded) return "Loading hubs…";
  return isSearching ? "No matching hubs." : "No hubs yet.";
}

export function WorkbenchHubList(props: WorkbenchHubListProps): ReactElement {
  const listRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    const box = listRef.current;
    if (!box || !props.selectedHubId) return;
    const active = box.querySelector('[aria-selected="true"]');
    if (active instanceof HTMLElement) {
      active.scrollIntoView({ block: "nearest" });
    }
  }, [props.selectedHubId]);

  const sections: Array<{
    readonly key: string;
    readonly title: string;
    readonly items: readonly ArtifactIndexEntry[];
  }> = [
    { key: "live", title: "Live", items: props.groups.live },
    { key: "offline", title: "Offline", items: props.groups.offline },
    { key: "archived", title: "Archived", items: props.groups.archived },
  ].filter((sec) => sec.items.length > 0);
  const omitLiveHeader = sections.length === 1 && sections[0]?.key === "live";
  const flipOrder = sections
    .map(
      (sec) => `${sec.key}:${sec.items.map((it) => it.artifactId).join(",")}`,
    )
    .join("|");
  useListFlip(listRef, `hubs:${props.isSearching ? 1 : 0}`, flipOrder);

  return (
    <nav className="cw-list" aria-label="Hubs list">
      {sections.length > 0 ? (
        <div
          ref={listRef}
          role="tablist"
          aria-orientation="vertical"
          aria-label="Hubs"
        >
          {sections.map((section) => (
            <Fragment key={section.key}>
              {!omitLiveHeader && (
                <div className="cw-sec cw-hub-sec">
                  <span>{section.title}</span>
                  <span className="cw-hub-sec-n">{section.items.length}</span>
                </div>
              )}
              {section.items.map((item) => (
                <WorkbenchHubRow
                  key={item.artifactId}
                  item={item}
                  delta={props.getDelta(item)}
                  isCurrent={item.artifactId === props.currentArtifactId}
                  selected={item.artifactId === props.selectedHubId}
                  onSelect={() => props.onSelectHub(item, true)}
                  onOpen={() => props.onOpenHub(item)}
                />
              ))}
            </Fragment>
          ))}
        </div>
      ) : (
        <div className="cw-empty">
          {resolveHubEmptyLabel(props.loaded, props.isSearching)}
        </div>
      )}
    </nav>
  );
}

export interface WorkbenchHubsController {
  readonly groups: HubGroups;
  readonly loaded: boolean;
  readonly busyId: string | null;
  readonly lastVisitedId: string | null;
  readonly liveCount: number;
  readonly activeCount: number;
  readonly unseenUpdateCount: number;
  readonly statusFilter: HubStatusFilter;
  readonly statusCounts: {
    readonly all: number;
    readonly live: number;
    readonly offline: number;
    readonly archived: number;
  };
  readonly kindCounts: readonly HubKindCountOption[];
  readonly selectedKind: string | null;
  readonly setStatusFilter: (next: HubStatusFilter) => void;
  readonly setSelectedKind: (next: string | null) => void;
  readonly selectedHub: ArtifactIndexEntry | null;
  readonly archiveToast: HubArchiveToast | null;
  readonly getDelta: (item: ArtifactIndexEntry) => HubUnseenDelta;
  readonly markAllSeen: () => void;
  readonly selectHub: (item: ArtifactIndexEntry) => void;
  readonly moveSelection: (delta: number) => void;
  readonly openHub: (item: ArtifactIndexEntry | null) => void;
  readonly setArchived: (item: ArtifactIndexEntry, archived: boolean) => void;
  readonly undoArchive: () => void;
}

function collectHubKindCounts(
  hubs: readonly ArtifactIndexEntry[],
): HubKindCountOption[] {
  const counts = new Map<string, number>();
  for (const item of hubs) {
    const label = formatHubPaneKindLabel(item);
    counts.set(label, (counts.get(label) ?? 0) + 1);
  }
  return Array.from(counts.entries())
    .map(([label, count]) => ({ label, count }))
    .toSorted((a, b) => a.label.localeCompare(b.label));
}

function filterHubEntries(
  hubs: readonly ArtifactIndexEntry[],
  statusFilter: HubStatusFilter,
  selectedKind: string | null,
): ArtifactIndexEntry[] {
  return hubs.filter((item) => {
    if (statusFilter !== "all" && resolveHubLiveness(item) !== statusFilter) {
      return false;
    }
    if (selectedKind && formatHubPaneKindLabel(item) !== selectedKind) {
      return false;
    }
    return true;
  });
}

export function useWorkbenchHubsController(opts: {
  readonly enabled: boolean;
  readonly hubBase: string;
  readonly currentArtifactId: string;
  readonly query: string;
  readonly refreshSignal?: number;
  readonly onClose: () => void;
}): WorkbenchHubsController {
  const hubIndex = useHubIndex(
    opts.hubBase,
    opts.currentArtifactId,
    opts.enabled,
  );
  const seenMap = useHubSeenMap();
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [statusFilter, setStatusFilter] = useState<HubStatusFilter>("all");
  const [selectedKind, setSelectedKind] = useState<string | null>(null);
  const [archiveToast, setArchiveToast] = useState<HubArchiveToast | null>(
    null,
  );
  const toastTimerRef = useRef<number | null>(null);
  const prevSignalRef = useRef(opts.refreshSignal ?? 0);
  const needle = opts.query.trim().toLowerCase();

  useEffect(() => {
    const next = opts.refreshSignal ?? 0;
    if (next === prevSignalRef.current) return;
    prevSignalRef.current = next;
    hubIndex.refresh();
  }, [opts.refreshSignal, hubIndex]);

  const currentHub = useMemo(
    () =>
      hubIndex.hubs.find((item) => item.artifactId === opts.currentArtifactId),
    [hubIndex.hubs, opts.currentArtifactId],
  );
  useRecordCurrentHubSeen(currentHub);

  useEffect(
    () => (): void => {
      if (toastTimerRef.current !== null) {
        window.clearTimeout(toastTimerRef.current);
      }
    },
    [],
  );

  const unseenUpdateCount = useMemo(
    () =>
      computeTotalHubUnseenCount(
        hubIndex.hubs,
        seenMap,
        opts.currentArtifactId,
      ),
    [hubIndex.hubs, seenMap, opts.currentArtifactId],
  );

  const getDelta = useCallback(
    (item: ArtifactIndexEntry): HubUnseenDelta =>
      computeHubUnseenDelta(item, seenMap, opts.currentArtifactId),
    [seenMap, opts.currentArtifactId],
  );

  const markAllSeen = useCallback((): void => {
    markAllHubsSeen(hubIndex.hubs);
  }, [hubIndex.hubs]);

  const baseGroups = useMemo(
    () =>
      groupHubEntries(opts.enabled ? hubIndex.hubs : [], {
        needle,
        lastVisitedId: hubIndex.lastVisitedId,
      }),
    [opts.enabled, hubIndex.hubs, needle, hubIndex.lastVisitedId],
  );

  const statusCounts = useMemo(
    () => ({
      all: baseGroups.allOrdered.length,
      live: baseGroups.live.length,
      offline: baseGroups.offline.length,
      archived: baseGroups.archived.length,
    }),
    [baseGroups],
  );

  const kindCounts = useMemo(
    () => collectHubKindCounts(baseGroups.allOrdered),
    [baseGroups.allOrdered],
  );

  const filteredSource = useMemo(
    () =>
      filterHubEntries(
        opts.enabled ? hubIndex.hubs : [],
        statusFilter,
        selectedKind,
      ),
    [opts.enabled, hubIndex.hubs, statusFilter, selectedKind],
  );

  const groups = useMemo(
    () =>
      groupHubEntries(filteredSource, {
        needle,
        lastVisitedId: hubIndex.lastVisitedId,
      }),
    [filteredSource, needle, hubIndex.lastVisitedId],
  );

  const activeId = useMemo(() => {
    if (
      selectedId &&
      groups.allOrdered.some((item) => item.artifactId === selectedId)
    ) {
      return selectedId;
    }
    return pickInitialHubSelection(
      groups.allOrdered,
      opts.currentArtifactId,
      hubIndex.lastVisitedId,
    );
  }, [
    selectedId,
    groups.allOrdered,
    opts.currentArtifactId,
    hubIndex.lastVisitedId,
  ]);

  const selectedHub = useMemo(
    () =>
      groups.allOrdered.find((item) => item.artifactId === activeId) ?? null,
    [groups.allOrdered, activeId],
  );

  const selectHub = useCallback((item: ArtifactIndexEntry): void => {
    setSelectedId(item.artifactId);
  }, []);

  const moveSelection = useCallback(
    (delta: number): void => {
      const items = groups.allOrdered;
      if (items.length === 0) return;
      const curIdx = activeId
        ? items.findIndex((item) => item.artifactId === activeId)
        : -1;
      const nextIdx =
        curIdx < 0 ? 0 : (curIdx + delta + items.length) % items.length;
      const next = items[nextIdx];
      if (next) setSelectedId(next.artifactId);
    },
    [groups.allOrdered, activeId],
  );

  const openHub = useCallback(
    (item: ArtifactIndexEntry | null): void => {
      if (!item) return;
      if (item.artifactId === opts.currentArtifactId) {
        opts.onClose();
        return;
      }
      if (isOriginRelativeHref(item.url)) {
        window.location.assign(item.url);
      }
    },
    [opts],
  );

  const setArchived = useCallback(
    (item: ArtifactIndexEntry, archived: boolean): void => {
      void hubIndex.setArchived(item, archived).then((ok) => {
        if (!ok) return;
        if (toastTimerRef.current !== null) {
          window.clearTimeout(toastTimerRef.current);
        }
        setArchiveToast({ item, archived });
        toastTimerRef.current = window.setTimeout(() => {
          toastTimerRef.current = null;
          setArchiveToast(null);
        }, 4500);
      });
    },
    [hubIndex],
  );

  const undoArchive = useCallback((): void => {
    if (!archiveToast) return;
    const { item, archived } = archiveToast;
    if (toastTimerRef.current !== null) {
      window.clearTimeout(toastTimerRef.current);
      toastTimerRef.current = null;
    }
    setArchiveToast(null);
    setSelectedId(item.artifactId);
    void hubIndex.setArchived(item, !archived);
  }, [archiveToast, hubIndex]);

  return {
    groups,
    loaded: hubIndex.loaded,
    busyId: hubIndex.busyId,
    lastVisitedId: hubIndex.lastVisitedId,
    liveCount: hubIndex.liveCount,
    activeCount: hubIndex.activeCount,
    unseenUpdateCount,
    statusFilter,
    statusCounts,
    kindCounts,
    selectedKind,
    setStatusFilter,
    setSelectedKind,
    selectedHub,
    archiveToast,
    getDelta,
    markAllSeen,
    selectHub,
    moveSelection,
    openHub,
    setArchived,
    undoArchive,
  };
}

export function WorkbenchHubsSplit(props: {
  readonly hubsCtrl: WorkbenchHubsController;
  readonly artifactId: string;
  readonly query: string;
  readonly paneRef: RefObject<HTMLElement | null>;
  readonly openMenu: OpenHubFilterMenu;
  readonly onOpenMenuChange: (next: OpenHubFilterMenu) => void;
  readonly isPhone: () => boolean;
  readonly onMobileDetail: () => void;
  readonly onFocusSearch: () => void;
}): ReactElement {
  const { hubsCtrl, artifactId, openMenu, onOpenMenuChange } = props;
  const selectedHub = hubsCtrl.selectedHub;
  const selectedUnseenPages = selectedHub
    ? hubsCtrl.getDelta(selectedHub).unseenPageIds
    : EMPTY_UNSEEN_PAGES;
  const isFiltered =
    props.query.trim().length > 0 ||
    hubsCtrl.statusFilter !== "all" ||
    hubsCtrl.selectedKind !== null;
  return (
    <>
      <WorkbenchHubFilterBar
        statusFilter={hubsCtrl.statusFilter}
        statusCounts={hubsCtrl.statusCounts}
        kindCounts={hubsCtrl.kindCounts}
        selectedKind={hubsCtrl.selectedKind}
        hubsUpdateCount={hubsCtrl.unseenUpdateCount}
        openMenu={openMenu}
        onOpenMenuChange={onOpenMenuChange}
        onSelectStatus={hubsCtrl.setStatusFilter}
        onSelectKind={hubsCtrl.setSelectedKind}
        onMarkAllSeen={hubsCtrl.markAllSeen}
        onReturnFocus={props.onFocusSearch}
      />
      <WorkbenchHubList
        groups={hubsCtrl.groups}
        loaded={hubsCtrl.loaded}
        currentArtifactId={artifactId}
        selectedHubId={selectedHub?.artifactId ?? null}
        isSearching={isFiltered}
        getDelta={hubsCtrl.getDelta}
        onSelectHub={(item, fromPointer) => {
          onOpenMenuChange(null);
          hubsCtrl.selectHub(item);
          if (fromPointer && props.isPhone()) {
            props.onMobileDetail();
            return;
          }
          if (fromPointer && !props.isPhone()) props.onFocusSearch();
        }}
        onOpenHub={(item) => hubsCtrl.openHub(item)}
      />
      <WorkbenchHubPane
        paneRef={props.paneRef}
        item={selectedHub}
        isCurrent={selectedHub?.artifactId === artifactId}
        isLastVisited={selectedHub?.artifactId === hubsCtrl.lastVisitedId}
        unseenPageIds={selectedUnseenPages}
        busy={
          selectedHub !== null && hubsCtrl.busyId === selectedHub.artifactId
        }
        archiveToast={hubsCtrl.archiveToast}
        onOpenHub={(item) => hubsCtrl.openHub(item)}
        onArchiveHub={hubsCtrl.setArchived}
        onUndoArchive={hubsCtrl.undoArchive}
        onReturnToSearch={props.onFocusSearch}
      />
    </>
  );
}
