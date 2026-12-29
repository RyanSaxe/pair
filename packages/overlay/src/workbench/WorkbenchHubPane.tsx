import { type ReactElement, type ReactNode, useRef, useState } from "react";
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
  ArtifactIndexEntry,
  ArtifactIndexThreadSummary,
} from "@ryansaxe/pair-protocol/overlay-types";
import { detectDocumentTheme } from "@ryansaxe/pair-protocol/page-theme";
import { navigateHostOrAssign } from "../route.ts";
import { isOriginRelativeHref } from "../state/notifications.ts";
import { formatRelativeAge } from "../state/storeUtils.ts";
import { computeHubUnseenDelta } from "../state/seenStore.ts";
import {
  formatHubContext,
  formatHubKind,
  formatHubSubtitle,
  formatProxyHost,
  isHubWorking,
  resolveHubLiveness,
} from "./hubModel.ts";
import { useWorkbenchContext } from "./useCommandSheet.ts";
import { buildCanonicalPreviewSrc } from "./workbenchModel.ts";
import {
  PaneActionSep,
  PaneBackButton,
  PaneCloseButton,
} from "./WorkbenchPaneHeader.tsx";

interface HubProps {
  readonly item: ArtifactIndexEntry;
}

const openHref = (href: string, onClose: () => void): void => {
  if (!isOriginRelativeHref(href)) return;
  onClose();
  navigateHostOrAssign(href);
};

function HubSection(props: {
  readonly title: string;
  readonly count: number;
  readonly children: ReactNode;
}): ReactElement {
  return (
    <section className="ov-col ov-gap-2" aria-label={props.title}>
      <div className="cw-hub-section-hd ov-split ov-fg-3 ov-gap-8">
        <span>{props.title}</span>
        <span className="cw-hub-sec-n ov-num">{props.count}</span>
      </div>
      <div className="ov-col">{props.children}</div>
    </section>
  );
}

function RowAge(props: { readonly at: string }): ReactElement | null {
  const age = formatRelativeAge(props.at);
  return age ? <span className="cw-row-age ov-num ov-fg-3">{age}</span> : null;
}

function HubPages({ item }: HubProps): ReactElement {
  const { props, model } = useWorkbenchContext();
  const { pages = [] } = item;
  const { unseenPageIds } = computeHubUnseenDelta(
    item,
    model.hubs.seenMap,
    props.artifactId,
  );
  return (
    <HubSection title="Pages" count={pages.length}>
      {pages.map((page) => (
        <button
          key={page.id}
          type="button"
          className="cw-hub-page-row ov-row ov-block ov-fg"
          onClick={() => openHref(page.href, props.onClose)}
        >
          <FileText size={13} className="cw-hub-item-ic" aria-hidden="true" />
          <span className="ov-truncate ov-fill">{page.title}</span>
          {unseenPageIds.has(page.id) && (
            <span className="outline-new-pill ov-fixed">new</span>
          )}
          <ArrowUpRight
            size={13}
            className="cw-hub-page-go ov-fixed ov-fg-3"
            aria-hidden="true"
          />
        </button>
      ))}
    </HubSection>
  );
}

function formatAttachedStatus(child: ArtifactIndexEntry): string {
  const liveness = resolveHubLiveness(child);
  const kind = formatHubKind(child);
  if (isHubWorking(child)) return `${kind} · Working`;
  if (liveness === "archived") return `${kind} · Archived`;
  if (liveness === "offline") return `${kind} · Offline`;
  return kind;
}

