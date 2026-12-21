/**
 * Option A: Upgraded Hub Command Palette (`J` shortcut or fixed Switch dock slot).
 * Lists hubs from `/__pair/api/artifacts` grouped cleanly by Live, Offline, and
 * Archived (zero raw URL clutter), showing kind, round/page count or revision,
 * working status when live, real unread/draft counts, relative updated time,
 * Current / Last visited markers, full keyboard navigation, and inline
 * Archive confirmation / one-click Restore.
 */
import type { KeyboardEvent, ReactElement, RefObject } from "react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Archive,
  Check,
  ChevronRight,
  RotateCcw,
  Search,
  X,
} from "lucide-react";
import type { ArtifactIndexEntry } from "@ryansaxe/pair-protocol/overlay-types";
import {
  formatHubSubtitle,
  formatRelativeAge,
  groupHubEntries,
  isHubWorking,
  pickInitialHubSelection,
  resolveHubLiveness,
  useHubIndex,
} from "../hooks/useHubIndex.ts";
import { isOriginRelativeHref } from "../state/notifications.ts";
import { isCoarsePointer } from "../viewport.ts";
import { listMoveDeltaForKey } from "./commandSheetHelpers.ts";
import { OverlaySurface } from "./OverlaySurface.tsx";

export interface HubSwitcherProps {
  readonly currentArtifactId: string;
  readonly hubBase: string;
  readonly escapeHandlerRef?: RefObject<(() => boolean) | null>;
  readonly onClose: () => void;
}

function isPlainEnter(ev: KeyboardEvent<HTMLDialogElement>): boolean {
  return (
    ev.key === "Enter" &&
    !ev.shiftKey &&
    !ev.metaKey &&
    !ev.ctrlKey &&
    !ev.altKey
  );
}

function preventFinePointerFocus(ev: { preventDefault: () => void }): void {
  if (!isCoarsePointer()) ev.preventDefault();
}

function resolveHubDotClass(item: ArtifactIndexEntry): string {
  if (isHubWorking(item)) return "hs-dot is-working";
  return resolveHubLiveness(item) === "live"
    ? "hs-dot is-live"
    : "hs-dot is-offline";
}

function HubStatusGlyph(props: {
  readonly item: ArtifactIndexEntry;
}): ReactElement {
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

function HubRowContextBadge(props: {
  readonly isCurrent: boolean;
  readonly isLastVisited: boolean;
}): ReactElement | null {
  if (props.isCurrent) {
    return (
      <span className="hs-badge is-current">
        <Check size={11} aria-hidden="true" />
        <span>Current</span>
      </span>
    );
  }
  if (props.isLastVisited) {
    return <span className="hs-badge is-last">Last visited</span>;
  }
  return null;
}

function HubActivityMeta(props: {
  readonly item: ArtifactIndexEntry;
  readonly working: boolean;
}): ReactElement | null {
  const { item, working } = props;
  if (!working && item.unreadCount === 0 && item.draftCount === 0) return null;
  return (
    <span className="hs-row-metrics">
      {working && (
        <span className="hs-metric is-working">
          <span className="hs-pulse" aria-hidden="true" />
          <span>Working</span>
        </span>
      )}
      {item.unreadCount > 0 && (
        <span className="hs-metric is-unread">
          <span className="hs-metric-dot" aria-hidden="true" />
          <span>{item.unreadCount} unread</span>
        </span>
      )}
      {item.draftCount > 0 && (
        <span className="hs-metric is-draft">
          {item.draftCount === 1 ? "1 draft" : `${item.draftCount} drafts`}
        </span>
      )}
    </span>
  );
}

function HubRowAction(props: {
  readonly item: ArtifactIndexEntry;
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
        className="hs-restore-btn"
        disabled={props.busy}
        onMouseDown={preventFinePointerFocus}
        onClick={(ev) => {
          ev.stopPropagation();
          props.onRestore();
        }}
      >
        <RotateCcw size={12} aria-hidden="true" />
        <span>Restore</span>
      </button>
    );
  }
  if (props.isCurrent) return null;
  return (
    <button
      type="button"
      className="hs-row-act"
      aria-label={`Archive ${props.item.title}`}
      data-tip="Archive"
      onMouseDown={preventFinePointerFocus}
      onClick={(ev) => {
        ev.stopPropagation();
        props.onStartArchive();
      }}
    >
      <Archive size={13} aria-hidden="true" />
    </button>
  );
}

