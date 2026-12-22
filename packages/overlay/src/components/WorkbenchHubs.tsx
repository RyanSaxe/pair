/**
 * Option B: Hubs tab list and calm, editorial, core-generic destination pane
 * inside the Bell/Search CommandSheet workbench. Works identically for
 * standalone HTML/TSX artifacts, attach_url proxied local apps, generic
 * multi-page collections, and plugin collections — zero KPI card clutter.
 */
import type { ReactElement, RefObject } from "react";
import {
  Fragment,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { useListFlip } from "../hooks/useMotionPrimitives.ts";
import {
  Archive,
  ArrowUpRight,
  Check,
  FileText,
  Globe,
  MessageSquare,
  RotateCcw,
  StickyNote,
} from "lucide-react";
import type {
  ArtifactIndexDraftSummary,
  ArtifactIndexEntry,
  ArtifactIndexPageSummary,
  ArtifactIndexThreadSummary,
} from "@ryansaxe/pair-protocol/overlay-types";
import {
  formatHubContextLabel,
  formatHubPaneKindLabel,
  formatHubSubtitle,
  formatProxyHost,
  formatRelativeAge,
  groupHubEntries,
  isHubCollectionEntry,
  isHubWorking,
  pickInitialHubSelection,
  resolveHubLiveness,
  useHubIndex,
  type HubGroups,
} from "../hooks/useHubIndex.ts";
import { isOriginRelativeHref } from "../state/notifications.ts";
import { isCoarsePointer } from "../viewport.ts";
import {
  WorkbenchHubFilterBar,
  type HubKindCountOption,
  type HubStatusFilter,
  type OpenHubFilterMenu,
} from "./WorkbenchHubFilterBar.tsx";

function preventFinePointerFocus(ev: { preventDefault: () => void }): void {
  if (!isCoarsePointer()) ev.preventDefault();
}

function resolveHubDotClass(item: ArtifactIndexEntry): string {
  if (isHubWorking(item)) return "hs-dot is-working";
  return resolveHubLiveness(item) === "live"
    ? "hs-dot is-live"
    : "hs-dot is-offline";
}

function HubDot(props: { readonly item: ArtifactIndexEntry }): ReactElement {
  const liveness = resolveHubLiveness(props.item);
  if (liveness === "archived") {
    return (
      <span className="hs-status-ic is-archived" aria-hidden="true">
        <Archive size={13} />
      </span>
    );
  }
  return (
    <span className="hs-status-ic" aria-hidden="true">
      <span className={resolveHubDotClass(props.item)} />
    </span>
  );
}

function formatLivenessLabel(item: ArtifactIndexEntry): string {
  const liveness = resolveHubLiveness(item);
  if (liveness === "archived") return "Archived";
  if (liveness === "offline") return "Offline";
  return isHubWorking(item) ? "Working" : "Live";
}

function formatPaneContextToken(item: ArtifactIndexEntry): string | null {
  if (item.format === "proxy") return formatProxyHost(item.proxyTarget);
  if (isHubCollectionEntry(item)) {
    const contextLabel = formatHubContextLabel(item);
    if (contextLabel) return contextLabel;
    if (typeof item.pageCount === "number") {
      return item.pageCount === 1 ? "1 page" : `${item.pageCount} pages`;
    }
    return null;
  }
  return `v${item.revision}`;
}

function buildPaneHeaderMeta(item: ArtifactIndexEntry): string {
  const parts = [formatLivenessLabel(item), formatHubPaneKindLabel(item)];
  const ctx = formatPaneContextToken(item);
  if (ctx) parts.push(ctx);
  const age = formatRelativeAge(item.updatedAt);
  if (age) parts.push(age);
  return parts.join(" · ");
}

export interface WorkbenchHubListProps {
  readonly groups: HubGroups;
  readonly loaded: boolean;
  readonly currentArtifactId: string;
  readonly lastVisitedId: string | null;
  readonly selectedHubId: string | null;
  readonly busyId: string | null;
  readonly isSearching: boolean;
  readonly onSelectHub: (
    item: ArtifactIndexEntry,
    fromPointer: boolean,
  ) => void;
  readonly onOpenHub: (item: ArtifactIndexEntry) => void;
  readonly onArchiveHub: (item: ArtifactIndexEntry, archived: boolean) => void;
}

function resolvePrimaryHubTag(props: {
  readonly working: boolean;
  readonly isCurrent: boolean;
  readonly isLastVisited: boolean;
}): { readonly label: string; readonly cls: string } | null {
  if (props.working) return { label: "Working", cls: "cw-hub-mini is-working" };
  if (props.isCurrent) {
    return { label: "Current", cls: "cw-hub-mini is-current" };
  }
  if (props.isLastVisited) return { label: "Last", cls: "cw-hub-mini" };
  return null;
}

function HubRowTags(props: {
  readonly working: boolean;
  readonly isCurrent: boolean;
  readonly isLastVisited: boolean;
  readonly draftCount: number;
}): ReactElement {
  const primaryTag = resolvePrimaryHubTag(props);
  const draftLabel =
    props.draftCount > 0
      ? `${props.draftCount} ${props.draftCount === 1 ? "draft" : "drafts"}`
      : null;
  return (
    <span className="cw-hub-row-tags">
      {primaryTag && <span className={primaryTag.cls}>{primaryTag.label}</span>}
      {draftLabel && <span className="cw-hub-mini is-draft">{draftLabel}</span>}
    </span>
  );
}

function WorkbenchHubRow(props: {
  readonly item: ArtifactIndexEntry;
  readonly isCurrent: boolean;
  readonly isLastVisited: boolean;
  readonly selected: boolean;
  readonly busy: boolean;
  readonly onSelect: () => void;
  readonly onOpen: () => void;
  readonly onArchive: (archived: boolean) => void;
}): ReactElement {
  const { item } = props;
  const liveness = resolveHubLiveness(item);
  const isArchived = liveness === "archived";
  const working = isHubWorking(item);
  const age = formatRelativeAge(item.updatedAt);
  const subtitle = formatHubSubtitle(item);
  const showPhoneAction = isArchived || !props.isCurrent;

  return (
    <div className="cw-hub-row-wrap" data-flip-key={item.artifactId}>
      <button
        type="button"
        role="tab"
        className={
          isArchived ? "cw-row cw-hub-row is-archived" : "cw-row cw-hub-row"
        }
        aria-selected={props.selected}
        data-unread={item.unreadCount > 0 ? "" : undefined}
        data-hub-id={item.artifactId}
        title={item.title}
        onMouseDown={preventFinePointerFocus}
        onClick={props.onSelect}
        onDoubleClick={props.onOpen}
      >
        <span className="cw-row-top">
          <HubDot item={item} />
          <span className="cw-row-t">{item.title}</span>
          <span className="cw-row-end">
            {item.unreadCount > 0 && (
              <span className="cw-hub-unread-pill">{item.unreadCount}</span>
            )}
            {age && <span className="cw-row-age">{age}</span>}
          </span>
        </span>
        <span className="cw-row-bottom cw-hub-row-bottom">
          <span className="cw-row-sub">{subtitle}</span>
          <HubRowTags
            working={working}
            isCurrent={props.isCurrent}
            isLastVisited={props.isLastVisited}
            draftCount={item.draftCount}
          />
        </span>
      </button>
      {showPhoneAction && (
        <button
          type="button"
          className="icon-btn cw-hub-phone-act"
          disabled={props.busy}
          aria-label={
            isArchived ? `Restore ${item.title}` : `Archive ${item.title}`
          }
          onClick={() => props.onArchive(!isArchived)}
        >
          {isArchived ? <RotateCcw size={15} /> : <Archive size={15} />}
        </button>
      )}
    </div>
  );
}

function resolveHubEmptyLabel(loaded: boolean, isSearching: boolean): string {
  if (!loaded) return "Loading hubs…";
  return isSearching ? "No matching hubs." : "No hubs yet.";
}

export function WorkbenchHubList(props: WorkbenchHubListProps): ReactElement {
  const listRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    const box = listRef.current;
    if (!box || !props.selectedHubId) return;
    const active = box.querySelector('[aria-selected="true"]');
    if (active instanceof HTMLElement) {
      active.scrollIntoView({ block: "nearest" });
    }
  }, [props.selectedHubId]);

  const sections: Array<{
    readonly key: string;
    readonly title: string;
    readonly items: readonly ArtifactIndexEntry[];
  }> = [
    { key: "live", title: "Live", items: props.groups.live },
    { key: "offline", title: "Offline", items: props.groups.offline },
    { key: "archived", title: "Archived", items: props.groups.archived },
  ].filter((sec) => sec.items.length > 0);
  const flipOrder = sections
    .map(
      (sec) => `${sec.key}:${sec.items.map((it) => it.artifactId).join(",")}`,
    )
    .join("|");
  useListFlip(listRef, `hubs:${props.isSearching ? 1 : 0}`, flipOrder);

  return (
    <nav className="cw-list" aria-label="Hubs list">
      {sections.length > 0 ? (
        <div
          ref={listRef}
          role="tablist"
          aria-orientation="vertical"
          aria-label="Hubs"
        >
          {sections.map((section) => (
            <Fragment key={section.key}>
              <div className="cw-sec cw-hub-sec">
                <span>{section.title}</span>
                <span className="cw-hub-sec-n">{section.items.length}</span>
              </div>
              {section.items.map((item) => (
                <WorkbenchHubRow
                  key={item.artifactId}
                  item={item}
                  isCurrent={item.artifactId === props.currentArtifactId}
                  isLastVisited={item.artifactId === props.lastVisitedId}
                  selected={item.artifactId === props.selectedHubId}
                  busy={props.busyId === item.artifactId}
                  onSelect={() => props.onSelectHub(item, true)}
                  onOpen={() => props.onOpenHub(item)}
                  onArchive={(archived) => props.onArchiveHub(item, archived)}
                />
              ))}
            </Fragment>
          ))}
        </div>
      ) : (
        <div className="cw-empty">
          {resolveHubEmptyLabel(props.loaded, props.isSearching)}
        </div>
      )}
    </nav>
  );
}

