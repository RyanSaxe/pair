import {
  type ReactElement,
  type RefObject,
  Fragment,
  memo,
  useMemo,
  useRef,
} from "react";
import type { FeedbackState } from "@ryansaxe/pair-protocol/overlay-types";
import {
  ArrowUp,
  Bell,
  CircleHelp,
  FileText,
  MessageSquare,
  StickyNote,
} from "lucide-react";
import {
  DropdownMenu,
  type DropdownMenuOption,
  type DropdownMenuProps,
  HighlightedText,
} from "../components/OverlayControls.tsx";
import { useOverlayPrefsLive } from "../dock/dockMachine.ts";
import { useListMotion } from "../hooks/listMotion.ts";
import { useLatestRef } from "../hooks/useDomPrimitives.ts";
import { useListSelectionSync } from "../hooks/useWorkbenchLifecycle.ts";
import { type LiveClockSnapshot, useLiveClock } from "../state/liveClock.ts";
import { resolveStaleRunMinutes } from "../state/runStatus.ts";
import {
  activeThreadStatus,
  resolveVisibleStatusText,
} from "../store/optimisticFeedback.ts";
import { markAllHubsSeen } from "./hubModel.ts";
import {
  type CommandSheetProps,
  useWorkbenchContext,
} from "./useCommandSheet.ts";
import {
  sliceSectionsToLimit,
  useProgressiveRowWindow,
} from "./workbenchWindowing.ts";
import { pluralizeKind } from "./workbenchItems.ts";
import {
  type OpenFilterMenu,
  listItemUpdates,
  VIEWS,
  type WorkbenchItem,
} from "./workbenchModel.ts";
import {
  buildSubline,
  listCurrentThreadUpdates,
  resolveSearchMatchSnippet,
} from "./workbenchSnippets.ts";
import { keepSearchFocus, type WorkbenchState } from "./workbenchStore.ts";
import { ListRow, RowList } from "./WorkbenchPaneHeader.tsx";
import {
  buildWorkbenchSwipeActions,
  renderWorkbenchHoverActions,
  resolveRowWarningAction,
  useRowWarningTrigger,
  type WorkbenchRowHandlers,
  WorkbenchRowMarks,
} from "./workbenchRowActions.tsx";

function FilterMenu(
  props: Omit<DropdownMenuProps, "open" | "onToggle" | "onDismiss"> & {
    readonly menu: OpenFilterMenu;
  },
): ReactElement {
  const { menu, ...rest } = props;
  const { props: sheet, model, handlers } = useWorkbenchContext();
  const open = model.state.openFilterMenu === menu;
  return (
    <DropdownMenu
      {...rest}
      open={open}
      onToggle={() =>
        sheet.workbenchStore.patch({ openFilterMenu: open ? null : menu })
      }
      onDismiss={handlers.dismissFilterMenu}
    />
  );
}

function formatKindsLabel([first, ...others]: readonly string[]): string {
  if (!first) return "All kinds";
  return others.length === 0
    ? pluralizeKind(first)
    : `${others.length + 1} kinds`;
}

function resolveScopeLabel(
  localOnly: boolean,
  activeNamespace: string | null,
  localLabel: string,
): string {
  if (localOnly) return localLabel;
  return activeNamespace ? `in:${activeNamespace}` : "All scopes";
}

function shouldShowKindFilter(
  view: string,
  kindCount: number,
  selectedCount: number,
): boolean {
  return view !== "waiting" || kindCount > 1 || selectedCount > 0;
}

