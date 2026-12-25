/** Hubs list: Live, Offline, and Archived rows with what is new in each hub. */
import type { ReactElement } from "react";
import { Fragment, useRef } from "react";
import { Archive, Check, FileText, Globe, Layers } from "lucide-react";
import type { ArtifactIndexEntry } from "@ryansaxe/pair-protocol/overlay-types";
import { useListFlip } from "../hooks/surfaceMotion.ts";
import { useListSelectionSync } from "../hooks/useWorkbenchLifecycle.ts";
import {
  formatHubSubtitle,
  isHubCollection,
  isHubWorking,
  resolveHubLiveness,
} from "./hubModel.ts";
import { computeHubUnseenDelta } from "./hubSeen.ts";
import { useWorkbenchContext } from "./useCommandSheet.ts";
import { ListRow, RowList } from "./WorkbenchRow.tsx";

const HUB_SECTIONS = [
  { key: "live", title: "Live" },
  { key: "offline", title: "Offline" },
  { key: "archived", title: "Archived" },
] as const;

interface HubProps {
  readonly item: ArtifactIndexEntry;
}

function HubIcon({ item }: HubProps): ReactElement {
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

function HubRow({ item }: HubProps): ReactElement {
  const { artifactId } = item;
  const { props: sheet, model, handlers } = useWorkbenchContext();
  const { hubs } = model;
  const delta = computeHubUnseenDelta(item, hubs.seenMap, sheet.artifactId);
  const trail = formatHubTrail(item);
  const isLive = resolveHubLiveness(item) === "live";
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
        artifactId === sheet.artifactId && (
          <Check size={11} className="cw-hub-cur-ic" aria-label="Current hub" />
        )
      }
      dataAttrs={{
        "data-muted": isLive ? undefined : "",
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

export function WorkbenchHubList(): ReactElement {
  const { hubs } = useWorkbenchContext().model;
  const { groups, selectedHub, loaded, isFiltered } = hubs;
  const listRef = useRef<HTMLDivElement | null>(null);
  useListSelectionSync({
    listRef,
    scrollKey: selectedHub?.artifactId ?? null,
  });
  const sections = HUB_SECTIONS.filter(({ key }) => groups[key].length > 0);
  const onlyLive = sections.length === 1 && sections[0]?.key === "live";
  useListFlip(
    listRef,
    `hubs:${isFiltered ? 1 : 0}`,
    sections
      .map(({ key }) => [key, ...groups[key].map((i) => i.artifactId)].join())
      .join("|"),
  );

  let emptyLabel = "No hubs yet.";
  if (!loaded) emptyLabel = "Loading hubs…";
  else if (isFiltered) emptyLabel = "No matching hubs.";

  return (
    <nav className="cw-list ov-scroll" aria-label="Hubs list">
      <RowList
        listRef={listRef}
        label="Hubs"
        emptyLabel={emptyLabel}
        isEmpty={sections.length === 0}
      >
        {sections.map(({ key, title }) => (
          <Fragment key={key}>
            {!onlyLive && (
              <div className="cw-sec ov-fg-3 ov-split">
                <span>{title}</span>
                <span className="cw-hub-sec-n ov-num">
                  {groups[key].length}
                </span>
              </div>
            )}
            {groups[key].map((item) => (
              <HubRow key={item.artifactId} item={item} />
            ))}
          </Fragment>
        ))}
      </RowList>
    </nav>
  );
}