export interface WorkbenchHubPaneProps {
  readonly paneRef: RefObject<HTMLElement | null>;
  readonly item: ArtifactIndexEntry | null;
  readonly isCurrent: boolean;
  readonly isLastVisited: boolean;
  readonly busy: boolean;
  readonly onOpenHub: (item: ArtifactIndexEntry) => void;
  readonly onArchiveHub: (item: ArtifactIndexEntry, archived: boolean) => void;
  readonly onReturnToSearch?: () => void;
}

function openHref(href: string): void {
  if (isOriginRelativeHref(href)) {
    window.location.assign(href);
  }
}

function HubPagesList(props: {
  readonly pages: readonly ArtifactIndexPageSummary[];
}): ReactElement {
  return (
    <section className="cw-hub-section" aria-label="Pages">
      <div className="cw-hub-section-hd">
        <span>Pages</span>
        <span className="cw-hub-sec-n">{props.pages.length}</span>
      </div>
      <div className="cw-hub-flat-list">
        {props.pages.map((page) => (
          <button
            key={page.id}
            type="button"
            className="cw-hub-page-row"
            onClick={() => openHref(page.href)}
          >
            <FileText size={13} className="cw-hub-item-ic" aria-hidden="true" />
            <span className="cw-hub-page-title">{page.title}</span>
            <ArrowUpRight
              size={13}
              className="cw-hub-page-go"
              aria-hidden="true"
            />
          </button>
        ))}
      </div>
    </section>
  );
}

