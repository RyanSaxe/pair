/**
 * Concept A Outline popover: floating panel beside the dock on desktop and
 * bottom sheet with dim scrim on phone (<= 640px). Displays revision history
 * for solo multi-revision artifacts or pages + inline expandable revision
 * timelines (only on pages with > 1 revision) for multi-page collections.
 */
import type { CSSProperties, ReactElement } from "react";
import { useRef, useState } from "react";
import { ChevronDown } from "lucide-react";
import type {
  OverlayOutlineConfig,
  OverlayOutlinePage,
  OverlayRevisionEntry,
} from "@ryansaxe/pair-protocol/overlay-types";
import {
  dockEdgeMargin,
  dockSide,
  readSafeInsets,
  type DockPlace,
} from "../hooks/useDockPosition.ts";
import { useModalFocus } from "../hooks/useModalFocus.ts";
import { useSheetResize } from "../hooks/useSheetResize.ts";
import { useViewportTick } from "../hooks/useViewportTick.ts";
import { buildCompareQueryHref, isSameOriginHref } from "../inlineCompare.ts";
import { isCoarsePointer } from "../viewport.ts";
import { SheetGrabber } from "./SheetGrabber.tsx";

export interface OutlinePopoverProps {
  readonly outline: OverlayOutlineConfig;
  readonly dockPlace: DockPlace;
  readonly dockFolded: boolean;
  readonly onClose: () => void;
  readonly onStartCompare: (baseHref: string, baseLabel: string) => void;
}

const PHONE_BREAKPOINT_PX = 640;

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

function formatRevisionMeta(
  rev: OverlayRevisionEntry,
  isLatest: boolean,
): string {
  const rel = formatRelativeTime(rev.createdAt);
  if (isLatest) {
    return rel ? `${rel}, latest` : "Latest";
  }
  return rel;
}

function desktopOutlineHorizontal(
  dockPlace: DockPlace,
  dockFolded: boolean,
): CSSProperties {
  const safe = readSafeInsets();
  const edge = dockEdgeMargin(window.innerWidth);
  const railOffset = dockFolded ? 56 : 68;
  if (dockPlace === "mr") {
    return { left: "auto", right: `${railOffset + safe.right}px` };
  }
  if (dockPlace === "ml") {
    return { left: `${railOffset + safe.left}px`, right: "auto" };
  }
  if (dockPlace === "tc" || dockPlace === "bc") {
    const width = Math.min(360, window.innerWidth - 24);
    return {
      left: `${Math.round((window.innerWidth - width) / 2)}px`,
      right: "auto",
    };
  }
  if (dockPlace === "tl" || dockPlace === "bl") {
    return { left: `${edge + safe.left}px`, right: "auto" };
  }
  return { left: "auto", right: `${edge + safe.right}px` };
}

function desktopOutlinePosition(
  dockPlace: DockPlace,
  dockFolded: boolean,
): CSSProperties {
  const safe = readSafeInsets();
  const edge = dockEdgeMargin(window.innerWidth);
  const side = dockSide(dockPlace);
  const horiz = desktopOutlineHorizontal(dockPlace, dockFolded);
  if (side === "left" || side === "right") {
    return {
      ...horiz,
      top: "50%",
      bottom: "auto",
      translate: "0 -50%",
    };
  }
  if (side === "top") {
    return {
      ...horiz,
      top: `${edge + safe.top + 52}px`,
      bottom: "auto",
    };
  }
  return {
    ...horiz,
    top: "auto",
    bottom: `${edge + safe.bottom + 52}px`,
  };
}

function RevisionTimeline(props: {
  readonly page: OverlayOutlinePage;
  readonly outline: OverlayOutlineConfig;
  readonly onClose: () => void;
  readonly onCompare: (
    page: OverlayOutlinePage,
    rev: OverlayRevisionEntry,
  ) => void;
}): ReactElement {
  const { page, outline, onClose, onCompare } = props;
  const revisions = page.revisions.toSorted((a, b) => b.revision - a.revision);

  return (
    <ol className="outline-vers">
      {revisions.map((rev) => {
        const isCurrent =
          page.current === true && rev.revision === outline.currentRevision;
        const isLatest = rev.revision === page.latestRevision;
        const meta = formatRevisionMeta(rev, isLatest);
        return (
          <li
            key={rev.revision}
            className={
              isCurrent ? "outline-ver-item is-cur" : "outline-ver-item"
            }
          >
            <a
              className="outline-ver-link"
              href={rev.href}
              aria-current={isCurrent ? "true" : undefined}
              onClick={(event) => {
                if (isCurrent) {
                  event.preventDefault();
                  onClose();
                }
              }}
            >
              <span className="outline-ver-title">
                <b>v{rev.revision}</b>
                {rev.summary ? ` ${rev.summary}` : ""}
              </span>
              {meta && <span className="outline-ver-meta">{meta}</span>}
            </a>
            {!isLatest && (
              <button
                type="button"
                className="outline-cmp-btn"
                aria-label={`Compare v${rev.revision} with latest`}
                onClick={() => onCompare(page, rev)}
              >
                Compare
              </button>
            )}
          </li>
        );
      })}
    </ol>
  );
}

