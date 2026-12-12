/**
 * Section list bodies for the unified CommandSheet: Updates (Here/Elsewhere +
 * unread threads), grouped Threads, accordion item rows, and hub/artifact rows.
 */
import type { ReactElement } from "react";
import type { NotificationItem } from "@ryansaxe/pair-protocol";
import type { ArtifactIndexEntry } from "@ryansaxe/pair-protocol/overlay-types";
import type { HubSearchState } from "../hooks/useHubSearch.ts";
import { groupThreadsByStatus } from "../state/notifications.ts";
import type { CommandSheetProps } from "./CommandSheet.tsx";
import {
  CommandSheetItem,
  type SheetAccordionItem,
} from "./CommandSheetItem.tsx";
import {
  ArtifactsTabList,
  HubSearchHitsList,
  NotificationsGroupSection,
  type CommandSheetTab,
} from "./CommandSheetParts.tsx";

export interface GroupedThreadBucket {
  readonly key: string;
  readonly title: string;
  readonly items: SheetAccordionItem[];
  readonly offset: number;
}

export function itemRowKey(item: SheetAccordionItem): string {
  return item.kind === "thread" ? `t:${item.thread.id}` : `n:${item.note.id}`;
}

export function resolveSheetEmptyText(
  tab: CommandSheetTab,
  hasFilter: boolean,
  notificationsLoaded: boolean,
): string {
  if (tab === "updates" && !hasFilter) {
    return notificationsLoaded ? "No updates yet." : "Loading updates…";
  }
  if (!hasFilter) return "No items in this view yet.";
  return tab === "all"
    ? "No matching updates, notes, threads, or pages."
    : "No matching items.";
}

