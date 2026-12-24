/**
 * Consolidated Outline & History panel: 340px floating panel beside the dock
 * on desktop and bottom sheet with dim scrim on narrow mobile. Renders the
 * connected-spine revision timeline in both 1-page (standalone artifact) and
 * multi-page (collection) modes, unviewed `new` pills, unread-only reply
 * counts, symmetric prev/next footer arrows (`[`/`]`), desktop-only Compare,
 * and Export HTML.
 */
import type { ReactElement } from "react";
import { useRef, useState } from "react";
import {
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Columns2,
  Download,
  MessageSquare,
} from "lucide-react";
import type {
  OverlayOutlineConfig,
  OverlayOutlinePage,
  Thread,
} from "@ryansaxe/pair-protocol/overlay-types";
import { useDockAnchoredSurface } from "../hooks/useDockLifecycle.ts";
import { useOutlineStepShortcuts } from "../hooks/useSurfaceLifecycle.ts";
import {
  canonicalizeRevisionHref,
  navigateHostOrAssign,
  stripRevisionQuery,
} from "../route.ts";
import type { DockSlot } from "../dock/dockGeometry.ts";
import {
  buildOutlineExportHref,
  countUnreadRepliesForPage,
  isOutlinePageNew,
} from "../store/presentation.ts";
import { isCoarsePointer, useVisualViewportSelect } from "../viewport.ts";
import { OverlaySurface, SurfaceHeader } from "./OverlaySurface.tsx";

const OUTLINE_PANEL_WIDTH = 340;
const COMPARE_MIN_VIEWPORT_WIDTH = 900;

const selectSurfaceMode = (snap: {
  readonly surfaceMode: "floating" | "sheet";
}): "floating" | "sheet" => snap.surfaceMode;

const selectViewportWidth = (snap: { readonly width: number }): number =>
  snap.width;

export interface OutlinePopoverProps {
  readonly outline: OverlayOutlineConfig;
  readonly hubBase: string;
  readonly isProxy?: boolean;
  readonly threads: readonly Thread[];
  readonly unreadThreadIds: ReadonlySet<string>;
  readonly seenRevisions: Readonly<Record<string, number>>;
  readonly dockSlot: DockSlot;
  readonly dockFolded: boolean;
  readonly onOpenCompare?: () => void;
  readonly onExportHtml?: (href: string) => void;
  readonly onClose: () => void;
}

function formatRelativeTime(iso: string): string {
  const ts = Date.parse(iso);
  if (!Number.isFinite(ts)) return "";
  const delta = Math.max(0, Date.now() - ts);
  if (delta < 60_000) return "Just now";
  if (delta < 3_600_000) return `${Math.floor(delta / 60_000)}m ago`;
  if (delta < 86_400_000) return `${Math.floor(delta / 3_600_000)}h ago`;
  if (delta < 7 * 86_400_000) return `${Math.floor(delta / 86_400_000)}d ago`;
  try {
    return new Date(ts).toLocaleDateString(undefined, {
      month: "short",
      day: "numeric",
    });
  } catch {
    return "";
  }
}

const resolveRevisionHref = (
  href: string,
  revision: number,
  latestRevision: number,
): string =>
  canonicalizeRevisionHref(href, {
    revision,
    isLatest: revision === latestRevision,
  });

function RevisionTimeline(props: {
  readonly page: OverlayOutlinePage;
  readonly outline: OverlayOutlineConfig;
  readonly singlePage: boolean;
  readonly onClose: () => void;
}): ReactElement {
  const { page, outline, singlePage, onClose } = props;
  const revisions = page.revisions.toSorted((a, b) => b.revision - a.revision);
  return (
    <ol className={singlePage ? "outline-vers is-solo" : "outline-vers"}>
      {revisions.map((rev) => {
        const isCurrent =
          page.current === true && rev.revision === outline.currentRevision;
        const relTime = formatRelativeTime(rev.createdAt);
        const summary =
          rev.summary?.trim() || (rev.revision === 1 ? "Initial draft" : "");
        const href = resolveRevisionHref(
          rev.href,
          rev.revision,
          page.latestRevision,
        );
        return (
          <li
            key={rev.revision}
            className={
              isCurrent ? "outline-ver-item is-cur" : "outline-ver-item"
            }
          >
            <a
              className="outline-ver-link"
              href={href}
              aria-current={isCurrent ? "true" : undefined}
              onClick={(event) => {
                if (isCurrent) {
                  event.preventDefault();
                  onClose();
                }
              }}
            >
              <span className="outline-ver-head">
                <span className="outline-ver-num">v{rev.revision}</span>
                {relTime && <span className="outline-ver-time">{relTime}</span>}
              </span>
              {summary && (
                <span className="outline-ver-summary">{summary}</span>
              )}
            </a>
          </li>
        );
      })}
    </ol>
  );
}

