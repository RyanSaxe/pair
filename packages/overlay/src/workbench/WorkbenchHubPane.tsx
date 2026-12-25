import {
  type ReactElement,
  Fragment,
  useRef,
  type ReactNode,
  type RefObject,
  useState,
} from "react";
import {
  Archive,
  Check,
  FileText,
  Globe,
  Layers,
  ArrowUpRight,
  MessageSquare,
  RotateCcw,
  Sparkles,
  StickyNote,
} from "lucide-react";
import type {
  ArtifactIndexEntry,
  ArtifactIndexThreadSummary,
} from "@ryansaxe/pair-protocol/overlay-types";
import { useListFlip } from "../hooks/threadMotion.ts";
import { useListSelectionSync } from "../hooks/useWorkbenchLifecycle.ts";
import {
  formatHubSubtitle,
  isHubCollection,
  isHubWorking,
  resolveHubLiveness,
  formatHubContext,
  formatHubKind,
  formatProxyHost,
  computeHubUnseenDelta,
} from "./hubModel.ts";
import { useWorkbenchContext } from "./useCommandSheet.ts";
import {
  ListRow,
  PaneActionSep,
  PaneBackButton,
  PaneCloseButton,
  PaneOpenTitle,
  RowList,
  UndoToast,
} from "./WorkbenchPaneHeader.tsx";
import { detectDocumentTheme } from "@ryansaxe/pair-protocol/page-theme";
import { navigateHostOrAssign } from "../route.ts";
import { isOriginRelativeHref } from "../state/notifications.ts";
import { formatRelativeAge } from "../state/storeUtils.ts";
import { buildCanonicalPreviewSrc } from "./workbenchModel.ts";

const HUB_SECTIONS = [
  { key: "live", title: "Live" },
  { key: "offline", title: "Offline" },
  { key: "archived", title: "Archived" },
] as const;

interface HubEntryProps {
  readonly item: ArtifactIndexEntry;
}

function HubIcon({ item }: HubEntryProps): ReactElement {
  if (resolveHubLiveness(item) === "archived") return <Archive size={14} />;
  if (item.format === "proxy") return <Globe size={14} />;
  return isHubCollection(item) ? <Layers size={14} /> : <FileText size={14} />;
}

function formatHubTrail(item: ArtifactIndexEntry): string {
  const { unreadCount, draftCount } = item;
  if (unreadCount > 0) {
    return unreadCount === 1 ? "1 reply" : `${unreadCount} replies`;
  }
  if (draftCount === 0) return "";
  return draftCount === 1 ? "1 draft" : `${draftCount} drafts`;
}

function HubRowSubline(props: {
  readonly item: ArtifactIndexEntry;
  readonly deltaLabel: string | null;
}): ReactElement {
  const { item, deltaLabel } = props;
  const runCount = item.activeRunCount ?? 0;
  let lead: ReactElement | null = null;
  let detail: string | undefined = formatHubSubtitle(item);
  if (isHubWorking(item)) {
    detail = item.statusText?.trim();
    lead = (
      <span className="working cw-hub-working-tag">
        {runCount > 1 ? `${runCount} working` : "Working"}
      </span>
    );
  } else if (deltaLabel) {
    lead = <span className="cw-hub-delta">{deltaLabel}</span>;
  }
  return (
    <span className="cw-row-sub ov-truncate ov-fill ov-fg-3">
      {lead}
      {lead && detail && " · "}
      {detail && <span>{detail}</span>}
    </span>
  );
}

function HubRow({ item }: HubEntryProps): ReactElement {
  const { artifactId } = item;
  const { props: sheet, model, handlers } = useWorkbenchContext();
  const { hubs } = model;
  const delta = computeHubUnseenDelta(item, hubs.seenMap, sheet.artifactId);
  const trail = formatHubTrail(item);
  const isLive = resolveHubLiveness(item) === "live";
  return (
    <ListRow
      className="cw-row ov-col ov-block ov-fg-2 ov-gap-2 cw-hub-row"
      rowKey={artifactId}
      title={item.title}
      selected={artifactId === hubs.selectedHub?.artifactId}
      unread={delta.deltaCount > 0}
      updatedAt={item.updatedAt}
      icon={<HubIcon item={item} />}
      marks={
        artifactId === sheet.artifactId && (
          <Check size={11} className="cw-hub-cur-ic" aria-label="Current hub" />
        )
      }
      dataAttrs={{
        "data-muted": isLive ? undefined : "",
        "data-hub-id": artifactId,
      }}
      onSelect={() => handlers.selectHub(item)}
      onOpen={() => handlers.openHub(item)}
    >
      <HubRowSubline item={item} deltaLabel={delta.deltaLabel} />
      {trail && (
        <span className="cw-hub-trail ov-num ov-fixed ov-nowrap ov-fg-3">
          {trail}
        </span>
      )}
    </ListRow>
  );
}