function HubThreadMark(props: {
  readonly state: ArtifactIndexThreadSummary["state"];
}): ReactElement {
  if (props.state === "unread") return <span className="cw-dot" />;
  if (props.state === "resolved") return <Check size={12} />;
  return <MessageSquare size={12} />;
}

function HubThreadsList(props: {
  readonly hubUrl: string;
  readonly threads: readonly ArtifactIndexThreadSummary[];
}): ReactElement {
  return (
    <section className="cw-hub-section" aria-label="Recent threads">
      <div className="cw-hub-section-hd">
        <span>Recent threads</span>
        <span className="cw-hub-sec-n">{props.threads.length}</span>
      </div>
      <div className="cw-hub-flat-list">
        {props.threads.map((thread) => {
          const isUnread = thread.state === "unread";
          const age = formatRelativeAge(thread.updatedAt);
          const href = `${props.hubUrl}#thread=${encodeURIComponent(thread.id)}`;
          return (
            <button
              key={thread.id}
              type="button"
              className="cw-hub-thread-row"
              data-unread={isUnread ? "" : undefined}
              onClick={() => openHref(href)}
            >
              <span className="cw-hub-thread-top">
                <span className="cw-hub-thread-mark" aria-hidden="true">
                  <HubThreadMark state={thread.state} />
                </span>
                <span className="cw-hub-thread-title">{thread.title}</span>
                {age && <span className="cw-row-age">{age}</span>}
              </span>
              {thread.excerpt && (
                <span className="cw-hub-thread-sub">
                  {thread.author === "agent" ? "Agent: " : "You: "}
                  {thread.excerpt}
                </span>
              )}
            </button>
          );
        })}
      </div>
    </section>
  );
}

