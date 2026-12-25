/**
 * "Comments on this page" jump drawer: current-route comments in document
 * order with search filtering and keyboard navigation.
 */
import {
  type CSSProperties,
  type KeyboardEvent,
  type ReactElement,
  type RefObject,
  useMemo,
  useRef,
  useState,
} from "react";
import { MessageSquare, Search, Sparkles } from "lucide-react";
import { useFinePointerFocus } from "../hooks/usePinLifecycle.ts";
import { useDockAnchoredSurface } from "../hooks/surfaceInteraction.ts";
import { useHandlerRef } from "../hooks/useSurfaceLifecycle.ts";
import { useOverlayContext } from "../OverlayContext.tsx";
import {
  activeThreadStatus,
  resolveVisibleStatusText,
} from "../store/optimisticFeedback.ts";
import {
  collectPageComments,
  filterPageComments,
  type PageCommentEntry,
} from "../pins/pinEngine.ts";
import { useSurfaceMode, type SurfaceMode } from "../viewport.ts";
import { HighlightedText } from "./OverlayControls.tsx";
import {
  dockPanelFocus,
  OverlaySurface,
  SurfaceHeader,
} from "./OverlaySurface.tsx";

function RowSnippet(props: {
  readonly activeStatus?: string;
  readonly snippet: string;
  readonly query: string;
}): ReactElement {
  return (
    <>
      {props.activeStatus && (
        <>
          <span className="working">{props.activeStatus}</span>
          {" · "}
        </>
      )}
      <HighlightedText text={props.snippet} query={props.query} />
    </>
  );
}

function CommentDrawerRow(props: {
  readonly entry: PageCommentEntry;
  readonly activeStatus?: string;
  readonly query: string;
  readonly selected: boolean;
  readonly active: boolean;
  readonly onSelect: () => void;
  readonly onFocusRow: () => void;
}): ReactElement {
  const { entry, activeStatus, selected, active } = props;
  const isGeneral = entry.anchorKind === "page";
  const unreadDot = entry.isUnread && (
    <span className="cd-unread-dot ov-fixed" aria-label="Unread reply" />
  );
  const cls = [
    "cd-row ov-block ov-fg",
    isGeneral ? "is-general" : "",
    selected ? "is-sel" : "",
    active ? "is-cur" : "",
    entry.isUnread ? "is-unread" : "",
  ]
    .filter(Boolean)
    .join(" ");
  return (
    <li>
      <button
        type="button"
        className={cls}
        data-comment-id={entry.id}
        data-kind={entry.anchorKind}
        data-status={entry.status}
        aria-current={active ? "true" : undefined}
        onMouseEnter={props.onFocusRow}
        onFocus={props.onFocusRow}
        onClick={props.onSelect}
      >
        <span className="cd-glyph ov-glyph" data-variant={entry.variant}>
          {entry.itemType === "thread" ? (
            <Sparkles size={13} aria-hidden="true" />
          ) : (
            <MessageSquare size={13} aria-hidden="true" />
          )}
        </span>
        {isGeneral ? (
          <span className="cd-general-body ov-split ov-fill ov-gap-8">
            <span className="cd-general-text ov-clamp ov-fill ov-fg-2">
              <RowSnippet
                activeStatus={activeStatus}
                snippet={entry.snippet}
                query={props.query}
              />
            </span>
            {unreadDot}
          </span>
        ) : (
          <span className="ov-col ov-fill ov-gap-2">
            <span className="ov-split ov-min0 ov-gap-8">
              <span className="cd-label ov-truncate ov-fill ov-fg">
                <HighlightedText text={entry.label} query={props.query} />
              </span>
              {unreadDot}
            </span>
            <span className="cd-snippet ov-clamp ov-fg-2">
              <RowSnippet
                activeStatus={activeStatus}
                snippet={entry.snippet}
                query={props.query}
              />
            </span>
          </span>
        )}
      </button>
    </li>
  );
}

function CommentsDrawerList(props: {
  readonly entries: readonly PageCommentEntry[];
  readonly activeStatuses: ReadonlyMap<string, string>;
  readonly query: string;
  readonly sectioned: boolean;
  readonly clampedIndex: number;
  readonly activeId: string | null;
  readonly onFocusRow: (index: number) => void;
  readonly onSelect: (entry: PageCommentEntry) => void;
}): ReactElement {
  const { entries } = props;
  const firstInlineIdx = entries.findIndex((e) => e.anchorKind !== "page");
  const renderRow = (entry: PageCommentEntry, idx: number): ReactElement => (
    <CommentDrawerRow
      key={entry.id}
      entry={entry}
      activeStatus={props.activeStatuses.get(entry.id)}
      query={props.query}
      selected={idx === props.clampedIndex}
      active={props.activeId === entry.id}
      onFocusRow={() => props.onFocusRow(idx)}
      onSelect={() => props.onSelect(entry)}
    />
  );
  if (!props.sectioned || firstInlineIdx <= 0) {
    return (
      <ul className="cd-list ov-col ov-scroll ov-gap-2">
        {entries.map(renderRow)}
      </ul>
    );
  }
  return (
    <ul className="cd-list ov-col ov-scroll ov-gap-2">
      <li className="cd-sec-label ov-fg-3" aria-hidden="true">
        General
      </li>
      {entries.slice(0, firstInlineIdx).map(renderRow)}
      <li className="cd-sec-div" aria-hidden="true" />
      <li className="cd-sec-label ov-fg-3" aria-hidden="true">
        Inline
      </li>
      {entries
        .slice(firstInlineIdx)
        .map((e, i) => renderRow(e, firstInlineIdx + i))}
    </ul>
  );
}

