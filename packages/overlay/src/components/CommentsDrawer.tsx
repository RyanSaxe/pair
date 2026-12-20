/**
 * Floating "Comments on this page" jump drawer anchored smoothly beside/above
 * the dock on desktop and above the bottom dock on mobile (<= 640px). Lists
 * every comment on the current route in vertical document order with hover mark
 * preview, click/tap smooth-scroll jump + focus pulse, and full keyboard
 * navigation (ArrowDown, ArrowUp, Enter, Escape).
 */
import type { CSSProperties, KeyboardEvent, ReactElement } from "react";
import { useEffect, useRef, useState } from "react";
import {
  Crop,
  FileText,
  MessageSquareText,
  Quote,
  SquareDashed,
  X,
} from "lucide-react";
import type {
  Anchor,
  Note,
  Thread,
} from "@ryansaxe/pair-protocol/overlay-types";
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
  composeSurfaceTranslate,
  surfaceSizeKey,
  useDraggableSurface,
} from "../hooks/useDraggableSurface.ts";
import { useModalFocus } from "../hooks/useModalFocus.ts";
import {
  useResizableSurface,
  type SurfaceSize,
} from "../hooks/useResizableSurface.ts";
import { useSheetResize } from "../hooks/useSheetResize.ts";
import { useViewportTick } from "../hooks/useViewportTick.ts";
import { isCoarsePointer } from "../viewport.ts";
import { collectPageComments, type PageCommentEntry } from "./pageComments.ts";
import { ResizeHandles } from "./ResizeHandles.tsx";
import { SheetGrabber } from "./SheetGrabber.tsx";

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
  readonly onJumpToItem: (kind: "note" | "thread", id: string) => void;
  readonly onClose: () => void;
}

const PHONE_BREAKPOINT_PX = 640;
const DRAWER_DEFAULT_WIDTH = 348;

function AnchorKindIcon(props: {
  readonly kind: Anchor["kind"];
}): ReactElement {
  if (props.kind === "text") return <Quote size={13} aria-hidden="true" />;
  if (props.kind === "element") {
    return <SquareDashed size={13} aria-hidden="true" />;
  }
  if (props.kind === "region") return <Crop size={13} aria-hidden="true" />;
  return <FileText size={13} aria-hidden="true" />;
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
      top: "auto",
      bottom: `${edge + safe.bottom + 8}px`,
    };
  }
  if (side === "left") {
    return {
      left: `${railOffset + safe.left}px`,
      right: "auto",
      top: "auto",
      bottom: `${edge + safe.bottom + 8}px`,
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
  const edge = dockEdgeMargin(window.innerWidth);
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
    const base = liveDock.isVertical
      ? { ...anchored, top: "auto", bottom: `${edge + safe.bottom + 4}px` }
      : anchored;
    return applyDrawerSize(base, size);
  }
  return applyDrawerSize(desktopDrawerFallback(dockPlace, dockFolded), size);
}

function buildDrawerStyle(opts: {
  readonly isPhone: boolean;
  readonly dockPlace: DockPlace;
  readonly dockFolded: boolean;
  readonly size: SurfaceSize | undefined;
  readonly resizeShift: { readonly x: number; readonly y: number };
  readonly sheetStyle: CSSProperties | undefined;
  readonly dragOffset: { readonly x: number; readonly y: number };
}): CSSProperties | undefined {
  const baseStyle = opts.isPhone
    ? undefined
    : desktopDrawerPosition(opts.dockPlace, opts.dockFolded, opts.size);
  const baseTranslate =
    typeof baseStyle?.translate === "string" ? baseStyle.translate : undefined;
  const translate = composeSurfaceTranslate({
    base: baseTranslate,
    resize: opts.resizeShift,
    drag: opts.dragOffset,
  });
  if (!baseStyle && !opts.sheetStyle && !translate) return undefined;
  return { ...baseStyle, ...opts.sheetStyle, translate };
}