function PageUnreadPill(props: {
  readonly count: number;
}): ReactElement | null {
  if (props.count <= 0) return null;
  const label = `${props.count} unread ${props.count === 1 ? "reply" : "replies"}`;
  return (
    <span className="outline-unread-pill" title={label} aria-label={label}>
      <MessageSquare size={12} aria-hidden="true" />
      <span>{props.count}</span>
    </span>
  );
}

function PageHistorySection(props: {
  readonly page: OverlayOutlinePage;
  readonly outline: OverlayOutlineConfig;
  readonly expanded: boolean;
  readonly onClose: () => void;
}): ReactElement {
  return (
    <div
      className="outline-revs-fold"
      data-open={props.expanded ? "true" : "false"}
      aria-hidden={!props.expanded}
    >
      <div className="outline-revs-fold-inner">
        <RevisionTimeline
          page={props.page}
          outline={props.outline}
          singlePage={false}
          onClose={props.onClose}
        />
      </div>
    </div>
  );
}

function CollectionPageRow(props: {
  readonly page: OverlayOutlinePage;
  readonly outline: OverlayOutlineConfig;
  readonly isNew: boolean;
  readonly unreadCount: number;
  readonly expanded: boolean;
  readonly onToggleExpand: (pageId: string) => void;
  readonly onClose: () => void;
}): ReactElement {
  const {
    page,
    outline,
    isNew,
    unreadCount,
    expanded,
    onToggleExpand,
    onClose,
  } = props;
  const hasHistory = page.latestRevision > 1 || page.revisions.length > 1;
  const isCurrentLatest =
    page.current === true && outline.currentRevision === outline.latestRevision;
  const titleCls =
    isNew || unreadCount > 0
      ? "outline-row-title has-attn"
      : "outline-row-title";
  const handleTitleClick = (event: { preventDefault: () => void }): void => {
    if (!isCurrentLatest) return;
    event.preventDefault();
    onClose();
  };
  return (
    <li className="outline-page-item">
      <div className={page.current ? "outline-row is-cur" : "outline-row"}>
        <a
          className={titleCls}
          href={stripRevisionQuery(page.href)}
          aria-current={page.current ? "page" : undefined}
          onClick={handleTitleClick}
        >
          <span className="outline-row-label">{page.title}</span>
          <PageUnreadPill count={unreadCount} />
          {isNew && <span className="outline-new-pill">new</span>}
        </a>
        {hasHistory && (
          <PageHistoryToggle
            page={page}
            expanded={expanded}
            onToggleExpand={onToggleExpand}
          />
        )}
      </div>
      {hasHistory && (
        <PageHistorySection
          page={page}
          outline={outline}
          expanded={expanded}
          onClose={onClose}
        />
      )}
    </li>
  );
}

function PageHistoryToggle(props: {
  readonly page: OverlayOutlinePage;
  readonly expanded: boolean;
  readonly onToggleExpand: (pageId: string) => void;
}): ReactElement {
  const { page, expanded, onToggleExpand } = props;
  const verCls =
    page.currentRevision < page.latestRevision
      ? "outline-row-ver is-past"
      : "outline-row-ver";
  return (
    <button
      type="button"
      className={verCls}
      aria-expanded={expanded}
      aria-label={`${page.title} history, ${page.latestRevision} revisions`}
      onClick={() => onToggleExpand(page.id)}
    >
      <span>v{page.currentRevision}</span>
      <ChevronDown size={12} className="outline-row-chev" aria-hidden="true" />
    </button>
  );
}

