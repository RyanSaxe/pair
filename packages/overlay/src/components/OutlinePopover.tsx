/**
 * Consolidated Outline & History panel: 340px floating panel beside the dock
 * on desktop and bottom sheet with dim scrim on narrow mobile. Renders the
 * connected-spine revision timeline in both 1-page (standalone artifact) and
 * multi-page (collection) modes, unviewed `new` pills, unread-only reply
 * counts, symmetric prev/next footer arrows (`[`/`]`), desktop-only Compare,
 * and Export HTML.
 */
import type { CSSProperties, ReactElement } from "react";
import { useEffect, useRef, useState } from "react";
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
import {
  computeFreeDockAnchoredStyle,
  readLiveDockMetrics,
} from "../dockAnchorLayout.ts";
import {
  dockEdgeMargin,
  dockSide,
  readSafeInsets,
  type DockPlace,
} from "../hooks/useDockPosition.ts";
import {
  surfaceSizeKey,
  useDraggableSurface,
} from "../hooks/useDraggableSurface.ts";
import {
  useResizableSurface,
  type SurfaceSize,
} from "../hooks/useResizableSurface.ts";
import { useSheetResize } from "../hooks/useSheetResize.ts";
import {
  buildOutlineExportHref,
  countUnreadRepliesForPage,
  isOutlinePageNew,
} from "../overlayPresentation.ts";
import {
  canonicalizeRevisionHref,
  navigateHostOrAssign,
  stripRevisionQuery,
} from "../route.ts";
import {
  isCoarsePointer,
  readViewportSize,
  useVisualViewportSelect,
} from "../viewport.ts";
import { OverlaySurface } from "./OverlaySurface.tsx";
import { SurfaceHeader } from "./SurfaceHeader.tsx";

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
  readonly dockPlace: DockPlace;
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

function desktopOutlineHorizontal(
  dockPlace: DockPlace,
  dockFolded: boolean,
): CSSProperties {
  const safe = readSafeInsets();
  const vpW = readViewportSize().width;
  const edge = dockEdgeMargin(vpW);
  const railOffset = dockFolded ? 56 : 68;
  if (dockPlace === "mr") {
    return { left: "auto", right: `${railOffset + safe.right}px` };
  }
  if (dockPlace === "ml") {
    return { left: `${railOffset + safe.left}px`, right: "auto" };
  }
  if (dockPlace === "tc" || dockPlace === "bc") {
    const width = Math.min(OUTLINE_PANEL_WIDTH, vpW - 24);
    return {
      left: `${Math.round((vpW - width) / 2)}px`,
      right: "auto",
    };
  }
  if (dockPlace === "tl" || dockPlace === "bl") {
    return { left: `${edge + safe.left}px`, right: "auto" };
  }
  return { left: "auto", right: `${edge + safe.right}px` };
}

function applyOutlineSize(
  base: CSSProperties,
  size?: SurfaceSize,
): CSSProperties {
  if (!size) return base;
  return {
    ...base,
    ...(size.width ? { width: `${size.width}px` } : {}),
    ...(size.height
      ? { height: `${size.height}px`, maxHeight: `${size.height}px` }
      : {}),
  };
}

function desktopOutlinePosition(
  dockPlace: DockPlace,
  dockFolded: boolean,
  size?: SurfaceSize,
): CSSProperties {
  const safe = readSafeInsets();
  const vp = readViewportSize();
  const width = size?.width ?? Math.min(OUTLINE_PANEL_WIDTH, vp.width - 24);
  const liveDock = readLiveDockMetrics(dockPlace);
  if (liveDock) {
    return applyOutlineSize(
      computeFreeDockAnchoredStyle({
        dock: liveDock,
        width,
        safe,
        viewport: { w: vp.width, h: vp.height },
      }),
      size,
    );
  }
  const edge = dockEdgeMargin(vp.width);
  const side = dockSide(dockPlace);
  const horiz = desktopOutlineHorizontal(dockPlace, dockFolded);
  if (side === "left" || side === "right") {
    return applyOutlineSize(
      { ...horiz, top: "50%", bottom: "auto", translate: "0 -50%" },
      size,
    );
  }
  if (side === "top") {
    return applyOutlineSize(
      { ...horiz, top: `${edge + safe.top + 52}px`, bottom: "auto" },
      size,
    );
  }
  return applyOutlineSize(
    { ...horiz, top: "auto", bottom: `${edge + safe.bottom + 52}px` },
    size,
  );
}

