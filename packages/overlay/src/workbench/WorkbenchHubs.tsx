/**
 * Hubs split view inside the CommandSheet workbench: filter bar, Live/Offline/
 * Archived list rows with unseen delta pills, and right-hand detail pane with
 * pages, live preview, recent threads, unsent drafts, and archive/undo toast.
 * Pure UI — zero `useEffect` / `useLayoutEffect`.
 */
import type { ReactElement, RefObject } from "react";
import { Fragment, useRef, useState } from "react";
import {
  Archive,
  ArrowUpRight,
  Check,
  FileText,
  Globe,
  Layers,
  MessageSquare,
  RotateCcw,
  Sparkles,
  StickyNote,
} from "lucide-react";
import { detectDocumentTheme } from "@ryansaxe/pair-protocol/page-theme";
import type {
  ArtifactIndexDraftSummary,
  ArtifactIndexEntry,
  ArtifactIndexPageSummary,
  ArtifactIndexThreadSummary,
} from "@ryansaxe/pair-protocol/overlay-types";
import { useListFlip } from "../hooks/surfaceMotion.ts";
import { useListSelectionSync } from "../hooks/useWorkbenchLifecycle.ts";
import { isOriginRelativeHref } from "../state/notifications.ts";
import { formatCompactAge, formatRelativeAge } from "../state/timeFormat.ts";
import { isCoarsePointer } from "../viewport.ts";
import {
  formatHubContextLabel,
  formatHubPaneKindLabel,
  formatHubSubtitle,
  formatProxyHost,
  isHubCollectionEntry,
  isHubWorking,
  resolveHubLiveness,
  type HubArchiveToast,
  type HubGroups,
  type HubLiveness,
  type HubUnseenDelta,
} from "./hubDataClient.ts";
import { useWorkbenchContext } from "./useCommandSheet.ts";
import { WorkbenchHubFilterBar } from "./WorkbenchHeader.tsx";
import { buildCanonicalPreviewSrc } from "./workbenchModel.ts";
import { isPhoneViewport } from "./workbenchNav.ts";

const EMPTY_UNSEEN_PAGES: ReadonlySet<string> = new Set();

const preventFinePointerFocus = (ev: { preventDefault: () => void }): void => {
  if (!isCoarsePointer()) ev.preventDefault();
};

const openHref = (href: string): void => {
  if (isOriginRelativeHref(href)) window.location.assign(href);
};

// ── Hub List Column ──

function HubKindIcon(props: {
  readonly item: ArtifactIndexEntry;
  readonly isArchived: boolean;
}): ReactElement {
  if (props.isArchived) return <Archive size={14} />;
  if (props.item.format === "proxy") return <Globe size={14} />;
  return isHubCollectionEntry(props.item) ? (
    <Layers size={14} />
  ) : (
    <FileText size={14} />
  );
}

function HubRowTrail(props: {
  readonly item: ArtifactIndexEntry;
}): ReactElement | null {
  const { unreadCount, draftCount } = props.item;
  if (unreadCount > 0) {
    return (
      <span className="cw-hub-trail">
        {unreadCount === 1 ? "1 reply" : `${unreadCount} replies`}
      </span>
    );
  }
  if (draftCount > 0) {
    return (
      <span className="cw-hub-trail">
        {draftCount === 1 ? "1 draft" : `${draftCount} drafts`}
      </span>
    );
  }
  return null;
}

function HubRowSubline(props: {
  readonly item: ArtifactIndexEntry;
  readonly delta: HubUnseenDelta;
  readonly working: boolean;
  readonly subtitle: string;
}): ReactElement {
  const { item, delta, working, subtitle } = props;
  if (working) {
    const runCount = item.activeRunCount ?? 1;
    const step = item.statusText?.trim();
    return (
      <span className="cw-row-sub">
        <span className="working cw-hub-working-tag">
          {runCount > 1 ? `${runCount} working` : "Working"}
        </span>
        {step && (
          <>
            {" · "}
            <span>{step}</span>
          </>
        )}
      </span>
    );
  }
  if (delta.deltaLabel) {
    return (
      <span className="cw-row-sub">
        <span className="cw-hub-delta">{delta.deltaLabel}</span>
        {" · "}
        <span>{subtitle}</span>
      </span>
    );
  }
  return <span className="cw-row-sub">{subtitle}</span>;
}

