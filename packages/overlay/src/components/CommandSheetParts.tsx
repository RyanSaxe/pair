/**
 * Subcomponents and pure filtering helpers for CommandSheet: search bar,
 * live update summary card, local artifacts switcher list, and quiet
 * Snapshots disclosure footer.
 */
import type { KeyboardEvent, ReactElement, RefObject } from "react";
import { useCallback, useRef, useState } from "react";
import {
  ArrowUpRight,
  Check,
  ChevronsUpDown,
  ExternalLink,
  History,
  Pin,
  RefreshCw,
  Search,
  X,
} from "lucide-react";
import type { NotificationItem, SearchHit } from "@ryansaxe/pair-protocol";
import type {
  ArtifactIndexEntry,
  FeedbackState,
  ReplyCard,
  SnapshotSummary,
} from "@ryansaxe/pair-protocol/overlay-types";
import { findNoteOutcome } from "../actions.ts";
import { formatAnchorLabel } from "../anchors.ts";
import { useMenuDismiss } from "../hooks/useCommandSheetData.ts";
import { computeItemNumbers } from "../itemNumbers.ts";
import { renderBlockMarkdown } from "../markdown.tsx";
import { buildRevisionHref, reloadLatestRevision } from "../route.ts";
import { isOriginRelativeHref } from "../state/notifications.ts";
import { parseSnippetHighlights } from "../state/search.ts";
import type { SheetAccordionItem } from "./CommandSheetItem.tsx";

export type CommandSheetTab = "all" | "updates" | "threads" | "notes" | "pages";

export const TAB_ORDER: readonly CommandSheetTab[] = [
  "all",
  "updates",
  "threads",
  "notes",
  "pages",
];

export function stepSheetTab(
  current: CommandSheetTab,
  delta: number,
): CommandSheetTab {
  const idx = TAB_ORDER.indexOf(current);
  const next = (idx + delta + TAB_ORDER.length) % TAB_ORDER.length;
  return TAB_ORDER[next] ?? "all";
}

export function collectSheetItems(
  feedback: FeedbackState,
  unreadThreadIds: ReadonlySet<string>,
): SheetAccordionItem[] {
  const numbers = computeItemNumbers(
    feedback.notes,
    feedback.threads,
    feedback.artifactId,
  );
  const items: SheetAccordionItem[] = [];
  for (const thread of feedback.threads) {
    items.push({
      kind: "thread",
      thread,
      number: numbers.get(thread.id) ?? 1,
      unread: unreadThreadIds.has(thread.id),
    });
  }
  for (const note of feedback.notes) {
    items.push({
      kind: "note",
      note,
      number: numbers.get(note.id) ?? 1,
      outcome: note.submittedIn
        ? findNoteOutcome(note.id, feedback.submissions)
        : null,
    });
  }
  items.sort((a, b) => {
    const aUnread = a.kind === "thread" && a.unread ? 1 : 0;
    const bUnread = b.kind === "thread" && b.unread ? 1 : 0;
    if (aUnread !== bUnread) return bUnread - aUnread;
    const aTime = a.kind === "thread" ? a.thread.updatedAt : a.note.updatedAt;
    const bTime = b.kind === "thread" ? b.thread.updatedAt : b.note.updatedAt;
    return bTime.localeCompare(aTime);
  });
  return items;
}

export function matchesItemQuery(
  item: SheetAccordionItem,
  needle: string,
): boolean {
  if (!needle) return true;
  if (item.kind === "thread") {
    const anchor = formatAnchorLabel(item.thread.anchor).toLowerCase();
    if (anchor.includes(needle)) return true;
    return item.thread.messages.some((m) =>
      m.markdown.toLowerCase().includes(needle),
    );
  }
  const anchor = formatAnchorLabel(item.note.anchor).toLowerCase();
  return (
    anchor.includes(needle) ||
    item.note.text.toLowerCase().includes(needle) ||
    (item.outcome?.text.toLowerCase().includes(needle) ?? false)
  );
}

export function filterItemsByTab(
  items: readonly SheetAccordionItem[],
  tab: CommandSheetTab,
): SheetAccordionItem[] {
  if (tab === "updates") {
    return items.filter((item) => item.kind === "thread" && item.unread);
  }
  if (tab === "threads") {
    return items.filter((item) => item.kind === "thread");
  }
  if (tab === "notes") {
    return items.filter((item) => item.kind === "note");
  }
  return [...items];
}