export function WorkbenchFilterItems(): ReactElement {
  const { props, model, handlers, isNarrow } = useWorkbenchContext();
  const { localOnly, selectedKinds } = model.state;
  const { knownNamespaces, parsedQuery, scopedCount, kindCounts, isSearching } =
    model.data;
  const resultCount = model.visibleItems.length;
  const { activeNamespace } = parsedQuery;
  const localLabel = `This ${props.scopeLabel?.trim() || "page"}`;
  const scopeLabel = resolveScopeLabel(localOnly, activeNamespace, localLabel);

  const toggleKind = (label: string | null): void =>
    props.workbenchStore.dispatch({ type: "toggle_kind", label });
  const scopeItems: DropdownMenuOption[] = [
    {
      key: "__all__",
      label: "All scopes",
      selected: !localOnly && !activeNamespace,
      onSelect: () => handlers.selectScope(false, null),
    },
    {
      key: "__local__",
      label: localLabel,
      selected: localOnly,
      onSelect: () => handlers.selectScope(true, null),
    },
    ...knownNamespaces.map((ns, idx) => ({
      key: `ns:${ns}`,
      label: ns,
      selected: !localOnly && activeNamespace === ns,
      separatorBefore: idx === 0,
      onSelect: () => handlers.selectScope(false, ns),
    })),
  ];
  const kindItems: DropdownMenuOption[] = [
    {
      key: "__all_kinds__",
      label: "All kinds",
      role: "menuitemcheckbox",
      selected: selectedKinds.length === 0,
      count: scopedCount,
      onSelect: () => toggleKind(null),
    },
    ...kindCounts.map(({ label, count }, idx) => ({
      key: label,
      label: pluralizeKind(label),
      role: "menuitemcheckbox" as const,
      selected: selectedKinds.includes(label),
      count,
      separatorBefore: idx === 0,
      onSelect: () => toggleKind(label),
    })),
  ];

  const showKindFilter = shouldShowKindFilter(
    model.state.view,
    kindCounts.length,
    selectedKinds.length,
  );

  return (
    <>
      <FilterMenu
        menu="scope"
        label={scopeLabel}
        isSet={localOnly || activeNamespace !== null}
        menuAriaLabel="Scope filter"
        triggerDataAttrs={{ "data-filter-menu": "scope" }}
        preventMouseSteal
        items={scopeItems}
      />
      {showKindFilter && (
        <FilterMenu
          menu="kind"
          label={formatKindsLabel(selectedKinds)}
          isSet={selectedKinds.length > 0}
          menuAriaLabel="Kind filter"
          triggerDataAttrs={{ "data-filter-menu": "kind" }}
          preventMouseSteal
          items={kindItems}
        />
      )}
      {isNarrow && isSearching && (
        <span className="cw-filter-count ov-num ov-nowrap ov-fg-3">
          {resultCount === 1 ? "1 result" : `${resultCount} results`}
        </span>
      )}
    </>
  );
}

const HUB_STATUSES = [
  { status: "all", label: "All statuses" },
  { status: "live", label: "Live" },
  { status: "offline", label: "Offline" },
  { status: "archived", label: "Archived" },
] as const;

export function WorkbenchHubFilterItems(): ReactElement {
  const { props, model, handlers } = useWorkbenchContext();
  const { hubStatusFilter, hubSelectedKind } = model.state;
  const { statusCounts, kindCounts, unseenCount, all } = model.hubs;
  const statusActive = hubStatusFilter !== "all";
  const kindActive = hubSelectedKind !== null;
  const pick = (filter: Partial<WorkbenchState>) => (): void => {
    props.workbenchStore.patch(filter);
    handlers.dismissFilterMenu(true);
  };
  const statusItems = HUB_STATUSES.map(({ status, label }) => ({
    key: status,
    label,
    selected: hubStatusFilter === status,
    count: statusCounts[status],
    onSelect: pick({ hubStatusFilter: status }),
  }));
  const kindItems = [
    { label: "All types", count: statusCounts.all, kind: null },
    ...kindCounts.map((opt) => ({ ...opt, kind: opt.label })),
  ].map(({ label, count, kind }) => ({
    key: kind ?? "__all_types__",
    label,
    selected: hubSelectedKind === kind,
    count,
    onSelect: pick({ hubSelectedKind: kind }),
  }));

  return (
    <>
      <FilterMenu
        menu="status"
        label={statusItems.find((item) => item.selected)?.label ?? ""}
        isSet={statusActive}
        menuAriaLabel="Filter hubs by status"
        triggerDataAttrs={{
          "data-filter": "hub-status",
          "data-active": statusActive ? "" : undefined,
        }}
        preventMouseSteal
        items={statusItems}
      />
      {(kindCounts.length > 1 || kindActive) && (
        <FilterMenu
          menu="kind"
          label={hubSelectedKind ?? "All types"}
          isSet={kindActive}
          menuAriaLabel="Filter hubs by type"
          triggerDataAttrs={{
            "data-filter": "hub-kind",
            "data-active": kindActive ? "" : undefined,
          }}
          preventMouseSteal
          items={kindItems}
        />
      )}
      {unseenCount > 0 && (
        <button
          type="button"
          className="cw-hub-mark-seen ov-fixed ov-nowrap ov-fg-3"
          onMouseDown={keepSearchFocus}
          onClick={() => {
            markAllHubsSeen(all, props.hubBase ?? "");
            handlers.dismissFilterMenu(true);
          }}
        >
          Mark seen
        </button>
      )}
    </>
  );
}