function WorkbenchHubRow(props: {
  readonly item: ArtifactIndexEntry;
  readonly delta: HubUnseenDelta;
  readonly isCurrent: boolean;
  readonly selected: boolean;
  readonly onSelect: () => void;
  readonly onOpen: () => void;
}): ReactElement {
  const { item, delta } = props;
  const liveness = resolveHubLiveness(item);
  const age = formatCompactAge(item.updatedAt);
  const hasUnseen = delta.deltaCount > 0;

  return (
    <button
      type="button"
      role="tab"
      className="cw-row cw-hub-row"
      aria-selected={props.selected}
      data-flip-key={item.artifactId}
      data-unread={hasUnseen ? "" : undefined}
      data-muted={liveness === "live" ? undefined : ""}
      data-hub-id={item.artifactId}
      title={item.title}
      onMouseDown={preventFinePointerFocus}
      onClick={props.onSelect}
      onDoubleClick={props.onOpen}
    >
      <span className="cw-row-top">
        <span className="cw-unread-gutter" aria-hidden="true">
          {hasUnseen && <span className="cw-dot" />}
        </span>
        <span className="ic" aria-hidden="true">
          <HubKindIcon item={item} isArchived={liveness === "archived"} />
        </span>
        <span className="cw-row-t">{item.title}</span>
        <span className="cw-row-end">
          {age && <span className="cw-row-age">{age}</span>}
          {props.isCurrent && (
            <Check
              size={11}
              className="cw-hub-cur-ic"
              aria-label="Current hub"
            />
          )}
        </span>
      </span>
      <span className="cw-row-bottom">
        <HubRowSubline
          item={item}
          delta={delta}
          working={isHubWorking(item)}
          subtitle={formatHubSubtitle(item)}
        />
        <HubRowTrail item={item} />
      </span>
    </button>
  );
}

function WorkbenchHubList(props: {
  readonly groups: HubGroups;
  readonly loaded: boolean;
  readonly currentArtifactId: string;
  readonly selectedHubId: string | null;
  readonly isSearching: boolean;
  readonly getDelta: (item: ArtifactIndexEntry) => HubUnseenDelta;
  readonly onSelectHub: (
    item: ArtifactIndexEntry,
    fromPointer: boolean,
  ) => void;
  readonly onOpenHub: (item: ArtifactIndexEntry) => void;
}): ReactElement {
  const listRef = useRef<HTMLDivElement | null>(null);
  useListSelectionSync({ listRef, scrollKey: props.selectedHubId });

  const sections = [
    { key: "live", title: "Live", items: props.groups.live },
    { key: "offline", title: "Offline", items: props.groups.offline },
    { key: "archived", title: "Archived", items: props.groups.archived },
  ].filter((sec) => sec.items.length > 0);
  const omitLiveHeader = sections.length === 1 && sections[0]?.key === "live";
  const flipOrder = sections
    .map((s) => `${s.key}:${s.items.map((it) => it.artifactId).join(",")}`)
    .join("|");
  useListFlip(listRef, `hubs:${props.isSearching ? 1 : 0}`, flipOrder);

  let emptyLabel = "No hubs yet.";
  if (!props.loaded) emptyLabel = "Loading hubs…";
  else if (props.isSearching) emptyLabel = "No matching hubs.";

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
              {!omitLiveHeader && (
                <div className="cw-sec cw-hub-sec">
                  <span>{section.title}</span>
                  <span className="cw-hub-sec-n">{section.items.length}</span>
                </div>
              )}
              {section.items.map((item) => (
                <WorkbenchHubRow
                  key={item.artifactId}
                  item={item}
                  delta={props.getDelta(item)}
                  isCurrent={item.artifactId === props.currentArtifactId}
                  selected={item.artifactId === props.selectedHubId}
                  onSelect={() => props.onSelectHub(item, true)}
                  onOpen={() => props.onOpenHub(item)}
                />
              ))}
            </Fragment>
          ))}
        </div>
      ) : (
        <div className="cw-empty">{emptyLabel}</div>
      )}
    </nav>
  );
}

// ── Hub Detail Pane ──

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
  const parts = [formatHubPaneKindLabel(item)];
  const ctx = formatPaneContextToken(item);
  if (ctx) parts.push(ctx);
  const age = formatRelativeAge(item.updatedAt);
  if (age) parts.push(age);
  return parts.join(" · ");
}