function CommentDrawerRow(props: {
  readonly entry: PageCommentEntry;
  readonly selected: boolean;
  readonly active: boolean;
  readonly onHover: (id: string | null) => void;
  readonly onSelect: () => void;
  readonly onFocusRow: () => void;
}): ReactElement {
  const { entry, selected, active } = props;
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
          <AnchorKindIcon kind={entry.anchorKind} />
        </span>
        {isGeneral ? (
          <span className="cd-general-body">
            <span className="cd-general-text">{entry.snippet}</span>
            {entry.isUnread && (
              <span className="cd-unread-dot" aria-label="Unread reply" />
            )}
          </span>
        ) : (
          <span className="cd-body">
            <span className="cd-top">
              <span className="cd-label">{entry.label}</span>
              {entry.isUnread && (
                <span className="cd-unread-dot" aria-label="Unread reply" />
              )}
            </span>
            <span className="cd-snippet">{entry.snippet}</span>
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
  readonly isFiltered: boolean;
  readonly clampedIndex: number;
  readonly activeId: string | null;
  readonly onHoverItem: (id: string | null) => void;
  readonly onFocusRow: (index: number) => void;
  readonly onJumpToItem: (kind: "note" | "thread", id: string) => void;
}): ReactElement {
  const { entries, isFiltered, clampedIndex, activeId } = props;
  const firstInlineIdx = entries.findIndex((e) => e.anchorKind !== "page");
  const splitSections = !isFiltered && firstInlineIdx > 0;

  const renderRow = (entry: PageCommentEntry, idx: number): ReactElement => (
    <CommentDrawerRow
      key={entry.id}
      entry={entry}
      selected={idx === clampedIndex}
      active={activeId === entry.id}
      onHover={props.onHoverItem}
      onFocusRow={() => props.onFocusRow(idx)}
      onSelect={() => {
        props.onHoverItem(null);
        props.onJumpToItem(entry.itemType, entry.id);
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
  const viewportTick = useViewportTick(true, {
    trackPageScroll: false,
    trackVisualViewport: true,
  });
  const dialogRef = useRef<HTMLDialogElement | null>(null);
  const allEntries = collectPageComments({
    notes,
    threads,
    unreadThreadIds,
    currentRoute,
    artifactId,
  });
  const { entries, isFiltered } = resolveFilteredComments(
    allEntries,
    filterIds,
  );
  const headingText = isFiltered ? "Comments" : "Comments on this page";
  const [selectedIndex, setSelectedIndex] = useState<number>(() =>
    entries.length > 0 ? 0 : -1,
  );
  const clampedIndex =
    entries.length === 0
      ? -1
      : Math.max(0, Math.min(selectedIndex, entries.length - 1));
  const isPhone = window.innerWidth <= PHONE_BREAKPOINT_PX;
  const safe = readSafeInsets();
  const resize = useResizableSurface("comments");
  const drag = useDraggableSurface({
    surfaceRef: dialogRef,
    clampKey: `${entries.length}:${surfaceSizeKey(resize.size)}:${viewportTick}`,
    pauseClamp: resize.resizing,
  });
  const sheetResize = useSheetResize({
    key: "comments",
    edge: "top",
    bottomPad: 68 + safe.bottom,
    onCollapse: onClose,
  });
  useModalFocus(dialogRef, {
    autoFocus: !isCoarsePointer(),
    focusContainer: !isCoarsePointer(),
    restoreSelector: '[data-act="comments"]',
    lockScroll: isPhone,
  });

  useEffect(() => () => onHoverItem(null), [onHoverItem]);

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
      onHoverItem(null);
      onClose();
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
      onJumpToItem(target.itemType, target.id);
    }
  };

  const dialogStyle = buildDrawerStyle({
    isPhone,
    dockPlace,
    dockFolded,
    size: resize.size,
    resizeShift: resize.shift,
    sheetStyle: sheetResize.style,
    dragOffset: drag.offset,
  });

  return (
    <>
      <div className="cd-scrim" aria-hidden="true" onClick={onClose} />
      <dialog
        ref={dialogRef}
        open
        className="comments-drawer"
        data-resizing={
          resize.resizing || sheetResize.dragging ? "true" : undefined
        }
        data-dragging={drag.draggingAttr}
        aria-label={headingText}
        style={dialogStyle}
        tabIndex={-1}
        onKeyDown={handleKeyDown}
      >
        <SheetGrabber control={sheetResize.grabber} />
        <div className="cd-hd" {...drag.handleProps}>
          <span className="cd-hd-title">
            <MessageSquareText size={14} aria-hidden="true" />
            <span className="cd-hd-label">{headingText}</span>
            {entries.length > 0 && (
              <span className="cd-count">{entries.length}</span>
            )}
          </span>
          <button
            type="button"
            className="icon-btn cd-close"
            aria-label="Close page comments"
            onClick={onClose}
          >
            <X size={15} />
          </button>
        </div>
        {entries.length === 0 ? (
          <div className="cd-empty">
            No comments on this page yet. Highlight text or pick an element to
            start one.
          </div>
        ) : (
          <CommentsDrawerList
            entries={entries}
            isFiltered={isFiltered}
            clampedIndex={clampedIndex}
            activeId={activeId}
            onHoverItem={onHoverItem}
            onFocusRow={setSelectedIndex}
            onJumpToItem={onJumpToItem}
          />
        )}
        <ResizeHandles control={resize.handles} />
      </dialog>
    </>
  );
}