function HubDraftsList(props: {
  readonly item: ArtifactIndexEntry;
  readonly drafts: readonly ArtifactIndexDraftSummary[];
  readonly onOpenHub: (item: ArtifactIndexEntry) => void;
}): ReactElement {
  return (
    <section className="cw-hub-section" aria-label="Unsent drafts">
      <div className="cw-hub-section-hd">
        <span>Unsent drafts</span>
        <span className="cw-hub-sec-n">{props.drafts.length}</span>
      </div>
      <div className="cw-hub-flat-list">
        {props.drafts.map((draft) => {
          const age = formatRelativeAge(draft.updatedAt);
          return (
            <button
              key={draft.id}
              type="button"
              className="cw-hub-draft-row"
              onClick={() => props.onOpenHub(props.item)}
            >
              <StickyNote
                size={13}
                className="cw-hub-draft-ic"
                aria-hidden="true"
              />
              <span className="cw-hub-draft-text">{draft.text}</span>
              {age && <span className="cw-row-age">{age}</span>}
            </button>
          );
        })}
      </div>
    </section>
  );
}

function buildPreviewHref(url: string): string {
  const sep = url.includes("?") ? "&" : "?";
  return `${url}${sep}__pair_preview=1`;
}

function HubLivePreview(props: {
  readonly item: ArtifactIndexEntry;
  readonly liveness: "live" | "offline" | "archived";
  readonly onOpenHub: (item: ArtifactIndexEntry) => void;
}): ReactElement {
  const { item, liveness } = props;
  if (item.format === "proxy" && liveness !== "live") {
    const host = formatProxyHost(item.proxyTarget) ?? "upstream";
    return (
      <p className="cw-hub-muted-note">
        Proxied app at <code>{host}</code> is currently offline.
      </p>
    );
  }
  const previewSrc = buildPreviewHref(item.url);
  return (
    <button
      type="button"
      className="cw-hub-preview-btn"
      aria-label={`Open ${item.title}`}
      onClick={() => props.onOpenHub(item)}
    >
      <span className="cw-hub-preview-stage" aria-hidden="true">
        <iframe
          key={previewSrc}
          src={previewSrc}
          title={`${item.title} preview`}
          className="cw-hub-preview-frame"
          sandbox="allow-scripts"
          tabIndex={-1}
          loading="lazy"
        />
      </span>
      <span className="cw-hub-preview-badge" aria-hidden="true">
        <span>Open</span>
        <ArrowUpRight size={12} />
      </span>
    </button>
  );
}