function resolveRevisionHref(
  href: string,
  revision: number,
  latestRevision: number,
): string {
  return canonicalizeRevisionHref(href, {
    revision,
    isLatest: revision === latestRevision,
  });
}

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

function PageHistoryToggle(props: {
  readonly page: OverlayOutlinePage;
  readonly expanded: boolean;
  readonly onToggleExpand: (pageId: string) => void;
}): ReactElement {
  const { page, expanded, onToggleExpand } = props;
  const isPast = page.currentRevision < page.latestRevision;
  return (
    <button
      type="button"
      className={isPast ? "outline-row-ver is-past" : "outline-row-ver"}
      aria-expanded={expanded}
      aria-label={`${page.title} history, ${page.latestRevision} revisions`}
      onClick={() => onToggleExpand(page.id)}
    >
      <span>v{page.currentRevision}</span>
      <ChevronDown size={12} className="outline-row-chev" aria-hidden="true" />
    </button>
  );
}

function PageRevisionsFold(props: {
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

  return (
    <li className="outline-page-item">
      <div className={page.current ? "outline-row is-cur" : "outline-row"}>
        <a
          className={titleCls}
          href={stripRevisionQuery(page.href)}
          aria-current={page.current ? "page" : undefined}
          onClick={(event) => {
            if (isCurrentLatest) {
              event.preventDefault();
              onClose();
            }
          }}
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
        <PageRevisionsFold
          page={page}
          outline={outline}
          expanded={expanded}
          onClose={onClose}
        />
      )}
    </li>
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

function resolveMultiPageSteps(
  pages: readonly OverlayOutlinePage[],
): FooterStepTargets {
  const idx = pages.findIndex((p) => p.current === true);
  const prev = idx > 0 ? pages[idx - 1] : undefined;
  const next = idx >= 0 && idx < pages.length - 1 ? pages[idx + 1] : undefined;
  return {
    prevHref: prev ? stripRevisionQuery(prev.href) : null,
    nextHref: next ? stripRevisionQuery(next.href) : null,
    prevLabel: "Previous page",
    nextLabel: "Next page",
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
  return resolveMultiPageSteps(outline.pages);
}

function isEditableKeyTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  if (target.isContentEditable) return true;
  const tag = target.tagName;
  return tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT";
}

function useOutlineStepShortcuts(
  prevHref: string | null,
  nextHref: string | null,
  onNavigate: (href: string) => void,
): void {
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.metaKey || event.ctrlKey || event.altKey) return;
      if (isEditableKeyTarget(event.target)) return;
      if (event.key === "[" && prevHref) {
        event.preventDefault();
        event.stopPropagation();
        onNavigate(prevHref);
      } else if (event.key === "]" && nextHref) {
        event.preventDefault();
        event.stopPropagation();
        onNavigate(nextHref);
      }
    };
    window.addEventListener("keydown", onKeyDown, true);
    return (): void => {
      window.removeEventListener("keydown", onKeyDown, true);
    };
  }, [prevHref, nextHref, onNavigate]);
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
  if (current && (current.latestRevision > 1 || current.revisions.length > 1)) {
    return new Set([current.id]);
  }
  return new Set();
}

function resolveSheetBottomClear(
  dockPlace: DockPlace,
  dockFolded: boolean,
): number {
  if (dockSide(dockPlace) !== "bottom") return 0;
  return dockFolded ? 56 : 64;
}

