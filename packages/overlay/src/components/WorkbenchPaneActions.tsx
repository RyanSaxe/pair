import type { ReactElement } from "react";
import { useEffect, useRef, useState } from "react";
import {
  ArrowUpRight,
  Check,
  ChevronDown,
  Pin,
  RotateCcw,
  Trash2,
} from "lucide-react";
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
  readonly navigates?: boolean;
  readonly apiBase?: string;
  readonly revision?: number;
  readonly hasPrevious?: boolean;
  readonly revisionHrefTemplate?: string;
  readonly hideRevisionFooter?: boolean;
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

function openButtonLabel(): string {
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

function SplitOpenButton(props: {
  readonly item: WorkbenchPageItem;
  readonly latestRev: number;
  readonly olderRevs: readonly number[];
  readonly revisionHrefTemplate?: string;
  readonly onOpen: () => void;
}): ReactElement {
  const [open, setOpen] = useState(false);
  const wrapRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!open) return undefined;
    const onDown = (ev: PointerEvent): void => {
      if (wrapRef.current && !ev.composedPath().includes(wrapRef.current)) {
        setOpen(false);
      }
    };
    const onKey = (ev: KeyboardEvent): void => {
      if (ev.key === "Escape") {
        ev.stopPropagation();
        setOpen(false);
      }
    };
    window.addEventListener("pointerdown", onDown, true);
    window.addEventListener("keydown", onKey, true);
    return (): void => {
      window.removeEventListener("pointerdown", onDown, true);
      window.removeEventListener("keydown", onKey, true);
    };
  }, [open]);

  const { item, latestRev, olderRevs, revisionHrefTemplate } = props;
  const tpl = item.isCurrent ? revisionHrefTemplate : undefined;

  return (
    <div ref={wrapRef} className="cw-split-open">
      <button type="button" className="cw-split-main" onClick={props.onOpen}>
        <span>{openButtonLabel()}</span>
        <ArrowUpRight size={13} aria-hidden="true" />
      </button>
      <span className="cw-split-div" aria-hidden="true" />
      <button
        type="button"
        className="cw-split-rev"
        aria-label={`Choose version (v${latestRev} of ${latestRev})`}
        aria-expanded={open}
        aria-haspopup="menu"
        onClick={() => setOpen((prev) => !prev)}
      >
        <span className="cw-rev-lbl">
          v{latestRev}
          <span className="cw-rev-of"> of </span>
          <span className="cw-rev-slash">/</span>
          {latestRev}
        </span>
        <ChevronDown size={12} aria-hidden="true" />
      </button>
      {open && (
        <div className="cw-split-menu" role="menu" aria-label="Page versions">
          <button
            type="button"
            className="cw-split-item"
            role="menuitem"
            onClick={() => {
              setOpen(false);
              props.onOpen();
            }}
          >
            <span>v{latestRev}</span>
            <span className="cw-split-item-tag">Latest</span>
          </button>
          {olderRevs.map((rev) => (
            <a
              key={rev}
              href={buildPageVersionHref(item, rev, tpl)}
              className="cw-split-item"
              role="menuitem"
              onClick={() => setOpen(false)}
            >
              <span>v{rev}</span>
              <span className="cw-split-item-tag">Snapshot</span>
            </a>
          ))}
        </div>
      )}
    </div>
  );
}

function buildPageVersionHref(
  item: WorkbenchPageItem,
  rev: number,
  revisionHrefTemplate?: string,
): string {
  if (item.href.startsWith("/")) {
    const [rawPath = item.href] = item.href.split("#", 2);
    const [pathname = rawPath, search = ""] = rawPath.split("?", 2);
    const params = new URLSearchParams(search);
    params.set("rev", String(rev));
    return `${pathname}?${params.toString()}`;
  }
  return buildRevisionHref(
    item.targetId,
    rev,
    item.isCurrent ? revisionHrefTemplate : undefined,
  );
}

function buildDescendingRevisions(latestRev: number): number[] {
  const out: number[] = [];
  for (let r = latestRev - 1; r >= 1; r -= 1) {
    out.push(r);
  }
  return out;
}

