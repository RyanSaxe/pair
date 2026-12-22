/**
 * Floating "Comments on this page" jump drawer anchored smoothly beside/above
 * the dock on desktop and above the bottom dock on mobile (<= 640px). Lists
 * every comment on the current route in vertical document order with hover mark
 * preview, click/tap smooth-scroll jump + focus pulse, and full keyboard
 * navigation (ArrowDown, ArrowUp, Enter, Escape).
 */
import type {
  CSSProperties,
  KeyboardEvent,
  ReactElement,
  RefObject,
} from "react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { MessageSquare, Search, Sparkles } from "lucide-react";
import type { Note, Thread } from "@ryansaxe/pair-protocol/overlay-types";
import {
  computeFreeDockAnchoredStyle,
  readLiveDockMetrics,
} from "../dockAnchorLayout.ts";
import {
  dockEdgeMargin,
  dockSide,
  readSafeInsets,
  type DockPlace,
} from "../hooks/useDockPosition.ts";
import {
  surfaceSizeKey,
  useDraggableSurface,
} from "../hooks/useDraggableSurface.ts";
import {
  useResizableSurface,
  type SurfaceSize,
} from "../hooks/useResizableSurface.ts";
import { useSheetResize } from "../hooks/useSheetResize.ts";
import { parseSnippetHighlights } from "../state/search.ts";
import { isCoarsePointer, useVisualViewportSelect } from "../viewport.ts";
import { OverlaySurface } from "./OverlaySurface.tsx";
import { SurfaceHeader } from "./SurfaceHeader.tsx";
import {
  collectPageComments,
  filterPageComments,
  type PageCommentEntry,
} from "./pageComments.ts";

const selectSurfaceMode = (snap: {
  readonly surfaceMode: "floating" | "sheet";
}): "floating" | "sheet" => snap.surfaceMode;

export interface CommentsDrawerProps {
  readonly notes: readonly Note[];
  readonly threads: readonly Thread[];
  readonly unreadThreadIds: ReadonlySet<string>;
  readonly currentRoute?: string;
  readonly artifactId?: string;
  readonly activeId: string | null;
  readonly filterIds?: readonly string[];
  readonly dockPlace: DockPlace;
  readonly dockFolded: boolean;
  readonly onHoverItem: (id: string | null) => void;
  readonly onJumpToItem: (
    kind: "note" | "thread",
    id: string,
    highlightQuery?: string,
  ) => void;
  readonly escapeHandlerRef?: RefObject<(() => boolean) | null>;
  readonly onClose: () => void;
}

const DRAWER_DEFAULT_WIDTH = 348;

function resolveDrawerSheetBottomClear(
  dockPlace: DockPlace,
  dockFolded: boolean,
): number {
  if (dockSide(dockPlace) !== "bottom") return 0;
  return dockFolded ? 56 : 68;
}

function CommentTypeIcon(props: {
  readonly itemType: "note" | "thread";
}): ReactElement {
  return props.itemType === "thread" ? (
    <Sparkles size={13} aria-hidden="true" />
  ) : (
    <MessageSquare size={13} aria-hidden="true" />
  );
}

function applyDrawerSize(
  base: CSSProperties,
  size?: SurfaceSize,
): CSSProperties {
  if (!size) return base;
  return {
    ...base,
    ...(size.width ? { width: `${size.width}px` } : {}),
    ...(size.height
      ? { height: `${size.height}px`, maxHeight: `${size.height}px` }
      : {}),
  };
}

