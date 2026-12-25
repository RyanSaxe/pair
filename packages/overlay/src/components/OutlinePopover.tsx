/**
 * Outline and history panel: every page of a collection (or the one page of a
 * standalone artifact) with its revision timeline, unviewed and unread marks,
 * prev/next steps (`[` / `]`), Compare on wide viewports, and HTML export.
 */
import { type ReactElement, useRef } from "react";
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
} from "@ryansaxe/pair-protocol/overlay-types";
import { useDisclosureSet } from "../hooks/useDomPrimitives.ts";
import { useDockAnchoredSurface } from "../hooks/surfaceInteraction.ts";
import { useOutlineStepShortcuts } from "../hooks/useSurfaceLifecycle.ts";
import { useOverlayContext } from "../OverlayContext.tsx";
import { isPlainPrimaryClick } from "../lib/dom.ts";
import { navigateHostOrAssign, stripRevisionQuery } from "../route.ts";
import { formatRelativeAge } from "../state/storeUtils.ts";
import {
  buildOutlineExportHref,
  countUnreadRepliesForPage,
  isOutlinePageNew,
  resolveOutlineBadgeState,
  revisionHref,
} from "../store/syncEffects.ts";
import { COMPARE_SURFACE } from "../store/overlayStore.ts";
import {
  COMPARE_MIN_VIEWPORT_WIDTH,
  selectViewportWidth,
  useSurfaceMode,
  useVisualViewportSelect,
} from "../viewport.ts";
import { Fold } from "./OverlayControls.tsx";
import {
  dockPanelFocus,
  OverlaySurface,
  SurfaceHeader,
} from "./OverlaySurface.tsx";

const hasHistory = (page: OverlayOutlinePage): boolean =>
  page.latestRevision > 1 || page.revisions.length > 1;

