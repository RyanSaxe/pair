/**
 * Zero-effect floating "Comments on this page" jump drawer anchored beside the
 * dock on desktop and above the bottom dock on mobile. Lists current-route
 * comments in vertical document order with search filtering and keyboard nav.
 */
import type {
  CSSProperties,
  KeyboardEvent,
  ReactElement,
  RefObject,
} from "react";
import { useCallback, useMemo, useRef, useState } from "react";
import { MessageSquare, Search, Sparkles } from "lucide-react";
import type { Note, Thread } from "@ryansaxe/pair-protocol/overlay-types";
import type { DockSlot } from "../dock/dockGeometry.ts";
import { useCommentsDrawerLifecycle } from "../hooks/useAnnotationLifecycle.ts";
import { useDockAnchoredSurface } from "../hooks/useDockLifecycle.ts";
import {
  collectPageComments,
  filterPageComments,
  type PageCommentEntry,
} from "../pins/pageComments.ts";
import { isCoarsePointer, useVisualViewportSelect } from "../viewport.ts";
import { HighlightedText } from "./OverlayControls.tsx";
import { OverlaySurface, SurfaceHeader } from "./OverlaySurface.tsx";

export interface CommentsDrawerProps {
  readonly notes: readonly Note[];
  readonly threads: readonly Thread[];
  readonly unreadThreadIds: ReadonlySet<string>;
  readonly currentRoute?: string;
  readonly artifactId?: string;
  readonly activeId: string | null;
  readonly filterIds?: readonly string[];
  readonly dockSlot: DockSlot;
  readonly dockFolded: boolean;
  readonly onJumpToItem: (
    kind: "note" | "thread",
    id: string,
    highlightQuery?: string,
  ) => void;
  readonly escapeHandlerRef?: RefObject<(() => boolean) | null>;
  readonly onClose: () => void;
}

const selectSurfaceMode = (snap: {
  readonly surfaceMode: "floating" | "sheet";
}): "floating" | "sheet" => snap.surfaceMode;

