/**
 * Top-right contextual action (`Open ↗`), quiet `···` overflow menu
 * (Resolve/Reopen, Locate, Pin/Unpin, Revisions, Delete), and highlighted
 * snippet renderer for the Split Command Workbench reading pane.
 */
import type { KeyboardEvent, ReactElement, RefObject } from "react";
import { useEffect, useRef } from "react";
import {
  ArrowUpRight,
  Check,
  History,
  MoreHorizontal,
  Pin,
  RotateCcw,
  Trash2,
} from "lucide-react";
import type { SnapshotSummary } from "@ryansaxe/pair-protocol/overlay-types";
import { useMenuDismiss } from "../hooks/useCommandSheetData.ts";
import {
  getWorkbenchItemPinDocId,
  isWorkbenchItemPinned,
  type WorkbenchItem,
  type WorkbenchPageItem,
  type WorkbenchThreadItem,
} from "../hooks/workbenchTypes.ts";
import { buildRevisionHref } from "../route.ts";
import { parseSnippetHighlights } from "../state/search.ts";

export interface PaneActionsProps {
  readonly item: WorkbenchItem;
  readonly artifactId: string;
  readonly revision: number;
  readonly hasPrevious: boolean;
  readonly revisionHrefTemplate?: string;
  readonly hideRevisionFooter?: boolean;
  readonly snapshots: readonly SnapshotSummary[];
  readonly menuOpen: boolean;
  readonly onToggleMenu: () => void;
  readonly onCloseMenu: () => void;
  readonly onOpenItem: (item: WorkbenchItem) => void;
  readonly onLocateLocal: (kind: "note" | "thread", id: string) => void;
  readonly onResolveThread: (threadId: string, resolved: boolean) => void;
  readonly onDeleteNote?: (noteId: string) => void;
  readonly onMarkNotificationRead: (id: string) => void;
  readonly onTogglePin: (docId: string, currentlyPinned: boolean) => void;
}

export function HighlightedProse(props: {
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
    <p className="cw-prose">
      {keyed.map((entry) =>
        entry.match ? (
          <mark key={entry.key}>{entry.text}</mark>
        ) : (
          <span key={entry.key}>{entry.text}</span>
        ),
      )}
    </p>
  );
}

function collectOlderRevisions(
  snapshots: readonly SnapshotSummary[],
  revision: number,
  hasPrevious: boolean,
): SnapshotSummary[] {
  const older = snapshots
    .filter((snap) => snap.revision !== revision)
    .toSorted((a, b) => b.revision - a.revision);
  if (older.length > 0) return older;
  if (hasPrevious && revision > 1) {
    return [
      {
        revision: revision - 1,
        format: "html",
        updatedAt: "",
        title: `Rev ${revision - 1}`,
      },
    ];
  }
  return [];
}

function ThreadOverflowItems(props: {
  readonly item: WorkbenchThreadItem;
  readonly onCloseMenu: () => void;
  readonly onLocate: () => void;
  readonly onToggleResolve: () => void;
  readonly onTogglePin: (docId: string, currentlyPinned: boolean) => void;
}): ReactElement {
  const { item } = props;
  return (
    <>
      <button
        type="button"
        role="menuitem"
        className="cw-opt"
        onClick={() => {
          props.onTogglePin(item.pinDocId, item.isPinned);
          props.onCloseMenu();
        }}
      >
        <span className="ic" aria-hidden="true">
          <Pin size={13} />
        </span>
        <span>{item.isPinned ? "Unpin" : "Pin"}</span>
      </button>
      {item.isLocal && (
        <button
          type="button"
          role="menuitem"
          className="cw-opt"
          onClick={() => {
            props.onToggleResolve();
            props.onCloseMenu();
          }}
        >
          <span className="ic" aria-hidden="true">
            {item.resolved ? <RotateCcw size={13} /> : <Check size={13} />}
          </span>
          <span>{item.resolved ? "Reopen" : "Resolve"}</span>
        </button>
      )}
      {item.isLocal && item.canLocateOnPage && (
        <button
          type="button"
          role="menuitem"
          className="cw-opt"
          onClick={() => {
            props.onCloseMenu();
            props.onLocate();
          }}
        >
          <span className="ic" aria-hidden="true">
            <ArrowUpRight size={13} />
          </span>
          <span>Locate on page</span>
        </button>
      )}
    </>
  );
}