const EMPTY_LABELS = {
  inbox: "Inbox is clear.",
  waiting: "Nothing waiting on agent.",
  hubs: "Nothing here yet.",
  search: "Nothing here yet.",
} as const;

const ROW_ICONS = {
  Ask: <CircleHelp size={14} />,
  Thread: <MessageSquare size={14} />,
  Update: <Bell size={14} />,
  Note: <StickyNote size={14} />,
  Page: <FileText size={14} />,
} as const;

function resolveRowActiveStatus(
  item: WorkbenchItem,
  feedback: FeedbackState,
): string | undefined {
  if (item.kind !== "thread" || item.resolved) return undefined;
  const local = feedback.threads.find((t) => t.id === item.threadId);
  const raw = local
    ? activeThreadStatus({ kind: "thread", thread: local }, feedback.status, {
        artifactId: feedback.artifactId,
        runs: feedback.runs,
      })
    : item.activeStatusText;
  const visible = resolveVisibleStatusText(item.messages, raw);
  return visible && visible !== "Sent to agent" ? visible : undefined;
}

interface StatusBadge {
  readonly key: string;
  readonly label: string;
  readonly review: boolean;
}

/** Collects distinct status chips without letting an older status hide newer replies. */
function collectRowStatuses(item: WorkbenchItem): readonly StatusBadge[] {
  const source =
    item.kind === "thread"
      ? listCurrentThreadUpdates(item)
      : listItemUpdates(item);
  const seen = new Set<string>();
  const badges: StatusBadge[] = [];
  for (const update of source) {
    const label = update.statusLabel?.trim();
    if (!label) continue;
    const key = update.groupKey ?? label;
    if (seen.has(key)) continue;
    seen.add(key);
    badges.push({
      key: `${key}:${label}`,
      label,
      review: update.attention === "review",
    });
    if (badges.length >= 2) break;
  }
  return badges;
}

function formatFoldedUpdatesLabel(item: WorkbenchItem): string | null {
  const count = listItemUpdates(item).length;
  if (item.kind === "thread") {
    if (count <= 0) return null;
    return count === 1 ? "1 update" : `${count} updates`;
  }
  return count > 1 ? `${count} updates` : null;
}

function RowStatus({
  item,
}: {
  readonly item: WorkbenchItem;
}): ReactElement | null {
  const statuses = collectRowStatuses(item);
  const updatesLabel = formatFoldedUpdatesLabel(item);
  if (statuses.length === 0 && !updatesLabel) return null;
  return (
    <span className="cw-row-status ov-inline ov-fixed ov-nowrap ov-gap-5">
      {updatesLabel && (
        <span className="cw-updates-n ov-num ov-fg-3">{updatesLabel}</span>
      )}
      {statuses.map((badge) => (
        <span
          key={badge.key}
          className="cw-status"
          data-attention={badge.review ? "review" : undefined}
        >
          {badge.label}
        </span>
      ))}
    </span>
  );
}

function renderSublineLead(
  warning?: string,
  activeStatus?: string,
): ReactElement | null {
  if (warning) return <span className="cw-row-warn">{warning}</span>;
  if (activeStatus) return <span className="working">{activeStatus}</span>;
  return null;
}

function WorkbenchRowSubline(props: {
  readonly warning?: string;
  readonly activeStatus?: string;
  readonly origin: string;
  readonly preview: string;
  readonly searchText: string;
}): ReactElement {
  const { warning, activeStatus, origin, preview, searchText } = props;
  const hasDetail = origin.length > 0 || preview.length > 0;
  const lead = renderSublineLead(warning, activeStatus);
  return (
    <span className="cw-row-sub ov-truncate ov-fill ov-fg-3">
      {lead}
      {lead && hasDetail && " · "}
      {origin && (
        <span className="cw-row-origin">
          <HighlightedText text={origin} query={searchText} />
        </span>
      )}
      {origin && preview && " · "}
      {preview && <HighlightedText text={preview} query={searchText} />}
    </span>
  );
}