interface FooterStepTargets {
  readonly prevHref: string | null;
  readonly nextHref: string | null;
  readonly prevLabel: string;
  readonly nextLabel: string;
}

function resolveSinglePageSteps(
  page: OverlayOutlinePage,
  currentRevision: number,
): FooterStepTargets {
  const asc = page.revisions.toSorted((a, b) => a.revision - b.revision);
  const idx = asc.findIndex((r) => r.revision === currentRevision);
  const prev = idx > 0 ? asc[idx - 1] : undefined;
  const next = idx >= 0 && idx < asc.length - 1 ? asc[idx + 1] : undefined;
  return {
    prevHref: prev
      ? resolveRevisionHref(prev.href, prev.revision, page.latestRevision)
      : null,
    nextHref: next
      ? resolveRevisionHref(next.href, next.revision, page.latestRevision)
      : null,
    prevLabel: "Older version",
    nextLabel: "Newer version",
  };
}

function resolveFooterSteps(
  outline: OverlayOutlineConfig,
  isSinglePage: boolean,
): FooterStepTargets {
  const first = outline.pages[0];
  if (isSinglePage && first) {
    return resolveSinglePageSteps(first, outline.currentRevision);
  }
  const idx = outline.pages.findIndex((p) => p.current === true);
  const prev = idx > 0 ? outline.pages[idx - 1] : undefined;
  const next =
    idx >= 0 && idx < outline.pages.length - 1
      ? outline.pages[idx + 1]
      : undefined;
  return {
    prevHref: prev ? stripRevisionQuery(prev.href) : null,
    nextHref: next ? stripRevisionQuery(next.href) : null,
    prevLabel: "Previous page",
    nextLabel: "Next page",
  };
}

function OutlineFooter(props: {
  readonly steps: FooterStepTargets;
  readonly showCompare: boolean;
  readonly exportHref: string | null;
  readonly onStep: (href: string) => void;
  readonly onOpenCompare?: () => void;
  readonly onExportHtml?: (href: string) => void;
}): ReactElement {
  const { steps, showCompare, exportHref, onStep } = props;
  return (
    <footer className="outline-ft">
      <div className="outline-ft-nav">
        <button
          type="button"
          className="outline-ft-arrow"
          aria-label={steps.prevLabel}
          title={`${steps.prevLabel} · [`}
          disabled={!steps.prevHref}
          onClick={() => steps.prevHref && onStep(steps.prevHref)}
        >
          <ChevronLeft size={14} aria-hidden="true" />
        </button>
        <button
          type="button"
          className="outline-ft-arrow"
          aria-label={steps.nextLabel}
          title={`${steps.nextLabel} · ]`}
          disabled={!steps.nextHref}
          onClick={() => steps.nextHref && onStep(steps.nextHref)}
        >
          <ChevronRight size={14} aria-hidden="true" />
        </button>
      </div>
      <div className="outline-ft-actions">
        {showCompare && props.onOpenCompare && (
          <button
            type="button"
            className="outline-ft-btn"
            data-outline-action="compare"
            onClick={props.onOpenCompare}
          >
            <Columns2 size={13} aria-hidden="true" />
            <span>Compare</span>
          </button>
        )}
        {exportHref && (
          <a
            className="outline-ft-btn"
            data-outline-action="export"
            href={exportHref}
            download
            onClick={(event) => {
              if (props.onExportHtml) {
                event.preventDefault();
                props.onExportHtml(exportHref);
              }
            }}
          >
            <Download size={13} aria-hidden="true" />
            <span>Export</span>
          </a>
        )}
      </div>
    </footer>
  );
}

function initialExpandedPageIds(
  outline: OverlayOutlineConfig,
): ReadonlySet<string> {
  const current = outline.pages.find((p) => p.current);
  return current && (current.latestRevision > 1 || current.revisions.length > 1)
    ? new Set([current.id])
    : new Set();
}