function desktopDrawerFallback(
  dockPlace: DockPlace,
  dockFolded: boolean,
): CSSProperties {
  const safe = readSafeInsets();
  const edge = dockEdgeMargin(window.innerWidth);
  const railOffset = dockFolded ? 56 : 68;
  const side = dockSide(dockPlace);
  if (side === "right") {
    return {
      left: "auto",
      right: `${railOffset + safe.right}px`,
      top: "50%",
      bottom: "auto",
      transform: "translateY(-50%)",
    };
  }
  if (side === "left") {
    return {
      left: `${railOffset + safe.left}px`,
      right: "auto",
      top: "50%",
      bottom: "auto",
      transform: "translateY(-50%)",
    };
  }
  const width = Math.min(DRAWER_DEFAULT_WIDTH, window.innerWidth - 24);
  const left = Math.round((window.innerWidth - width) / 2);
  if (side === "top") {
    return {
      left: `${left}px`,
      right: "auto",
      top: `${edge + safe.top + 54}px`,
    };
  }
  return {
    left: `${left}px`,
    right: "auto",
    top: "auto",
    bottom: `${edge + safe.bottom + 54}px`,
  };
}

function desktopDrawerPosition(
  dockPlace: DockPlace,
  dockFolded: boolean,
  size?: SurfaceSize,
): CSSProperties {
  const safe = readSafeInsets();
  const width =
    size?.width ?? Math.min(DRAWER_DEFAULT_WIDTH, window.innerWidth - 24);
  const liveDock = readLiveDockMetrics(dockPlace);
  if (liveDock) {
    const anchored = computeFreeDockAnchoredStyle({
      dock: liveDock,
      width,
      safe,
      viewport: { w: window.innerWidth, h: window.innerHeight },
      maxHeightCap: 440,
    });
    return applyDrawerSize(anchored, size);
  }
  return applyDrawerSize(desktopDrawerFallback(dockPlace, dockFolded), size);
}

function HighlightedText(props: {
  readonly text: string;
  readonly query: string;
}): ReactElement {
  const { text, query } = props;
  if (!query.trim()) return <>{text}</>;
  const segments = parseSnippetHighlights(text, query);
  const keyed: Array<{
    readonly key: string;
    readonly text: string;
    readonly match: boolean;
  }> = [];
  let offset = 0;
  for (const seg of segments) {
    keyed.push({
      key: `${offset}:${seg.match ? "m" : "t"}`,
      text: seg.text,
      match: seg.match,
    });
    offset += seg.text.length;
  }
  return (
    <>
      {keyed.map((seg) =>
        seg.match ? (
          <mark key={seg.key} className="pair-hit">
            {seg.text}
          </mark>
        ) : (
          <span key={seg.key}>{seg.text}</span>
        ),
      )}
    </>
  );
}

function CommentDrawerRow(props: {
  readonly entry: PageCommentEntry;
  readonly query: string;
  readonly selected: boolean;
  readonly active: boolean;
  readonly onHover: (id: string | null) => void;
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
        onMouseEnter={() => {
          props.onFocusRow();
          props.onHover(entry.id);
        }}
        onMouseLeave={() => props.onHover(null)}
        onFocus={() => {
          props.onFocusRow();
          props.onHover(entry.id);
        }}
        onClick={props.onSelect}
      >
        <span className="cd-glyph" data-variant={entry.variant}>
          <CommentTypeIcon itemType={entry.itemType} />
        </span>
        {isGeneral ? (
          <span className="cd-general-body">
            <span className="cd-general-text">
              <HighlightedText text={entry.snippet} query={query} />
            </span>
            {entry.isUnread && (
              <span className="cd-unread-dot" aria-label="Unread reply" />
            )}
          </span>
        ) : (
          <span className="cd-body">
            <span className="cd-top">
              <span className="cd-label">
                <HighlightedText text={entry.label} query={query} />
              </span>
              {entry.isUnread && (
                <span className="cd-unread-dot" aria-label="Unread reply" />
              )}
            </span>
            <span className="cd-snippet">
              <HighlightedText text={entry.snippet} query={query} />
            </span>
          </span>
        )}
      </button>
    </li>
  );
}

function nextRowIndex(cur: number, delta: 1 | -1, total: number): number {
  if (total <= 0) return -1;
  if (cur < 0) return delta > 0 ? 0 : total - 1;
  return (cur + delta + total) % total;
}