function buildRowMeta(
  item: WorkbenchItem,
  incoming: boolean,
  hasWarning: boolean,
) {
  const isResolved = item.kind === "thread" && item.resolved;
  return {
    isResolved,
    dataAttrs: {
      "data-incoming": incoming ? "true" : undefined,
      "data-pinned": item.isPinned ? "" : undefined,
      "data-resolved": isResolved ? "" : undefined,
      "data-failed": hasWarning ? "true" : undefined,
    },
  };
}

function deriveRowPresentation(opts: {
  readonly item: WorkbenchItem;
  readonly view: string;
  readonly searchText: string;
  readonly artifactId: string;
  readonly feedback: FeedbackState;
  readonly warningLabel?: string;
}) {
  const { item, view, searchText, artifactId, feedback, warningLabel } = opts;
  const sub = buildSubline(item, artifactId);
  const isSearchResults = view === "search" && searchText !== "";
  if (isSearchResults) {
    const matchSnippet = resolveSearchMatchSnippet(item, searchText);
    return {
      isSearchResults: true,
      warning: undefined,
      activeStatus: undefined,
      origin: matchSnippet ? "" : sub.origin,
      preview: matchSnippet || sub.preview,
    };
  }
  return {
    isSearchResults: false,
    warning: warningLabel,
    activeStatus: warningLabel
      ? undefined
      : resolveRowActiveStatus(item, feedback),
    origin: sub.origin,
    preview: sub.preview,
  };
}

interface WorkbenchRowProps {
  readonly item: WorkbenchItem;
  readonly selected: boolean;
  readonly incoming: boolean;
  readonly view: WorkbenchState["view"];
  readonly searchText: string;
  readonly artifactId: string;
  readonly feedback: FeedbackState;
  readonly staleRunMinutes: number;
  readonly clock: LiveClockSnapshot;
  readonly onRetryWake?: CommandSheetProps["onRetryWake"];
  readonly onPingRun?: CommandSheetProps["onPingRun"];
  readonly handlers: WorkbenchRowHandlers;
}

const WorkbenchRow = memo(function WorkbenchRow(
  props: WorkbenchRowProps,
): ReactElement {
  const { item, incoming, handlers } = props;
  const warning = resolveRowWarningAction({
    item,
    view: props.view,
    feedback: props.feedback,
    staleRunMinutes: props.staleRunMinutes,
    clock: props.clock,
    onRetryWake: props.onRetryWake,
    onPingRun: props.onPingRun,
  });
  const meta = buildRowMeta(item, incoming, warning !== null);
  const rowSub = deriveRowPresentation({
    item,
    view: props.view,
    searchText: props.searchText,
    artifactId: props.artifactId,
    feedback: props.feedback,
    warningLabel: warning?.label,
  });
  const warningTrigger = useRowWarningTrigger(warning);
  return (
    <ListRow
      rowKey={item.key}
      title={item.title}
      titleQuery={props.searchText}
      selected={props.selected}
      unread={item.unread}
      dotTone={warning ? "warn" : undefined}
      updatedAt={item.updatedAt}
      icon={ROW_ICONS[item.typeLabel]}
      marks={
        <WorkbenchRowMarks resolved={meta.isResolved} pinned={item.isPinned} />
      }
      swipeActions={buildWorkbenchSwipeActions(item, handlers, warningTrigger)}
      hoverActions={renderWorkbenchHoverActions(item, handlers, warningTrigger)}
      dataAttrs={meta.dataAttrs}
      onSelect={() => handlers.selectRow(item)}
      onOpen={() => handlers.activateItem(item)}
    >
      <WorkbenchRowSubline
        warning={rowSub.warning}
        activeStatus={rowSub.activeStatus}
        origin={rowSub.origin}
        preview={rowSub.preview}
        searchText={props.searchText}
      />
      {!rowSub.isSearchResults && <RowStatus item={item} />}
    </ListRow>
  );
});