function canCompareOutline(opts: {
  vpWidth: number;
  isProxy?: boolean;
  latestRev: number;
  hasHandler: boolean;
}): boolean {
  return (
    opts.vpWidth >= COMPARE_MIN_VIEWPORT_WIDTH &&
    !opts.isProxy &&
    opts.latestRev > 1 &&
    opts.hasHandler
  );
}

export function OutlinePopover(props: OutlinePopoverProps): ReactElement {
  const { outline, dockSlot, dockFolded, onClose } = props;
  const surfaceMode = useVisualViewportSelect(selectSurfaceMode);
  const vpWidth = useVisualViewportSelect(selectViewportWidth);
  const dialogRef = useRef<HTMLDialogElement | null>(null);
  const [expandedPageIds, setExpandedPageIds] = useState<ReadonlySet<string>>(
    () => initialExpandedPageIds(outline),
  );
  const { interaction, floatingStyle, floatingBaseTranslate, bottomClear } =
    useDockAnchoredSurface({
      surfaceKey: "outline",
      dialogRef,
      dockSlot,
      dockFolded,
      defaultWidth: OUTLINE_PANEL_WIDTH,
      openBottomClearPx: 64,
      clampTag: Array.from(expandedPageIds).toSorted().join(","),
      onClose,
    });

  const isSinglePage = outline.kind === "artifact" || outline.pages.length <= 1;
  const steps = resolveFooterSteps(outline, isSinglePage);
  const handleStep = (href: string): void => {
    onClose();
    navigateHostOrAssign(href);
  };
  useOutlineStepShortcuts(steps.prevHref, steps.nextHref, handleStep);

  const activePage = outline.pages.find((p) => p.current) ?? outline.pages[0];
  const showCompare = canCompareOutline({
    vpWidth,
    isProxy: props.isProxy,
    latestRev: activePage?.latestRevision ?? outline.latestRevision,
    hasHandler: Boolean(props.onOpenCompare),
  });
  const exportHref = props.isProxy
    ? null
    : buildOutlineExportHref(outline, props.hubBase);

  return (
    <OverlaySurface
      dialogRef={dialogRef}
      className="outline-popover"
      stageClassName="outline-scrim"
      stageZIndex="var(--z-panel, 2147483024)"
      placement="sheet-bottom"
      scrim="sheet"
      stageBottomClear={bottomClear}
      floatingStyle={floatingStyle}
      floatingBaseTranslate={floatingBaseTranslate}
      interaction={interaction}
      ariaLabel={isSinglePage ? "Revisions" : "Pages and history"}
      modalFocus={{
        autoFocus: !isCoarsePointer(),
        focusContainer: !isCoarsePointer(),
        restoreSelector: '[data-act="outline"]',
        lockScroll: surfaceMode === "sheet",
      }}
      onDismiss={onClose}
    >
      <SurfaceHeader
        title={<span className="outline-title-text">{outline.title}</span>}
        closeLabel="Close outline"
        closeClassName="outline-close"
        onClose={onClose}
      />
      <div className="outline-body">
        {isSinglePage && activePage ? (
          <RevisionTimeline
            page={activePage}
            outline={outline}
            singlePage
            onClose={onClose}
          />
        ) : (
          <ul className="outline-pages">
            {outline.pages.map((page) => (
              <CollectionPageRow
                key={page.id}
                page={page}
                outline={outline}
                isNew={isOutlinePageNew(page, props.seenRevisions)}
                unreadCount={countUnreadRepliesForPage({
                  page,
                  outlineId: outline.id,
                  threads: props.threads,
                  unreadThreadIds: props.unreadThreadIds,
                })}
                expanded={expandedPageIds.has(page.id)}
                onToggleExpand={(id) =>
                  setExpandedPageIds((prev) => {
                    const next = new Set(prev);
                    if (next.has(id)) next.delete(id);
                    else next.add(id);
                    return next;
                  })
                }
                onClose={onClose}
              />
            ))}
          </ul>
        )}
      </div>
      <OutlineFooter
        steps={steps}
        showCompare={showCompare}
        exportHref={exportHref}
        onStep={handleStep}
        onOpenCompare={props.onOpenCompare}
        onExportHtml={props.onExportHtml}
      />
    </OverlaySurface>
  );
}