function isMoveDownKey(event: KeyboardEvent): boolean {
  return (
    event.key === "ArrowDown" ||
    (event.ctrlKey && !event.metaKey && event.key.toLowerCase() === "j")
  );
}

function isMoveUpKey(event: KeyboardEvent): boolean {
  return (
    event.key === "ArrowUp" ||
    (event.ctrlKey && !event.metaKey && event.key.toLowerCase() === "k")
  );
}

function resolveFilteredComments(
  allEntries: readonly PageCommentEntry[],
  filterIds?: readonly string[],
): {
  readonly entries: readonly PageCommentEntry[];
  readonly isFiltered: boolean;
} {
  if (!filterIds || filterIds.length === 0) {
    return { entries: allEntries, isFiltered: false };
  }
  const filterSet = new Set(filterIds);
  return {
    entries: allEntries.filter((entry) => filterSet.has(entry.id)),
    isFiltered: true,
  };
}

function CommentsDrawerList(props: {
  readonly entries: readonly PageCommentEntry[];
  readonly query: string;
  readonly isFiltered: boolean;
  readonly clampedIndex: number;
  readonly activeId: string | null;
  readonly onHoverItem: (id: string | null) => void;
  readonly onFocusRow: (index: number) => void;
  readonly onJumpToItem: (
    kind: "note" | "thread",
    id: string,
    highlightQuery?: string,
  ) => void;
}): ReactElement {
  const { entries, query, isFiltered, clampedIndex, activeId } = props;
  const trimmedQuery = query.trim();
  const firstInlineIdx = entries.findIndex((e) => e.anchorKind !== "page");
  const splitSections = !isFiltered && firstInlineIdx > 0;

  const renderRow = (entry: PageCommentEntry, idx: number): ReactElement => (
    <CommentDrawerRow
      key={entry.id}
      entry={entry}
      query={trimmedQuery}
      selected={idx === clampedIndex}
      active={activeId === entry.id}
      onHover={props.onHoverItem}
      onFocusRow={() => props.onFocusRow(idx)}
      onSelect={() => {
        props.onHoverItem(null);
        props.onJumpToItem(entry.itemType, entry.id, trimmedQuery || undefined);
      }}
    />
  );

  if (!splitSections) {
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
      {entries
        .slice(0, firstInlineIdx)
        .map((entry, idx) => renderRow(entry, idx))}
      <li className="cd-sec-div" aria-hidden="true" />
      <li className="cd-sec-label" aria-hidden="true">
        Inline
      </li>
      {entries
        .slice(firstInlineIdx)
        .map((entry, idx) => renderRow(entry, firstInlineIdx + idx))}
    </ul>
  );
}