export function WorkbenchListContent(props: {
  readonly navRef: RefObject<HTMLElement | null>;
}): ReactElement {
  const { props: sheet, model, handlers } = useWorkbenchContext();
  const { staleRunMinutes } = useOverlayPrefsLive();
  const clock = useLiveClock();
  const effectiveStaleMinutes = resolveStaleRunMinutes(staleRunMinutes, clock);
  const { state, data, inboxOrder, visibleItems, selected } = model;
  const { parsedQuery, isFiltered } = data;
  const { searchText, activeNamespace, unknownNamespace } = parsedQuery;
  const listRef = useRef<HTMLDivElement | null>(null);
  const pillRef = useRef<HTMLButtonElement | null>(null);
  const handlersRef = useLatestRef(handlers);
  const stableRowHandlers = useMemo<WorkbenchRowHandlers>(
    () => ({
      selectRow: (item) => handlersRef.current.selectRow(item),
      activateItem: (item) => handlersRef.current.activateItem(item),
      markItemRead: (item, opts) =>
        handlersRef.current.markItemRead(item, opts),
      resolveThread: (item) => handlersRef.current.resolveThread(item),
      openItem: (item) => handlersRef.current.openItem(item),
    }),
    [handlersRef],
  );
  const incomingCount = inboxOrder.deferredUnreadCount;
  const listKey = `${state.view}:${isFiltered ? 1 : 0}`;
  const filterKey = `${state.localOnly ? 1 : 0}:${activeNamespace ?? ""}:${state.selectedKinds.join(",")}`;
  const epochKey = `${sheet.openKey}:${listKey}:${filterKey}:${searchText}`;
  const selectedIndex = selected
    ? visibleItems.findIndex((item) => item.key === selected.key)
    : -1;
  const visibleLimit = useProgressiveRowWindow({
    scrollRef: props.navRef,
    resetKey: epochKey,
    totalCount: visibleItems.length,
    selectedIndex,
  });
  const renderedSections = sliceSectionsToLimit(
    inboxOrder.sections,
    visibleLimit,
  );
  const orderSignature = renderedSections
    .map((sec) => [sec.title ?? "", ...sec.items.map((i) => i.key)].join("\0"))
    .join("\x1e");

  useListMotion({
    containerRef: listRef,
    scrollContainerRef: props.navRef,
    epochKey,
    orderSignature,
    suppressFlipSeq: inboxOrder.revealSeq,
    anchorScrollWhenScrolledDown: true,
  });
  useListSelectionSync({
    listRef,
    scrollContainerRef: props.navRef,
    resetScrollKey: `${sheet.openKey}:${state.view}`,
    onResetScroll: () => inboxOrder.onListScrollTop(0),
    revealSeq: state.revealSeq,
    pillRef,
    incomingCount,
    incomingPulseSeq: inboxOrder.pillPulseSeq,
  });

  let emptyLabel: string = EMPTY_LABELS[state.view];
  if (unknownNamespace) emptyLabel = `No namespace “${unknownNamespace}”.`;
  else if (isFiltered) emptyLabel = "No matching results.";

  return (
    <div>
      <div className="cw-incoming-anchor" aria-live="polite">
        <button
          ref={pillRef}
          type="button"
          className="cw-incoming-pill ov-inline ov-num ov-gap-5"
          data-visible={incomingCount > 0 ? "true" : undefined}
          tabIndex={incomingCount > 0 ? 0 : -1}
          aria-hidden={incomingCount <= 0}
          onMouseDown={keepSearchFocus}
          onClick={inboxOrder.onRevealIncoming}
        >
          <ArrowUp size={12} aria-hidden="true" />
          <span>{incomingCount} new unread</span>
        </button>
      </div>
      <RowList
        listRef={listRef}
        label={VIEWS[state.view].label}
        emptyLabel={emptyLabel}
        isEmpty={visibleItems.length === 0}
      >
        {renderedSections.map((section) => (
          <Fragment key={section.title ?? "__all__"}>
            {section.title && (
              <div
                className="cw-sec ov-fg-3"
                data-tone={section.tone}
                data-flip-key={`sec:${section.title}`}
              >
                {section.title}
              </div>
            )}
            {section.items.map((item) => (
              <WorkbenchRow
                key={item.key}
                item={item}
                selected={item.key === selected?.key}
                incoming={inboxOrder.incomingAnimKeys.has(item.key)}
                view={state.view}
                searchText={searchText}
                artifactId={sheet.artifactId}
                feedback={sheet.feedback}
                staleRunMinutes={effectiveStaleMinutes}
                clock={clock}
                onRetryWake={sheet.onRetryWake}
                onPingRun={sheet.onPingRun}
                handlers={stableRowHandlers}
              />
            ))}
          </Fragment>
        ))}
      </RowList>
    </div>
  );
}