function HubRowConfirm(props: {
  readonly item: ArtifactIndexEntry;
  readonly selected: boolean;
  readonly busy: boolean;
  readonly onCancel: () => void;
  readonly onConfirm: () => void;
}): ReactElement {
  return (
    <li
      className="hs-row is-confirming"
      data-selected={props.selected ? "" : undefined}
      data-hub-id={props.item.artifactId}
    >
      <span className="hs-confirm-text">
        Archive <b>{props.item.title}</b>?
      </span>
      <span className="hs-confirm-actions">
        <button
          type="button"
          className="hs-confirm-btn is-danger"
          disabled={props.busy}
          onClick={props.onConfirm}
        >
          Archive
        </button>
        <button
          type="button"
          className="hs-confirm-btn"
          disabled={props.busy}
          onClick={props.onCancel}
        >
          Cancel
        </button>
      </span>
    </li>
  );
}

function HubRowMain(props: {
  readonly item: ArtifactIndexEntry;
  readonly isCurrent: boolean;
  readonly isLastVisited: boolean;
  readonly isArchived: boolean;
  readonly onHover: () => void;
  readonly onOpen: () => void;
}): ReactElement {
  const { item, isArchived } = props;
  const working = isHubWorking(item);
  const age = formatRelativeAge(item.updatedAt);
  const subtitle = formatHubSubtitle(item);
  const statusSuffix =
    working && item.statusText ? ` · ${item.statusText}` : "";
  return (
    <button
      type="button"
      className="hs-row-main"
      aria-current={props.isCurrent ? "page" : undefined}
      onMouseEnter={props.onHover}
      onMouseDown={preventFinePointerFocus}
      onClick={props.onOpen}
    >
      <span className="hs-row-top">
        <HubStatusGlyph item={item} />
        <span className="hs-row-title">{item.title}</span>
        <HubRowContextBadge
          isCurrent={props.isCurrent}
          isLastVisited={props.isLastVisited}
        />
        {age && <span className="hs-age">{age}</span>}
      </span>
      <span className="hs-row-bottom">
        <span className="hs-row-sub">
          {subtitle}
          {statusSuffix && (
            <span className="hs-row-status">{statusSuffix}</span>
          )}
        </span>
        {!isArchived && <HubActivityMeta item={item} working={working} />}
      </span>
    </button>
  );
}

function HubRow(props: {
  readonly item: ArtifactIndexEntry;
  readonly isCurrent: boolean;
  readonly isLastVisited: boolean;
  readonly selected: boolean;
  readonly confirming: boolean;
  readonly busy: boolean;
  readonly onHover: () => void;
  readonly onOpen: () => void;
  readonly onStartArchive: () => void;
  readonly onCancelArchive: () => void;
  readonly onConfirmArchive: () => void;
  readonly onRestore: () => void;
}): ReactElement {
  const { item } = props;
  if (props.confirming) {
    return (
      <HubRowConfirm
        item={item}
        selected={props.selected}
        busy={props.busy}
        onCancel={props.onCancelArchive}
        onConfirm={props.onConfirmArchive}
      />
    );
  }
  const liveness = resolveHubLiveness(item);
  const isArchived = liveness === "archived";

  return (
    <li
      className={isArchived ? "hs-row is-archived" : "hs-row"}
      data-selected={props.selected ? "" : undefined}
      data-current={props.isCurrent ? "" : undefined}
      data-last-visited={props.isLastVisited ? "" : undefined}
      data-liveness={liveness}
      data-hub-id={item.artifactId}
    >
      <HubRowMain
        item={item}
        isCurrent={props.isCurrent}
        isLastVisited={props.isLastVisited}
        isArchived={isArchived}
        onHover={props.onHover}
        onOpen={props.onOpen}
      />
      <HubRowAction
        item={item}
        isArchived={isArchived}
        isCurrent={props.isCurrent}
        busy={props.busy}
        onStartArchive={props.onStartArchive}
        onRestore={props.onRestore}
      />
    </li>
  );
}