export function matchesNotificationQuery(
  item: NotificationItem,
  needle: string,
): boolean {
  if (!needle) return true;
  return (
    item.title.toLowerCase().includes(needle) ||
    item.summary.toLowerCase().includes(needle) ||
    item.namespace.toLowerCase().includes(needle)
  );
}

export function filterArtifactsList(
  artifacts: readonly ArtifactIndexEntry[],
  opts: { currentArtifactId: string; currentTitle: string; revision: number },
  query: string,
): ArtifactIndexEntry[] {
  const needle = query.trim().toLowerCase();
  const list: ArtifactIndexEntry[] =
    artifacts.length > 0
      ? [...artifacts]
      : [
          {
            artifactId: opts.currentArtifactId,
            title: opts.currentTitle || "Current artifact",
            format: "html",
            url: `/a/${encodeURIComponent(opts.currentArtifactId)}/`,
            updatedAt: "",
            revision: opts.revision,
            unreadCount: 0,
            draftCount: 0,
          },
        ];
  return list.filter(
    (entry) =>
      !needle ||
      entry.title.toLowerCase().includes(needle) ||
      entry.artifactId.toLowerCase().includes(needle),
  );
}

function sheetNavDelta(event: KeyboardEvent<HTMLInputElement>): number {
  if (event.key === "ArrowDown") return 1;
  if (event.key === "ArrowUp") return -1;
  if (!event.ctrlKey || event.metaKey || event.altKey) return 0;
  const lower = event.key.toLowerCase();
  if (lower === "j") return 1;
  return lower === "k" ? -1 : 0;
}

export function handleSheetSearchKey(
  event: KeyboardEvent<HTMLInputElement>,
  ctx: {
    rowCount: number;
    onCycleTab: (delta: number) => void;
    onMoveSelection: (delta: number) => void;
    onActivateSelected: () => void;
  },
): void {
  if (event.key === "Tab") {
    event.preventDefault();
    event.stopPropagation();
    ctx.onCycleTab(event.shiftKey ? -1 : 1);
    return;
  }
  const delta = sheetNavDelta(event);
  if (delta !== 0) {
    event.preventDefault();
    if (ctx.rowCount > 0) ctx.onMoveSelection(delta);
    return;
  }
  if (event.key === "Enter" && ctx.rowCount > 0) {
    event.preventDefault();
    ctx.onActivateSelected();
  }
}

export function SheetSearchBar(props: {
  searchRef: RefObject<HTMLInputElement | null>;
  query: string;
  onQueryChange: (next: string) => void;
  onKeyDown: (ev: KeyboardEvent<HTMLInputElement>) => void;
  onToggleFullscreen: () => void;
  onClose: () => void;
}): ReactElement {
  return (
    <div
      className="cs-search"
      onDoubleClick={(ev) => {
        if (ev.target === ev.currentTarget) props.onToggleFullscreen();
      }}
    >
      <Search size={15} className="cs-search-ic" aria-hidden="true" />
      <div className="cs-search-field">
        <input
          ref={props.searchRef}
          type="search"
          className="cs-search-input"
          data-has-query={props.query ? "true" : "false"}
          placeholder="Search updates, notes, threads, or pages…"
          aria-label="Search updates, notes, threads, or pages"
          value={props.query}
          onChange={(e) => props.onQueryChange(e.target.value)}
          onKeyDown={props.onKeyDown}
        />
        <button
          type="button"
          className="cs-search-clear"
          data-visible={props.query ? "true" : "false"}
          aria-label="Clear search"
          aria-hidden={!props.query}
          tabIndex={props.query ? 0 : -1}
          onClick={() => {
            props.onQueryChange("");
            props.searchRef.current?.focus();
          }}
        >
          Clear
        </button>
      </div>
      <span className="cs-search-sep" aria-hidden="true" />
      <button
        type="button"
        className="icon-btn"
        aria-label="Close review sheet"
        onClick={props.onClose}
      >
        <X size={15} />
      </button>
    </div>
  );
}

