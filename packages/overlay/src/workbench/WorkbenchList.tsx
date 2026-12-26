import { type ReactElement, type RefObject, Fragment, useRef } from "react";
import type { NotificationItem } from "@ryansaxe/pair-protocol";
import type { FeedbackState } from "@ryansaxe/pair-protocol/overlay-types";
import {
  ArrowUp,
  ArrowUpRight,
  Bell,
  Check,
  CircleHelp,
  FileText,
  MailOpen,
  MessageSquare,
  StickyNote,
} from "lucide-react";
import {
  DropdownMenu,
  type DropdownMenuOption,
  type DropdownMenuProps,
  HighlightedText,
} from "../components/OverlayControls.tsx";
import {
  HoverActionButton,
  type SwipeActionItem,
} from "../components/SwipeRow.tsx";
import { useOverlayPrefsLive } from "../dock/dockMachine.ts";
import { useListMotion } from "../hooks/listMotion.ts";
import { useListSelectionSync } from "../hooks/useWorkbenchLifecycle.ts";
import {
  activeThreadStatus,
  resolveVisibleStatusText,
} from "../store/optimisticFeedback.ts";
import { markAllHubsSeen } from "./hubModel.ts";
import { useWorkbenchContext } from "./useCommandSheet.ts";
import { pluralizeKind } from "./workbenchItems.ts";
import {
  type OpenFilterMenu,
  isDuplicateText,
  listItemUpdates,
  stripLeadingTitle,
  summarizeLine,
  VIEWS,
  type WorkbenchItem,
  type WorkbenchThreadItem,
} from "./workbenchModel.ts";
import { keepSearchFocus, type WorkbenchState } from "./workbenchStore.ts";
import { isAnswerOnlyItem, ListRow, RowList } from "./WorkbenchPaneHeader.tsx";
import {
  resolveRowWarningAction,
  RowActionButton,
  WorkbenchRowMarks,
} from "./workbenchRowActions.tsx";
import type { SheetHandlers } from "./useSheetHandlers.ts";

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