function PageOverflowItems(props: {
  readonly item: WorkbenchPageItem;
  readonly artifactId: string;
  readonly revision: number;
  readonly hasPrevious: boolean;
  readonly revisionHrefTemplate?: string;
  readonly hideRevisionFooter?: boolean;
  readonly snapshots: readonly SnapshotSummary[];
  readonly onCloseMenu: () => void;
  readonly onTogglePin: (docId: string, currentlyPinned: boolean) => void;
}): ReactElement {
  const { item } = props;
  const olderRevs =
    item.isCurrent && !props.hideRevisionFooter
      ? collectOlderRevisions(
          props.snapshots,
          props.revision,
          props.hasPrevious,
        )
      : [];
  return (
    <>
      <button
        type="button"
        role="menuitem"
        className="cw-opt"
        onClick={() => {
          props.onTogglePin(item.pinDocId, item.isPinned);
          props.onCloseMenu();
        }}
      >
        <span className="ic" aria-hidden="true">
          <Pin size={13} />
        </span>
        <span>{item.isPinned ? "Unpin" : "Pin"}</span>
      </button>
      {olderRevs.map((snap) => (
        <a
          key={snap.revision}
          role="menuitem"
          className="cw-opt cw-opt-link"
          href={buildRevisionHref(
            props.artifactId,
            snap.revision,
            props.revisionHrefTemplate,
          )}
          target="_blank"
          rel="noreferrer"
          onClick={props.onCloseMenu}
        >
          <span className="ic" aria-hidden="true">
            <History size={13} />
          </span>
          <span>Rev {snap.revision}</span>
        </a>
      ))}
    </>
  );
}

function hasOverflowActions(props: PaneActionsProps): boolean {
  const { item } = props;
  if (item.kind === "thread" || item.kind === "page") return true;
  if (item.kind === "note") return Boolean(props.onDeleteNote);
  return item.unread;
}

function showOpenButton(item: WorkbenchItem): boolean {
  if (item.kind === "thread") {
    return item.canLocateOnPage || item.sourceHref !== null;
  }
  return true;
}

function openButtonLabel(item: WorkbenchItem): string {
  if (item.kind === "thread" && item.canLocateOnPage) return "Locate";
  return "Open";
}

function collectMenuItems(menuEl: HTMLElement | null): HTMLElement[] {
  if (!menuEl) return [];
  return Array.from(menuEl.querySelectorAll('[role="menuitem"]')).filter(
    (el): el is HTMLElement => el instanceof HTMLElement,
  );
}

function activeElementForNode(el: HTMLElement): Element | null {
  const root = el.getRootNode();
  return root instanceof ShadowRoot
    ? root.activeElement
    : document.activeElement;
}

function nextMenuIndex(key: string, curIdx: number, len: number): number {
  if (key === "ArrowDown") return curIdx < 0 ? 0 : (curIdx + 1) % len;
  if (key === "ArrowUp") return curIdx <= 0 ? len - 1 : curIdx - 1;
  if (key === "Home") return 0;
  if (key === "End") return len - 1;
  return -1;
}

function handleOverflowMenuKeyDown(
  event: KeyboardEvent<HTMLDivElement>,
  menuEl: HTMLElement | null,
  onEscapeClose: () => void,
): void {
  if (event.key === "Escape") {
    event.preventDefault();
    event.stopPropagation();
    onEscapeClose();
    return;
  }
  const items = collectMenuItems(menuEl);
  if (items.length === 0) return;
  const activeEl = activeElementForNode(event.currentTarget);
  const curIdx = items.findIndex((el) => el === activeEl);
  const nextIdx = nextMenuIndex(event.key, curIdx, items.length);
  if (nextIdx >= 0) {
    event.preventDefault();
    event.stopPropagation();
    items[nextIdx]?.focus({ preventScroll: true });
  }
}