export function WorkbenchHubList(): ReactElement {
  const { hubs } = useWorkbenchContext().model;
  const { groups, selectedHub, loaded, isFiltered } = hubs;
  const listRef = useRef<HTMLDivElement | null>(null);
  useListSelectionSync({
    listRef,
    scrollKey: selectedHub?.artifactId ?? null,
  });
  const sections = HUB_SECTIONS.filter(({ key }) => groups[key].length > 0);
  const onlyLive = sections.length === 1 && sections[0]?.key === "live";
  useListFlip(
    listRef,
    `hubs:${isFiltered ? 1 : 0}`,
    sections
      .map(({ key }) => [key, ...groups[key].map((i) => i.artifactId)].join())
      .join("|"),
  );

  let emptyLabel = "No hubs yet.";
  if (!loaded) emptyLabel = "Loading hubs…";
  else if (isFiltered) emptyLabel = "No matching hubs.";

  return (
    <nav className="cw-list ov-scroll" aria-label="Hubs list">
      <RowList
        listRef={listRef}
        label="Hubs"
        emptyLabel={emptyLabel}
        isEmpty={sections.length === 0}
      >
        {sections.map(({ key, title }) => (
          <Fragment key={key}>
            {!onlyLive && (
              <div className="cw-sec ov-fg-3 ov-split">
                <span>{title}</span>
                <span className="cw-hub-sec-n ov-num">
                  {groups[key].length}
                </span>
              </div>
            )}
            {groups[key].map((item) => (
              <HubRow key={item.artifactId} item={item} />
            ))}
          </Fragment>
        ))}
      </RowList>
    </nav>
  );
}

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
  const previewSrc = buildCanonicalPreviewSrc(item.url, detectDocumentTheme());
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
          sandbox="allow-scripts"
          tabIndex={-1}
          loading="lazy"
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

function HubStatus(
  props: HubProps & { readonly isCurrent: boolean },
): ReactElement | null {
  const { item, isCurrent } = props;
  const count = item.activeRunCount ?? 0;
  if (isHubWorking(item)) {
    return (
      <span className="cw-pane-status is-working">
        <Sparkles size={12} aria-hidden="true" />
        {count > 1 ? `Working (${count})` : "Working"}
      </span>
    );
  }
  if (isCurrent) {
    return (
      <span className="cw-pane-status">
        <Check size={13} aria-hidden="true" />
        Current
      </span>
    );
  }
  const liveness = resolveHubLiveness(item);
  if (liveness === "live") return null;
  return (
    <span className="cw-pane-status is-muted">
      {liveness === "archived" && <Archive size={12} aria-hidden="true" />}
      {liveness === "archived" ? "Archived" : "Offline"}
    </span>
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
      <HubStatus item={item} isCurrent={isCurrent} />
      {isCurrent ? (
        <p className="cw-meta ov-truncate ov-fill ov-fg-3">
          {[
            formatHubKind(item),
            formatHubContext(item),
            formatRelativeAge(item.updatedAt),
          ]
            .filter(Boolean)
            .join(" · ")}
        </p>
      ) : (
        <PaneOpenTitle
          title={item.title}
          onOpen={() => handlers.openHub(item)}
        />
      )}
      <div className="cw-open ov-inline ov-fixed ov-gap-4">
        {showArchiveAction && (
          <>
            <button
              type="button"
              className="icon-btn"
              disabled={model.hubs.busyId === item.artifactId}
              aria-label={label}
              data-tip={label}
              onClick={() => handlers.archiveHub(item, !isArchived)}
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
      {isHubWorking(item) && (
        <p className="cw-hub-working ov-row ov-gap-6">
          <Sparkles size={13} className="cw-agent-ic" aria-hidden="true" />
          <span className="working">{item.statusText ?? "Agent working…"}</span>
        </p>
      )}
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
      <HubThreads item={item} />
      <HubDrafts item={item} />
    </article>
  );
}

export function WorkbenchHubPane(props: {
  readonly paneRef: RefObject<HTMLElement | null>;
  readonly narrowHidden?: boolean;
}): ReactElement {
  const { model, handlers } = useWorkbenchContext();
  const item = model.hubs.selectedHub;
  const toast = model.state.hubArchiveToast;
  return (
    <section
      ref={props.paneRef}
      className="cw-pane ov-col ov-min0"
      tabIndex={-1}
      aria-label={item ? `Hub details for ${item.title}` : "Hub details"}
      aria-hidden={props.narrowHidden ? "true" : undefined}
      inert={props.narrowHidden || undefined}
    >
      {item && <HubBar item={item} />}
      <div
        className={
          item ? "cw-scroll ov-scroll cw-hub-scroll" : "cw-scroll ov-scroll"
        }
      >
        {item && <HubArticle item={item} />}
      </div>
      {toast && (
        <UndoToast
          className="cw-toast ov-row ov-nowrap ov-fg-2 ov-gap-8 cw-hub-toast"
          label={toast.archived ? "Hub archived" : "Hub restored"}
          onUndo={handlers.undoArchive}
        />
      )}
    </section>
  );
}