function HubAttached({ item }: HubProps): ReactElement | null {
  const { model, handlers } = useWorkbenchContext();
  const attached = model.hubs.all.filter(
    (entry) => entry.parentTargetId === item.artifactId,
  );
  if (attached.length === 0) return null;
  return (
    <HubSection title="Attached" count={attached.length}>
      {attached.map((child) => {
        const liveness = resolveHubLiveness(child);
        const isArchived = liveness === "archived";
        const actLabel = isArchived ? "Restore" : "Archive";
        const ActionIcon = isArchived ? RotateCcw : Archive;
        return (
          <div
            key={child.artifactId}
            className="cw-hub-attached-row ov-row ov-min0 ov-gap-8"
            data-liveness={liveness}
          >
            <button
              type="button"
              className="cw-hub-attached-link ov-row ov-fill ov-min0 ov-gap-8"
              aria-label={`Open ${child.title}`}
              onClick={() => handlers.openHub(child)}
            >
              <span
                className="cw-hub-liveness-dot ov-fixed"
                data-liveness={liveness}
                aria-hidden="true"
              />
              <span className="ov-col ov-fill ov-min0">
                <span className="cw-hub-attached-title ov-inline ov-min0 ov-gap-4 ov-fg">
                  <span className="ov-truncate">{child.title}</span>
                  <ArrowUpRight
                    size={12}
                    className="cw-hub-page-go ov-fixed ov-fg-3"
                    aria-hidden="true"
                  />
                </span>
                <span className="cw-hub-attached-meta ov-truncate ov-fg-3">
                  {formatAttachedStatus(child)}
                </span>
              </span>
            </button>
            <button
              type="button"
              className="icon-btn cw-hub-attached-act ov-fixed"
              disabled={model.hubs.busyIds.has(child.artifactId)}
              aria-label={`${actLabel} ${child.title}`}
              data-tip={actLabel}
              onClick={() => handlers.archiveHubs([child], !isArchived)}
            >
              <ActionIcon size={13} aria-hidden="true" />
            </button>
          </div>
        );
      })}
    </HubSection>
  );
}

function ThreadMark(props: {
  readonly state: ArtifactIndexThreadSummary["state"];
}): ReactElement {
  if (props.state === "unread") return <span className="cw-dot ov-fixed" />;
  if (props.state === "resolved") return <Check size={12} />;
  return <MessageSquare size={12} />;
}

function HubThreads({ item }: HubProps): ReactElement | null {
  const { onClose } = useWorkbenchContext().props;
  const { recentThreads = [] } = item;
  if (recentThreads.length === 0) return null;
  return (
    <HubSection title="Recent threads" count={recentThreads.length}>
      {recentThreads.map((thread) => (
        <button
          key={thread.id}
          type="button"
          className="cw-hub-thread-row ov-col ov-block"
          data-unread={thread.state === "unread" ? "" : undefined}
          onClick={() =>
            openHref(
              `${item.url}#thread=${encodeURIComponent(thread.id)}`,
              onClose,
            )
          }
        >
          <span className="cw-hub-thread-top ov-row ov-min0 ov-gap-8">
            <span
              className="cw-hub-thread-mark ov-glyph ov-fg-3"
              aria-hidden="true"
            >
              <ThreadMark state={thread.state} />
            </span>
            <span className="cw-hub-thread-title ov-truncate ov-fill ov-fg-2">
              {thread.title}
            </span>
            <RowAge at={thread.updatedAt} />
          </span>
          {thread.excerpt && (
            <span className="cw-hub-thread-sub ov-truncate ov-fg-3">
              {thread.author === "agent" ? "Agent: " : "You: "}
              {thread.excerpt}
            </span>
          )}
        </button>
      ))}
    </HubSection>
  );
}

function HubDrafts({ item }: HubProps): ReactElement | null {
  const { handlers } = useWorkbenchContext();
  const { drafts = [] } = item;
  if (drafts.length === 0) return null;
  return (
    <HubSection title="Unsent drafts" count={drafts.length}>
      {drafts.map((draft) => (
        <button
          key={draft.id}
          type="button"
          className="cw-hub-draft-row ov-block ov-row"
          onClick={() => handlers.openHub(item)}
        >
          <StickyNote
            size={13}
            className="cw-hub-draft-ic ov-fixed"
            aria-hidden="true"
          />
          <span className="cw-hub-draft-text ov-truncate ov-fill ov-fg-2">
            {draft.text}
          </span>
          <RowAge at={draft.updatedAt} />
        </button>
      ))}
    </HubSection>
  );
}