function resolveFloatingOutlineStyle(
  dockPlace: DockPlace,
  dockFolded: boolean,
  size?: SurfaceSize,
): {
  readonly floatingStyle: CSSProperties;
  readonly floatingBaseTranslate?: string;
} {
  const floatingRaw = desktopOutlinePosition(dockPlace, dockFolded, size);
  const floatingBaseTranslate =
    typeof floatingRaw.translate === "string"
      ? floatingRaw.translate
      : undefined;
  const { translate: _unusedTranslate, ...floatingStyle } = floatingRaw;
  return { floatingStyle, floatingBaseTranslate };
}

function canCompareOutline(opts: {
  readonly vpWidth: number;
  readonly isProxy?: boolean;
  readonly latestRevision: number;
  readonly onOpenCompare?: () => void;
}): boolean {
  return (
    opts.vpWidth >= COMPARE_MIN_VIEWPORT_WIDTH &&
    !opts.isProxy &&
    opts.latestRevision > 1 &&
    Boolean(opts.onOpenCompare)
  );
}

function OutlineBody(props: {
  readonly outline: OverlayOutlineConfig;
  readonly isSinglePage: boolean;
  readonly activePage: OverlayOutlinePage | undefined;
  readonly seenRevisions: Readonly<Record<string, number>>;
  readonly threads: readonly Thread[];
  readonly unreadThreadIds: ReadonlySet<string>;
  readonly expandedPageIds: ReadonlySet<string>;
  readonly onToggleExpand: (id: string) => void;
  readonly onClose: () => void;
}): ReactElement {
  const { outline, isSinglePage, activePage } = props;
  if (isSinglePage && activePage) {
    return (
      <div className="outline-body">
        <RevisionTimeline
          page={activePage}
          outline={outline}
          singlePage
          onClose={props.onClose}
        />
      </div>
    );
  }
  return (
    <div className="outline-body">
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
            expanded={props.expandedPageIds.has(page.id)}
            onToggleExpand={props.onToggleExpand}
            onClose={props.onClose}
          />
        ))}
      </ul>
    </div>
  );
}

export function OutlinePopover(props: OutlinePopoverProps): ReactElement {
  const { outline, dockPlace, dockFolded, onClose } = props;
  const surfaceMode = useVisualViewportSelect(selectSurfaceMode);
  const vpWidth = useVisualViewportSelect(selectViewportWidth);
  const dialogRef = useRef<HTMLDialogElement | null>(null);
  const [expandedPageIds, setExpandedPageIds] = useState<ReadonlySet<string>>(
    () => initialExpandedPageIds(outline),
  );
  const safe = readSafeInsets();
  const bottomClear = resolveSheetBottomClear(dockPlace, dockFolded);
  const resize = useResizableSurface("outline");
  const drag = useDraggableSurface({
    surfaceRef: dialogRef,
    clampKey: `${Array.from(expandedPageIds).toSorted().join(",")}:${surfaceSizeKey(resize.size)}`,
    pauseClamp: resize.resizing,
  });
  const sheetResize = useSheetResize({
    key: "outline",
    bottomPad: bottomClear + safe.bottom + 12,
    onCollapse: onClose,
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
    latestRevision: activePage?.latestRevision ?? outline.latestRevision,
    onOpenCompare: props.onOpenCompare,
  });
  const exportHref = props.isProxy
    ? null
    : buildOutlineExportHref(outline, props.hubBase);
  const { floatingStyle, floatingBaseTranslate } = resolveFloatingOutlineStyle(
    dockPlace,
    dockFolded,
    resize.size,
  );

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
      sheetStyle={sheetResize.style}
      drag={drag}
      resizeShift={resize.shift}
      resizeHandles={resize.handles}
      resizing={resize.resizing || sheetResize.dragging}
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
        dragHandleProps={drag.handleProps}
        sheetHandle={sheetResize.handle}
        onClose={onClose}
      />
      <OutlineBody
        outline={outline}
        isSinglePage={isSinglePage}
        activePage={activePage}
        seenRevisions={props.seenRevisions}
        threads={props.threads}
        unreadThreadIds={props.unreadThreadIds}
        expandedPageIds={expandedPageIds}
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
