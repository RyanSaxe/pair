/**
 * Left list column of the Split Command Workbench on `--card`: portrait-phone
 * `[Inbox N | All]` scope strip, subtle `Pinned` / `Recent` section dividers
 * in `All` view, and crisp 2-line Linear-grade rows with distinct semantic
 * icons, compact relative timestamps, pin indicator, unread dot, and quiet
 * metadata/preview line with `<mark>` search highlights.
 */
import type { ReactElement } from "react";
import { Fragment, useEffect, useRef } from "react";
import {
  Bell,
  Check,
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
  groupWorkbenchListSections,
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
  readonly stickyKeys?: ReadonlySet<string>;
  readonly onChangeView: (next: WorkbenchView) => void;
  readonly onSelectItem: (item: WorkbenchItem, fromPointer: boolean) => void;
  readonly onActivateItem?: (item: WorkbenchItem) => void;
}

function RowTypeIcon(props: { readonly item: WorkbenchItem }): ReactElement {
  const { item } = props;
  if (item.kind === "page") return <FileText size={14} />;
  if (item.kind === "note") return <StickyNote size={14} />;
  if (item.kind === "notification") {
    return item.typeLabel === "Proposal" ? (
      <GitPullRequest size={14} />
    ) : (
      <Bell size={14} />
    );
  }
  return item.typeLabel === "Ask" ? (
    <CircleHelp size={14} />
  ) : (
    <MessageSquare size={14} />
  );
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

function WorkbenchRowEnd(props: {
  readonly age: string;
  readonly isResolved: boolean;
  readonly pinned: boolean;
  readonly unread: boolean;
}): ReactElement {
  return (
    <span className="cw-row-end">
      {props.age && <span className="cw-row-age">{props.age}</span>}
      {props.isResolved && (
        <Check size={11} className="cw-resolved-ic" aria-label="Resolved" />
      )}
      {props.pinned && (
        <Pin size={11} className="cw-pin-ic" aria-label="Pinned" />
      )}
      {props.unread && <span className="cw-dot" aria-hidden="true" />}
    </span>
  );
}

function WorkbenchRow(props: {
  readonly item: WorkbenchItem;
  readonly selected: boolean;
  readonly searchText: string;
  readonly scopedNamespace: string | null;
  readonly onSelect: (item: WorkbenchItem) => void;
  readonly onActivate?: (item: WorkbenchItem) => void;
}): ReactElement {
  const { item } = props;
  const pinned = isWorkbenchItemPinned(item);
  const age = formatCompactAge(item.updatedAt);
  const subline = buildRowSubline(item, props.scopedNamespace);
  const isOpenAsk = item.kind === "thread" && item.isAsk && !item.resolved;
  const isResolved = item.kind === "thread" && item.resolved;

  return (
    <button
      type="button"
      role="tab"
      className="cw-row"
      aria-selected={props.selected}
      data-unread={item.unread ? "" : undefined}
      data-pinned={pinned ? "" : undefined}
      data-resolved={isResolved ? "" : undefined}
      title={item.title}
      onClick={() => props.onSelect(item)}
      onDoubleClick={
        props.onActivate ? () => props.onActivate?.(item) : undefined
      }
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
        <WorkbenchRowEnd
          age={age}
          isResolved={isResolved}
          pinned={pinned}
          unread={item.unread}
        />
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
  readonly effectiveView: WorkbenchView;
  readonly isSearching: boolean;
  readonly searchText: string;
  readonly scopedNamespace: string | null;
  readonly stickyKeys?: ReadonlySet<string>;
  readonly onSelectItem: (item: WorkbenchItem) => void;
  readonly onActivateItem?: (item: WorkbenchItem) => void;
}): ReactElement {
  const sections = groupWorkbenchListSections(props.items, {
    view: props.effectiveView,
    isSearching: props.isSearching,
    stickyKeys: props.stickyKeys,
  });

  return (
    <>
      {sections.map((section) => (
        <Fragment key={section.title ?? "__all__"}>
          {section.title && <div className="cw-sec">{section.title}</div>}
          {section.items.map((item) => (
            <WorkbenchRow
              key={item.key}
              item={item}
              selected={item.key === props.selectedKey}
              searchText={props.searchText}
              scopedNamespace={props.scopedNamespace}
              onSelect={props.onSelectItem}
              onActivate={props.onActivateItem}
            />
          ))}
        </Fragment>
      ))}
    </>
  );
}

export function WorkbenchList(props: WorkbenchListProps): ReactElement {
  const listRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    const box = listRef.current;
    if (!box || !props.selectedKey) return;
    const active = box.querySelector('[aria-selected="true"]');
    if (!(active instanceof HTMLElement)) return;
    active.scrollIntoView({ block: "nearest" });
    const root = box.getRootNode();
    const focused =
      root instanceof ShadowRoot || root instanceof Document
        ? root.activeElement
        : null;
    if (
      focused instanceof HTMLElement &&
      focused !== active &&
      box.contains(focused)
    ) {
      active.focus({ preventScroll: true });
    }
  }, [props.selectedKey]);

  const label = props.effectiveView === "inbox" ? "Inbox" : "All";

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
            effectiveView: props.effectiveView,
            isSearching: props.isSearching,
            searchText: props.searchText,
            scopedNamespace: props.scopedNamespace,
            stickyKeys: props.stickyKeys,
            onSelectItem: (item) => props.onSelectItem(item, true),
            onActivateItem: props.onActivateItem,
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
