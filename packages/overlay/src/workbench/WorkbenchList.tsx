/**
 * The Workbench list column: titled sections of two-line rows with unread, pin,
 * and resolved marks, plus the floating pill for unread rows that arrived below.
 */
import type { ReactElement } from "react";
import { Fragment, useRef } from "react";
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
import { HighlightedText } from "../components/OverlayControls.tsx";
import { useListFlip } from "../hooks/surfaceMotion.ts";
import {
  useIncomingRowMotion,
  useListSelectionSync,
} from "../hooks/useWorkbenchLifecycle.ts";
import { useWorkbenchContext } from "./useCommandSheet.ts";
import { VIEWS } from "./WorkbenchHeader.tsx";
import {
  isDuplicateText,
  stripLeadingTitle,
  summarizeLine,
  type WorkbenchItem,
} from "./workbenchModel.ts";
import { keepSearchFocus } from "./workbenchNav.ts";
import { ListRow, RowList } from "./WorkbenchRow.tsx";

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

function WorkbenchRow(props: {
  readonly item: WorkbenchItem;
  readonly selected: boolean;
  readonly incoming: boolean;
}): ReactElement {
  const { item, incoming } = props;
  const { model, handlers } = useWorkbenchContext();
  const { searchText, activeNamespace } = model.data.parsedQuery;
  const rowRef = useRef<HTMLButtonElement | null>(null);
  useIncomingRowMotion(rowRef, incoming);
  const isResolved = item.kind === "thread" && item.resolved;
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
  const listRef = useRef<HTMLDivElement | null>(null);
  const pillRef = useRef<HTMLButtonElement | null>(null);
  const incomingCount = inboxOrder.deferredUnreadCount;
  const listKey = `${state.view}:${isFiltered ? 1 : 0}`;

  useListFlip(
    listRef,
    `${listKey}:${searchText}:${activeNamespace ?? ""}`,
    visibleItems.map((item) => item.key).join("\0"),
  );
  useListSelectionSync({
    listRef,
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
      ref={inboxOrder.onListMount}
      className="cw-list ov-scroll"
      aria-label="Workbench list"
      onScroll={(ev) => inboxOrder.onListScrollTop(ev.currentTarget.scrollTop)}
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