function CommentDrawerRow(props: {
  readonly entry: PageCommentEntry;
  readonly query: string;
  readonly selected: boolean;
  readonly active: boolean;
  readonly onSelect: () => void;
  readonly onFocusRow: () => void;
}): ReactElement {
  const { entry, query, selected, active } = props;
  const isGeneral = entry.anchorKind === "page";
  const cls = [
    "cd-row",
    isGeneral ? "is-general" : "",
    selected ? "is-sel" : "",
    active ? "is-cur" : "",
    entry.isUnread ? "is-unread" : "",
  ]
    .filter(Boolean)
    .join(" ");
  return (
    <li className="cd-item">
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
        <span className="cd-glyph" data-variant={entry.variant}>
          {entry.itemType === "thread" ? (
            <Sparkles size={13} aria-hidden="true" />
          ) : (
            <MessageSquare size={13} aria-hidden="true" />
          )}
        </span>
        {isGeneral ? (
          <span className="cd-general-body">
            <span className="cd-general-text">
              <HighlightedText
                text={entry.snippet}
                query={query}
                markClassName="pair-hit"
              />
            </span>
            {entry.isUnread && (
              <span className="cd-unread-dot" aria-label="Unread reply" />
            )}
          </span>
        ) : (
          <span className="cd-body">
            <span className="cd-top">
              <span className="cd-label">
                <HighlightedText
                  text={entry.label}
                  query={query}
                  markClassName="pair-hit"
                />
              </span>
              {entry.isUnread && (
                <span className="cd-unread-dot" aria-label="Unread reply" />
              )}
            </span>
            <span className="cd-snippet">
              <HighlightedText
                text={entry.snippet}
                query={query}
                markClassName="pair-hit"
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
  readonly query: string;
  readonly isFiltered: boolean;
  readonly clampedIndex: number;
  readonly activeId: string | null;
  readonly onFocusRow: (index: number) => void;
  readonly onJumpToItem: (
    kind: "note" | "thread",
    id: string,
    highlightQuery?: string,
  ) => void;
}): ReactElement {
  const { entries, query, isFiltered, clampedIndex, activeId } = props;
  const trimmed = query.trim();
  const firstInlineIdx = entries.findIndex((e) => e.anchorKind !== "page");
  const renderRow = (entry: PageCommentEntry, idx: number): ReactElement => (
    <CommentDrawerRow
      key={entry.id}
      entry={entry}
      query={trimmed}
      selected={idx === clampedIndex}
      active={activeId === entry.id}
      onFocusRow={() => props.onFocusRow(idx)}
      onSelect={() =>
        props.onJumpToItem(entry.itemType, entry.id, trimmed || undefined)
      }
    />
  );
  if (isFiltered || firstInlineIdx <= 0) {
    return (
      <ul className="cd-list">
        {entries.map((entry, idx) => renderRow(entry, idx))}
      </ul>
    );
  }
  return (
    <ul className="cd-list">
      <li className="cd-sec-label" aria-hidden="true">
        General
      </li>
      {entries.slice(0, firstInlineIdx).map((e, i) => renderRow(e, i))}
      <li className="cd-sec-div" aria-hidden="true" />
      <li className="cd-sec-label" aria-hidden="true">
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
  readonly sheetMode: boolean;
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
    <div className="cd-hd-filter">
      <Search size={14} className="cd-hd-filter-ic" aria-hidden="true" />
      <input
        ref={props.inputRef}
        type="text"
        className="cd-hd-filter-in"
        style={props.sheetMode ? { touchAction: "pan-x" } : undefined}
        value={props.query}
        placeholder={placeholder}
        aria-label="Filter comments on this page"
        autoComplete="off"
        spellCheck={false}
        onChange={(ev) => props.onQueryChange(ev.currentTarget.value)}
      />
      {countLabel && <span className="cd-count">{countLabel}</span>}
      {props.query.length > 0 && (
        <button
          type="button"
          className="cd-hd-clear"
          aria-label="Clear comment filter"
          onClick={props.onClear}
        >
          Clear
        </button>
      )}
      <span className="cd-hd-div" aria-hidden="true" />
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
  if (
    event.key === "ArrowDown" ||
    (event.ctrlKey && !event.metaKey && event.key.toLowerCase() === "j")
  ) {
    return 1;
  }
  if (
    event.key === "ArrowUp" ||
    (event.ctrlKey && !event.metaKey && event.key.toLowerCase() === "k")
  ) {
    return -1;
  }
  return 0;
}

function nextRowIndex(cur: number, delta: 1 | -1, total: number): number {
  if (total <= 0) return -1;
  if (cur < 0) return delta > 0 ? 0 : total - 1;
  return (cur + delta + total) % total;
}

export function CommentsDrawer(props: CommentsDrawerProps): ReactElement {
  const {
    notes,
    threads,
    unreadThreadIds,
    currentRoute,
    artifactId,
    activeId,
    filterIds,
    dockSlot,
    dockFolded,
    onJumpToItem,
    onClose,
  } = props;
  const surfaceMode = useVisualViewportSelect(selectSurfaceMode);
  const dialogRef = useRef<HTMLDialogElement | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const [query, setQuery] = useState("");
  const [lockedHeight, setLockedHeight] = useState<number | null>(null);

  const allEntries = useMemo(
    () =>
      collectPageComments({
        notes,
        threads,
        unreadThreadIds,
        currentRoute,
        artifactId,
      }),
    [notes, threads, unreadThreadIds, currentRoute, artifactId],
  );
  const isFiltered = Boolean(filterIds && filterIds.length > 0);
  const baseEntries = useMemo(() => {
    if (!filterIds || filterIds.length === 0) return allEntries;
    const set = new Set(filterIds);
    return allEntries.filter((e) => set.has(e.id));
  }, [allEntries, filterIds]);
  const trimmedQuery = query.trim();
  const isQueryActive = trimmedQuery.length > 0;
  const entries = useMemo(
    () =>
      isQueryActive
        ? filterPageComments(baseEntries, trimmedQuery)
        : baseEntries,
    [baseEntries, isQueryActive, trimmedQuery],
  );
  const headingText = isFiltered ? "Comments" : "Comments on this page";
  const [selectedIndex, setSelectedIndex] = useState(() =>
    entries.length > 0 ? 0 : -1,
  );
  const clampedIndex =
    entries.length === 0
      ? -1
      : Math.max(0, Math.min(selectedIndex, entries.length - 1));
  const panel = useDockAnchoredSurface({
    surfaceKey: "comments",
    dialogRef,
    dockSlot,
    dockFolded,
    defaultWidth: 348,
    maxHeightCap: 440,
    openBottomClearPx: 68,
    clampTag: String(baseEntries.length),
    onClose,
  });

  const clearQuery = useCallback((): void => {
    setQuery("");
    setLockedHeight(null);
    setSelectedIndex(0);
    inputRef.current?.focus({ preventScroll: true });
  }, []);

  const handleEscape = useCallback((): boolean => {
    if (query.length > 0) {
      clearQuery();
      return true;
    }
    onClose();
    return true;
  }, [query, clearQuery, onClose]);

  useCommentsDrawerLifecycle({
    inputRef,
    escapeHandlerRef: props.escapeHandlerRef,
    onEscape: handleEscape,
  });

  const handleQueryChange = (next: string): void => {
    const nextActive = next.trim().length > 0;
    if (nextActive && lockedHeight === null && dialogRef.current) {
      const h = Math.round(dialogRef.current.getBoundingClientRect().height);
      if (h > 0) setLockedHeight(h);
    } else if (!nextActive && lockedHeight !== null) {
      setLockedHeight(null);
    }
    setQuery(next);
    setSelectedIndex(0);
  };

  const moveSelection = (delta: 1 | -1): void => {
    const next = nextRowIndex(clampedIndex, delta, entries.length);
    setSelectedIndex(next);
    const target = entries[next];
    if (!target) return;
    const btn = dialogRef.current?.querySelector(
      `[data-comment-id="${CSS.escape(target.id)}"]`,
    );
    if (btn instanceof HTMLElement) btn.scrollIntoView({ block: "nearest" });
  };

  const handleKeyDown = (event: KeyboardEvent<HTMLDialogElement>): void => {
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      handleEscape();
      return;
    }
    const delta = resolveNavDelta(event);
    if (delta !== 0) {
      event.preventDefault();
      moveSelection(delta);
      return;
    }
    if (event.key === "Enter" && clampedIndex >= 0) {
      const target = entries[clampedIndex];
      if (!target) return;
      event.preventDefault();
      onJumpToItem(target.itemType, target.id, trimmedQuery || undefined);
    }
  };

  const floatingStyle =
    applyLockedHeight(panel.floatingStyle, lockedHeight) ?? panel.floatingStyle;
  return (
    <OverlaySurface
      dialogRef={dialogRef}
      className="comments-drawer"
      stageClassName="cd-scrim"
      stageZIndex="var(--z-panel, 2147483024)"
      placement="sheet-bottom"
      scrim="sheet"
      stageBottomClear={panel.bottomClear}
      floatingStyle={floatingStyle}
      floatingBaseTranslate={panel.floatingBaseTranslate}
      sheetStyle={applyLockedHeight(panel.interaction.sheetStyle, lockedHeight)}
      interaction={panel.interaction}
      dialogAttrs={isQueryActive ? { "data-filtering": "true" } : undefined}
      ariaLabel={headingText}
      modalFocus={{
        autoFocus: !isCoarsePointer(),
        focusContainer: false,
        restoreSelector: '[data-act="comments"]',
        lockScroll: surfaceMode === "sheet",
      }}
      onDismiss={onClose}
      onKeyDown={handleKeyDown}
    >
      <SurfaceHeader
        closeLabel="Close page comments"
        closeClassName="cd-close"
        onClose={onClose}
      >
        <CommentsDrawerFilter
          inputRef={inputRef}
          query={query}
          totalCount={baseEntries.length}
          matchCount={entries.length}
          headingText={headingText}
          sheetMode={surfaceMode === "sheet"}
          onQueryChange={handleQueryChange}
          onClear={clearQuery}
        />
      </SurfaceHeader>
      {entries.length === 0 ? (
        <div className="cd-empty">
          {isQueryActive ? (
            <>
              <span>No comments match &ldquo;{trimmedQuery}&rdquo;.</span>
              <button
                type="button"
                className="cd-empty-clear"
                onClick={clearQuery}
              >
                Clear filter
              </button>
            </>
          ) : (
            "No comments yet."
          )}
        </div>
      ) : (
        <CommentsDrawerList
          entries={entries}
          query={trimmedQuery}
          isFiltered={isFiltered || isQueryActive}
          clampedIndex={clampedIndex}
          activeId={activeId}
          onFocusRow={setSelectedIndex}
          onJumpToItem={onJumpToItem}
        />
      )}
    </OverlaySurface>
  );
}
