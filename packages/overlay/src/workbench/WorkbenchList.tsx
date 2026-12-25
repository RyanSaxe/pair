import { type ReactElement, Fragment, useCallback, useRef } from "react";
import type { FeedbackState } from "@ryansaxe/pair-protocol/overlay-types";
import {
  DropdownMenu,
  type DropdownMenuOption,
  type DropdownMenuProps,
  HighlightedText,
} from "../components/OverlayControls.tsx";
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
  stripLeadingTitle,
  summarizeLine,
  VIEWS,
  type WorkbenchItem,
} from "./workbenchModel.ts";
import { keepSearchFocus, type WorkbenchState } from "./workbenchStore.ts";
import {
  ArrowUp,
  Bell,
  Check,
  CircleHelp,
  FileText,
  MessageSquare,
  Pin,
  StickyNote,
} from "lucide-react";
import { useListFlip } from "../hooks/threadMotion.ts";
import {
  useIncomingRowMotion,
  useListSelectionSync,
} from "../hooks/useWorkbenchLifecycle.ts";
import { ListRow, RowList } from "./WorkbenchPaneHeader.tsx";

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

export function WorkbenchFilterBar(): ReactElement {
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
    <div
      className="cw-filters ov-row ov-min0 ov-gap-6"
      role="toolbar"
      aria-label="Filters"
    >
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
    </div>
  );
}

const HUB_STATUSES = [
  { status: "all", label: "All statuses" },
  { status: "live", label: "Live" },
  { status: "offline", label: "Offline" },
  { status: "archived", label: "Archived" },
] as const;

export function WorkbenchHubFilterBar(): ReactElement {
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
    <div
      className="cw-filters ov-row ov-min0 ov-gap-6"
      role="toolbar"
      aria-label="Hub filters"
    >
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
    </div>
  );
}

const EMPTY_LABELS = {
  inbox: "Inbox is clear.",
  waiting: "Nothing waiting on agent.",
  hubs: "Nothing here yet.",
  search: "Nothing here yet.",
} as const;

function previewCandidates(item: WorkbenchItem): readonly (string | null)[] {
  switch (item.kind) {
    case "thread":
      return [
        item.messages.at(-1)?.markdown ?? null,
        item.messages[0]?.markdown ?? null,
        item.anchorQuote,
        item.options.map((opt) => opt.label).join(" · "),
        item.targetTitle,
      ];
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

/** Kind, namespace, and the first preview that adds to the title. */
function buildSubline(
  item: WorkbenchItem,
  scopedNamespace: string | null,
): string {
  const { typeLabel, namespace, title } = item;
  const parts: string[] = [typeLabel];
  const isImpliedNamespace =
    namespace === "default" ||
    namespace.toLowerCase() === scopedNamespace?.toLowerCase();
  if (!isImpliedNamespace && !isDuplicateText(namespace, typeLabel)) {
    parts.push(namespace);
  }
  const preview = previewCandidates(item)
    .map((raw) => summarizeLine(stripLeadingTitle(raw ?? "", title), ""))
    .find((line) => !isDuplicateText(line, title));
  if (
    preview &&
    !isDuplicateText(preview, namespace) &&
    !isDuplicateText(preview, typeLabel)
  ) {
    parts.push(preview);
  }
  return parts.join(" · ");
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

function WorkbenchRow(props: {
  readonly item: WorkbenchItem;
  readonly selected: boolean;
  readonly incoming: boolean;
}): ReactElement {
  const { item, incoming } = props;
  const { props: sheet, model, handlers } = useWorkbenchContext();
  const { searchText, activeNamespace } = model.data.parsedQuery;
  const rowRef = useRef<HTMLButtonElement | null>(null);
  useIncomingRowMotion(rowRef, incoming);
  const isResolved = item.kind === "thread" && item.resolved;
  const activeStatus = resolveRowActiveStatus(item, sheet.feedback);
  return (
    <ListRow
      rowRef={rowRef}
      rowKey={item.key}
      title={item.title}
      selected={props.selected}
      unread={item.unread}
      updatedAt={item.updatedAt}
      icon={ROW_ICONS[item.typeLabel]}
      tone={item.typeLabel === "Ask" && !isResolved ? "ask" : undefined}
      marks={
        <>
          {isResolved && (
            <Check size={11} className="cw-resolved-ic" aria-label="Resolved" />
          )}
          {item.isPinned && (
            <Pin size={11} className="cw-pin-ic" aria-label="Pinned" />
          )}
        </>
      }
      dataAttrs={{
        "data-incoming": incoming ? "true" : undefined,
        "data-pinned": item.isPinned ? "" : undefined,
        "data-resolved": isResolved ? "" : undefined,
      }}
      onSelect={() => handlers.selectRow(item)}
      onOpen={() => handlers.activateItem(item)}
    >
      <span className="cw-row-sub ov-truncate ov-fill ov-fg-3">
        {activeStatus && (
          <>
            <span className="working">{activeStatus}</span>
            {" · "}
          </>
        )}
        <HighlightedText
          text={buildSubline(item, activeNamespace)}
          query={searchText}
        />
      </span>
    </ListRow>
  );
}

export function WorkbenchList(): ReactElement {
  const { state, data, inboxOrder, visibleItems, selected } =
    useWorkbenchContext().model;
  const { parsedQuery, isFiltered } = data;
  const { searchText, activeNamespace, unknownNamespace } = parsedQuery;
  const navRef = useRef<HTMLElement | null>(null);
  const listRef = useRef<HTMLDivElement | null>(null);
  const pillRef = useRef<HTMLButtonElement | null>(null);
  const incomingCount = inboxOrder.deferredUnreadCount;
  const listKey = `${state.view}:${isFiltered ? 1 : 0}`;
  const { onListMount, onListScrollTop } = inboxOrder;
  const bindNavRef = useCallback(
    (el: HTMLElement | null): void => {
      navRef.current = el;
      onListMount(el);
    },
    [onListMount],
  );

  useListFlip(
    listRef,
    `${listKey}:${searchText}:${activeNamespace ?? ""}`,
    visibleItems.map((item) => item.key).join("\0"),
  );
  useListSelectionSync({
    listRef,
    scrollContainerRef: navRef,
    resetScrollKey: state.view,
    onResetScroll: () => onListScrollTop(0),
    scrollKey: selected && `${listKey}:${selected.key}`,
    pillRef,
    incomingCount,
    incomingPulseSeq: inboxOrder.pillPulseSeq,
  });

  let emptyLabel: string = EMPTY_LABELS[state.view];
  if (unknownNamespace) emptyLabel = `No namespace “${unknownNamespace}”.`;
  else if (isFiltered) emptyLabel = "No matching results.";

  return (
    <nav
      ref={bindNavRef}
      className="cw-list ov-scroll"
      aria-label="Workbench list"
      onScroll={(ev) => onListScrollTop(ev.currentTarget.scrollTop)}
    >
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
              <div className="cw-sec ov-fg-3">{section.title}</div>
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
    </nav>
  );
}
