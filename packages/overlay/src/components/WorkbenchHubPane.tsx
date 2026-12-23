/**
 * Right-hand detail pane for the Workbench Hubs tab (`.cw-pane` with shared
 * 41px `.cw-pane-bar` chrome and `.cw-doc` body across standalone artifacts,
 * proxied local apps, generic collections, and plugin collections).
 */
import type { ReactElement, RefObject } from "react";
import {
  Archive,
  ArrowUpRight,
  Check,
  FileText,
  Globe,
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
import {
  formatHubContextLabel,
  formatHubPaneKindLabel,
  formatProxyHost,
  formatRelativeAge,
  isHubCollectionEntry,
  isHubWorking,
  resolveHubLiveness,
} from "../hooks/useHubIndex.ts";
import { isOriginRelativeHref } from "../state/notifications.ts";
import { buildCanonicalPreviewSrc } from "./WorkbenchPagePreview.tsx";

export interface HubArchiveToast {
  readonly item: ArtifactIndexEntry;
  readonly archived: boolean;
}

export interface WorkbenchHubPaneProps {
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
  readonly onReturnToSearch?: () => void;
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
  const parts = [formatHubPaneKindLabel(item)];
  const ctx = formatPaneContextToken(item);
  if (ctx) parts.push(ctx);
  const age = formatRelativeAge(item.updatedAt);
  if (age) parts.push(age);
  return parts.join(" · ");
}

function openHref(href: string): void {
  if (isOriginRelativeHref(href)) {
    window.location.assign(href);
  }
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
  const previewSrc = buildCanonicalPreviewSrc(item.url, detectDocumentTheme());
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

function HubPaneStatus(props: {
  readonly item: ArtifactIndexEntry;
  readonly isCurrent: boolean;
  readonly liveness: "live" | "offline" | "archived";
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
  if (props.liveness === "offline") {
    return <span className="cw-pane-status is-muted">Offline</span>;
  }
  return null;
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
  const actionLabel = props.isArchived ? "Restore" : "Archive";
  return (
    <div className="cw-open">
      <button
        type="button"
        className="icon-btn"
        disabled={props.busy}
        aria-label={actionLabel}
        data-tip={actionLabel}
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

function HubPaneBody(props: {
  readonly item: ArtifactIndexEntry;
  readonly isCurrent: boolean;
  readonly isLastVisited: boolean;
  readonly liveness: "live" | "offline" | "archived";
  readonly unseenPageIds: ReadonlySet<string>;
  readonly onOpenHub: (item: ArtifactIndexEntry) => void;
}): ReactElement {
  const { item, liveness } = props;
  const pages = item.pages ?? [];
  const threads = item.recentThreads ?? [];
  const drafts = item.drafts ?? [];

  return (
    <div className="cw-scroll cw-hub-scroll">
      <article className="cw-doc cw-hub-doc">
        <HubPaneHeaderBlock
          item={item}
          isCurrent={props.isCurrent}
          isLastVisited={props.isLastVisited}
        />

        {pages.length > 0 ? (
          <HubPagesList pages={pages} unseenPageIds={props.unseenPageIds} />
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
      </article>
    </div>
  );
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

export function WorkbenchHubPane(props: WorkbenchHubPaneProps): ReactElement {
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
  const isArchived = liveness === "archived";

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
          isArchived={isArchived}
          isCurrent={isCurrent}
          busy={busy}
          onArchiveHub={props.onArchiveHub}
          onOpenHub={props.onOpenHub}
        />
      </div>

      <HubPaneBody
        item={item}
        isCurrent={isCurrent}
        isLastVisited={isLastVisited}
        liveness={liveness}
        unseenPageIds={props.unseenPageIds}
        onOpenHub={props.onOpenHub}
      />

      <HubArchiveToastBar
        toast={props.archiveToast}
        onUndo={props.onUndoArchive}
      />
    </section>
  );
}