function UpdateJumpLinks(props: {
  reply: ReplyCard;
  feedback: FeedbackState;
  revision: number;
  needsReload: boolean;
  onJumpNote: (noteId: string) => void;
}): ReactElement | null {
  const { reply } = props;
  const noteLabels = (reply.notes ?? []).map((n) => {
    const found = props.feedback.notes.find((item) => item.id === n.noteId);
    const label = found
      ? formatAnchorLabel(found.anchor).replaceAll(/^[“”]+|[“”]+$/g, "")
      : n.text;
    const short =
      label.length > 28 ? `${label.slice(0, 27).trimEnd()}…` : label;
    return { noteId: n.noteId, label: short };
  });
  const nextUrl =
    reply.outcome === "new_artifact" ? reply.nextArtifactUrl : undefined;
  if (noteLabels.length === 0 && !props.needsReload && !nextUrl) return null;

  return (
    <div className="cs-update-links">
      {noteLabels.map((item) => (
        <button
          key={item.noteId}
          type="button"
          className="cs-jump-link"
          onClick={() => props.onJumpNote(item.noteId)}
        >
          <span>{item.label}</span>
          <ArrowUpRight size={12} />
        </button>
      ))}
      {props.needsReload && (
        <button
          type="button"
          className="cs-jump-link strong"
          onClick={reloadLatestRevision}
        >
          <RefreshCw size={12} />
          <span>Load rev {props.revision}</span>
        </button>
      )}
      {nextUrl && (
        <a
          className="cs-jump-link strong"
          href={nextUrl}
          target="_blank"
          rel="noreferrer"
        >
          <ExternalLink size={12} />
          <span>Open new artifact</span>
        </a>
      )}
    </div>
  );
}

export function LiveUpdateSummary(props: {
  reply: ReplyCard;
  feedback: FeedbackState;
  revision: number;
  loadedRevision: number;
  hidden: boolean;
  onToggleHidden: () => void;
  onJumpNote: (noteId: string) => void;
}): ReactElement {
  const { reply } = props;
  if (props.hidden) {
    return (
      <div className="cs-update-collapsed">
        <span className="status-dot is-ok" aria-hidden="true" />
        <span>Agent updated · {reply.summary.slice(0, 56)}</span>
        <button
          type="button"
          className="btn-link"
          onClick={props.onToggleHidden}
        >
          Show
        </button>
      </div>
    );
  }

  return (
    <div className="cs-update-card">
      <div className="cs-update-hd">
        <span className="cs-update-who">
          <span className="status-dot is-ok" aria-hidden="true" />
          <b>Agent · just now</b>
        </span>
        <span className="cs-update-right">
          <span className="cs-update-tag">
            {reply.outcome === "updated" ? "Live page updated" : "Replied"}
          </span>
          <button
            type="button"
            className="btn-link"
            onClick={props.onToggleHidden}
          >
            Hide
          </button>
        </span>
      </div>
      <div className="cs-update-body">{renderBlockMarkdown(reply.summary)}</div>
      <UpdateJumpLinks
        reply={reply}
        feedback={props.feedback}
        revision={props.revision}
        needsReload={props.revision > props.loadedRevision}
        onJumpNote={props.onJumpNote}
      />
    </div>
  );
}

export function NamespaceFilterBar(props: {
  namespaces: readonly string[];
  activeNamespace: string | null;
  onSelect: (ns: string | null) => void;
}): ReactElement | null {
  if (props.namespaces.length === 0 && props.activeNamespace === null) {
    return null;
  }
  return (
    <fieldset className="cs-ns-bar" aria-label="Filter by namespace">
      <button
        type="button"
        className={
          props.activeNamespace === null ? "cs-ns-chip active" : "cs-ns-chip"
        }
        aria-pressed={props.activeNamespace === null}
        onClick={() => props.onSelect(null)}
      >
        All
      </button>
      {props.namespaces.map((ns) => {
        const active = props.activeNamespace === ns;
        return (
          <button
            key={ns}
            type="button"
            className={active ? "cs-ns-chip active" : "cs-ns-chip"}
            aria-pressed={active}
            onClick={() => props.onSelect(active ? null : ns)}
          >
            {ns}
          </button>
        );
      })}
    </fieldset>
  );
}

function keySnippetSegments(
  text: string,
  query?: string,
): Array<{
  seg: ReturnType<typeof parseSnippetHighlights>[number];
  key: string;
}> {
  const segments = parseSnippetHighlights(text, query);
  const out: Array<{
    seg: ReturnType<typeof parseSnippetHighlights>[number];
    key: string;
  }> = [];
  let offset = 0;
  for (const seg of segments) {
    out.push({ seg, key: `${offset}:${seg.match ? "m" : "t"}:${seg.text}` });
    offset += seg.text.length;
  }
  return out;
}