function HubPaneArchiveAction(props: {
  readonly isArchived: boolean;
  readonly isCurrent: boolean;
  readonly busy: boolean;
  readonly onStartArchive: () => void;
  readonly onRestore: () => void;
}): ReactElement | null {
  if (props.isArchived) {
    return (
      <button
        type="button"
        className="btn"
        disabled={props.busy}
        onClick={props.onRestore}
      >
        <RotateCcw size={13} aria-hidden="true" />
        <span>Restore</span>
      </button>
    );
  }
  if (props.isCurrent) return null;
  return (
    <button
      type="button"
      className="btn"
      disabled={props.busy}
      onClick={props.onStartArchive}
    >
      <Archive size={13} aria-hidden="true" />
      <span>Archive</span>
    </button>
  );
}

function HubPaneActions(props: {
  readonly item: ArtifactIndexEntry;
  readonly isArchived: boolean;
  readonly isCurrent: boolean;
  readonly confirming: boolean;
  readonly busy: boolean;
  readonly onStartArchive: () => void;
  readonly onCancelArchive: () => void;
  readonly onArchiveHub: (item: ArtifactIndexEntry, archived: boolean) => void;
  readonly onOpenHub: (item: ArtifactIndexEntry) => void;
}): ReactElement {
  if (props.confirming) {
    return (
      <span className="cw-hub-confirm">
        <span className="cw-hub-confirm-lbl">Archive hub?</span>
        <button
          type="button"
          className="hs-confirm-btn is-danger"
          disabled={props.busy}
          onClick={() => props.onArchiveHub(props.item, true)}
        >
          Confirm
        </button>
        <button
          type="button"
          className="hs-confirm-btn"
          disabled={props.busy}
          onClick={props.onCancelArchive}
        >
          Cancel
        </button>
      </span>
    );
  }
  return (
    <>
      <HubPaneArchiveAction
        isArchived={props.isArchived}
        isCurrent={props.isCurrent}
        busy={props.busy}
        onStartArchive={props.onStartArchive}
        onRestore={() => props.onArchiveHub(props.item, false)}
      />
      {props.isCurrent ? (
        <span className="cw-hub-current-pill">
          <Check size={13} aria-hidden="true" />
          <span>Current</span>
        </span>
      ) : (
        <button
          type="button"
          className="btn primary"
          onClick={() => props.onOpenHub(props.item)}
        >
          <span>Open</span>
          <ArrowUpRight size={13} aria-hidden="true" />
        </button>
      )}
    </>
  );
}

function HubPaneHeaderBlock(props: {
  readonly item: ArtifactIndexEntry;
  readonly isCurrent: boolean;
  readonly isLastVisited: boolean;
}): ReactElement {
  const { item } = props;
  const workingText = isHubWorking(item) ? item.statusText : undefined;
  return (
    <header className="cw-hub-head">
      <div className="cw-hub-title-row">
        <h2 className="cw-h">{item.title}</h2>
        {props.isLastVisited && !props.isCurrent && (
          <span className="cw-hub-last-note">Last visited</span>
        )}
      </div>
      {workingText && (
        <p className="cw-hub-working-line">
          <span className="hs-pulse" aria-hidden="true" />
          <span>{workingText}</span>
        </p>
      )}
      {item.format === "proxy" && item.proxyTarget && (
        <p className="cw-hub-origin">
          <Globe size={12} aria-hidden="true" />
          <span>{item.proxyTarget}</span>
        </p>
      )}
      {item.revisionSummary && (
        <p className="cw-hub-summary">{item.revisionSummary}</p>
      )}
    </header>
  );
}