function resolveOlderRevisions(opts: {
  readonly versions: readonly number[];
  readonly latestRev: number;
  readonly isCurrent: boolean;
  readonly hasPrevious: boolean;
}): readonly number[] {
  if (opts.versions.length > 0) return opts.versions;
  if (opts.latestRev <= 1) return [];
  if (opts.isCurrent && !opts.hasPrevious) return [];
  return buildDescendingRevisions(opts.latestRev);
}

function SolidOpenButton(props: { readonly onOpen: () => void }): ReactElement {
  return (
    <button type="button" className="cw-open-solid" onClick={props.onOpen}>
      <span>{openButtonLabel()}</span>
      <ArrowUpRight size={13} aria-hidden="true" />
    </button>
  );
}

function PageOpenControl(props: {
  readonly item: WorkbenchPageItem;
  readonly apiBase: string;
  readonly revision: number;
  readonly hasPrevious: boolean;
  readonly revisionHrefTemplate?: string;
  readonly hideRevisionFooter?: boolean;
  readonly onOpen: () => void;
}): ReactElement {
  const { item } = props;
  const targetBase = item.isCurrent
    ? props.apiBase
    : resolveTargetApiBase(props.apiBase, item.targetId);
  const latestRev = Math.max(
    item.isCurrent ? props.revision : 1,
    item.revision ?? 1,
  );
  const versions = usePageVersions(targetBase, latestRev);
  const olderRevs = resolveOlderRevisions({
    versions,
    latestRev,
    isCurrent: item.isCurrent,
    hasPrevious: props.hasPrevious,
  });

  if (latestRev > 1 && olderRevs.length > 0) {
    return (
      <SplitOpenButton
        item={item}
        latestRev={latestRev}
        olderRevs={olderRevs}
        revisionHrefTemplate={props.revisionHrefTemplate}
        onOpen={props.onOpen}
      />
    );
  }
  return <SolidOpenButton onOpen={props.onOpen} />;
}

function SecondaryItemAction(props: {
  readonly item: WorkbenchItem;
  readonly onResolveThread: (item: WorkbenchThreadItem) => void;
  readonly onDeleteNote?: (noteId: string) => void;
}): ReactElement | null {
  const { item } = props;
  if (item.kind === "thread") {
    const label = item.resolved ? "Reopen" : "Resolve";
    return (
      <button
        type="button"
        className="icon-btn cw-resolve"
        aria-label={label}
        data-tip={label}
        onClick={() => props.onResolveThread(item)}
      >
        {item.resolved ? <RotateCcw size={14} /> : <Check size={15} />}
      </button>
    );
  }
  if (item.kind === "note" && props.onDeleteNote) {
    const onDelete = props.onDeleteNote;
    return (
      <button
        type="button"
        className="icon-btn danger cw-delete"
        aria-label="Delete"
        data-tip="Delete"
        onClick={() => onDelete(item.note.id)}
      >
        <Trash2 size={14} />
      </button>
    );
  }
  return null;
}

export function WorkbenchPaneActions(
  props: PaneActionsProps,
): ReactElement | null {
  const { item } = props;
  const canOpen = showOpenButton(item);
  const pinDocId = getWorkbenchItemPinDocId(item);
  const isPinned = isWorkbenchItemPinned(item);

  return (
    <div className="cw-open">
      {pinDocId && (
        <PinActionButton
          pinDocId={pinDocId}
          isPinned={isPinned}
          onTogglePin={props.onTogglePin}
        />
      )}
      <SecondaryItemAction
        item={item}
        onResolveThread={props.onResolveThread}
        onDeleteNote={props.onDeleteNote}
      />
      {canOpen &&
        (item.kind === "page" && props.apiBase ? (
          <PageOpenControl
            key={item.key}
            item={item}
            apiBase={props.apiBase}
            revision={props.revision ?? 1}
            hasPrevious={Boolean(props.hasPrevious)}
            revisionHrefTemplate={props.revisionHrefTemplate}
            hideRevisionFooter={props.hideRevisionFooter}
            onOpen={() => props.onOpenItem(item)}
          />
        ) : (
          <SolidOpenButton onOpen={() => props.onOpenItem(item)} />
        ))}
    </div>
  );
}