function HighlightedText(props: {
  text: string;
  query?: string;
}): ReactElement {
  const keyed = keySnippetSegments(props.text, props.query);
  return (
    <>
      {keyed.map(({ seg, key }) =>
        seg.match ? (
          <mark key={key} className="cs-hl">
            {seg.text}
          </mark>
        ) : (
          <span key={key}>{seg.text}</span>
        ),
      )}
    </>
  );
}

function HighlightedSnippet(props: {
  snippet: string;
  query?: string;
}): ReactElement | null {
  const keyed = keySnippetSegments(props.snippet, props.query);
  if (keyed.length === 0) return null;
  return (
    <span className="cs-row-sub">
      {keyed.map(({ seg, key }) =>
        seg.match ? (
          <mark key={key} className="cs-hl">
            {seg.text}
          </mark>
        ) : (
          <span key={key}>{seg.text}</span>
        ),
      )}
    </span>
  );
}

export function HubSearchHitsList(props: {
  hits: readonly SearchHit[];
  currentArtifactId: string;
  selectedIndex: number;
  indexOffset?: number;
  query?: string;
  onTogglePin: (hit: SearchHit) => void;
}): ReactElement {
  const offset = props.indexOffset ?? 0;
  return (
    <div className="cs-artifacts">
      {props.hits.map((hit, idx) => {
        const { document: doc } = hit;
        const isCurrent = doc.targetId === props.currentArtifactId;
        const isPinned = doc.tier === "pinned";
        const safeHref = isOriginRelativeHref(doc.href) ? doc.href : "/";
        const tipPos = idx === 0 ? "bottom" : undefined;
        return (
          <div
            key={doc.id}
            className={isCurrent ? "cs-art-row current" : "cs-art-row"}
            data-selected={
              offset + idx === props.selectedIndex ? "true" : undefined
            }
          >
            <a href={safeHref} className="cs-art-main cs-art-link">
              <span className="cs-row-title-line">
                <span className="cs-row-title">
                  <HighlightedText text={doc.title} query={props.query} />
                </span>
                <span className="cs-ns-tag">{doc.namespace}</span>
                {isPinned && <span className="cs-pin-tag">Pinned</span>}
              </span>
              <HighlightedSnippet snippet={hit.snippet} query={props.query} />
            </a>
            <span className="cs-row-meta cs-curate-actions">
              <button
                type="button"
                className={isPinned ? "icon-btn active" : "icon-btn"}
                data-tip={isPinned ? "Unpin" : "Pin"}
                data-tip-pos={tipPos}
                aria-label={
                  isPinned ? `Unpin ${doc.title}` : `Pin ${doc.title}`
                }
                aria-pressed={isPinned}
                onClick={() => props.onTogglePin(hit)}
              >
                <Pin size={13} />
              </button>
              <a
                href={safeHref}
                className="icon-btn"
                aria-label={`Open ${doc.title}`}
              >
                <ArrowUpRight size={13} />
              </a>
            </span>
          </div>
        );
      })}
    </div>
  );
}

function resolveNotificationHref(item: NotificationItem): string {
  if (isOriginRelativeHref(item.href)) return item.href;
  if (isOriginRelativeHref(item.fallbackHref)) return item.fallbackHref;
  return "/";
}

function NotificationRow(props: {
  item: NotificationItem;
  isHere: boolean;
  selected: boolean;
  onMarkRead: (id: string) => void;
  onJump: (item: NotificationItem) => void;
}): ReactElement {
  const { item, isHere } = props;
  const safeHref = resolveNotificationHref(item);
  return (
    <div
      className={item.unread ? "bell-row unread" : "bell-row"}
      data-notification-id={item.id}
      data-selected={props.selected ? "true" : undefined}
    >
      <div className="bell-row-main">
        <div className="bell-row-title-line">
          {item.unread && (
            <span className="status-dot is-accent" aria-label="Unread" />
          )}
          <span className="cs-row-title">{item.title}</span>
          <span className="bell-age">{formatSnapshotAge(item.createdAt)}</span>
        </div>
        <div className="cs-row-sub">{item.summary}</div>
      </div>
      <div className="bell-row-actions">
        {item.unread && (
          <button
            type="button"
            className="btn-link"
            onClick={() => props.onMarkRead(item.id)}
          >
            Mark read
          </button>
        )}
        {isHere ? (
          <button
            type="button"
            className="cs-jump-link strong"
            onClick={() => props.onJump(item)}
          >
            <span>Jump</span>
            <ArrowUpRight size={12} />
          </button>
        ) : (
          <a
            href={safeHref}
            className="cs-jump-link strong"
            onClick={() => {
              if (item.unread) props.onMarkRead(item.id);
            }}
          >
            <span>Jump</span>
            <ArrowUpRight size={12} />
          </a>
        )}
      </div>
    </div>
  );
}