function HubPaneBody(props: {
  readonly item: ArtifactIndexEntry;
  readonly isCurrent: boolean;
  readonly isLastVisited: boolean;
  readonly liveness: "live" | "offline" | "archived";
  readonly onOpenHub: (item: ArtifactIndexEntry) => void;
}): ReactElement {
  const { item, liveness } = props;
  const pages = item.pages ?? [];
  const threads = item.recentThreads ?? [];
  const drafts = item.drafts ?? [];

  return (
    <div className="cw-scroll cw-hub-scroll">
      <HubPaneHeaderBlock
        item={item}
        isCurrent={props.isCurrent}
        isLastVisited={props.isLastVisited}
      />

      {pages.length > 0 ? (
        <HubPagesList pages={pages} />
      ) : (
        <HubLivePreview
          item={item}
          liveness={liveness}
          onOpenHub={props.onOpenHub}
        />
      )}

      {threads.length > 0 && (
        <HubThreadsList hubUrl={item.url} threads={threads} />
      )}
      {drafts.length > 0 && (
        <HubDraftsList
          item={item}
          drafts={drafts}
          onOpenHub={props.onOpenHub}
        />
      )}
    </div>
  );
}

export function WorkbenchHubPane(props: WorkbenchHubPaneProps): ReactElement {
  const { item, isCurrent, isLastVisited, busy } = props;
  const [confirmingId, setConfirmingId] = useState<string | null>(null);

  if (!item) {
    return (
      <section
        ref={props.paneRef}
        className="cw-pane cw-hub-pane"
        tabIndex={-1}
        aria-label="Hub details"
      >
        <div className="cw-scroll" />
      </section>
    );
  }

  const liveness = resolveHubLiveness(item);
  const isArchived = liveness === "archived";

  return (
    <section
      ref={props.paneRef}
      className="cw-pane cw-hub-pane"
      tabIndex={-1}
      aria-label={`Hub details for ${item.title}`}
    >
      <div className="cw-pane-bar">
        <p className="cw-meta cw-hub-pane-meta">
          <HubDot item={item} />
          <span>{buildPaneHeaderMeta(item)}</span>
        </p>

        <div className="cw-open">
          <HubPaneActions
            item={item}
            isArchived={isArchived}
            isCurrent={isCurrent}
            confirming={confirmingId === item.artifactId}
            busy={busy}
            onStartArchive={() => setConfirmingId(item.artifactId)}
            onCancelArchive={() => setConfirmingId(null)}
            onArchiveHub={(target, archived) => {
              setConfirmingId(null);
              props.onArchiveHub(target, archived);
            }}
            onOpenHub={props.onOpenHub}
          />
        </div>
      </div>

      <HubPaneBody
        item={item}
        isCurrent={isCurrent}
        isLastVisited={isLastVisited}
        liveness={liveness}
        onOpenHub={props.onOpenHub}
      />
    </section>
  );
}

export interface WorkbenchHubsController {
  readonly groups: HubGroups;
  readonly loaded: boolean;
  readonly busyId: string | null;
  readonly lastVisitedId: string | null;
  readonly liveCount: number;
  readonly activeCount: number;
  readonly statusFilter: HubStatusFilter;
  readonly statusCounts: {
    readonly all: number;
    readonly live: number;
    readonly offline: number;
    readonly archived: number;
  };
  readonly kindCounts: readonly HubKindCountOption[];
  readonly selectedKind: string | null;
  readonly setStatusFilter: (next: HubStatusFilter) => void;
  readonly setSelectedKind: (next: string | null) => void;
  readonly selectedHub: ArtifactIndexEntry | null;
  readonly selectHub: (item: ArtifactIndexEntry) => void;
  readonly moveSelection: (delta: number) => void;
  readonly openHub: (item: ArtifactIndexEntry | null) => void;
  readonly setArchived: (item: ArtifactIndexEntry, archived: boolean) => void;
}

