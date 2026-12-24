/**
 * Left list column of the Split Command Workbench on `--card`: section
 * dividers, 2-line semantic rows with icons, compact relative timestamps, pin
 * & unread markers, search highlights, and the floating `↑ N new unread` pill.
 * Pure UI — zero `useEffect` / `useLayoutEffect`.
 */
import type { ReactElement } from "react";
import { Fragment, useRef } from "react";
import {
  ArrowUp,
  Bell,
  Check,
  CircleHelp,
  FileText,
  GitPullRequest,
  MessageSquare,
  Pin,
  StickyNote,
} from "lucide-react";
import { HighlightedText } from "../components/OverlayControls.tsx";
import { useListFlip } from "../hooks/surfaceMotion.ts";
import {
  useIncomingRowMotion,
  useListSelectionSync,
} from "../hooks/useWorkbenchLifecycle.ts";
import { isCoarsePointer } from "../viewport.ts";
import { useWorkbenchContext } from "./useCommandSheet.ts";
import {
  formatCompactAge,
  isDuplicateText,
  isWorkbenchItemPinned,
  stripLeadingTitle,
  summarizeLine,
  type WorkbenchItem,
  type WorkbenchView,
} from "./workbenchModel.ts";
import { isPhoneViewport } from "./workbenchNav.ts";

const VIEW_LABELS: Readonly<Record<WorkbenchView, string>> = {
  inbox: "Inbox",
  waiting: "Waiting on agent",
  hubs: "Hubs",
  search: "Search",
};

const preventRowMouseFocus = (ev: { preventDefault: () => void }): void => {
  if (!isCoarsePointer()) ev.preventDefault();
};

function pickDistinctPreview(
  candidates: readonly (string | null | undefined)[],
  title: string,
): string {
  for (const raw of candidates) {
    if (!raw) continue;
    const line = summarizeLine(stripLeadingTitle(raw, title), "");
    if (!isDuplicateText(line, title)) return line;
  }
  return "";
}

function shouldShowNamespace(
  namespace: string,
  scopedNamespace: string | null,
): boolean {
  if (!namespace || namespace === "default") return false;
  return (
    !scopedNamespace ||
    namespace.toLowerCase() !== scopedNamespace.toLowerCase()
  );
}

function previewCandidatesForItem(
  item: WorkbenchItem,
): readonly (string | null | undefined)[] {
  if (item.kind === "thread") {
    const latest =
      item.messages.length > 1 ? item.messages.at(-1)?.text : undefined;
    const opts =
      item.options.length > 0
        ? item.options.map((o) => o.label).join(" · ")
        : undefined;
    return [
      latest,
      item.messages[0]?.text,
      item.anchorQuote,
      opts,
      item.targetTitle,
    ];
  }
  if (item.kind === "note") return [item.anchorQuote, item.note.text];
  if (item.kind === "notification") return [item.notification.summary];
  return item.snippet.includes("[")
    ? [item.snippet, item.subtitle]
    : [item.subtitle, item.snippet];
}