export function SheetAccordionRows(props: {
  items: readonly SheetAccordionItem[];
  sheetProps: CommandSheetProps;
  clampedIdx: number;
  indexOffset?: number;
  expandedKey: string | null;
  showRoutes: boolean;
  onToggleExpand: (item: SheetAccordionItem, key: string) => void;
}): ReactElement {
  const { sheetProps } = props;
  const offset = props.indexOffset ?? 0;
  return (
    <>
      {props.items.map((item, idx) => {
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
            selected={offset + idx === props.clampedIdx}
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
    </>
  );
}

export function SheetExtraResults(props: {
  hubHits: HubSearchState["hits"];
  matchingArtifacts: readonly ArtifactIndexEntry[];
  artifactsLoaded: boolean;
  artifactId: string;
  query: string;
  selectedIndex: number;
  indexOffset: number;
  onTogglePin: HubSearchState["togglePin"];
}): ReactElement | null {
  if (props.hubHits.length > 0) {
    return (
      <>
        <div className="cs-group-label">Pages</div>
        <HubSearchHitsList
          hits={props.hubHits}
          currentArtifactId={props.artifactId}
          selectedIndex={props.selectedIndex}
          indexOffset={props.indexOffset}
          query={props.query}
          onTogglePin={props.onTogglePin}
        />
      </>
    );
  }
  if (props.matchingArtifacts.length > 0) {
    return (
      <>
        <div className="cs-group-label">Pages</div>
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

export function buildGroupedThreadBuckets(
  items: readonly SheetAccordionItem[],
  sheetProps: CommandSheetProps,
): GroupedThreadBucket[] {
  const byId = new Map<string, SheetAccordionItem>();
  const threads = [];
  for (const item of items) {
    if (item.kind === "thread") {
      byId.set(item.thread.id, item);
      threads.push(item.thread);
    }
  }
  const grouped = groupThreadsByStatus(
    threads,
    sheetProps.unreadThreadIds,
    sheetProps.feedback.status?.targetId,
  );
  const defs: Array<{ key: string; title: string; list: typeof threads }> = [
    { key: "unread", title: "Unread", list: grouped.unread },
    { key: "replying", title: "Replying", list: grouped.replying },
    { key: "waiting", title: "Waiting", list: grouped.waiting },
    { key: "replied", title: "Replied", list: grouped.replied },
    { key: "resolved", title: "Resolved", list: grouped.resolved },
  ];
  const buckets: GroupedThreadBucket[] = [];
  let offset = 0;
  for (const def of defs) {
    const resolved = def.list
      .map((t) => byId.get(t.id))
      .filter((entry): entry is SheetAccordionItem => entry !== undefined);
    if (resolved.length === 0) continue;
    buckets.push({ key: def.key, title: def.title, items: resolved, offset });
    offset += resolved.length;
  }
  return buckets;
}

export function UpdatesTabBody(props: {
  sheetProps: CommandSheetProps;
  here: readonly NotificationItem[];
  elsewhere: readonly NotificationItem[];
  unreadThreads: readonly SheetAccordionItem[];
  clampedIdx: number;
  expandedKey: string | null;
  showRoutes: boolean;
  hasFilter: boolean;
  onToggleExpand: (item: SheetAccordionItem, key: string) => void;
}): ReactElement {
  const hasAny =
    props.here.length > 0 ||
    props.elsewhere.length > 0 ||
    props.unreadThreads.length > 0;
  if (!hasAny) {
    return (
      <div className="cs-empty">
        {resolveSheetEmptyText(
          "updates",
          props.hasFilter,
          props.sheetProps.notificationsLoaded,
        )}
      </div>
    );
  }
  return (
    <>
      <NotificationsGroupSection
        label="Here"
        items={props.here}
        isHere
        selectedIndex={props.clampedIdx}
        indexOffset={0}
        onMarkRead={props.sheetProps.onMarkNotificationRead}
        onJump={props.sheetProps.onJumpNotification}
      />
      <NotificationsGroupSection
        label="Elsewhere"
        items={props.elsewhere}
        isHere={false}
        selectedIndex={props.clampedIdx}
        indexOffset={props.here.length}
        onMarkRead={props.sheetProps.onMarkNotificationRead}
        onJump={props.sheetProps.onJumpNotification}
      />
      {props.unreadThreads.length > 0 && (
        <div className="bell-sec">
          <div className="cs-group-label">
            <span>Unread threads</span>
            <span className="cs-tab-cnt">{props.unreadThreads.length}</span>
          </div>
          <SheetAccordionRows
            items={props.unreadThreads}
            sheetProps={props.sheetProps}
            clampedIdx={props.clampedIdx}
            indexOffset={props.here.length + props.elsewhere.length}
            expandedKey={props.expandedKey}
            showRoutes={props.showRoutes}
            onToggleExpand={props.onToggleExpand}
          />
        </div>
      )}
    </>
  );
}

export function ThreadsTabBody(props: {
  sheetProps: CommandSheetProps;
  buckets: readonly GroupedThreadBucket[];
  clampedIdx: number;
  expandedKey: string | null;
  showRoutes: boolean;
  hasFilter: boolean;
  onToggleExpand: (item: SheetAccordionItem, key: string) => void;
}): ReactElement {
  if (props.buckets.length === 0) {
    return (
      <div className="cs-empty">
        {props.hasFilter
          ? "No matching threads."
          : "No threads on this page yet."}
      </div>
    );
  }
  return (
    <>
      {props.buckets.map((bucket) => (
        <div key={bucket.key} className="bell-sec">
          <div className="cs-group-label">
            <span>{bucket.title}</span>
            <span className="cs-tab-cnt">{bucket.items.length}</span>
          </div>
          <SheetAccordionRows
            items={bucket.items}
            sheetProps={props.sheetProps}
            clampedIdx={props.clampedIdx}
            indexOffset={bucket.offset}
            expandedKey={props.expandedKey}
            showRoutes={props.showRoutes}
            onToggleExpand={props.onToggleExpand}
          />
        </div>
      ))}
    </>
  );
}