function HubLivePreview({ item }: HubProps): ReactElement {
  const { handlers } = useWorkbenchContext();
  const [failedSrc, setFailedSrc] = useState<string | null>(null);
  const [loadedSrc, setLoadedSrc] = useState<string | null>(null);
  const revealRafRef = useRef<number | null>(null);
  const previewSrc = buildCanonicalPreviewSrc(item.url, detectDocumentTheme());
  const isLoaded = loadedSrc === previewSrc;
  const handleLoad = (): void => {
    if (revealRafRef.current !== null) {
      window.cancelAnimationFrame(revealRafRef.current);
    }
    revealRafRef.current = window.requestAnimationFrame(() => {
      revealRafRef.current = null;
      setLoadedSrc(previewSrc);
    });
  };
  if (item.format === "proxy" && failedSrc === previewSrc) {
    return (
      <p className="cw-hub-muted-note ov-fg-3">
        Proxied app at{" "}
        <code>{formatProxyHost(item.proxyTarget) || "upstream"}</code> is
        unreachable.
      </p>
    );
  }
  return (
    <button
      type="button"
      className="cw-hub-preview-btn ov-block"
      aria-label={`Open ${item.title}`}
      onClick={() => handlers.openHub(item)}
    >
      <span className="cw-hub-preview-stage" aria-hidden="true">
        <iframe
          key={previewSrc}
          src={previewSrc}
          title={`${item.title} preview`}
          className="cw-hub-preview-frame"
          data-loaded={isLoaded ? "true" : undefined}
          sandbox="allow-scripts"
          tabIndex={-1}
          loading="lazy"
          onLoad={handleLoad}
          onError={() => setFailedSrc(previewSrc)}
        />
      </span>
      <span
        className="cw-hub-preview-badge ov-inline ov-fg ov-gap-4"
        aria-hidden="true"
      >
        <span>Open</span>
        <ArrowUpRight size={12} />
      </span>
    </button>
  );
}

interface HubStatusBarSpec {
  readonly className: string;
  readonly icon: ReactElement | null;
  readonly label: string;
  readonly detail?: string;
}

const MUTED_STATUS_BARS: Readonly<
  Partial<Record<"archived" | "offline", HubStatusBarSpec>>
> = {
  archived: {
    className: "cw-hub-status-strip is-muted ov-split ov-gap-8",
    icon: <Archive size={12} aria-hidden="true" />,
    label: "Archived",
  },
  offline: {
    className: "cw-hub-status-strip is-muted ov-split ov-gap-8",
    icon: null,
    label: "Offline",
  },
};

function resolveHubStatusBar(
  item: ArtifactIndexEntry,
  isCurrent: boolean,
): HubStatusBarSpec | null {
  if (isHubWorking(item)) {
    const count = item.activeRunCount ?? 0;
    return {
      className: "cw-hub-status-strip is-working ov-split ov-gap-8",
      icon: (
        <span className="status-dot is-accent is-pulse" aria-hidden="true" />
      ),
      label: count > 1 ? `Working (${count})` : "Working",
      detail: item.statusText?.trim() || undefined,
    };
  }
  const liveness = resolveHubLiveness(item);
  if (liveness !== "live") return MUTED_STATUS_BARS[liveness] ?? null;
  if (!isCurrent) return null;
  const meta = [formatHubKind(item), formatHubContext(item)]
    .filter(Boolean)
    .join(" · ");
  return {
    className: "cw-hub-status-strip ov-split ov-gap-8",
    icon: (
      <Check size={12} className="cw-hub-cur-ok ov-fixed" aria-hidden="true" />
    ),
    label: "Current",
    detail: meta || undefined,
  };
}

function HubStatusStrip(
  props: HubProps & { readonly isCurrent: boolean },
): ReactElement | null {
  const bar = resolveHubStatusBar(props.item, props.isCurrent);
  if (!bar) return null;
  const age = formatRelativeAge(props.item.updatedAt);
  return (
    <div className={bar.className}>
      <span className="ov-inline ov-min0 ov-gap-6">
        {bar.icon}
        <strong className="cw-hub-status-lbl ov-fixed">{bar.label}</strong>
        {bar.detail && (
          <span className="ov-truncate ov-fg-2">· {bar.detail}</span>
        )}
      </span>
      {age && <span className="cw-row-age ov-num ov-fg-3 ov-fixed">{age}</span>}
    </div>
  );
}