function RevisionTimeline(props: {
  readonly page: OverlayOutlinePage;
  readonly outline: OverlayOutlineConfig;
  readonly solo?: boolean;
}): ReactElement {
  const { page, outline } = props;
  const { actions } = useOverlayContext();
  const revisions = page.revisions.toSorted((a, b) => b.revision - a.revision);
  return (
    <ol
      className={`outline-vers ov-col ov-gap-2${props.solo ? " is-solo" : ""}`}
    >
      {revisions.map((rev) => {
        const isCurrent =
          page.current === true && rev.revision === outline.currentRevision;
        const age = formatRelativeAge(rev.createdAt);
        const summary =
          rev.summary?.trim() || (rev.revision === 1 ? "Initial draft" : "");
        return (
          <li
            key={rev.revision}
            className={
              isCurrent ? "outline-ver-item is-cur" : "outline-ver-item"
            }
          >
            <a
              className="outline-ver-link ov-col ov-fill ov-gap-2"
              href={revisionHref(rev, page.latestRevision)}
              aria-current={isCurrent ? "true" : undefined}
              onClick={(event) => {
                if (!isPlainPrimaryClick(event.nativeEvent)) return;
                event.preventDefault();
                actions.closeSurface();
                if (!isCurrent) {
                  navigateHostOrAssign(revisionHref(rev, page.latestRevision));
                }
              }}
            >
              <span className="outline-ver-head ov-gap-8">
                <span className="outline-ver-num ov-num ov-fg-2">
                  v{rev.revision}
                </span>
                {age && (
                  <span className="outline-ver-time ov-num ov-fixed ov-fg-3">
                    {age}
                  </span>
                )}
              </span>
              {summary && (
                <span className="outline-ver-summary ov-clamp ov-fg-2">
                  {summary}
                </span>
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
    <span
      className="outline-unread-pill ov-inline ov-num ov-fixed"
      title={label}
      aria-label={label}
    >
      <MessageSquare size={12} aria-hidden="true" />
      <span>{props.count}</span>
    </span>
  );
}

function PageHistoryToggle(props: {
  readonly page: OverlayOutlinePage;
  readonly expanded: boolean;
  readonly onToggle: () => void;
}): ReactElement {
  const { page } = props;
  const isPast = page.currentRevision < page.latestRevision;
  return (
    <button
      type="button"
      className={`outline-row-ver ov-inline ov-num ov-fixed ov-fg-2 ov-gap-4${isPast ? " is-past" : ""}`}
      aria-expanded={props.expanded}
      aria-label={`${page.title} history, ${page.latestRevision} revisions`}
      onClick={props.onToggle}
    >
      <span>v{page.currentRevision}</span>
      <ChevronDown size={12} className="outline-row-chev" aria-hidden="true" />
    </button>
  );
}

function CollectionPageRow(props: {
  readonly page: OverlayOutlinePage;
  readonly outline: OverlayOutlineConfig;
  readonly isNew: boolean;
  readonly expanded: boolean;
  readonly onToggle: () => void;
}): ReactElement {
  const { page, outline, isNew, expanded } = props;
  const { actions, state } = useOverlayContext();
  const unreadCount = countUnreadRepliesForPage({
    page,
    outlineId: outline.id,
    threads: state.feedback.threads,
    unreadThreadIds: state.unreadThreadIds,
  });
  const isCurrentLatest =
    page.current === true && outline.currentRevision === outline.latestRevision;
  return (
    <li className="outline-page-item">
      <div
        className={
          page.current ? "outline-row ov-row is-cur" : "outline-row ov-row"
        }
      >
        <a
          className={`outline-row-title ov-row ov-fill ov-fg-2 ov-gap-8${isNew || unreadCount > 0 ? " has-attn" : ""}`}
          href={stripRevisionQuery(page.href)}
          aria-current={page.current ? "page" : undefined}
          onClick={(event) => {
            if (!isPlainPrimaryClick(event.nativeEvent)) return;
            event.preventDefault();
            actions.closeSurface();
            if (!isCurrentLatest) {
              navigateHostOrAssign(stripRevisionQuery(page.href));
            }
          }}
        >
          <span className="ov-truncate ov-fill">{page.title}</span>
          <PageUnreadPill count={unreadCount} />
          {isNew && <span className="outline-new-pill ov-fixed">new</span>}
        </a>
        {hasHistory(page) && (
          <PageHistoryToggle
            page={page}
            expanded={expanded}
            onToggle={props.onToggle}
          />
        )}
      </div>
      {hasHistory(page) && (
        <Fold
          className="outline-revs-fold"
          innerClassName="outline-revs-fold-inner"
          open={expanded}
        >
          <RevisionTimeline page={page} outline={outline} />
        </Fold>
      )}
    </li>
  );
}

interface FooterStep {
  readonly href: string | null;
  readonly label: string;
}

/** Steps through revisions on a single page, and through pages otherwise. */
function resolveFooterSteps(
  outline: OverlayOutlineConfig,
  soloPage: OverlayOutlinePage | undefined,
): { readonly prev: FooterStep; readonly next: FooterStep } {
  const revisions =
    soloPage?.revisions.toSorted((a, b) => a.revision - b.revision) ?? [];
  const hrefs = soloPage
    ? revisions.map((rev) => revisionHref(rev, soloPage.latestRevision))
    : outline.pages.map((page) => stripRevisionQuery(page.href));
  const idx = soloPage
    ? revisions.findIndex((rev) => rev.revision === outline.currentRevision)
    : outline.pages.findIndex((page) => page.current === true);
  const hrefAt = (i: number): string | null =>
    idx < 0 ? null : (hrefs[i] ?? null);
  return {
    prev: {
      href: hrefAt(idx - 1),
      label: soloPage ? "Older version" : "Previous page",
    },
    next: {
      href: hrefAt(idx + 1),
      label: soloPage ? "Newer version" : "Next page",
    },
  };
}

function StepButton(props: {
  readonly step: FooterStep;
  readonly shortcut: "[" | "]";
  readonly icon: ReactElement;
  readonly onStep: (href: string) => void;
}): ReactElement {
  const { href, label } = props.step;
  return (
    <button
      type="button"
      className="outline-ft-arrow ov-glyph ov-fg-2"
      aria-label={label}
      title={`${label} · ${props.shortcut}`}
      disabled={!href}
      onClick={() => href && props.onStep(href)}
    >
      {props.icon}
    </button>
  );
}

function OutlineFooter(props: {
  readonly outline: OverlayOutlineConfig;
  readonly soloPage: OverlayOutlinePage | undefined;
  readonly latestRevision: number;
}): ReactElement {
  const { outline } = props;
  const { actions, hubBase, state } = useOverlayContext();
  const vpWidth = useVisualViewportSelect(selectViewportWidth);
  const { prev, next } = resolveFooterSteps(outline, props.soloPage);
  const step = (href: string): void => {
    actions.closeSurface();
    navigateHostOrAssign(href);
  };
  useOutlineStepShortcuts(prev.href, next.href, step);
  const canCompare =
    vpWidth >= COMPARE_MIN_VIEWPORT_WIDTH && props.latestRevision > 1;
  return (
    <footer className="outline-ft ov-split ov-fixed ov-gap-8">
      <div className="ov-inline ov-gap-2">
        <StepButton
          step={prev}
          shortcut="["
          icon={<ChevronLeft size={14} aria-hidden="true" />}
          onStep={step}
        />
        <StepButton
          step={next}
          shortcut="]"
          icon={<ChevronRight size={14} aria-hidden="true" />}
          onStep={step}
        />
      </div>
      <div className="ov-inline ov-gap-2">
        {canCompare && !state.isProxy && (
          <button
            type="button"
            className="outline-ft-btn ov-inline ov-nowrap ov-fg-2 ov-gap-5"
            data-outline-action="compare"
            onClick={() => actions.switchToSurface(COMPARE_SURFACE)}
          >
            <Columns2 size={13} aria-hidden="true" />
            <span>Compare</span>
          </button>
        )}
        {!state.isProxy && (
          <a
            className="outline-ft-btn ov-inline ov-nowrap ov-fg-2 ov-gap-5"
            data-outline-action="export"
            href={buildOutlineExportHref(outline, hubBase)}
            download
            onClick={(event) => {
              event.preventDefault();
              window.location.assign(event.currentTarget.href);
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

export function OutlinePopover(props: {
  readonly outline: OverlayOutlineConfig;
}): ReactElement {
  const { outline } = props;
  const { actions, dockSlot, dockFolded } = useOverlayContext();
  const surfaceMode = useSurfaceMode();
  const dialogRef = useRef<HTMLDialogElement | null>(null);
  const currentPage = outline.pages.find((p) => p.current);
  const activePage = currentPage ?? outline.pages[0];
  const { openIds, toggle } = useDisclosureSet(
    currentPage && hasHistory(currentPage) ? [currentPage.id] : [],
  );
  const { interaction, floatingStyle, floatingBaseTranslate, bottomClear } =
    useDockAnchoredSurface({
      surfaceKey: "outline",
      dialogRef,
      dockSlot,
      dockFolded,
      defaultWidth: 340,
      openBottomClearPx: 64,
      clampTag: Array.from(openIds).toSorted().join(","),
      onClose: actions.closeSurface,
    });
  const isSolo = outline.kind === "artifact" || outline.pages.length <= 1;
  const soloPage = isSolo ? activePage : undefined;
  const { seen } = resolveOutlineBadgeState(outline);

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
      ariaLabel={isSolo ? "Revisions" : "Pages and history"}
      modalFocus={dockPanelFocus("outline", surfaceMode)}
      onDismiss={actions.closeSurface}
    >
      <SurfaceHeader
        title={
          <span className="outline-title-text ov-truncate ov-min0">
            {outline.title}
          </span>
        }
        closeLabel="Close outline"
        closeClassName="outline-close"
        onClose={actions.closeSurface}
      />
      <div className="outline-body ov-scroll">
        {soloPage ? (
          <RevisionTimeline page={soloPage} outline={outline} solo />
        ) : (
          <ul className="outline-pages ov-col ov-gap-2">
            {outline.pages.map((page) => (
              <CollectionPageRow
                key={page.id}
                page={page}
                outline={outline}
                isNew={isOutlinePageNew(page, seen)}
                expanded={openIds.has(page.id)}
                onToggle={() => toggle(page.id)}
              />
            ))}
          </ul>
        )}
      </div>
      <OutlineFooter
        outline={outline}
        soloPage={soloPage}
        latestRevision={activePage?.latestRevision ?? outline.latestRevision}
      />
    </OverlaySurface>
  );
}