function CommentsDrawerHeaderFilter(props: {
  readonly inputRef: { current: HTMLInputElement | null };
  readonly query: string;
  readonly totalCount: number;
  readonly matchCount: number;
  readonly headingText: string;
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

function applyLockedHeight(
  style: CSSProperties | undefined,
  lockedHeight: number | null,
): CSSProperties | undefined {
  if (lockedHeight === null || style?.height !== undefined) return style;
  return { ...style, height: `${lockedHeight}px` };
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
    dockPlace,
    dockFolded,
    onHoverItem,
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
  const { entries: baseEntries, isFiltered } = useMemo(
    () => resolveFilteredComments(allEntries, filterIds),
    [allEntries, filterIds],
  );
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
  const [selectedIndex, setSelectedIndex] = useState<number>(() =>
    entries.length > 0 ? 0 : -1,
  );
  const clampedIndex =
    entries.length === 0
      ? -1
      : Math.max(0, Math.min(selectedIndex, entries.length - 1));
  const safe = readSafeInsets();
  const bottomClear = resolveDrawerSheetBottomClear(dockPlace, dockFolded);
  const resize = useResizableSurface("comments");
  const drag = useDraggableSurface({
    surfaceRef: dialogRef,
    clampKey: `${baseEntries.length}:${surfaceSizeKey(resize.size)}`,
    pauseClamp: resize.resizing,
  });
  const sheetResize = useSheetResize({
    key: "comments",
    bottomPad: bottomClear + safe.bottom + 12,
    onCollapse: onClose,
  });

  useEffect(() => () => onHoverItem(null), [onHoverItem]);

  useEffect(() => {
    if (isCoarsePointer()) return;
    inputRef.current?.focus({ preventScroll: true });
  }, []);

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
    onHoverItem(null);
    onClose();
    return true;
  }, [query, clearQuery, onHoverItem, onClose]);

  useEffect(() => {
    const ref = props.escapeHandlerRef;
    if (!ref) return undefined;
    ref.current = handleEscape;
    return (): void => {
      if (ref.current === handleEscape) ref.current = null;
    };
  }, [props.escapeHandlerRef, handleEscape]);

  const moveSelection = (delta: 1 | -1): void => {
    const next = nextRowIndex(clampedIndex, delta, entries.length);
    setSelectedIndex(next);
    const target = entries[next];
    onHoverItem(target ? target.id : null);
    if (target) {
      const btn = dialogRef.current?.querySelector(
        `[data-comment-id="${CSS.escape(target.id)}"]`,
      );
      if (btn instanceof HTMLElement) {
        btn.scrollIntoView({ block: "nearest" });
      }
    }
  };

  const handleKeyDown = (event: KeyboardEvent<HTMLDialogElement>): void => {
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      handleEscape();
      return;
    }
    if (isMoveDownKey(event)) {
      event.preventDefault();
      moveSelection(1);
      return;
    }
    if (isMoveUpKey(event)) {
      event.preventDefault();
      moveSelection(-1);
      return;
    }
    if (event.key === "Enter" && clampedIndex >= 0) {
      const target = entries[clampedIndex];
      if (!target) return;
      event.preventDefault();
      onHoverItem(null);
      onJumpToItem(target.itemType, target.id, trimmedQuery || undefined);
    }
  };

  const floatingRaw = desktopDrawerPosition(dockPlace, dockFolded, resize.size);
  const floatingBaseTranslate =
    typeof floatingRaw.translate === "string"
      ? floatingRaw.translate
      : undefined;
  const { translate: _unusedTranslate, ...floatingBaseStyle } = floatingRaw;
  const floatingStyle =
    applyLockedHeight(floatingBaseStyle, lockedHeight) ?? floatingBaseStyle;
  const sheetStyle = applyLockedHeight(sheetResize.style, lockedHeight);

  return (
    <OverlaySurface
      dialogRef={dialogRef}
      className="comments-drawer"
      stageClassName="cd-scrim"
      stageZIndex="var(--z-panel, 2147483024)"
      placement="sheet-bottom"
      scrim="sheet"
      stageBottomClear={bottomClear}
      floatingStyle={floatingStyle}
      floatingBaseTranslate={floatingBaseTranslate}
      sheetStyle={sheetStyle}
      drag={drag}
      resizeShift={resize.shift}
      resizeHandles={resize.handles}
      resizing={resize.resizing || sheetResize.dragging}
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
        className="cd-hd"
        closeLabel="Close page comments"
        closeClassName="cd-close"
        dragHandleProps={drag.handleProps}
        sheetHandle={sheetResize.handle}
        onClose={onClose}
      >
        <CommentsDrawerHeaderFilter
          inputRef={inputRef}
          query={query}
          totalCount={baseEntries.length}
          matchCount={entries.length}
          headingText={headingText}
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
          onHoverItem={onHoverItem}
          onFocusRow={setSelectedIndex}
          onJumpToItem={onJumpToItem}
        />
      )}
    </OverlaySurface>
  );
}