function buildRowSubline(
  item: WorkbenchItem,
  scopedNamespace: string | null,
): string {
  const preview = pickDistinctPreview(
    previewCandidatesForItem(item),
    item.title,
  );
  const parts: string[] = [item.typeLabel];
  if (
    shouldShowNamespace(item.namespace, scopedNamespace) &&
    !isDuplicateText(item.namespace, item.typeLabel)
  ) {
    parts.push(item.namespace);
  }
  if (
    preview &&
    !isDuplicateText(preview, item.namespace) &&
    !isDuplicateText(preview, item.typeLabel)
  ) {
    parts.push(preview);
  }
  return parts.join(" · ");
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

function resolveEmptyMessage(options: {
  readonly unknownNamespace: string | null;
  readonly isSearching: boolean;
  readonly view: WorkbenchView;
}): string {
  if (options.unknownNamespace) {
    return `No namespace “${options.unknownNamespace}”.`;
  }
  if (options.isSearching) return "No matching results.";
  if (options.view === "inbox") return "Inbox is clear.";
  if (options.view === "waiting") return "Nothing waiting on agent.";
  return "Nothing here yet.";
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

function deriveRowFlags(item: WorkbenchItem) {
  return {
    pinned: isWorkbenchItemPinned(item),
    isOpenAsk: item.kind === "thread" && item.isAsk && !item.resolved,
    isResolved: item.kind === "thread" && item.resolved,
  };
}

function WorkbenchRow(props: {
  readonly item: WorkbenchItem;
  readonly selected: boolean;
  readonly incoming: boolean;
  readonly searchText: string;
  readonly scopedNamespace: string | null;
  readonly onSelect: (item: WorkbenchItem) => void;
  readonly onActivate: (item: WorkbenchItem) => void;
}): ReactElement {
  const { item, incoming } = props;
  const rowRef = useRef<HTMLButtonElement | null>(null);
  useIncomingRowMotion(rowRef, incoming);

  const { pinned, isOpenAsk, isResolved } = deriveRowFlags(item);
  const age = formatCompactAge(item.updatedAt);
  const subline = buildRowSubline(item, props.scopedNamespace);

  return (
    <button
      ref={rowRef}
      type="button"
      role="tab"
      className="cw-row"
      aria-selected={props.selected}
      data-flip-key={item.key}
      data-unread={item.unread ? "" : undefined}
      data-incoming={incoming ? "true" : undefined}
      data-pinned={pinned ? "" : undefined}
      data-resolved={isResolved ? "" : undefined}
      title={item.title}
      onMouseDown={preventRowMouseFocus}
      onClick={() => props.onSelect(item)}
      onDoubleClick={() => props.onActivate(item)}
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
      {subline && (
        <span className="cw-row-bottom">
          <span className="cw-row-sub">
            <HighlightedText text={subline} query={props.searchText} />
          </span>
        </span>
      )}
    </button>
  );
}

export function WorkbenchList(): ReactElement {
  const { props, model, handlers, active } = useWorkbenchContext();
  const { state, data, inboxOrder, visibleItems } = model;
  const { workbenchStore: store } = props;
  const listRef = useRef<HTMLDivElement | null>(null);
  const pillRef = useRef<HTMLButtonElement | null>(null);
  const incomingCount = inboxOrder.deferredUnreadCount;
  const scrollKey = active.selectedKey
    ? `${state.view}:${model.isFiltered ? 1 : 0}:${active.selectedKey}`
    : null;
  const flipEpoch = `${state.view}:${model.isFiltered ? 1 : 0}:${data.parsedQuery.searchText}:${data.parsedQuery.activeNamespace ?? ""}`;
  const flipOrder = visibleItems.map((item) => item.key).join("\0");

  useListFlip(listRef, flipEpoch, flipOrder);
  useListSelectionSync({
    listRef,
    scrollKey,
    pillRef,
    incomingCount,
    incomingPulseSeq: inboxOrder.pillPulseSeq,
  });

  const handleSelectRow = (item: WorkbenchItem): void => {
    store.dispatch({
      type: "select_item",
      key: item.key,
      mobileDetail: isPhoneViewport(),
    });
    handlers.markItemRead(item);
    if (!isPhoneViewport()) handlers.focusSearchNow();
  };

  return (
    <nav
      ref={inboxOrder.onListMount}
      className="cw-list"
      aria-label="Workbench list"
      onScroll={(ev) => inboxOrder.onListScrollTop(ev.currentTarget.scrollTop)}
    >
      <div className="cw-incoming-anchor" aria-live="polite">
        <button
          ref={pillRef}
          type="button"
          className="cw-incoming-pill"
          data-visible={incomingCount > 0 ? "true" : undefined}
          tabIndex={incomingCount > 0 ? 0 : -1}
          aria-hidden={incomingCount <= 0}
          onMouseDown={preventRowMouseFocus}
          onClick={inboxOrder.onRevealIncoming}
        >
          <ArrowUp size={12} aria-hidden="true" />
          <span>{incomingCount} new unread</span>
        </button>
      </div>
      {visibleItems.length > 0 ? (
        <div
          ref={listRef}
          role="tablist"
          aria-orientation="vertical"
          aria-label={VIEW_LABELS[state.view]}
        >
          {inboxOrder.sections.map((section) => (
            <Fragment key={section.title ?? "__all__"}>
              {section.title && <div className="cw-sec">{section.title}</div>}
              {section.items.map((item) => (
                <WorkbenchRow
                  key={item.key}
                  item={item}
                  selected={item.key === active.selectedKey}
                  incoming={inboxOrder.incomingAnimKeys.has(item.key)}
                  searchText={data.parsedQuery.searchText}
                  scopedNamespace={data.parsedQuery.activeNamespace}
                  onSelect={handleSelectRow}
                  onActivate={handlers.activateItem}
                />
              ))}
            </Fragment>
          ))}
        </div>
      ) : (
        <div className="cw-empty">
          {resolveEmptyMessage({
            unknownNamespace: data.parsedQuery.unknownNamespace,
            isSearching: model.isFiltered,
            view: state.view,
          })}
        </div>
      )}
    </nav>
  );
}