function HubPagesList(props: {
  readonly pages: readonly ArtifactIndexPageSummary[];
  readonly unseenPageIds: ReadonlySet<string>;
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
            {props.unseenPageIds.has(page.id) && (
              <span className="outline-new-pill">new</span>
            )}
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
          const age = formatRelativeAge(thread.updatedAt);
          return (
            <button
              key={thread.id}
              type="button"
              className="cw-hub-thread-row"
              data-unread={thread.state === "unread" ? "" : undefined}
              onClick={() =>
                openHref(
                  `${props.hubUrl}#thread=${encodeURIComponent(thread.id)}`,
                )
              }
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

function HubLivePreview(props: {
  readonly item: ArtifactIndexEntry;
  readonly onOpenHub: (item: ArtifactIndexEntry) => void;
}): ReactElement {
  const { item } = props;
  const [failedSrc, setFailedSrc] = useState<string | null>(null);
  const previewSrc = buildCanonicalPreviewSrc(item.url, detectDocumentTheme());
  if (item.format === "proxy" && failedSrc === previewSrc) {
    return (
      <p className="cw-hub-muted-note">
        Proxied app at{" "}
        <code>{formatProxyHost(item.proxyTarget) ?? "upstream"}</code> is
        unreachable.
      </p>
    );
  }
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
          onError={() => setFailedSrc(previewSrc)}
        />
      </span>
      <span className="cw-hub-preview-badge" aria-hidden="true">
        <span>Open</span>
        <ArrowUpRight size={12} />
      </span>
    </button>
  );
}

function HubPaneStatus(props: {
  readonly item: ArtifactIndexEntry;
  readonly isCurrent: boolean;
  readonly liveness: HubLiveness;
}): ReactElement | null {
  if (isHubWorking(props.item)) {
    const count = props.item.activeRunCount ?? 1;
    return (
      <span className="cw-pane-status is-working">
        <Sparkles size={12} aria-hidden="true" />
        {count > 1 ? `Working (${count})` : "Working"}
      </span>
    );
  }
  if (props.isCurrent) {
    return (
      <span className="cw-pane-status">
        <Check size={13} aria-hidden="true" />
        Current
      </span>
    );
  }
  if (props.liveness === "archived") {
    return (
      <span className="cw-pane-status is-muted">
        <Archive size={12} aria-hidden="true" />
        Archived
      </span>
    );
  }
  return props.liveness === "offline" ? (
    <span className="cw-pane-status is-muted">Offline</span>
  ) : null;
}

function HubArchiveToastBar(props: {
  readonly toast: HubArchiveToast | null;
  readonly onUndo: () => void;
}): ReactElement | null {
  if (!props.toast) return null;
  return (
    <output className="cw-toast cw-hub-toast">
      <span>{props.toast.archived ? "Hub archived" : "Hub restored"}</span>
      <button type="button" onClick={props.onUndo}>
        Undo
      </button>
    </output>
  );
}

function HubPaneActions(props: {
  readonly item: ArtifactIndexEntry;
  readonly isArchived: boolean;
  readonly isCurrent: boolean;
  readonly busy: boolean;
  readonly onArchiveHub: (item: ArtifactIndexEntry, archived: boolean) => void;
  readonly onOpenHub: (item: ArtifactIndexEntry) => void;
}): ReactElement | null {
  if (props.isCurrent && !props.isArchived) return null;
  const label = props.isArchived ? "Restore" : "Archive";
  return (
    <div className="cw-open">
      <button
        type="button"
        className="icon-btn"
        disabled={props.busy}
        aria-label={label}
        data-tip={label}
        onClick={() => props.onArchiveHub(props.item, !props.isArchived)}
      >
        {props.isArchived ? (
          <RotateCcw size={14} aria-hidden="true" />
        ) : (
          <Archive size={14} aria-hidden="true" />
        )}
      </button>
      {!props.isCurrent && (
        <button
          type="button"
          className="cw-open-solid"
          onClick={() => props.onOpenHub(props.item)}
        >
          <span>Open</span>
          <ArrowUpRight size={13} aria-hidden="true" />
        </button>
      )}
    </div>
  );
}

function HubPaneHeaderBlock(props: {
  readonly item: ArtifactIndexEntry;
  readonly isCurrent: boolean;
  readonly isLastVisited: boolean;
}): ReactElement {
  const { item } = props;
  return (
    <div className="cw-hub-head-group">
      <div className="cw-hub-title-row">
        <h2 className="cw-h">{item.title}</h2>
        {props.isLastVisited && !props.isCurrent && (
          <span className="cw-hub-last-note">Last visited</span>
        )}
      </div>
      {isHubWorking(item) && (
        <p className="cw-hub-working">
          <Sparkles size={13} className="cw-agent-ic" aria-hidden="true" />
          <span className="working">{item.statusText ?? "Agent working…"}</span>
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
    </div>
  );
}

function WorkbenchHubPane(props: {
  readonly paneRef: RefObject<HTMLElement | null>;
  readonly item: ArtifactIndexEntry | null;
  readonly isCurrent: boolean;
  readonly isLastVisited: boolean;
  readonly unseenPageIds: ReadonlySet<string>;
  readonly busy: boolean;
  readonly archiveToast: HubArchiveToast | null;
  readonly onOpenHub: (item: ArtifactIndexEntry) => void;
  readonly onArchiveHub: (item: ArtifactIndexEntry, archived: boolean) => void;
  readonly onUndoArchive: () => void;
}): ReactElement {
  const { item, isCurrent, isLastVisited, busy } = props;
  if (!item) {
    return (
      <section
        ref={props.paneRef}
        className="cw-pane"
        tabIndex={-1}
        aria-label="Hub details"
      >
        <div className="cw-scroll" />
        <HubArchiveToastBar
          toast={props.archiveToast}
          onUndo={props.onUndoArchive}
        />
      </section>
    );
  }

  const liveness = resolveHubLiveness(item);
  const pages = item.pages ?? [];
  const threads = item.recentThreads ?? [];
  const drafts = item.drafts ?? [];

  return (
    <section
      ref={props.paneRef}
      className="cw-pane"
      tabIndex={-1}
      aria-label={`Hub details for ${item.title}`}
    >
      <div className="cw-pane-bar">
        <HubPaneStatus item={item} isCurrent={isCurrent} liveness={liveness} />
        <p className="cw-meta">{buildPaneHeaderMeta(item)}</p>
        <HubPaneActions
          item={item}
          isArchived={liveness === "archived"}
          isCurrent={isCurrent}
          busy={busy}
          onArchiveHub={props.onArchiveHub}
          onOpenHub={props.onOpenHub}
        />
      </div>

      <div className="cw-scroll cw-hub-scroll">
        <article className="cw-doc cw-hub-doc">
          <HubPaneHeaderBlock
            item={item}
            isCurrent={isCurrent}
            isLastVisited={isLastVisited}
          />
          {pages.length > 0 ? (
            <HubPagesList pages={pages} unseenPageIds={props.unseenPageIds} />
          ) : (
            <HubLivePreview item={item} onOpenHub={props.onOpenHub} />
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
        </article>
      </div>

      <HubArchiveToastBar
        toast={props.archiveToast}
        onUndo={props.onUndoArchive}
      />
    </section>
  );
}

// ── Hubs Split Container ──

export function WorkbenchHubsSplit(splitProps: {
  readonly paneRef: RefObject<HTMLElement | null>;
}): ReactElement {
  const { props, model, handlers } = useWorkbenchContext();
  const { state, hubsSnap, hubsDerived } = model;
  const { workbenchStore: store, artifactId } = props;
  const selectedHub = hubsDerived.selectedHub;
  const selectedUnseenPages = selectedHub
    ? model.getHubDelta(selectedHub).unseenPageIds
    : EMPTY_UNSEEN_PAGES;
  const isFiltered =
    state.query.trim().length > 0 ||
    state.hubStatusFilter !== "all" ||
    state.hubSelectedKind !== null;

  return (
    <>
      <WorkbenchHubFilterBar />
      <WorkbenchHubList
        groups={hubsDerived.groups}
        loaded={hubsSnap.loaded}
        currentArtifactId={artifactId}
        selectedHubId={selectedHub?.artifactId ?? null}
        isSearching={isFiltered}
        getDelta={model.getHubDelta}
        onSelectHub={(item, fromPointer) => {
          store.patch({
            openFilterMenu: null,
            selectedHubId: item.artifactId,
            ...(fromPointer && isPhoneViewport()
              ? { mobileView: "detail" as const }
              : {}),
          });
          if (fromPointer && !isPhoneViewport()) handlers.focusSearchNow();
        }}
        onOpenHub={handlers.openHub}
      />
      <WorkbenchHubPane
        paneRef={splitProps.paneRef}
        item={selectedHub}
        isCurrent={selectedHub?.artifactId === artifactId}
        isLastVisited={selectedHub?.artifactId === model.lastVisitedId}
        unseenPageIds={selectedUnseenPages}
        busy={
          selectedHub !== null && hubsSnap.busyId === selectedHub.artifactId
        }
        archiveToast={state.hubArchiveToast}
        onOpenHub={handlers.openHub}
        onArchiveHub={handlers.archiveHub}
        onUndoArchive={handlers.undoArchive}
      />
    </>
  );
}