export function WorkbenchFilterItems(): ReactElement {
  const { props, model, handlers } = useWorkbenchContext();
  const { localOnly, selectedKinds } = model.state;
  const { knownNamespaces, parsedQuery, scopedCount, kindCounts } = model.data;
  const { activeNamespace } = parsedQuery;
  const localLabel = `This ${props.scopeLabel?.trim() || "page"}`;
  let scopeLabel = "All scopes";
  if (localOnly) scopeLabel = localLabel;
  else if (activeNamespace) scopeLabel = `in:${activeNamespace}`;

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

  return (
    <>
      <FilterMenu
        menu="scope"
        label={scopeLabel}
        isSet={localOnly || activeNamespace !== null}
        menuAriaLabel="Scope filter"
        triggerDataAttrs={{ "data-filter-menu": "scope" }}
        items={scopeItems}
      />
      <FilterMenu
        menu="kind"
        label={formatKindsLabel(selectedKinds)}
        isSet={selectedKinds.length > 0}
        menuAriaLabel="Kind filter"
        triggerDataAttrs={{ "data-filter-menu": "kind" }}
        items={kindItems}
      />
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
            markAllHubsSeen(all);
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

/** Updates arriving at or after the thread's last message (older statuses fade away). */
function listCurrentThreadUpdates(
  item: WorkbenchThreadItem,
): readonly NotificationItem[] {
  const lastReplyAt = item.messages.at(-1)?.createdAt ?? "";
  return item.updates.filter((update) => update.createdAt >= lastReplyAt);
}

function threadPreviewCandidates(
  item: WorkbenchThreadItem,
): readonly (string | null)[] {
  const newsSummary =
    listCurrentThreadUpdates(item).find((u) => !u.statusLabel)?.summary ?? null;
  return [
    newsSummary,
    item.messages.at(-1)?.markdown ?? null,
    item.messages[0]?.markdown ?? null,
    item.anchorQuote,
    item.options.map((opt) => opt.label).join(" · "),
    item.targetTitle,
  ];
}

function previewCandidates(item: WorkbenchItem): readonly (string | null)[] {
  switch (item.kind) {
    case "thread":
      return threadPreviewCandidates(item);
    case "note":
      return [item.anchorQuote, item.note.text];
    case "notification":
      return [item.notification.summary];
    case "page":
      // Brackets mark a full-text match, which says more than the subtitle.
      return item.snippet.includes("[")
        ? [item.snippet, item.subtitle]
        : [item.subtitle, item.snippet];
    default:
      return [];
  }
}

function formatRouteOrigin(route: string | null | undefined): string {
  if (!route) return "";
  const trimmed = route.replace(/\/+$/, "");
  const pageMatch = /\/p\/([^/?#]+)$/.exec(trimmed);
  const seg = pageMatch?.[1] ?? trimmed.split("/").at(-1) ?? "";
  if (!seg || seg === "index") return "";
  try {
    return decodeURIComponent(seg)
      .replace(/^r\d+-/, "")
      .replaceAll(/[-_]+/g, " ")
      .replace(/\b\w/g, (ch) => ch.toUpperCase());
  } catch {
    return seg;
  }
}

function resolveRowOrigin(
  item: WorkbenchItem,
  currentArtifactId: string,
): string {
  if (item.kind === "thread") {
    if (item.sourceLabel?.trim()) return item.sourceLabel.trim();
    const targetTitle = item.targetTitle.trim();
    if (!item.isLocal && targetTitle) return targetTitle;
    return formatRouteOrigin(item.anchorRoute) || targetTitle;
  }
  if (item.kind === "note") return formatRouteOrigin(item.note.anchor.route);
  if (item.kind === "notification" && item.targetId !== currentArtifactId) {
    return formatRouteOrigin(item.notification.href);
  }
  return "";
}

/** Source (artifact or page) and the first preview that adds to the title. */
function buildSubline(
  item: WorkbenchItem,
  currentArtifactId: string,
): { readonly origin: string; readonly preview: string } {
  const { title } = item;
  const rawOrigin = resolveRowOrigin(item, currentArtifactId);
  const origin =
    rawOrigin && !isDuplicateText(rawOrigin, title) ? rawOrigin : "";
  const preview =
    previewCandidates(item)
      .map((raw) => summarizeLine(stripLeadingTitle(raw ?? "", title), ""))
      .find(
        (line) =>
          !isDuplicateText(line, title) && !isDuplicateText(line, origin),
      ) ?? "";
  return { origin, preview };
}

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

function buildWorkbenchSwipeActions(
  item: WorkbenchItem,
  handlers: SheetHandlers,
): readonly SwipeActionItem[] {
  const actions: SwipeActionItem[] = [];
  if (item.unread) {
    actions.push({
      key: "read",
      label: "Mark read",
      ariaLabel: `Mark ${item.title} read`,
      tone: "accent",
      icon: <MailOpen size={15} />,
      onAction: () => handlers.markItemRead(item, { explicit: true }),
    });
  }
  if (item.kind === "thread" && !item.resolved) {
    actions.push({
      key: "resolve",
      label: "Resolve",
      ariaLabel: `Resolve ${item.title}`,
      tone: "ok",
      icon: <Check size={15} />,
      onAction: () => handlers.resolveThread(item),
    });
  }
  return actions;
}

function renderWorkbenchHoverActions(
  item: WorkbenchItem,
  handlers: SheetHandlers,
): ReactElement | null {
  const canRead = item.unread;
  const canResolve = item.kind === "thread" && !item.resolved;
  const canOpen = !isAnswerOnlyItem(item);
  if (!canRead && !canResolve && !canOpen) return null;
  return (
    <>
      {canRead && (
        <HoverActionButton
          label={`Mark ${item.title} read`}
          tip="Mark read"
          icon={<MailOpen size={13} />}
          preventFocusSteal
          onClick={() => handlers.markItemRead(item, { explicit: true })}
        />
      )}
      {canResolve && (
        <HoverActionButton
          label={`Resolve ${item.title}`}
          tip="Resolve"
          icon={<Check size={14} />}
          preventFocusSteal
          onClick={() => handlers.resolveThread(item)}
        />
      )}
      {canOpen && (
        <HoverActionButton
          label={`Open ${item.title}`}
          tip="Open"
          icon={<ArrowUpRight size={13} />}
          preventFocusSteal
          onClick={() => handlers.openItem(item)}
        />
      )}
    </>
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
    tone:
      item.typeLabel === "Ask" && !isResolved ? ("ask" as const) : undefined,
    dataAttrs: {
      "data-incoming": incoming ? "true" : undefined,
      "data-pinned": item.isPinned ? "" : undefined,
      "data-resolved": isResolved ? "" : undefined,
      "data-failed": hasWarning ? "true" : undefined,
    },
  };
}

function WorkbenchRow(props: {
  readonly item: WorkbenchItem;
  readonly selected: boolean;
  readonly incoming: boolean;
}): ReactElement {
  const { item, incoming } = props;
  const { props: sheet, model, handlers } = useWorkbenchContext();
  const { staleRunMinutes } = useOverlayPrefsLive();
  const warning = resolveRowWarningAction({
    item,
    view: model.state.view,
    feedback: sheet.feedback,
    staleRunMinutes,
    onRetryWake: sheet.onRetryWake,
    onPingRun: sheet.onPingRun,
  });
  const meta = buildRowMeta(item, incoming, warning !== null);
  const sub = buildSubline(item, sheet.artifactId);
  const hasAction = Boolean(
    warning &&
    (warning.buttonIdle === "Ping" ? sheet.onPingRun : sheet.onRetryWake),
  );
  return (
    <ListRow
      rowKey={item.key}
      title={item.title}
      selected={props.selected}
      unread={item.unread}
      dotTone={warning ? "warn" : undefined}
      updatedAt={item.updatedAt}
      icon={ROW_ICONS[item.typeLabel]}
      tone={meta.tone}
      marks={
        <WorkbenchRowMarks resolved={meta.isResolved} pinned={item.isPinned} />
      }
      swipeActions={buildWorkbenchSwipeActions(item, handlers)}
      hoverActions={renderWorkbenchHoverActions(item, handlers)}
      trailingAction={
        hasAction && warning ? <RowActionButton action={warning} /> : undefined
      }
      dataAttrs={meta.dataAttrs}
      onSelect={() => handlers.selectRow(item)}
      onOpen={() => handlers.activateItem(item)}
    >
      <WorkbenchRowSubline
        warning={warning?.label}
        activeStatus={
          warning ? undefined : resolveRowActiveStatus(item, sheet.feedback)
        }
        origin={sub.origin}
        preview={sub.preview}
        searchText={model.data.parsedQuery.searchText}
      />
      <RowStatus item={item} />
    </ListRow>
  );
}

export function WorkbenchListContent(props: {
  readonly navRef: RefObject<HTMLElement | null>;
}): ReactElement {
  const { props: sheet, model } = useWorkbenchContext();
  const { state, data, inboxOrder, visibleItems, selected } = model;
  const { parsedQuery, isFiltered } = data;
  const { searchText, activeNamespace, unknownNamespace } = parsedQuery;
  const listRef = useRef<HTMLDivElement | null>(null);
  const pillRef = useRef<HTMLButtonElement | null>(null);
  const incomingCount = inboxOrder.deferredUnreadCount;
  const listKey = `${state.view}:${isFiltered ? 1 : 0}`;
  const orderSignature = inboxOrder.sections
    .map((sec) => [sec.title ?? "", ...sec.items.map((i) => i.key)].join("\0"))
    .join("\x1e");

  const filterKey = `${state.localOnly ? 1 : 0}:${activeNamespace ?? ""}:${state.selectedKinds.join(",")}`;
  useListMotion({
    containerRef: listRef,
    scrollContainerRef: props.navRef,
    epochKey: `${sheet.openKey}:${listKey}:${filterKey}:${searchText}`,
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
        {inboxOrder.sections.map((section) => (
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
              />
            ))}
          </Fragment>
        ))}
      </RowList>
    </div>
  );
}