function CommentsDrawerFilter(props: {
  readonly inputRef: RefObject<HTMLInputElement | null>;
  readonly query: string;
  readonly totalCount: number;
  readonly matchCount: number;
  readonly headingText: string;
  readonly surfaceMode: SurfaceMode;
  readonly onQueryChange: (next: string) => void;
  readonly onClear: () => void;
}): ReactElement {
  const hasQuery = props.query.trim().length > 0;
  const placeholder =
    props.totalCount > 0
      ? `Filter ${props.totalCount} ${props.totalCount === 1 ? "comment" : "comments"}…`
      : props.headingText;
  let countLabel: string | null = null;
  if (hasQuery) countLabel = `${props.matchCount} / ${props.totalCount}`;
  else if (props.totalCount > 0) countLabel = `${props.totalCount}`;
  return (
    <div className="cd-hd-filter ov-row ov-fill">
      <Search size={14} className="ov-fixed ov-fg-3" aria-hidden="true" />
      <input
        ref={props.inputRef}
        type="text"
        className="cd-hd-filter-in ov-fill ov-fg"
        style={
          props.surfaceMode === "sheet" ? { touchAction: "pan-x" } : undefined
        }
        value={props.query}
        placeholder={placeholder}
        aria-label="Filter comments on this page"
        autoComplete="off"
        spellCheck={false}
        onChange={(ev) => props.onQueryChange(ev.currentTarget.value)}
      />
      {countLabel && (
        <span className="cd-count ov-glyph ov-num ov-nowrap ov-fg-2">
          {countLabel}
        </span>
      )}
      {props.query.length > 0 && (
        <button
          type="button"
          className="cd-hd-clear ov-fixed ov-fg-3"
          aria-label="Clear comment filter"
          onClick={props.onClear}
        >
          Clear
        </button>
      )}
      <span className="cd-hd-div ov-fixed" aria-hidden="true" />
    </div>
  );
}

const applyLockedHeight = (
  style: CSSProperties | undefined,
  lockedHeight: number | null,
): CSSProperties | undefined =>
  lockedHeight === null || style?.height !== undefined
    ? style
    : { ...style, height: `${lockedHeight}px` };

function resolveNavDelta(event: KeyboardEvent): 1 | -1 | 0 {
  const ctrlKey =
    event.ctrlKey && !event.metaKey ? event.key.toLowerCase() : "";
  if (event.key === "ArrowDown" || ctrlKey === "j") return 1;
  return event.key === "ArrowUp" || ctrlKey === "k" ? -1 : 0;
}

function nextRowIndex(cur: number, delta: 1 | -1, total: number): number {
  if (total <= 0) return -1;
  if (cur < 0) return delta > 0 ? 0 : total - 1;
  return (cur + delta + total) % total;
}

function EmptyList(props: {
  readonly query: string;
  readonly onClear: () => void;
}): ReactElement {
  return (
    <div className="cd-empty ov-row ov-fg-2 ov-gap-8">
      {props.query ? (
        <>
          <span>No comments match &ldquo;{props.query}&rdquo;.</span>
          <button
            type="button"
            className="cd-empty-clear ov-fg"
            onClick={props.onClear}
          >
            Clear filter
          </button>
        </>
      ) : (
        "No comments yet."
      )}
    </div>
  );
}

/** Comments of the current route, narrowed to a pin group when one is open. */
function useDrawerEntries(filterIds: readonly string[] | undefined) {
  const { config, currentRoute, routeComments, state } = useOverlayContext();
  const { unreadThreadIds } = state;
  const { notes, threads } = routeComments;
  const { artifactId } = config;
  return useMemo(() => {
    const all = collectPageComments({
      notes,
      threads,
      unreadThreadIds,
      currentRoute,
      artifactId,
    });
    return filterIds?.length
      ? all.filter((entry) => filterIds.includes(entry.id))
      : all;
  }, [notes, threads, unreadThreadIds, currentRoute, artifactId, filterIds]);
}

