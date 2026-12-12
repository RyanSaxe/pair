/**
 * Left list column of the Split Command Workbench on `--card`: portrait-phone
 * `[Inbox N | All]` scope strip, subtle `Pinned` / `Recent` section dividers
 * in `All` view, and crisp 2-line Linear-grade rows with distinct semantic
 * icons, compact relative timestamps, pin indicator, unread dot, and quiet
 * metadata/preview line with `<mark>` search highlights.
 */
import type { ReactElement } from "react";
import { useEffect, useRef } from "react";
import {
  Bell,
  CircleHelp,
  FileText,
  GitPullRequest,
  MessageSquare,
  Pin,
  StickyNote,
} from "lucide-react";
import {
  buildRowSubline,
  formatCompactAge,
  isWorkbenchItemPinned,
  type WorkbenchItem,
  type WorkbenchView,
} from "../hooks/workbenchTypes.ts";
import { parseSnippetHighlights } from "../state/search.ts";
import { WorkbenchScopeToggle } from "./WorkbenchSearchBar.tsx";

export interface WorkbenchListProps {
  readonly items: readonly WorkbenchItem[];
  readonly selectedKey: string | null;
  readonly effectiveView: WorkbenchView;
  readonly isSearching: boolean;
  readonly searchText: string;
  readonly scopedNamespace: string | null;
  readonly unknownNamespace: string | null;
  readonly inboxCount: number;
  readonly onChangeView: (next: WorkbenchView) => void;
  readonly onSelectItem: (item: WorkbenchItem, fromPointer: boolean) => void;
}

function isProposalNotification(item: WorkbenchItem): boolean {
  if (item.kind !== "notification") return false;
  return (
    item.notification.category === "proposal" ||
    item.title.startsWith("Proposal:")
  );
}

function RowTypeIcon(props: { readonly item: WorkbenchItem }): ReactElement {
  const { item } = props;
  if (item.kind === "page") return <FileText size={14} />;
  if (item.kind === "note") return <StickyNote size={14} />;
  if (item.kind === "notification") {
    return isProposalNotification(item) ? (
      <GitPullRequest size={14} />
    ) : (
      <Bell size={14} />
    );
  }
  return item.isAsk ? <CircleHelp size={14} /> : <MessageSquare size={14} />;
}

function HighlightedInline(props: {
  readonly text: string;
  readonly query: string;
}): ReactElement {
  const segments = parseSnippetHighlights(props.text, props.query);
  const keyed: Array<{ text: string; match: boolean; key: string }> = [];
  let offset = 0;
  for (const seg of segments) {
    keyed.push({
      text: seg.text,
      match: seg.match,
      key: `${offset}:${seg.match ? "m" : "t"}:${seg.text}`,
    });
    offset += seg.text.length;
  }
  return (
    <>
      {keyed.map((entry) =>
        entry.match ? (
          <mark key={entry.key}>{entry.text}</mark>
        ) : (
          <span key={entry.key}>{entry.text}</span>
        ),
      )}
    </>
  );
}

function resolveEmptyMessage(options: {
  unknownNamespace: string | null;
  isSearching: boolean;
  view: WorkbenchView;
}): string {
  if (options.unknownNamespace) {
    return `No namespace “${options.unknownNamespace}”.`;
  }
  if (options.isSearching) return "No matching items.";
  return options.view === "inbox" ? "Inbox is clear." : "Nothing here yet.";
}

