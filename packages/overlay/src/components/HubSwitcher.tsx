/**
 * Focused 388px Cross-Hub Switcher (`J` shortcut or fixed Switch dock slot).
 * Lists live hubs from `/__pair/api/artifacts`, shows a crisp `Current` check,
 * preselects `Last visited` for 2-keystroke J -> Enter toggling, omits unread
 * counts on rows, supports inline Archive confirmation (zero native confirm),
 * and provides a collapsible `Archived (N)` section with one-click Restore.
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
import { useModalFocus } from "../hooks/useModalFocus.ts";
import { readLastVisitedHubId } from "../state/hubHistory.ts";
import { isOriginRelativeHref } from "../state/notifications.ts";
import { isCoarsePointer } from "../viewport.ts";
import { listMoveDeltaForKey } from "./commandSheetHelpers.ts";

export interface HubSwitcherProps {
  readonly currentArtifactId: string;
  readonly hubBase: string;
  readonly escapeHandlerRef?: RefObject<(() => boolean) | null>;
  readonly onClose: () => void;
}

const SCRIM_DISMISS_GUARD_MS = 220;

function toRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? { ...value }
    : null;
}

function strField(rec: Record<string, unknown>, key: string): string | null {
  const val = rec[key];
  return typeof val === "string" && val.length > 0 ? val : null;
}

function parseHubFormat(raw: unknown): ArtifactIndexEntry["format"] {
  if (raw === "tsx" || raw === "proxy") return raw;
  return "html";
}

function parseHubTargetKind(raw: unknown): ArtifactIndexEntry["targetKind"] {
  return raw === "collection" || raw === "artifact" ? raw : undefined;
}

function parseHubEntry(raw: unknown): ArtifactIndexEntry | null {
  const rec = toRecord(raw);
  if (!rec) return null;
  const artifactId = strField(rec, "artifactId");
  const title = strField(rec, "title");
  const url = strField(rec, "url");
  const updatedAt = strField(rec, "updatedAt");
  if (!artifactId || !title || !url || !updatedAt) return null;
  return {
    artifactId,
    title,
    format: parseHubFormat(rec.format),
    url: isOriginRelativeHref(url) ? url : "/",
    updatedAt,
    revision: typeof rec.revision === "number" ? rec.revision : 1,
    unreadCount: 0,
    draftCount: 0,
    archived: rec.archived === true,
    kindLabel: strField(rec, "kindLabel") ?? undefined,
    targetKind: parseHubTargetKind(rec.targetKind),
  };
}

function formatHubKindLabel(item: ArtifactIndexEntry): string {
  if (item.kindLabel) return item.kindLabel;
  if (item.url.startsWith("/s/")) return "Collection";
  if (item.format === "tsx") return "TSX";
  if (item.format === "proxy") return "URL";
  return "HTML";
}

function formatHubSubtitle(item: ArtifactIndexEntry): string {
  return `${formatHubKindLabel(item)} · ${item.url}`;
}

function matchesHubQuery(item: ArtifactIndexEntry, needle: string): boolean {
  if (!needle) return true;
  const kind = formatHubKindLabel(item).toLowerCase();
  return (
    item.title.toLowerCase().includes(needle) ||
    item.url.toLowerCase().includes(needle) ||
    item.artifactId.toLowerCase().includes(needle) ||
    kind.includes(needle)
  );
}

function pickInitialSelection(
  liveItems: readonly ArtifactIndexEntry[],
  currentArtifactId: string,
  lastVisitedId: string | null,
): string | null {
  if (lastVisitedId) {
    const last = liveItems.find((item) => item.artifactId === lastVisitedId);
    if (last) return last.artifactId;
  }
  const other = liveItems.find((item) => item.artifactId !== currentArtifactId);
  return other?.artifactId ?? liveItems[0]?.artifactId ?? null;
}

function orderLiveHubs(
  items: readonly ArtifactIndexEntry[],
  lastVisitedId: string | null,
): ArtifactIndexEntry[] {
  if (!lastVisitedId) return [...items];
  const last = items.find((item) => item.artifactId === lastVisitedId);
  if (!last) return [...items];
  return [last, ...items.filter((item) => item.artifactId !== lastVisitedId)];
}

function extractArtifactList(parsed: unknown): unknown[] {
  if (Array.isArray(parsed)) return parsed;
  const rec = toRecord(parsed);
  return rec && Array.isArray(rec.artifacts) ? rec.artifacts : [];
}

async function fetchHubIndex(hubBase: string): Promise<ArtifactIndexEntry[]> {
  try {
    const res = await fetch(`${hubBase}/__pair/api/artifacts`, {
      cache: "no-store",
    });
    if (!res.ok) return [];
    const parsed: unknown = await res.json();
    return extractArtifactList(parsed)
      .map(parseHubEntry)
      .filter((entry): entry is ArtifactIndexEntry => entry !== null);
  } catch {
    return [];
  }
}

async function postHubArchive(
  hubBase: string,
  artifactId: string,
  archived: boolean,
): Promise<boolean> {
  try {
    const res = await fetch(
      `${hubBase}/__pair/api/artifacts/${encodeURIComponent(artifactId)}/archive`,
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ archived }),
      },
    );
    return res.ok;
  } catch {
    return false;
  }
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

function HubRowBadge(props: {
  readonly isCurrent: boolean;
  readonly isLastVisited: boolean;
}): ReactElement | null {
  if (props.isCurrent) {
    return (
      <span className="hs-badge is-current">
        <Check size={12} aria-hidden="true" />
        <span>Current</span>
      </span>
    );
  }
  if (props.isLastVisited) {
    return <span className="hs-badge is-last">Last visited</span>;
  }
  return null;
}

function preventFinePointerFocus(ev: { preventDefault: () => void }): void {
  if (!isCoarsePointer()) ev.preventDefault();
}

function LiveHubRow(props: {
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
}): ReactElement {
  const { item } = props;
  if (props.confirming) {
    return (
      <li
        className="hs-row is-confirming"
        data-selected={props.selected ? "" : undefined}
        data-hub-id={item.artifactId}
      >
        <span className="hs-confirm-text">
          Archive <b>{item.title}</b>?
        </span>
        <span className="hs-confirm-actions">
          <button
            type="button"
            className="hs-confirm-btn is-danger"
            disabled={props.busy}
            onClick={props.onConfirmArchive}
          >
            Confirm
          </button>
          <button
            type="button"
            className="hs-confirm-btn"
            disabled={props.busy}
            onClick={props.onCancelArchive}
          >
            Cancel
          </button>
        </span>
      </li>
    );
  }

  return (
    <li
      className="hs-row"
      data-selected={props.selected ? "" : undefined}
      data-current={props.isCurrent ? "" : undefined}
      data-last-visited={props.isLastVisited ? "" : undefined}
      data-hub-id={item.artifactId}
    >
      <button
        type="button"
        className="hs-row-main"
        aria-current={props.isCurrent ? "page" : undefined}
        onMouseEnter={props.onHover}
        onMouseDown={preventFinePointerFocus}
        onClick={props.onOpen}
      >
        <span className="hs-row-top">
          <span className="hs-row-title">{item.title}</span>
          <HubRowBadge
            isCurrent={props.isCurrent}
            isLastVisited={props.isLastVisited}
          />
        </span>
        <span className="hs-row-sub">{formatHubSubtitle(item)}</span>
      </button>
      {!props.isCurrent && (
        <button
          type="button"
          className="hs-row-act"
          aria-label={`Archive ${item.title}`}
          data-tip="Archive"
          onMouseDown={preventFinePointerFocus}
          onClick={(ev) => {
            ev.stopPropagation();
            props.onStartArchive();
          }}
        >
          <Archive size={13} aria-hidden="true" />
        </button>
      )}
    </li>
  );
}

function ArchivedHubSection(props: {
  readonly items: readonly ArtifactIndexEntry[];
  readonly expanded: boolean;
  readonly busyId: string | null;
  readonly onToggle: () => void;
  readonly onOpen: (item: ArtifactIndexEntry) => void;
  readonly onRestore: (item: ArtifactIndexEntry) => void;
}): ReactElement | null {
  if (props.items.length === 0) return null;
  return (
    <div className="hs-archived">
      <button
        type="button"
        className="hs-arch-toggle"
        aria-expanded={props.expanded}
        onMouseDown={(ev) => {
          if (!isCoarsePointer()) ev.preventDefault();
        }}
        onClick={props.onToggle}
      >
        <ChevronRight
          size={13}
          className={props.expanded ? "hs-arch-chev is-open" : "hs-arch-chev"}
          aria-hidden="true"
        />
        <span>Archived ({props.items.length})</span>
      </button>
      {props.expanded && (
        <div className="hs-arch-list">
          {props.items.map((item) => (
            <div
              key={item.artifactId}
              className="hs-row is-archived"
              data-hub-id={item.artifactId}
            >
              <button
                type="button"
                className="hs-row-main"
                onClick={() => props.onOpen(item)}
              >
                <span className="hs-row-top">
                  <span className="hs-row-title">{item.title}</span>
                </span>
                <span className="hs-row-sub">{formatHubSubtitle(item)}</span>
              </button>
              <button
                type="button"
                className="hs-restore-btn"
                disabled={props.busyId === item.artifactId}
                onClick={() => props.onRestore(item)}
              >
                <RotateCcw size={11} aria-hidden="true" />
                <span>Restore</span>
              </button>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

export function HubSwitcher(props: HubSwitcherProps): ReactElement {
  const { currentArtifactId, hubBase, onClose } = props;
  const dialogRef = useRef<HTMLDialogElement | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const scrimDownRef = useRef(false);

  const [hubs, setHubs] = useState<ArtifactIndexEntry[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [query, setQuery] = useState("");
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [confirmArchiveId, setConfirmArchiveId] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [archivedOpen, setArchivedOpen] = useState(false);

  const lastVisitedId = useMemo(
    () => readLastVisitedHubId(currentArtifactId),
    [currentArtifactId],
  );

  const openedAtRef = useModalFocus(dialogRef, {
    autoFocus: !isCoarsePointer(),
    restoreSelector: '[data-act="switcher"]',
  });

  useEffect(() => {
    let active = true;
    void fetchHubIndex(hubBase).then((entries) => {
      if (!active) return;
      setHubs(entries);
      setLoaded(true);
      const live = entries.filter((item) => !item.archived);
      setSelectedId(
        (prev) =>
          prev ?? pickInitialSelection(live, currentArtifactId, lastVisitedId),
      );
    });
    return (): void => {
      active = false;
    };
  }, [hubBase, currentArtifactId, lastVisitedId]);

  const needle = query.trim().toLowerCase();
  const filteredLive = useMemo(() => {
    const live = hubs.filter(
      (item) => !item.archived && matchesHubQuery(item, needle),
    );
    return orderLiveHubs(live, needle ? null : lastVisitedId);
  }, [hubs, needle, lastVisitedId]);

  const filteredArchived = useMemo(
    () => hubs.filter((item) => item.archived && matchesHubQuery(item, needle)),
    [hubs, needle],
  );

  const activeSelectedId = useMemo(() => {
    if (
      selectedId &&
      filteredLive.some((item) => item.artifactId === selectedId)
    ) {
      return selectedId;
    }
    return pickInitialSelection(filteredLive, currentArtifactId, lastVisitedId);
  }, [selectedId, filteredLive, currentArtifactId, lastVisitedId]);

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

  const updateArchiveState = useCallback(
    async (item: ArtifactIndexEntry, archived: boolean): Promise<void> => {
      setBusyId(item.artifactId);
      const ok = await postHubArchive(hubBase, item.artifactId, archived);
      setBusyId(null);
      if (!ok) return;
      setConfirmArchiveId(null);
      setHubs((prev) =>
        prev.map((entry) =>
          entry.artifactId === item.artifactId ? { ...entry, archived } : entry,
        ),
      );
    },
    [hubBase],
  );

  const moveSelection = useCallback(
    (delta: number): void => {
      if (filteredLive.length === 0) return;
      const curIdx = activeSelectedId
        ? filteredLive.findIndex((item) => item.artifactId === activeSelectedId)
        : -1;
      const nextIdx =
        curIdx < 0
          ? 0
          : (curIdx + delta + filteredLive.length) % filteredLive.length;
      const next = filteredLive[nextIdx];
      if (next) setSelectedId(next.artifactId);
    },
    [filteredLive, activeSelectedId],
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
      const chosen = filteredLive.find(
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

  const showArchivedExpanded =
    archivedOpen || (needle.length > 0 && filteredArchived.length > 0);

  return (
    <div
      className="hs-scrim"
      role="presentation"
      onPointerDown={(ev) => {
        scrimDownRef.current = ev.target === ev.currentTarget;
      }}
      onClick={(ev) => {
        const started = scrimDownRef.current;
        scrimDownRef.current = false;
        if (
          started &&
          ev.target === ev.currentTarget &&
          performance.now() - openedAtRef.current >= SCRIM_DISMISS_GUARD_MS
        ) {
          onClose();
        }
      }}
    >
      <dialog
        ref={dialogRef}
        open
        className="hs-dialog"
        aria-modal="true"
        aria-label="Switch hub"
        tabIndex={-1}
        onKeyDown={handleKeyDown}
      >
        <div className="hs-hd">
          <span className="ic hs-hd-ic" aria-hidden="true">
            <Search size={14} />
          </span>
          <input
            ref={inputRef}
            type="text"
            className="hs-input"
            aria-label="Filter hubs"
            placeholder="Switch hub…"
            autoComplete="off"
            spellCheck={false}
            value={query}
            onChange={(ev) => {
              setQuery(ev.currentTarget.value);
              setConfirmArchiveId(null);
            }}
          />
          <button
            type="button"
            className="icon-btn hs-close"
            aria-label="Close switcher"
            onClick={onClose}
          >
            <X size={14} />
          </button>
        </div>

        <div className="hs-body">
          {filteredLive.length > 0 ? (
            <ul className="hs-list" aria-label="Live hubs">
              {filteredLive.map((item) => (
                <LiveHubRow
                  key={item.artifactId}
                  item={item}
                  isCurrent={item.artifactId === currentArtifactId}
                  isLastVisited={item.artifactId === lastVisitedId}
                  selected={item.artifactId === activeSelectedId}
                  confirming={confirmArchiveId === item.artifactId}
                  busy={busyId === item.artifactId}
                  onHover={() => setSelectedId(item.artifactId)}
                  onOpen={() => openHub(item)}
                  onStartArchive={() => setConfirmArchiveId(item.artifactId)}
                  onCancelArchive={() => setConfirmArchiveId(null)}
                  onConfirmArchive={() => void updateArchiveState(item, true)}
                />
              ))}
            </ul>
          ) : (
            <div className="hs-empty">
              {loaded ? "No matching hubs." : "Loading hubs…"}
            </div>
          )}

          <ArchivedHubSection
            items={filteredArchived}
            expanded={showArchivedExpanded}
            busyId={busyId}
            onToggle={() => setArchivedOpen((prev) => !prev)}
            onOpen={openHub}
            onRestore={(item) => void updateArchiveState(item, false)}
          />
        </div>
      </dialog>
    </div>
  );
}
