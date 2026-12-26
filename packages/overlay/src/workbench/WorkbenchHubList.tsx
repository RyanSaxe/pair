import { type ReactElement, type RefObject, Fragment, useRef } from "react";
import {
  Archive,
  ArrowUpRight,
  Check,
  ChevronRight,
  FileText,
  Globe,
  Layers,
  RotateCcw,
} from "lucide-react";
import type { ArtifactIndexEntry } from "@ryansaxe/pair-protocol/overlay-types";
import {
  HoverActionButton,
  type SwipeActionItem,
} from "../components/SwipeRow.tsx";
import { useListMotion } from "../hooks/listMotion.ts";
import {
  MOTION_MENU_EXIT_MS,
  useFoldPresence,
} from "../hooks/surfaceMotion.ts";
import { useListSelectionSync } from "../hooks/useWorkbenchLifecycle.ts";
import {
  COLLAPSIBLE_HUB_SECTIONS,
  computeHubUnseenDelta,
  formatHubSubtitle,
  isHubCollection,
  isHubWorking,
  pickBulkArchivable,
  resolveHubLiveness,
  resolveHubSection,
  type HubSection as HubSectionKey,
} from "./hubModel.ts";
import { useWorkbenchContext } from "./useCommandSheet.ts";
import { keepSearchFocus } from "./workbenchStore.ts";
import { ListRow, RowList } from "./WorkbenchPaneHeader.tsx";

const HUB_SECTIONS: ReadonlyArray<{
  readonly key: HubSectionKey;
  readonly title: string;
}> = [
  { key: "live", title: "Live" },
  { key: "offline", title: "Offline" },
  { key: "scratch", title: "Scratch" },
  { key: "archived", title: "Archived" },
];

interface HubEntryProps {
  readonly item: ArtifactIndexEntry;
}

function HubIcon({ item }: HubEntryProps): ReactElement {
  if (resolveHubLiveness(item) === "archived") return <Archive size={14} />;
  if (item.format === "proxy") return <Globe size={14} />;
  return isHubCollection(item) ? <Layers size={14} /> : <FileText size={14} />;
}

function formatHubTrail(item: ArtifactIndexEntry): string {
  const { unreadCount, draftCount } = item;
  if (unreadCount > 0) {
    return unreadCount === 1 ? "1 reply" : `${unreadCount} replies`;
  }
  if (draftCount === 0) return "";
  return draftCount === 1 ? "1 draft" : `${draftCount} drafts`;
}

function HubRowSubline(props: {
  readonly item: ArtifactIndexEntry;
  readonly deltaLabel: string | null;
}): ReactElement {
  const { item, deltaLabel } = props;
  const runCount = item.activeRunCount ?? 0;
  let lead: ReactElement | null = null;
  let detail: string | undefined = formatHubSubtitle(item);
  if (isHubWorking(item)) {
    detail = item.statusText?.trim();
    lead = (
      <span className="working cw-hub-working-tag">
        {runCount > 1 ? `${runCount} working` : "Working"}
      </span>
    );
  } else if (deltaLabel) {
    lead = <span className="cw-hub-delta">{deltaLabel}</span>;
  }
  return (
    <span className="cw-row-sub ov-truncate ov-fill ov-fg-3">
      {lead}
      {lead && detail && " · "}
      {detail && <span>{detail}</span>}
    </span>
  );
}

function resolveHubRowFlags(item: ArtifactIndexEntry, currentId: string) {
  const section = resolveHubSection(item);
  return {
    isCurrent: item.artifactId === currentId,
    isMuted: section !== "live",
    isArchived: resolveHubLiveness(item) === "archived",
  };
}

function buildHubRowActions(opts: {
  readonly item: ArtifactIndexEntry;
  readonly isArchived: boolean;
  readonly busy: boolean;
  readonly onToggleArchive: () => void;
  readonly onOpen: () => void;
}): {
  readonly swipeActions: readonly SwipeActionItem[];
  readonly hoverActions: ReactElement;
} {
  const { item, isArchived, busy, onToggleArchive, onOpen } = opts;
  const label = isArchived ? "Restore" : "Archive";
  const ActionIcon = isArchived ? RotateCcw : Archive;
  return {
    swipeActions: [
      {
        key: "archive",
        label,
        ariaLabel: `${label} ${item.title}`,
        tone: isArchived ? "accent" : "neutral",
        icon: <ActionIcon size={15} />,
        disabled: busy,
        onAction: onToggleArchive,
      },
    ],
    hoverActions: (
      <>
        <HoverActionButton
          label={`${label} ${item.title}`}
          tip={label}
          icon={<ActionIcon size={13} />}
          disabled={busy}
          preventFocusSteal
          onClick={onToggleArchive}
        />
        <HoverActionButton
          label={`Open ${item.title}`}
          tip="Open"
          icon={<ArrowUpRight size={13} />}
          preventFocusSteal
          onClick={onOpen}
        />
      </>
    ),
  };
}