function OverflowMenuBody(
  props: PaneActionsProps & {
    readonly menuRef: RefObject<HTMLDivElement | null>;
    readonly onEscapeClose: () => void;
  },
): ReactElement {
  const { item } = props;
  return (
    <div
      ref={props.menuRef}
      className="cw-overflow-menu"
      role="menu"
      tabIndex={-1}
      aria-label="Item actions"
      onKeyDown={(ev) =>
        handleOverflowMenuKeyDown(
          ev,
          props.menuRef.current,
          props.onEscapeClose,
        )
      }
    >
      {item.kind === "thread" && (
        <ThreadOverflowItems
          item={item}
          onCloseMenu={props.onCloseMenu}
          onLocate={() => props.onLocateLocal("thread", item.threadId)}
          onToggleResolve={() =>
            props.onResolveThread(item.threadId, !item.resolved)
          }
          onTogglePin={props.onTogglePin}
        />
      )}
      {item.kind === "page" && (
        <PageOverflowItems
          item={item}
          artifactId={props.artifactId}
          revision={props.revision}
          hasPrevious={props.hasPrevious}
          revisionHrefTemplate={props.revisionHrefTemplate}
          hideRevisionFooter={props.hideRevisionFooter}
          snapshots={props.snapshots}
          onCloseMenu={props.onCloseMenu}
          onTogglePin={props.onTogglePin}
        />
      )}
      {item.kind === "note" && props.onDeleteNote && (
        <button
          type="button"
          role="menuitem"
          className="cw-opt cw-opt-danger"
          onClick={() => {
            props.onDeleteNote?.(item.note.id);
            props.onCloseMenu();
          }}
        >
          <span className="ic" aria-hidden="true">
            <Trash2 size={13} />
          </span>
          <span>Delete note</span>
        </button>
      )}
      {item.kind === "notification" && item.unread && (
        <button
          type="button"
          role="menuitem"
          className="cw-opt"
          onClick={() => {
            props.onMarkNotificationRead(item.notification.id);
            props.onCloseMenu();
          }}
        >
          <span className="ic" aria-hidden="true">
            <Check size={13} />
          </span>
          <span>Mark read</span>
        </button>
      )}
    </div>
  );
}

function PinActionButton(props: {
  readonly pinDocId: string;
  readonly isPinned: boolean;
  readonly onTogglePin: (docId: string, currentlyPinned: boolean) => void;
}): ReactElement {
  const label = props.isPinned ? "Unpin" : "Pin";
  return (
    <button
      type="button"
      className="icon-btn cw-pin-btn"
      aria-pressed={props.isPinned}
      aria-label={label}
      data-tip={label}
      data-pinned={props.isPinned ? "" : undefined}
      onClick={() => props.onTogglePin(props.pinDocId, props.isPinned)}
    >
      <Pin size={14} />
    </button>
  );
}

export function WorkbenchPaneActions(
  props: PaneActionsProps,
): ReactElement | null {
  const wrapRef = useRef<HTMLDivElement | null>(null);
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const menuRef = useRef<HTMLDivElement | null>(null);

  const closeAndRestoreFocus = (): void => {
    props.onCloseMenu();
    queueMicrotask(() => {
      triggerRef.current?.focus({ preventScroll: true });
    });
  };

  useMenuDismiss(props.menuOpen, wrapRef, (viaKeyboard) => {
    if (viaKeyboard) {
      closeAndRestoreFocus();
    } else {
      props.onCloseMenu();
    }
  });

  useEffect(() => {
    if (!props.menuOpen) return;
    const first = collectMenuItems(menuRef.current)[0];
    first?.focus({ preventScroll: true });
  }, [props.menuOpen]);

  const canOpen = showOpenButton(props.item);
  const pinDocId = getWorkbenchItemPinDocId(props.item);
  const isPinned = isWorkbenchItemPinned(props.item);
  const hasMenu = hasOverflowActions(props);
  if (!canOpen && !pinDocId && !hasMenu) return null;

  return (
    <div ref={wrapRef} className="cw-open">
      {canOpen && (
        <button
          type="button"
          className="btn"
          onClick={() => props.onOpenItem(props.item)}
        >
          <span>{openButtonLabel(props.item)}</span>
          <ArrowUpRight size={13} aria-hidden="true" />
        </button>
      )}
      {pinDocId && (
        <PinActionButton
          pinDocId={pinDocId}
          isPinned={isPinned}
          onTogglePin={props.onTogglePin}
        />
      )}
      {hasMenu && (
        <button
          ref={triggerRef}
          type="button"
          className="icon-btn"
          aria-label="More actions"
          aria-haspopup="menu"
          aria-expanded={props.menuOpen}
          onClick={props.onToggleMenu}
        >
          <MoreHorizontal size={15} />
        </button>
      )}
      {props.menuOpen && hasMenu && (
        <OverflowMenuBody
          {...props}
          menuRef={menuRef}
          onEscapeClose={closeAndRestoreFocus}
        />
      )}
    </div>
  );
}