function HubGroupList(props: {
  readonly label: string;
  readonly items: readonly ArtifactIndexEntry[];
  readonly currentArtifactId: string;
  readonly lastVisitedId: string | null;
  readonly activeSelectedId: string | null;
  readonly confirmArchiveId: string | null;
  readonly busyId: string | null;
  readonly onHover: (id: string) => void;
  readonly onOpen: (item: ArtifactIndexEntry) => void;
  readonly onStartArchive: (id: string) => void;
  readonly onCancelArchive: () => void;
  readonly onConfirmArchive: (item: ArtifactIndexEntry) => void;
  readonly onRestore: (item: ArtifactIndexEntry) => void;
}): ReactElement | null {
  if (props.items.length === 0) return null;
  return (
    <section className="hs-group" aria-label={`${props.label} hubs`}>
      <div className="hs-sec">
        <span>{props.label}</span>
        <span className="hs-sec-count">{props.items.length}</span>
      </div>
      <ul className="hs-list">
        {props.items.map((item) => (
          <HubRow
            key={item.artifactId}
            item={item}
            isCurrent={item.artifactId === props.currentArtifactId}
            isLastVisited={item.artifactId === props.lastVisitedId}
            selected={item.artifactId === props.activeSelectedId}
            confirming={props.confirmArchiveId === item.artifactId}
            busy={props.busyId === item.artifactId}
            onHover={() => props.onHover(item.artifactId)}
            onOpen={() => props.onOpen(item)}
            onStartArchive={() => props.onStartArchive(item.artifactId)}
            onCancelArchive={props.onCancelArchive}
            onConfirmArchive={() => props.onConfirmArchive(item)}
            onRestore={() => props.onRestore(item)}
          />
        ))}
      </ul>
    </section>
  );
}

function formatFooterSummary(counts: {
  live: number;
  offline: number;
  archived: number;
}): string {
  const parts: string[] = [];
  if (counts.live > 0) parts.push(`${counts.live} live`);
  if (counts.offline > 0) parts.push(`${counts.offline} offline`);
  if (counts.archived > 0) parts.push(`${counts.archived} archived`);
  return parts.join(" · ");
}

