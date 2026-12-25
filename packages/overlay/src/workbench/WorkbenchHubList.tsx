import { type ReactElement, type RefObject, Fragment, useRef } from "react";
import {
  Archive,
  Check,
  ChevronRight,
  FileText,
  Globe,
  Layers,
  RotateCcw,
} from "lucide-react";
import type { ArtifactIndexEntry } from "@ryansaxe/pair-protocol/overlay-types";
import { useListMotion } from "../hooks/listMotion.ts";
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

function HubRowAction({ item }: HubEntryProps): ReactElement {
  const { model, handlers } = useWorkbenchContext();
  const isArchived = resolveHubLiveness(item) === "archived";
  const label = isArchived ? "Restore" : "Archive";
  const ActionIcon = isArchived ? RotateCcw : Archive;
  return (
    <button
      type="button"
      className="icon-btn cw-hub-row-act"
      tabIndex={-1}
      disabled={model.hubs.busyIds.has(item.artifactId)}
      aria-label={`${label} ${item.title}`}
      data-tip={label}
      onMouseDown={keepSearchFocus}
      onClick={(ev) => {
        ev.stopPropagation();
        handlers.archiveHubs([item], !isArchived);
      }}
    >
      <ActionIcon size={14} aria-hidden="true" />
    </button>
  );
}

function resolveHubRowFlags(item: ArtifactIndexEntry, currentId: string) {
  const section = resolveHubSection(item);
  const isCurrent = item.artifactId === currentId;
  const isCleanupTarget = section === "offline" || section === "scratch";
  return {
    isCurrent,
    isMuted: section !== "live",
    isCleanupTarget,
    showInlineAction: !isCurrent && (isCleanupTarget || section === "archived"),
  };
}

function HubRow({ item }: HubEntryProps): ReactElement {
  const { artifactId } = item;
  const { props: sheet, model, handlers } = useWorkbenchContext();
  const { hubs } = model;
  const delta = computeHubUnseenDelta(item, hubs.seenMap, sheet.artifactId);
  const trail = formatHubTrail(item);
  const flags = resolveHubRowFlags(item, sheet.artifactId);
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
      action={flags.showInlineAction ? <HubRowAction item={item} /> : undefined}
      dataAttrs={{
        "data-muted": flags.isMuted ? "" : undefined,
        "data-throwaway": flags.isCleanupTarget ? "" : undefined,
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
      {archivable.length > 0 && (
        <button
          type="button"
          className="cw-hub-sec-act ov-fixed ov-nowrap"
          disabled={busyIds.size > 0}
          onMouseDown={keepSearchFocus}
          onClick={() => handlers.archiveHubs(archivable, true, { bulk: true })}
        >
          Archive {archivable.length}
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

  return (
    <div key="hubs" className="cw-view-fade">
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