function CollectionPageRow(props: {
  readonly page: OverlayOutlinePage;
  readonly outline: OverlayOutlineConfig;
  readonly expanded: boolean;
  readonly onToggleExpand: (pageId: string) => void;
  readonly onClose: () => void;
  readonly onCompare: (
    page: OverlayOutlinePage,
    rev: OverlayRevisionEntry,
  ) => void;
}): ReactElement {
  const { page, outline, expanded, onToggleExpand, onClose, onCompare } = props;
  const hasHistory = page.latestRevision > 1;
  const isPast = page.currentRevision < page.latestRevision;
  const isCurrentLatest =
    page.current === true && outline.currentRevision === outline.latestRevision;

  return (
    <li className="outline-page-item">
      <div className={page.current ? "outline-row is-cur" : "outline-row"}>
        <a
          className="outline-row-title"
          href={page.href}
          aria-current={page.current ? "page" : undefined}
          onClick={(event) => {
            if (isCurrentLatest) {
              event.preventDefault();
              onClose();
            }
          }}
        >
          <span className="outline-row-label">{page.title}</span>
        </a>
        {hasHistory && (
          <button
            type="button"
            className={isPast ? "outline-row-ver is-past" : "outline-row-ver"}
            aria-expanded={expanded}
            aria-label={`${page.title} history, ${page.latestRevision} revisions`}
            onClick={() => onToggleExpand(page.id)}
          >
            <span>v{page.currentRevision}</span>
            <ChevronDown
              size={13}
              className="outline-row-chev"
              aria-hidden="true"
            />
          </button>
        )}
      </div>
      {hasHistory && expanded && (
        <RevisionTimeline
          page={page}
          outline={outline}
          onClose={onClose}
          onCompare={onCompare}
        />
      )}
    </li>
  );
}

function initialExpandedPageId(outline: OverlayOutlineConfig): string | null {
  const current = outline.pages.find((p) => p.current);
  if (current && current.latestRevision > 1) return current.id;
  return null;
}

export function OutlinePopover(props: OutlinePopoverProps): ReactElement {
  const { outline, dockPlace, dockFolded, onClose, onStartCompare } = props;
  useViewportTick(true, { trackPageScroll: false, trackVisualViewport: true });
  const dialogRef = useRef<HTMLDialogElement | null>(null);
  const [expandedPageId, setExpandedPageId] = useState<string | null>(() =>
    initialExpandedPageId(outline),
  );
  const isPhone = window.innerWidth <= PHONE_BREAKPOINT_PX;
  const safe = readSafeInsets();
  const sheetResize = useSheetResize({
    key: "outline",
    edge: "top",
    bottomPad: 8 + safe.bottom,
    onCollapse: onClose,
  });
  useModalFocus(dialogRef, {
    autoFocus: !isCoarsePointer(),
    focusContainer: !isCoarsePointer(),
    restoreSelector: '[data-act="outline"]',
    lockScroll: isPhone,
  });

  const handleCompare = (
    page: OverlayOutlinePage,
    rev: OverlayRevisionEntry,
  ): void => {
    const canCompareInPlace =
      page.current === true &&
      outline.currentRevision === outline.latestRevision;
    onClose();
    if (canCompareInPlace) {
      onStartCompare(rev.href, `v${rev.revision}`);
      return;
    }
    const dest = buildCompareQueryHref(page.href, rev.revision);
    if (isSameOriginHref(dest)) {
      window.location.assign(dest);
    }
  };

  const baseStyle = isPhone
    ? undefined
    : desktopOutlinePosition(dockPlace, dockFolded);
  const dialogStyle = sheetResize.style
    ? { ...baseStyle, ...sheetResize.style }
    : baseStyle;
  const soloPage = outline.pages[0];

  return (
    <>
      <div className="outline-scrim" aria-hidden="true" onClick={onClose} />
      <dialog
        ref={dialogRef}
        open
        className="outline-popover"
        data-resizing={sheetResize.dragging ? "true" : undefined}
        aria-label="Pages and history"
        style={dialogStyle}
        tabIndex={-1}
      >
        <SheetGrabber control={sheetResize.grabber} />
        <div className="outline-hd">{outline.title}</div>
        {outline.kind === "artifact" && soloPage ? (
          <RevisionTimeline
            page={soloPage}
            outline={outline}
            onClose={onClose}
            onCompare={handleCompare}
          />
        ) : (
          <ul className="outline-pages">
            {outline.pages.map((page) => (
              <CollectionPageRow
                key={page.id}
                page={page}
                outline={outline}
                expanded={expandedPageId === page.id}
                onToggleExpand={(id) =>
                  setExpandedPageId((prev) => (prev === id ? null : id))
                }
                onClose={onClose}
                onCompare={handleCompare}
              />
            ))}
          </ul>
        )}
      </dialog>
    </>
  );
}
