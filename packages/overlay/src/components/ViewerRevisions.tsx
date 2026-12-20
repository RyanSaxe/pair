/**
 * Quiet floating Viewer Revisions selector (`Rev 2 ▾`) rendered ONLY on
 * artifact/page viewers when the active page/artifact has >= 2 revisions.
 * Opens an anchored floating dropdown (zero layout shift) listing revisions
 * with summaries and navigating cleanly to `?rev=<n>` or latest.
 */
import type { ReactElement } from "react";
import { useCallback, useRef, useState } from "react";
import { Check, ChevronDown, History } from "lucide-react";
import type {
  OverlayOutlineConfig,
  OverlayRevisionEntry,
} from "@ryansaxe/pair-protocol/overlay-types";
import { useMenuDismiss } from "../hooks/useCommandSheetData.ts";
import { isOriginRelativeHref } from "../state/notifications.ts";

export interface ViewerRevisionsProps {
  readonly outline?: OverlayOutlineConfig;
  readonly hidden?: boolean;
}

function formatRevAge(iso: string): string {
  const ts = Date.parse(iso);
  if (!Number.isFinite(ts)) return "";
  const delta = Math.max(0, Date.now() - ts);
  if (delta < 60_000) return "Just now";
  if (delta < 3_600_000) return `${Math.floor(delta / 60_000)}m ago`;
  if (delta < 86_400_000) return `${Math.floor(delta / 3_600_000)}h ago`;
  return `${Math.floor(delta / 86_400_000)}d ago`;
}

function RevisionTag(props: {
  readonly isCurrent: boolean;
  readonly isLatest: boolean;
}): ReactElement | null {
  if (props.isCurrent) return <span className="vr-tag is-cur">Current</span>;
  if (props.isLatest) return <span className="vr-tag">Latest</span>;
  return null;
}

function RevisionMenuItem(props: {
  readonly entry: OverlayRevisionEntry;
  readonly isCurrent: boolean;
  readonly isLatest: boolean;
  readonly onClose: () => void;
}): ReactElement {
  const { entry, isCurrent, isLatest, onClose } = props;
  const age = formatRevAge(entry.createdAt);
  const safeHref = isOriginRelativeHref(entry.href) ? entry.href : "/";
  const summary =
    entry.summary?.trim() ||
    (entry.revision === 1 ? "Initial revision" : undefined);

  return (
    <a
      className={isCurrent ? "vr-row is-current" : "vr-row"}
      href={safeHref}
      role="menuitemradio"
      aria-checked={isCurrent}
      aria-current={isCurrent ? "true" : undefined}
      onClick={(ev) => {
        if (isCurrent) {
          ev.preventDefault();
          onClose();
        }
      }}
    >
      <span className="vr-row-top">
        <span className="vr-row-title">
          <Check size={12} className="vr-chk" aria-hidden="true" />
          <b>Rev {entry.revision}</b>
          <RevisionTag isCurrent={isCurrent} isLatest={isLatest} />
        </span>
        {age && <span className="vr-age">{age}</span>}
      </span>
      {summary && <span className="vr-summary">{summary}</span>}
    </a>
  );
}

export function ViewerRevisions(
  props: ViewerRevisionsProps,
): ReactElement | null {
  const { outline, hidden } = props;
  const [open, setOpen] = useState(false);
  const wrapRef = useRef<HTMLDivElement | null>(null);

  const dismiss = useCallback((): void => {
    setOpen(false);
  }, []);
  useMenuDismiss(open, wrapRef, dismiss);

  if (hidden || !outline) return null;
  const activePage =
    outline.pages.find((page) => page.current) ?? outline.pages[0];
  if (!activePage || activePage.revisions.length < 2) return null;

  const sorted = activePage.revisions.toSorted(
    (a, b) => b.revision - a.revision,
  );
  const currentRev = activePage.currentRevision;
  const latestRev = activePage.latestRevision;
  const isPast = currentRev < latestRev;

  return (
    <div ref={wrapRef} className="vr-wrap">
      <button
        type="button"
        className={isPast ? "vr-trigger ink is-past" : "vr-trigger ink"}
        data-act="viewer-revisions"
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label={`Revision ${currentRev} of ${latestRev}`}
        onClick={() => setOpen((prev) => !prev)}
      >
        <History size={13} className="vr-ic" aria-hidden="true" />
        <span>Rev {currentRev}</span>
        {isPast && <span className="vr-past-dot" aria-hidden="true" />}
        <ChevronDown
          size={13}
          className={open ? "vr-chev is-open" : "vr-chev"}
          aria-hidden="true"
        />
      </button>
      {open && (
        <div className="vr-menu" role="menu" aria-label="Revisions">
          <div className="vr-menu-hd">
            <span>Revisions</span>
            <span>{sorted.length} total</span>
          </div>
          <div className="vr-menu-list">
            {sorted.map((entry) => (
              <RevisionMenuItem
                key={entry.revision}
                entry={entry}
                isCurrent={entry.revision === currentRev}
                isLatest={entry.revision === latestRev}
                onClose={() => setOpen(false)}
              />
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