function collectHubKindCounts(
  hubs: readonly ArtifactIndexEntry[],
): HubKindCountOption[] {
  const counts = new Map<string, number>();
  for (const item of hubs) {
    const label = formatHubPaneKindLabel(item);
    counts.set(label, (counts.get(label) ?? 0) + 1);
  }
  return Array.from(counts.entries())
    .map(([label, count]) => ({ label, count }))
    .toSorted((a, b) => a.label.localeCompare(b.label));
}

function filterHubEntries(
  hubs: readonly ArtifactIndexEntry[],
  statusFilter: HubStatusFilter,
  selectedKind: string | null,
): ArtifactIndexEntry[] {
  return hubs.filter((item) => {
    if (statusFilter !== "all" && resolveHubLiveness(item) !== statusFilter) {
      return false;
    }
    if (selectedKind && formatHubPaneKindLabel(item) !== selectedKind) {
      return false;
    }
    return true;
  });
}

export function useWorkbenchHubsController(opts: {
  readonly enabled: boolean;
  readonly hubBase: string;
  readonly currentArtifactId: string;
  readonly query: string;
  readonly onClose: () => void;
}): WorkbenchHubsController {
  const hubIndex = useHubIndex(
    opts.hubBase,
    opts.currentArtifactId,
    opts.enabled,
  );
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [statusFilter, setStatusFilter] = useState<HubStatusFilter>("all");
  const [selectedKind, setSelectedKind] = useState<string | null>(null);
  const needle = opts.query.trim().toLowerCase();

  const baseGroups = useMemo(
    () =>
      groupHubEntries(opts.enabled ? hubIndex.hubs : [], {
        needle,
        lastVisitedId: hubIndex.lastVisitedId,
      }),
    [opts.enabled, hubIndex.hubs, needle, hubIndex.lastVisitedId],
  );

  const statusCounts = useMemo(
    () => ({
      all: baseGroups.allOrdered.length,
      live: baseGroups.live.length,
      offline: baseGroups.offline.length,
      archived: baseGroups.archived.length,
    }),
    [baseGroups],
  );

  const kindCounts = useMemo(
    () => collectHubKindCounts(baseGroups.allOrdered),
    [baseGroups.allOrdered],
  );

  const filteredSource = useMemo(
    () =>
      filterHubEntries(
        opts.enabled ? hubIndex.hubs : [],
        statusFilter,
        selectedKind,
      ),
    [opts.enabled, hubIndex.hubs, statusFilter, selectedKind],
  );

  const groups = useMemo(
    () =>
      groupHubEntries(filteredSource, {
        needle,
        lastVisitedId: hubIndex.lastVisitedId,
      }),
    [filteredSource, needle, hubIndex.lastVisitedId],
  );

  const activeId = useMemo(() => {
    if (
      selectedId &&
      groups.allOrdered.some((item) => item.artifactId === selectedId)
    ) {
      return selectedId;
    }
    return pickInitialHubSelection(
      groups.allOrdered,
      opts.currentArtifactId,
      hubIndex.lastVisitedId,
    );
  }, [
    selectedId,
    groups.allOrdered,
    opts.currentArtifactId,
    hubIndex.lastVisitedId,
  ]);

  const selectedHub = useMemo(
    () =>
      groups.allOrdered.find((item) => item.artifactId === activeId) ?? null,
    [groups.allOrdered, activeId],
  );

  const selectHub = useCallback((item: ArtifactIndexEntry): void => {
    setSelectedId(item.artifactId);
  }, []);

  const moveSelection = useCallback(
    (delta: number): void => {
      const items = groups.allOrdered;
      if (items.length === 0) return;
      const curIdx = activeId
        ? items.findIndex((item) => item.artifactId === activeId)
        : -1;
      const nextIdx =
        curIdx < 0 ? 0 : (curIdx + delta + items.length) % items.length;
      const next = items[nextIdx];
      if (next) setSelectedId(next.artifactId);
    },
    [groups.allOrdered, activeId],
  );

  const openHub = useCallback(
    (item: ArtifactIndexEntry | null): void => {
      if (!item) return;
      if (item.artifactId === opts.currentArtifactId) {
        opts.onClose();
        return;
      }
      if (isOriginRelativeHref(item.url)) {
        window.location.assign(item.url);
      }
    },
    [opts],
  );

  const setArchived = useCallback(
    (item: ArtifactIndexEntry, archived: boolean): void => {
      void hubIndex.setArchived(item, archived);
    },
    [hubIndex],
  );

  return {
    groups,
    loaded: hubIndex.loaded,
    busyId: hubIndex.busyId,
    lastVisitedId: hubIndex.lastVisitedId,
    liveCount: hubIndex.liveCount,
    activeCount: hubIndex.activeCount,
    statusFilter,
    statusCounts,
    kindCounts,
    selectedKind,
    setStatusFilter,
    setSelectedKind,
    selectedHub,
    selectHub,
    moveSelection,
    openHub,
    setArchived,
  };
}