function HubBar({ item }: HubProps): ReactElement {
  const { props, model, handlers } = useWorkbenchContext();
  const isCurrent = item.artifactId === props.artifactId;
  const isArchived = resolveHubLiveness(item) === "archived";
  const label = isArchived ? "Restore" : "Archive";
  const ActionIcon = isArchived ? RotateCcw : Archive;
  const showArchiveAction = !isCurrent || isArchived;
  return (
    <div className="cw-pane-bar ov-row ov-fixed ov-min0">
      <PaneBackButton />
      <p className="cw-meta ov-truncate ov-fill ov-fg-3">
        {formatHubSubtitle(item)}
      </p>
      <div className="cw-open ov-inline ov-fixed ov-gap-4">
        {!isCurrent && (
          <button
            type="button"
            className="cw-hub-open-btn ov-inline ov-fixed ov-nowrap ov-gap-4"
            aria-label={`Open ${item.title}`}
            onClick={() => handlers.openHub(item)}
          >
            <span>Open</span>
            <ArrowUpRight size={13} aria-hidden="true" />
          </button>
        )}
        {showArchiveAction && (
          <>
            <button
              type="button"
              className="icon-btn"
              disabled={model.hubs.busyIds.has(item.artifactId)}
              aria-label={label}
              data-tip={label}
              onClick={() => handlers.archiveHubs([item], !isArchived)}
            >
              <ActionIcon size={14} aria-hidden="true" />
            </button>
            <PaneActionSep />
          </>
        )}
        <PaneCloseButton />
      </div>
    </div>
  );
}

function HubHeading(
  props: HubProps & { readonly showLastVisited: boolean },
): ReactElement {
  const { item } = props;
  return (
    <div className="ov-col ov-gap-6">
      <div className="cw-hub-title-row">
        <h2 className="cw-h ov-fg">{item.title}</h2>
        {props.showLastVisited && (
          <span className="cw-hub-last-note ov-fg-3">Last visited</span>
        )}
      </div>
      {item.format === "proxy" && item.proxyTarget && (
        <p className="cw-hub-origin ov-inline ov-truncate ov-fg-3 ov-gap-6">
          <Globe size={12} aria-hidden="true" />
          <span>{item.proxyTarget}</span>
        </p>
      )}
      {item.revisionSummary && (
        <p className="cw-hub-summary ov-fg-2">{item.revisionSummary}</p>
      )}
    </div>
  );
}

function HubArticle({ item }: HubProps): ReactElement {
  const { props, model } = useWorkbenchContext();
  const { artifactId, pages = [] } = item;
  const isLastVisited = artifactId === model.hubs.lastVisitedId;
  return (
    <article className="cw-hub-doc ov-col ov-min0">
      <HubHeading
        item={item}
        showLastVisited={isLastVisited && artifactId !== props.artifactId}
      />
      {pages.length > 0 ? (
        <HubPages item={item} />
      ) : (
        <HubLivePreview item={item} />
      )}
      <HubAttached item={item} />
      <HubThreads item={item} />
      <HubDrafts item={item} />
    </article>
  );
}

export function WorkbenchHubPaneContent(): ReactElement {
  const { props, model } = useWorkbenchContext();
  const item = model.hubs.selectedHub;
  return (
    <div className="cw-pane-body ov-col ov-min0">
      {item && <HubBar item={item} />}
      {item && (
        <HubStatusStrip
          item={item}
          isCurrent={item.artifactId === props.artifactId}
        />
      )}
      <div
        className={
          item ? "cw-scroll ov-scroll cw-hub-scroll" : "cw-scroll ov-scroll"
        }
      >
        {item && (
          <div key={item.artifactId}>
            <HubArticle item={item} />
          </div>
        )}
      </div>
    </div>
  );
}