export function NotificationsGroupSection(props: {
  label: string;
  items: readonly NotificationItem[];
  isHere: boolean;
  selectedIndex: number;
  indexOffset: number;
  onMarkRead: (id: string) => void;
  onJump: (item: NotificationItem) => void;
}): ReactElement | null {
  if (props.items.length === 0) return null;
  return (
    <div className="bell-sec">
      <div className="cs-group-label">
        <span>{props.label}</span>
        <span className="cs-tab-cnt">{props.items.length}</span>
      </div>
      {props.items.map((item, idx) => (
        <NotificationRow
          key={item.id}
          item={item}
          isHere={props.isHere}
          selected={props.indexOffset + idx === props.selectedIndex}
          onMarkRead={props.onMarkRead}
          onJump={props.onJump}
        />
      ))}
    </div>
  );
}

export function ArtifactsTabList(props: {
  filtered: readonly ArtifactIndexEntry[];
  loaded: boolean;
  currentArtifactId: string;
  selectedIndex: number;
  indexOffset?: number;
  hideFooter?: boolean;
}): ReactElement {
  const offset = props.indexOffset ?? 0;
  return (
    <div className="cs-artifacts">
      {props.filtered.map((entry, idx) => {
        const isCurrent = entry.artifactId === props.currentArtifactId;
        return (
          <a
            key={entry.artifactId}
            href={entry.url}
            className={isCurrent ? "cs-art-row current" : "cs-art-row"}
            data-selected={
              offset + idx === props.selectedIndex ? "true" : undefined
            }
          >
            <span className="cs-art-main">
              <span className="cs-row-title">{entry.title}</span>
              <span className="cs-row-sub">
                {entry.format.toUpperCase()} · rev {entry.revision}
                {isCurrent ? " · current" : ""}
              </span>
            </span>
            <span className="cs-row-meta">
              {entry.unreadCount > 0 && (
                <span
                  className="status-dot is-accent"
                  aria-label={`${entry.unreadCount} unread`}
                />
              )}
              {entry.draftCount > 0 && (
                <span>
                  {entry.draftCount}{" "}
                  {entry.draftCount === 1 ? "draft" : "drafts"}
                </span>
              )}
              <ArrowUpRight size={13} />
            </span>
          </a>
        );
      })}
      {!props.hideFooter && props.loaded && props.filtered.length === 0 && (
        <div className="cs-empty">No matching artifacts.</div>
      )}
    </div>
  );
}

function formatSnapshotAge(iso: string): string {
  if (!iso) return "";
  const diffMs = Date.now() - Date.parse(iso);
  if (!Number.isFinite(diffMs) || diffMs < 60_000) return "just now";
  const mins = Math.floor(diffMs / 60_000);
  if (mins < 60) return `${mins}m ago`;
  const hrs = Math.floor(mins / 60);
  if (hrs < 24) return `${hrs}h ago`;
  return `${Math.floor(hrs / 24)}d ago`;
}

function collectOlderSnapshots(
  snapshots: readonly SnapshotSummary[],
  opts: { revision: number; hasPrevious: boolean; artifactTitle: string },
): SnapshotSummary[] {
  const older = snapshots
    .filter((snap) => snap.revision !== opts.revision)
    .toSorted((a, b) => b.revision - a.revision);
  if (older.length > 0) return older;
  if (opts.hasPrevious && opts.revision > 1) {
    return [
      {
        revision: opts.revision - 1,
        format: "html",
        updatedAt: "",
        title: opts.artifactTitle,
      },
    ];
  }
  return [];
}

function snapshotSubtitle(
  snap: SnapshotSummary,
  currentRevision: number,
  currentTitle: string,
): string {
  if (snap.revision === currentRevision - 1 && snap.title === currentTitle) {
    return "Before latest update";
  }
  return snap.title;
}