export function WorkbenchHubsSplit(props: {
  readonly hubsCtrl: WorkbenchHubsController;
  readonly artifactId: string;
  readonly query: string;
  readonly paneRef: RefObject<HTMLElement | null>;
  readonly openMenu: OpenHubFilterMenu;
  readonly onOpenMenuChange: (next: OpenHubFilterMenu) => void;
  readonly isPhone: () => boolean;
  readonly onMobileDetail: () => void;
  readonly onFocusSearch: () => void;
}): ReactElement {
  const { hubsCtrl, artifactId, openMenu, onOpenMenuChange } = props;
  const selectedHub = hubsCtrl.selectedHub;
  const isFiltered =
    props.query.trim().length > 0 ||
    hubsCtrl.statusFilter !== "all" ||
    hubsCtrl.selectedKind !== null;
  return (
    <>
      <WorkbenchHubFilterBar
        statusFilter={hubsCtrl.statusFilter}
        statusCounts={hubsCtrl.statusCounts}
        kindCounts={hubsCtrl.kindCounts}
        selectedKind={hubsCtrl.selectedKind}
        openMenu={openMenu}
        onOpenMenuChange={onOpenMenuChange}
        onSelectStatus={hubsCtrl.setStatusFilter}
        onSelectKind={hubsCtrl.setSelectedKind}
        onReturnFocus={props.onFocusSearch}
      />
      <WorkbenchHubList
        groups={hubsCtrl.groups}
        loaded={hubsCtrl.loaded}
        currentArtifactId={artifactId}
        lastVisitedId={hubsCtrl.lastVisitedId}
        selectedHubId={selectedHub?.artifactId ?? null}
        busyId={hubsCtrl.busyId}
        isSearching={isFiltered}
        onSelectHub={(item, fromPointer) => {
          onOpenMenuChange(null);
          if (fromPointer && props.isPhone()) {
            hubsCtrl.openHub(item);
            return;
          }
          hubsCtrl.selectHub(item);
          if (fromPointer && !props.isPhone()) props.onFocusSearch();
        }}
        onOpenHub={(item) => hubsCtrl.openHub(item)}
        onArchiveHub={hubsCtrl.setArchived}
      />
      <WorkbenchHubPane
        paneRef={props.paneRef}
        item={selectedHub}
        isCurrent={selectedHub?.artifactId === artifactId}
        isLastVisited={selectedHub?.artifactId === hubsCtrl.lastVisitedId}
        busy={
          selectedHub !== null && hubsCtrl.busyId === selectedHub.artifactId
        }
        onOpenHub={(item) => hubsCtrl.openHub(item)}
        onArchiveHub={hubsCtrl.setArchived}
        onReturnToSearch={props.onFocusSearch}
      />
    </>
  );
}
