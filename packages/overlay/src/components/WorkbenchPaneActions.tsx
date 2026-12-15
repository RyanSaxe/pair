import type { ReactElement } from "react";
import { ArrowUpRight, Check, Pin, RotateCcw, Trash2 } from "lucide-react";
import { usePageVersions } from "../hooks/useCommandSheetData.ts";
import { resolveTargetApiBase } from "../transport.ts";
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
  readonly onOpenItem: (item: WorkbenchItem) => void;
  readonly onResolveThread: (item: WorkbenchThreadItem) => void;
  readonly onDeleteNote?: (noteId: string) => void;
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

export function PageVersions(props: {
  readonly item: WorkbenchPageItem;
  readonly apiBase: string;
  readonly revision: number;
  readonly hasPrevious: boolean;
  readonly revisionHrefTemplate?: string;
}): ReactElement | null {
  const { item } = props;
  const apiBase = item.isCurrent
    ? props.apiBase
    : resolveTargetApiBase(props.apiBase, item.targetId);
  const versions = usePageVersions(
    apiBase,
    item.isCurrent ? props.revision : item.revision,
  );
  const olderRevs =
    versions.length === 0 &&
    item.isCurrent &&
    props.hasPrevious &&
    props.revision > 1
      ? [props.revision - 1]
      : versions;
  if (olderRevs.length === 0) return null;
  return (
    <div className="cw-versions">
      <span>Versions</span>
      {olderRevs.map((revision) => (
        <a
          key={revision}
          href={buildRevisionHref(
            item.targetId,
            revision,
            item.isCurrent ? props.revisionHrefTemplate : undefined,
          )}
          target="_blank"
          rel="noreferrer"
        >
          v{revision}
        </a>
      ))}
    </div>
  );
}

function showOpenButton(item: WorkbenchItem): boolean {
  if (item.kind === "thread") {
    return item.canLocateOnPage || item.sourceHref !== null;
  }
  return true;
}

function openButtonLabel(item: WorkbenchItem): string {
  if (
    item.kind === "note" ||
    (item.kind === "thread" && item.canLocateOnPage)
  ) {
    return "Locate";
  }
  return "Open";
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
  const { item } = props;
  const canOpen = showOpenButton(props.item);
  const pinDocId = getWorkbenchItemPinDocId(props.item);
  const isPinned = isWorkbenchItemPinned(props.item);
  return (
    <div className="cw-open">
      {pinDocId && (
        <PinActionButton
          pinDocId={pinDocId}
          isPinned={isPinned}
          onTogglePin={props.onTogglePin}
        />
      )}
      {canOpen && (
        <button
          type="button"
          className="btn"
          onClick={() => props.onOpenItem(item)}
        >
          <span>{openButtonLabel(item)}</span>
          <ArrowUpRight size={13} aria-hidden="true" />
        </button>
      )}
      {item.kind === "thread" && (
        <button
          type="button"
          className="btn cw-resolve"
          onClick={() => props.onResolveThread(item)}
        >
          {item.resolved ? <RotateCcw size={13} /> : <Check size={13} />}
          {item.resolved ? "Reopen" : "Resolve"}
        </button>
      )}
      {item.kind === "note" && props.onDeleteNote && (
        <button
          type="button"
          className="btn cw-delete"
          onClick={() => props.onDeleteNote?.(item.note.id)}
        >
          <Trash2 size={13} />
          Delete
        </button>
      )}
    </div>
  );
}