export function HubSwitcher(props: HubSwitcherProps): ReactElement {
  const { currentArtifactId, hubBase, onClose } = props;
  const dialogRef = useRef<HTMLDialogElement | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const bodyRef = useRef<HTMLDivElement | null>(null);

  const hubIndex = useHubIndex(hubBase, currentArtifactId);
  const [query, setQuery] = useState("");
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [confirmArchiveId, setConfirmArchiveId] = useState<string | null>(null);
  const [archivedToggled, setArchivedToggled] = useState<boolean | null>(null);

  const needle = query.trim().toLowerCase();
  const groups = useMemo(
    () =>
      groupHubEntries(hubIndex.hubs, {
        needle,
        lastVisitedId: hubIndex.lastVisitedId,
      }),
    [hubIndex.hubs, needle, hubIndex.lastVisitedId],
  );

  const showArchivedExpanded =
    archivedToggled === null
      ? needle.length > 0 || groups.archived.length <= 3
      : archivedToggled;

  const navigableItems = useMemo(
    () => (showArchivedExpanded ? groups.allOrdered : groups.activeOrdered),
    [showArchivedExpanded, groups.allOrdered, groups.activeOrdered],
  );

  const activeSelectedId = useMemo(() => {
    if (
      selectedId &&
      navigableItems.some((item) => item.artifactId === selectedId)
    ) {
      return selectedId;
    }
    return pickInitialHubSelection(
      navigableItems,
      currentArtifactId,
      hubIndex.lastVisitedId,
    );
  }, [selectedId, navigableItems, currentArtifactId, hubIndex.lastVisitedId]);

  useEffect(() => {
    const box = bodyRef.current;
    if (!box || !activeSelectedId) return;
    const row = box.querySelector("[data-selected]");
    if (row instanceof HTMLElement) {
      row.scrollIntoView({ block: "nearest" });
    }
  }, [activeSelectedId]);

  const openHub = useCallback(
    (item: ArtifactIndexEntry): void => {
      if (item.artifactId === currentArtifactId) {
        onClose();
        return;
      }
      if (isOriginRelativeHref(item.url)) {
        window.location.assign(item.url);
      }
    },
    [currentArtifactId, onClose],
  );

  const handleArchiveChange = useCallback(
    async (item: ArtifactIndexEntry, archived: boolean): Promise<void> => {
      const ok = await hubIndex.setArchived(item, archived);
      if (ok) setConfirmArchiveId(null);
    },
    [hubIndex],
  );

  const moveSelection = useCallback(
    (delta: number): void => {
      if (navigableItems.length === 0) return;
      const curIdx = activeSelectedId
        ? navigableItems.findIndex(
            (item) => item.artifactId === activeSelectedId,
          )
        : -1;
      const nextIdx =
        curIdx < 0
          ? 0
          : (curIdx + delta + navigableItems.length) % navigableItems.length;
      const next = navigableItems[nextIdx];
      if (next) setSelectedId(next.artifactId);
    },
    [navigableItems, activeSelectedId],
  );

  const handleEscapeKey = useCallback((): boolean => {
    if (confirmArchiveId) {
      setConfirmArchiveId(null);
      return true;
    }
    if (query.length > 0) {
      setQuery("");
      inputRef.current?.focus({ preventScroll: true });
      return true;
    }
    onClose();
    return true;
  }, [confirmArchiveId, query, onClose]);

  useEffect(() => {
    const ref = props.escapeHandlerRef;
    if (!ref) return undefined;
    ref.current = handleEscapeKey;
    return (): void => {
      if (ref.current === handleEscapeKey) ref.current = null;
    };
  }, [props.escapeHandlerRef, handleEscapeKey]);

  const handleKeyDown = (ev: KeyboardEvent<HTMLDialogElement>): void => {
    if (ev.nativeEvent.isComposing) return;
    const delta = listMoveDeltaForKey(ev);
    if (delta !== 0) {
      ev.preventDefault();
      ev.stopPropagation();
      setConfirmArchiveId(null);
      moveSelection(delta);
      return;
    }
    if (isPlainEnter(ev) && !confirmArchiveId) {
      const chosen = navigableItems.find(
        (item) => item.artifactId === activeSelectedId,
      );
      if (!chosen) return;
      ev.preventDefault();
      ev.stopPropagation();
      openHub(chosen);
      return;
    }
    if (ev.key === "Escape") {
      ev.preventDefault();
      ev.stopPropagation();
      handleEscapeKey();
    }
  };

  const hasAnyMatches = groups.allOrdered.length > 0;
  const footerSummary = formatFooterSummary({
    live: hubIndex.liveCount,
    offline: hubIndex.offlineCount,
    archived: hubIndex.archivedCount,
  });

  return (
    <OverlaySurface
      dialogRef={dialogRef}
      className="hs-dialog"
      stageClassName="hs-scrim"
      stageZIndex="var(--z-switcher, 2147483028)"
      placement="spotlight"
      scrim="always"
      ariaLabel="Switch hub"
      ariaModal
      modalFocus={{
        autoFocus: !isCoarsePointer(),
        restoreSelector: '[data-act="switcher"]',
      }}
      onDismiss={onClose}
      onKeyDown={handleKeyDown}
    >
      <div className="hs-hd">
        <span className="ic hs-hd-ic" aria-hidden="true">
          <Search size={15} />
        </span>
        <input
          ref={inputRef}
          type="text"
          className="hs-input"
          aria-label="Filter hubs"
          placeholder="Switch hub by name, kind, or status…"
          autoComplete="off"
          spellCheck={false}
          value={query}
          onChange={(ev) => {
            setQuery(ev.currentTarget.value);
            setConfirmArchiveId(null);
          }}
        />
        <kbd className="hs-hd-kbd" aria-hidden="true">
          J
        </kbd>
        <button
          type="button"
          className="icon-btn ov-close hs-close"
          aria-label="Close switcher"
          onClick={onClose}
        >
          <X size={15} />
        </button>
      </div>

      <div ref={bodyRef} className="hs-body">
        {hasAnyMatches ? (
          <>
            <HubGroupList
              label="Live"
              items={groups.live}
              currentArtifactId={currentArtifactId}
              lastVisitedId={hubIndex.lastVisitedId}
              activeSelectedId={activeSelectedId}
              confirmArchiveId={confirmArchiveId}
              busyId={hubIndex.busyId}
              onHover={setSelectedId}
              onOpen={openHub}
              onStartArchive={setConfirmArchiveId}
              onCancelArchive={() => setConfirmArchiveId(null)}
              onConfirmArchive={(item) => void handleArchiveChange(item, true)}
              onRestore={(item) => void handleArchiveChange(item, false)}
            />
            <HubGroupList
              label="Offline"
              items={groups.offline}
              currentArtifactId={currentArtifactId}
              lastVisitedId={hubIndex.lastVisitedId}
              activeSelectedId={activeSelectedId}
              confirmArchiveId={confirmArchiveId}
              busyId={hubIndex.busyId}
              onHover={setSelectedId}
              onOpen={openHub}
              onStartArchive={setConfirmArchiveId}
              onCancelArchive={() => setConfirmArchiveId(null)}
              onConfirmArchive={(item) => void handleArchiveChange(item, true)}
              onRestore={(item) => void handleArchiveChange(item, false)}
            />
            {groups.archived.length > 0 && (
              <section className="hs-archived" aria-label="Archived hubs">
                <button
                  type="button"
                  className="hs-arch-toggle"
                  aria-expanded={showArchivedExpanded}
                  onMouseDown={preventFinePointerFocus}
                  onClick={() => setArchivedToggled(!showArchivedExpanded)}
                >
                  <ChevronRight
                    size={13}
                    className={
                      showArchivedExpanded
                        ? "hs-arch-chev is-open"
                        : "hs-arch-chev"
                    }
                    aria-hidden="true"
                  />
                  <span>Archived</span>
                  <span className="hs-sec-count">{groups.archived.length}</span>
                </button>
                {showArchivedExpanded && (
                  <ul className="hs-list hs-arch-list">
                    {groups.archived.map((item) => (
                      <HubRow
                        key={item.artifactId}
                        item={item}
                        isCurrent={item.artifactId === currentArtifactId}
                        isLastVisited={
                          item.artifactId === hubIndex.lastVisitedId
                        }
                        selected={item.artifactId === activeSelectedId}
                        confirming={confirmArchiveId === item.artifactId}
                        busy={hubIndex.busyId === item.artifactId}
                        onHover={() => setSelectedId(item.artifactId)}
                        onOpen={() => openHub(item)}
                        onStartArchive={() =>
                          setConfirmArchiveId(item.artifactId)
                        }
                        onCancelArchive={() => setConfirmArchiveId(null)}
                        onConfirmArchive={() =>
                          void handleArchiveChange(item, true)
                        }
                        onRestore={() => void handleArchiveChange(item, false)}
                      />
                    ))}
                  </ul>
                )}
              </section>
            )}
          </>
        ) : (
          <div className="hs-empty">
            {hubIndex.loaded ? "No matching hubs." : "Loading hubs…"}
          </div>
        )}
      </div>

      <footer className="hs-ft" aria-hidden="true">
        <span className="hs-ft-keys">
          <span>
            <kbd>↑↓</kbd> Navigate
          </span>
          <span>
            <kbd>↵</kbd> Open
          </span>
          <span>
            <kbd>Esc</kbd> Close
          </span>
        </span>
        {footerSummary && <span className="hs-ft-sum">{footerSummary}</span>}
      </footer>
    </OverlaySurface>
  );
}