function RevisionMenu(props: {
  artifactId: string;
  revisionHrefTemplate?: string;
  revision: number;
  currentTitle: string;
  currentAge: string;
  olderSnapshots: readonly SnapshotSummary[];
  onClose: () => void;
}): ReactElement {
  return (
    <div className="cs-rev-menu" role="menu" aria-label="Artifact revisions">
      <div className="cs-rev-menu-hd">
        <span>Revisions</span>
        <span className="cs-rev-menu-note">Opens snapshot in new tab</span>
      </div>
      <div className="cs-rev-list">
        <button
          type="button"
          role="menuitemradio"
          aria-checked="true"
          className="cs-rev-row current"
          onClick={props.onClose}
        >
          <span className="cs-rev-check" aria-hidden="true">
            <Check size={14} />
          </span>
          <span className="cs-rev-main">
            <span className="cs-rev-title-line">
              <span className="cs-rev-num">Rev {props.revision}</span>
              <span className="cs-rev-badge">Current</span>
            </span>
            {props.currentTitle && (
              <span className="cs-rev-sub">{props.currentTitle}</span>
            )}
          </span>
          {props.currentAge && (
            <span className="cs-rev-meta">{props.currentAge}</span>
          )}
        </button>
        {props.olderSnapshots.map((snap) => {
          const subtitle = snapshotSubtitle(
            snap,
            props.revision,
            props.currentTitle,
          );
          const age = formatSnapshotAge(snap.updatedAt);
          return (
            <a
              key={snap.revision}
              role="menuitem"
              className="cs-rev-row"
              href={buildRevisionHref(
                props.artifactId,
                snap.revision,
                props.revisionHrefTemplate,
              )}
              target="_blank"
              rel="noreferrer"
              onClick={props.onClose}
            >
              <span className="cs-rev-check" aria-hidden="true" />
              <span className="cs-rev-main">
                <span className="cs-rev-title-line">
                  <span className="cs-rev-num">Rev {snap.revision}</span>
                </span>
                {subtitle && <span className="cs-rev-sub">{subtitle}</span>}
              </span>
              <span className="cs-rev-meta">
                {age && <span>{age}</span>}
                <ArrowUpRight size={12} aria-hidden="true" />
              </span>
            </a>
          );
        })}
      </div>
    </div>
  );
}

export function SnapshotsFooter(props: {
  artifactId: string;
  artifactTitle: string;
  revision: number;
  hasPrevious: boolean;
  revisionHrefTemplate?: string;
  hideRevisionFooter?: boolean;
  snapshots: readonly SnapshotSummary[];
}): ReactElement {
  const [open, setOpen] = useState(false);
  const wrapRef = useRef<HTMLDivElement | null>(null);
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const dismissMenu = useCallback((viaKeyboard: boolean): void => {
    setOpen(false);
    if (viaKeyboard) triggerRef.current?.focus({ preventScroll: true });
  }, []);
  useMenuDismiss(open, wrapRef, dismissMenu);

  const olderSnapshots = collectOlderSnapshots(props.snapshots, {
    revision: props.revision,
    hasPrevious: props.hasPrevious,
    artifactTitle: props.artifactTitle,
  });
  const showRevSwitcher =
    !props.hideRevisionFooter && olderSnapshots.length > 0;
  const currentSnap = props.snapshots.find(
    (snap) => snap.revision === props.revision,
  );
  const currentTitle = currentSnap?.title || props.artifactTitle;
  const currentAge = formatSnapshotAge(currentSnap?.updatedAt ?? "");

  return (
    <div ref={wrapRef} className="cs-ft-wrap">
      {open && showRevSwitcher && (
        <RevisionMenu
          artifactId={props.artifactId}
          revisionHrefTemplate={props.revisionHrefTemplate}
          revision={props.revision}
          currentTitle={currentTitle}
          currentAge={currentAge}
          olderSnapshots={olderSnapshots}
          onClose={() => setOpen(false)}
        />
      )}
      <div className="cs-ft">
        <div className="cs-ft-hints" aria-hidden="true">
          <span className="cs-hint">
            <kbd className="cs-kbd">↑↓</kbd>
            <span>Move</span>
          </span>
          <span className="cs-hint">
            <kbd className="cs-kbd">Tab</kbd>
            <span>Filter</span>
          </span>
          <span className="cs-hint">
            <kbd className="cs-kbd">↵</kbd>
            <span>Open</span>
          </span>
        </div>
        {showRevSwitcher && (
          <button
            ref={triggerRef}
            type="button"
            className="cs-rev-trigger"
            data-open={open ? "true" : undefined}
            aria-haspopup="menu"
            aria-expanded={open}
            onClick={() => setOpen((prev) => !prev)}
          >
            <History size={13} aria-hidden="true" />
            <span>Rev {props.revision} · Current</span>
            <ChevronsUpDown size={12} aria-hidden="true" />
          </button>
        )}
      </div>
    </div>
  );
}