export function CommentsDrawer(props: {
  readonly filterIds?: readonly string[];
}): ReactElement {
  const ctx = useOverlayContext();
  const { actions, commands, dockSlot, dockFolded, state, store } = ctx;
  const surfaceMode = useSurfaceMode();
  const dialogRef = useRef<HTMLDialogElement | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const [rawQuery, setRawQuery] = useState("");
  const [lockedHeight, setLockedHeight] = useState<number | null>(null);
  const [selectedIndex, setSelectedIndex] = useState(0);
  const query = rawQuery.trim();
  const isGroup = Boolean(props.filterIds?.length);

  const { feedback } = state;
  const baseEntries = useDrawerEntries(props.filterIds);
  const activeStatuses = useMemo(() => {
    const map = new Map<string, string>();
    for (const thread of feedback.threads) {
      if (thread.resolved) continue;
      const raw = activeThreadStatus(
        { kind: "thread", thread },
        feedback.status,
        { artifactId: feedback.artifactId, runs: feedback.runs },
      );
      const visible = resolveVisibleStatusText(thread.messages, raw);
      if (visible && visible !== "Sent to agent") map.set(thread.id, visible);
    }
    return map;
  }, [feedback]);
  const entries = useMemo(
    () => (query ? filterPageComments(baseEntries, query) : baseEntries),
    [baseEntries, query],
  );
  const clampedIndex = Math.min(selectedIndex, entries.length - 1);
  const panel = useDockAnchoredSurface({
    surfaceKey: "comments",
    dialogRef,
    dockSlot,
    dockFolded,
    defaultWidth: 348,
    maxHeightCap: 440,
    openBottomClearPx: 68,
    clampTag: String(baseEntries.length),
    onClose: actions.closeSurface,
  });

  const changeQuery = (next: string): void => {
    if (!next.trim()) {
      setLockedHeight(null);
    } else if (lockedHeight === null && dialogRef.current) {
      const h = Math.round(dialogRef.current.getBoundingClientRect().height);
      if (h > 0) setLockedHeight(h);
    }
    setRawQuery(next);
    setSelectedIndex(0);
  };
  const clearQuery = (): void => {
    changeQuery("");
    inputRef.current?.focus({ preventScroll: true });
  };
  const handleEscape = (): boolean => {
    if (rawQuery.length > 0) clearQuery();
    else actions.closeSurface();
    return true;
  };
  useFinePointerFocus(inputRef);
  useHandlerRef(ctx.sheetEscapeRef, handleEscape);

  const jumpTo = (entry: PageCommentEntry): void => {
    store.patch({ popoverError: null });
    commands.smoothJumpToFeedbackItem(
      entry.itemType,
      entry.id,
      query || undefined,
    );
  };
  const moveSelection = (delta: 1 | -1): void => {
    const next = nextRowIndex(clampedIndex, delta, entries.length);
    const target = entries[next];
    if (!target) return;
    setSelectedIndex(next);
    dialogRef.current
      ?.querySelector(`[data-comment-id="${CSS.escape(target.id)}"]`)
      ?.scrollIntoView({ block: "nearest" });
  };
  const handleKeyDown = (event: KeyboardEvent<HTMLDialogElement>): void => {
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      handleEscape();
      return;
    }
    const delta = resolveNavDelta(event);
    const target = entries[clampedIndex];
    if (delta !== 0) {
      event.preventDefault();
      moveSelection(delta);
    } else if (event.key === "Enter" && target) {
      event.preventDefault();
      jumpTo(target);
    }
  };

  const headingText = isGroup ? "Comments" : "Comments on this page";
  return (
    <OverlaySurface
      dialogRef={dialogRef}
      className="comments-drawer"
      stageClassName="cd-scrim"
      stageZIndex="var(--z-panel, 2147483024)"
      placement="sheet-bottom"
      scrim="sheet"
      stageBottomClear={panel.bottomClear}
      floatingStyle={applyLockedHeight(panel.floatingStyle, lockedHeight)}
      floatingBaseTranslate={panel.floatingBaseTranslate}
      sheetStyle={applyLockedHeight(panel.interaction.sheetStyle, lockedHeight)}
      interaction={panel.interaction}
      dialogAttrs={query ? { "data-filtering": "true" } : undefined}
      ariaLabel={headingText}
      modalFocus={{
        ...dockPanelFocus("comments", surfaceMode),
        focusContainer: false,
      }}
      onDismiss={actions.closeSurface}
      onKeyDown={handleKeyDown}
    >
      <SurfaceHeader
        closeLabel="Close page comments"
        closeClassName="cd-close"
        onClose={actions.closeSurface}
      >
        <CommentsDrawerFilter
          inputRef={inputRef}
          query={rawQuery}
          totalCount={baseEntries.length}
          matchCount={entries.length}
          headingText={headingText}
          surfaceMode={surfaceMode}
          onQueryChange={changeQuery}
          onClear={clearQuery}
        />
      </SurfaceHeader>
      {entries.length === 0 ? (
        <EmptyList query={query} onClear={clearQuery} />
      ) : (
        <CommentsDrawerList
          entries={entries}
          activeStatuses={activeStatuses}
          query={query}
          sectioned={!isGroup && !query}
          clampedIndex={clampedIndex}
          activeId={state.surfaceFlags.activeId}
          onFocusRow={setSelectedIndex}
          onSelect={jumpTo}
        />
      )}
    </OverlaySurface>
  );
}
