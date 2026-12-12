/**
 * Top-right contextual action (`Open ↗`), quiet `···` overflow menu
 * (Resolve/Reopen, Locate, Pin/Unpin, Revisions, Delete), and highlighted
 * snippet renderer for the Split Command Workbench reading pane.
 */
import type { ReactElement } from "react";
import { useRef } from "react";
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
  return (
    item.kind === "page" || item.kind === "note" || item.kind === "notification"
  );
}

function OverflowMenuBody(props: PaneActionsProps): ReactElement {
  const { item } = props;
  return (
    <div className="cw-overflow-menu" role="menu" aria-label="Item actions">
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
  useMenuDismiss(props.menuOpen, wrapRef, () => {
    props.onCloseMenu();
  });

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
          <span>Open</span>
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
      {props.menuOpen && hasMenu && <OverflowMenuBody {...props} />}
    </div>
  );
}