function HubRow({ item }: HubEntryProps): ReactElement {
  const { artifactId } = item;
  const { props: sheet, model, handlers } = useWorkbenchContext();
  const { hubs } = model;
  const delta = computeHubUnseenDelta(item, hubs.seenMap, sheet.artifactId);
  const trail = formatHubTrail(item);
  const flags = resolveHubRowFlags(item, sheet.artifactId);
  const busy = hubs.busyIds.has(artifactId);
  const toggleArchive = (): void =>
    handlers.archiveHubs([item], !flags.isArchived);
  const rowActions = flags.isCurrent
    ? null
    : buildHubRowActions({
        item,
        isArchived: flags.isArchived,
        busy,
        onToggleArchive: toggleArchive,
        onOpen: () => handlers.openHub(item),
      });
  return (
    <ListRow
      className="cw-row ov-col ov-block ov-fg-2 ov-gap-2 cw-hub-row"
      rowKey={artifactId}
      title={item.title}
      selected={artifactId === hubs.selectedHub?.artifactId}
      unread={delta.deltaCount > 0}
      updatedAt={item.updatedAt}
      icon={<HubIcon item={item} />}
      marks={
        flags.isCurrent && (
          <Check size={11} className="cw-hub-cur-ic" aria-label="Current hub" />
        )
      }
      swipeActions={rowActions?.swipeActions}
      onFullSwipe={flags.isCurrent || busy ? undefined : toggleArchive}
      hoverActions={rowActions?.hoverActions}
      dataAttrs={{
        "data-muted": flags.isMuted ? "" : undefined,
        "data-hub-id": artifactId,
      }}
      onSelect={() => handlers.selectHub(item)}
      onOpen={() => handlers.openHub(item)}
    >
      <HubRowSubline item={item} deltaLabel={delta.deltaLabel} />
      {trail && (
        <span className="cw-hub-trail ov-num ov-fixed ov-nowrap ov-fg-3">
          {trail}
        </span>
      )}
    </ListRow>
  );
}

function HubSectionHeader(props: {
  readonly section: HubSectionKey;
  readonly title: string;
  readonly items: readonly ArtifactIndexEntry[];
}): ReactElement {
  const { section, title, items } = props;
  const { props: sheet, model, handlers } = useWorkbenchContext();
  const { isFiltered, isSearching, openSections, busyIds } = model.hubs;
  const isOpen = openSections.includes(section);
  const canToggle = COLLAPSIBLE_HUB_SECTIONS.has(section) && !isFiltered;
  const archivable = pickBulkArchivable(section, items, {
    currentArtifactId: sheet.artifactId,
    isSearching,
  });
  const bulkPresence = useFoldPresence(
    archivable.length > 0 ? archivable : null,
    MOTION_MENU_EXIT_MS,
    { animateOnMount: true },
  );
  const label = (
    <>
      <span>{title}</span>
      <span className="cw-hub-sec-n ov-num">{items.length}</span>
    </>
  );
  return (
    <div
      className="cw-sec ov-fg-3 ov-split cw-hub-sec"
      data-section={section}
      data-flip-key={`sec:${section}`}
    >
      {canToggle ? (
        <button
          type="button"
          className="cw-hub-sec-toggle ov-inline ov-gap-6 ov-fill"
          aria-expanded={isOpen}
          onMouseDown={keepSearchFocus}
          onClick={() => handlers.toggleHubSection(section)}
        >
          <ChevronRight size={12} aria-hidden="true" />
          {label}
        </button>
      ) : (
        <span className="ov-inline ov-gap-6">{label}</span>
      )}
      {bulkPresence.mounted && bulkPresence.value && (
        <button
          type="button"
          className="cw-hub-sec-act ov-fixed ov-nowrap"
          data-open={bulkPresence.open ? "true" : "false"}
          aria-hidden={!bulkPresence.open || undefined}
          inert={!bulkPresence.open || undefined}
          disabled={busyIds.size > 0}
          onMouseDown={keepSearchFocus}
          onClick={() =>
            handlers.archiveHubs(bulkPresence.value ?? archivable, true, {
              bulk: true,
            })
          }
        >
          Archive {bulkPresence.value.length}
        </button>
      )}
    </div>
  );
}

export function WorkbenchHubListContent(props: {
  readonly navRef: RefObject<HTMLElement | null>;
}): ReactElement {
  const { props: sheet, model } = useWorkbenchContext();
  const { state, hubs } = model;
  const { groups, loaded, isFiltered, openSections } = hubs;
  const listRef = useRef<HTMLDivElement | null>(null);
  const sections = HUB_SECTIONS.filter(({ key }) => groups[key].length > 0);
  const onlyLive =
    sections.length === 1 && sections[0]?.key === "live" && !isFiltered;
  const orderSignature = sections
    .map(({ key }) =>
      [
        key,
        ...(openSections.includes(key) ? groups[key] : []).map(
          (i) => i.artifactId,
        ),
      ].join("\0"),
    )
    .join("\x1e");

  useListMotion({
    containerRef: listRef,
    scrollContainerRef: props.navRef,
    epochKey: `${sheet.openKey}:hubs:${isFiltered ? 1 : 0}`,
    orderSignature,
    anchorScrollWhenScrolledDown: true,
  });
  useListSelectionSync({
    listRef,
    scrollContainerRef: props.navRef,
    resetScrollKey: `${sheet.openKey}:hubs`,
    revealSeq: state.hubRevealSeq,
  });

  let emptyLabel = "No hubs yet.";
  if (!loaded) emptyLabel = "Loading hubs…";
  else if (isFiltered) emptyLabel = "No matching hubs.";

  const hubFilterKey = `${state.hubStatusFilter}:${state.hubSelectedKind ?? ""}`;
  return (
    <div key={`hubs:${hubFilterKey}`} className="cw-view-fade">
      <RowList
        listRef={listRef}
        label="Hubs"
        emptyLabel={emptyLabel}
        isEmpty={sections.length === 0}
      >
        {sections.map(({ key, title }) => (
          <Fragment key={key}>
            {!onlyLive && (
              <HubSectionHeader
                section={key}
                title={title}
                items={groups[key]}
              />
            )}
            {openSections.includes(key) &&
              groups[key].map((item) => (
                <HubRow key={item.artifactId} item={item} />
              ))}
          </Fragment>
        ))}
      </RowList>
    </div>
  );
}