function WorkbenchRow(props: {
  readonly item: WorkbenchItem;
  readonly selected: boolean;
  readonly searchText: string;
  readonly scopedNamespace: string | null;
  readonly onSelect: (item: WorkbenchItem) => void;
}): ReactElement {
  const { item } = props;
  const pinned = isWorkbenchItemPinned(item);
  const age = formatCompactAge(item.updatedAt);
  const subline = buildRowSubline(item, props.scopedNamespace);
  const isOpenAsk = item.kind === "thread" && item.isAsk && !item.resolved;

  return (
    <button
      type="button"
      role="tab"
      className="cw-row"
      aria-selected={props.selected}
      data-unread={item.unread ? "" : undefined}
      data-pinned={pinned ? "" : undefined}
      title={item.title}
      onClick={() => props.onSelect(item)}
    >
      <span className="cw-row-top">
        <span
          className="ic"
          data-tone={isOpenAsk ? "ask" : undefined}
          aria-hidden="true"
        >
          <RowTypeIcon item={item} />
        </span>
        <span className="cw-row-t">{item.title}</span>
        <span className="cw-row-end">
          {age && <span className="cw-row-age">{age}</span>}
          {pinned && (
            <Pin size={11} className="cw-pin-ic" aria-label="Pinned" />
          )}
          {item.unread && <span className="cw-dot" aria-hidden="true" />}
        </span>
      </span>
      {subline && (
        <span className="cw-row-sub">
          <HighlightedInline text={subline} query={props.searchText} />
        </span>
      )}
    </button>
  );
}

function renderListItems(props: {
  readonly items: readonly WorkbenchItem[];
  readonly selectedKey: string | null;
  readonly showSections: boolean;
  readonly searchText: string;
  readonly scopedNamespace: string | null;
  readonly onSelectItem: (item: WorkbenchItem) => void;
}): ReactElement {
  if (!props.showSections) {
    return (
      <>
        {props.items.map((item) => (
          <WorkbenchRow
            key={item.key}
            item={item}
            selected={item.key === props.selectedKey}
            searchText={props.searchText}
            scopedNamespace={props.scopedNamespace}
            onSelect={props.onSelectItem}
          />
        ))}
      </>
    );
  }

  const pinnedItems = props.items.filter(isWorkbenchItemPinned);
  const recentItems = props.items.filter(
    (item) => !isWorkbenchItemPinned(item),
  );

  return (
    <>
      <div className="cw-sec">Pinned</div>
      {pinnedItems.map((item) => (
        <WorkbenchRow
          key={item.key}
          item={item}
          selected={item.key === props.selectedKey}
          searchText={props.searchText}
          scopedNamespace={props.scopedNamespace}
          onSelect={props.onSelectItem}
        />
      ))}
      {recentItems.length > 0 && (
        <>
          <div className="cw-sec">Recent</div>
          {recentItems.map((item) => (
            <WorkbenchRow
              key={item.key}
              item={item}
              selected={item.key === props.selectedKey}
              searchText={props.searchText}
              scopedNamespace={props.scopedNamespace}
              onSelect={props.onSelectItem}
            />
          ))}
        </>
      )}
    </>
  );
}

export function WorkbenchList(props: WorkbenchListProps): ReactElement {
  const listRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    const box = listRef.current;
    if (!box || !props.selectedKey) return;
    const active = box.querySelector('[aria-selected="true"]');
    if (active instanceof HTMLElement) {
      active.scrollIntoView({ block: "nearest" });
    }
  }, [props.selectedKey]);

  const label = props.effectiveView === "inbox" ? "Inbox" : "All";
  const showSections =
    props.effectiveView === "everything" &&
    !props.isSearching &&
    props.items.some(isWorkbenchItemPinned);

  return (
    <nav className="cw-list" aria-label="Workbench list">
      <div className="cw-seg-strip">
        <WorkbenchScopeToggle
          effectiveView={props.effectiveView}
          inboxCount={props.inboxCount}
          onChangeView={props.onChangeView}
        />
      </div>

      {props.items.length > 0 ? (
        <div
          ref={listRef}
          role="tablist"
          aria-orientation="vertical"
          aria-label={label}
        >
          {renderListItems({
            items: props.items,
            selectedKey: props.selectedKey,
            showSections,
            searchText: props.searchText,
            scopedNamespace: props.scopedNamespace,
            onSelectItem: (item) => props.onSelectItem(item, true),
          })}
        </div>
      ) : (
        <div className="cw-empty">
          {resolveEmptyMessage({
            unknownNamespace: props.unknownNamespace,
            isSearching: props.isSearching,
            view: props.effectiveView,
          })}
        </div>
      )}
    </nav>
  );
}
