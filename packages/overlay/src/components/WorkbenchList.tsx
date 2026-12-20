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
  type WorkbenchListSection,
  type WorkbenchView,
} from "../hooks/workbenchTypes.ts";
import { parseSnippetHighlights } from "../state/search.ts";
import { isCoarsePointer } from "../viewport.ts";
import { type RowDestinationContext } from "./commandSheetHelpers.ts";
import { WorkbenchScopeToggle } from "./WorkbenchSearchBar.tsx";

export interface WorkbenchListProps {
  readonly items: readonly WorkbenchItem[];
  readonly sections?: readonly WorkbenchListSection[];
  readonly selectedKey: string | null;
  readonly effectiveView: WorkbenchView;
  readonly isSearching: boolean;
  readonly searchText: string;
  readonly scopedNamespace: string | null;
  readonly unknownNamespace: string | null;
  readonly inboxCount: number;
  readonly stickyKeys?: ReadonlySet<string>;
  readonly artifactId?: string;
  readonly currentRoute?: string;
  readonly scopeLabel?: string;
  readonly revisionLabel?: string;
  readonly currentRevision?: number;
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
  if (options.isSearching) return "No matching results.";
  return options.view === "inbox" ? "Inbox is clear." : "Nothing here yet.";
}

function preventRowMouseFocus(ev: { preventDefault: () => void }): void {
  if (!isCoarsePointer()) ev.preventDefault();
}

function WorkbenchRowEnd(props: {
  readonly age: string;
  readonly isResolved: boolean;
  readonly pinned: boolean;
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
    </span>
  );
}

function WorkbenchRowBottom(props: {
  readonly subline: string;
  readonly searchText: string;
}): ReactElement | null {
  if (!props.subline) return null;
  return (
    <span className="cw-row-bottom">
      <span className="cw-row-sub">
        <HighlightedInline text={props.subline} query={props.searchText} />
      </span>
    </span>
  );
}

function deriveRowFlags(item: WorkbenchItem): {
  pinned: boolean;
  isOpenAsk: boolean;
  isResolved: boolean;
} {
  return {
    pinned: isWorkbenchItemPinned(item),
    isOpenAsk: item.kind === "thread" && item.isAsk && !item.resolved,
    isResolved: item.kind === "thread" && item.resolved,
  };
}

function WorkbenchRow(props: {
  readonly item: WorkbenchItem;
  readonly selected: boolean;
  readonly searchText: string;
  readonly scopedNamespace: string | null;
  readonly destinationCtx: RowDestinationContext | null;
  readonly onSelect: (item: WorkbenchItem) => void;
  readonly onActivate?: (item: WorkbenchItem) => void;
}): ReactElement {
  const { item, onActivate } = props;
  const { pinned, isOpenAsk, isResolved } = deriveRowFlags(item);
  const age = formatCompactAge(item.updatedAt);
  const subline = buildRowSubline(item, props.scopedNamespace);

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
      onMouseDown={preventRowMouseFocus}
      onClick={() => props.onSelect(item)}
      onDoubleClick={onActivate ? () => onActivate(item) : undefined}
    >
      <span className="cw-row-top">
        <span className="cw-unread-gutter" aria-hidden="true">
          {item.unread && <span className="cw-dot" />}
        </span>
        <span
          className="ic"
          data-tone={isOpenAsk ? "ask" : undefined}
          aria-hidden="true"
        >
          <RowTypeIcon item={item} />
        </span>
        <span className="cw-row-t">{item.title}</span>
        <WorkbenchRowEnd age={age} isResolved={isResolved} pinned={pinned} />
      </span>
      <WorkbenchRowBottom subline={subline} searchText={props.searchText} />
    </button>
  );
}

function buildDestinationContext(
  props: Pick<
    WorkbenchListProps,
    "artifactId" | "currentRoute" | "revisionLabel" | "currentRevision"
  >,
): RowDestinationContext | null {
  if (!props.artifactId || !props.currentRoute) return null;
  return {
    artifactId: props.artifactId,
    currentRoute: props.currentRoute,
    revisionLabel: props.revisionLabel,
    currentRevision: props.currentRevision,
  };
}

function renderListItems(props: {
  readonly items: readonly WorkbenchItem[];
  readonly sections?: readonly WorkbenchListSection[];
  readonly selectedKey: string | null;
  readonly effectiveView: WorkbenchView;
  readonly isSearching: boolean;
  readonly searchText: string;
  readonly scopedNamespace: string | null;
  readonly stickyKeys?: ReadonlySet<string>;
  readonly destinationCtx: RowDestinationContext | null;
  readonly scopeLabel?: string;
  readonly onSelectItem: (item: WorkbenchItem) => void;
  readonly onActivateItem?: (item: WorkbenchItem) => void;
}): ReactElement {
  const sections =
    props.sections ??
    groupWorkbenchListSections(props.items, {
      view: props.effectiveView,
      isSearching: props.isSearching,
      stickyKeys: props.stickyKeys,
      distance: props.destinationCtx
        ? {
            artifactId: props.destinationCtx.artifactId,
            currentRoute: props.destinationCtx.currentRoute,
            scopeLabel: props.scopeLabel,
          }
        : undefined,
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
              destinationCtx={props.destinationCtx}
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
  const scrollKey = props.selectedKey
    ? `${props.effectiveView}:${props.isSearching ? 1 : 0}:${props.selectedKey}`
    : null;

  useEffect(() => {
    const box = listRef.current;
    if (!box || !scrollKey) return;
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
  }, [scrollKey]);

  const label = props.effectiveView === "inbox" ? "Inbox" : "All";
  const destinationCtx = buildDestinationContext(props);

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
            sections: props.sections,
            selectedKey: props.selectedKey,
            effectiveView: props.effectiveView,
            isSearching: props.isSearching,
            searchText: props.searchText,
            scopedNamespace: props.scopedNamespace,
            stickyKeys: props.stickyKeys,
            destinationCtx,
            scopeLabel: props.scopeLabel,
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
