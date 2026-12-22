import type { KeyboardEvent as ReactKeyboardEvent, ReactElement } from "react";
import { useEffect, useRef, useState } from "react";
import {
  ArrowUpRight,
  Check,
  ChevronDown,
  Pin,
  RotateCcw,
  Trash2,
} from "lucide-react";
import { formatRelativeAge } from "../hooks/useHubIndex.ts";
import { isOriginRelativeHref } from "../state/notifications.ts";
import { resolveTargetApiBase } from "../transport.ts";
import {
  getWorkbenchItemPinDocId,
  isWorkbenchItemPinned,
  formatShortAge,
  type WorkbenchItem,
  type WorkbenchNotificationItem,
  type WorkbenchPageItem,
  type WorkbenchThreadItem,
} from "../hooks/workbenchTypes.ts";
import { parseSnippetHighlights } from "../state/search.ts";

export interface PageVersionEntry {
  readonly revision: number;
  readonly updatedAt: string;
  readonly summary: string;
  readonly href: string;
  readonly isLatest: boolean;
}

export interface PaneActionsProps {
  readonly item: WorkbenchItem;
  readonly navigates?: boolean;
  readonly apiBase?: string;
  readonly revision?: number;
  readonly hasPrevious?: boolean;
  readonly revisionHrefTemplate?: string;
  readonly hideRevisionFooter?: boolean;
  readonly selectedVersion?: PageVersionEntry | null;
  readonly onSelectVersion?: (version: PageVersionEntry) => void;
  readonly onOpenItem: (item: WorkbenchItem) => void;
  readonly onResolveThread: (item: WorkbenchThreadItem) => void;
  readonly onDeleteNote?: (noteId: string) => void;
  readonly onTogglePin: (docId: string, currentlyPinned: boolean) => void;
}

function shouldIncludeTargetTitle(
  item: WorkbenchThreadItem,
  scopedNamespace: string | null,
): boolean {
  if (!item.targetTitle) return false;
  if (
    item.isAsk &&
    item.sourceHref === null &&
    item.targetTitle === "Question"
  ) {
    return false;
  }
  if (item.sourceHref !== null && item.sourceLabel === item.targetTitle) {
    return false;
  }
  const hideNs =
    scopedNamespace !== null &&
    item.namespace.toLowerCase() === scopedNamespace.toLowerCase();
  return !hideNs || item.targetTitle !== item.namespace;
}

function buildThreadMetaParts(
  item: WorkbenchThreadItem,
  scopedNamespace: string | null,
): string[] {
  const parts: string[] = [];
  if (shouldIncludeTargetTitle(item, scopedNamespace)) {
    parts.push(item.targetTitle);
  }
  if (item.sourceLabel && !parts.includes(item.sourceLabel)) {
    parts.push(item.sourceLabel);
  }
  return parts;
}

function formatPageUpdatedLabel(iso: string): string | null {
  const age = formatRelativeAge(iso);
  if (!age) return null;
  return age === "just now" ? "Updated just now" : `Updated ${age}`;
}

function formatNotificationMeta(
  item: WorkbenchNotificationItem,
  scopedNamespace: string | null,
): string | null {
  const hideNs =
    scopedNamespace !== null &&
    item.namespace.toLowerCase() === scopedNamespace.toLowerCase();
  const metaBits: string[] = [];
  if (!hideNs && item.namespace && item.namespace !== "artifact") {
    metaBits.push(item.namespace);
  }
  const age = formatShortAge(item.updatedAt);
  if (age) metaBits.push(age);
  return metaBits.length > 0 ? metaBits.join(" · ") : null;
}

export function PaneMetaBar(props: {
  readonly item: WorkbenchItem;
  readonly scopedNamespace: string | null;
  readonly updatedAtOverride?: string;
}): ReactElement | null {
  const { item, scopedNamespace } = props;
  if (item.kind === "thread") {
    const metaParts = buildThreadMetaParts(item, scopedNamespace);
    return metaParts.length > 0 ? (
      <p className="cw-meta">
        <span>{metaParts.join(" · ")}</span>
      </p>
    ) : null;
  }
  if (item.kind === "note") {
    const age = formatShortAge(item.updatedAt);
    return <p className="cw-meta">{age ? `Note · ${age}` : "Note"}</p>;
  }
  if (item.kind === "page") {
    const label = formatPageUpdatedLabel(
      props.updatedAtOverride || item.updatedAt,
    );
    return label ? <p className="cw-meta">{label}</p> : null;
  }
  const meta = formatNotificationMeta(item, scopedNamespace);
  return meta ? <p className="cw-meta">{meta}</p> : null;
}

export function HighlightedProse(props: {
  readonly text: string;
  readonly query: string;
}): ReactElement {
  const segments = parseSnippetHighlights(props.text, props.query);
  const keyed: Array<{ text: string; match: boolean; key: string }> = [];
  let offset = 0;
  for (const seg of segments) {
    keyed.push({
      text: seg.text,
      match: seg.match,
      key: `${offset}:${seg.match ? "m" : "t"}:${seg.text}`,
    });
    offset += seg.text.length;
  }
  return (
    <p className="cw-prose">
      {keyed.map((entry) =>
        entry.match ? (
          <mark key={entry.key}>{entry.text}</mark>
        ) : (
          <span key={entry.key}>{entry.text}</span>
        ),
      )}
    </p>
  );
}

function showOpenButton(item: WorkbenchItem): boolean {
  if (item.kind === "thread") {
    return item.canLocateOnPage || item.sourceHref !== null;
  }
  return true;
}

function isProxyPageItem(item: WorkbenchPageItem): boolean {
  return Boolean(item.hubHit?.document.tags.includes("proxy"));
}

function stripHrefFragment(href: string): { pathname: string; search: string } {
  const [rawPath = href] = href.split("#", 2);
  const [pathname = rawPath, search = ""] = rawPath.split("?", 2);
  return { pathname, search };
}

function extractPageIdFromPath(pathname: string): string | null {
  const match =
    /^\/s\/[^/]+(?:\/r\/\d+)?\/p\/([^/]+)/.exec(pathname) ??
    /^\/p\/([^/]+)/.exec(pathname);
  if (!match?.[1]) return null;
  try {
    return decodeURIComponent(match[1]);
  } catch {
    return match[1];
  }
}

export function buildSnapshotsFetchUrl(
  targetBase: string,
  item: WorkbenchPageItem,
): string {
  const { pathname } = stripHrefFragment(item.href);
  const pageId = extractPageIdFromPath(pathname);
  if (pageId) {
    return `${targetBase}/snapshots?pageId=${encodeURIComponent(pageId)}`;
  }
  if (pathname.startsWith("/s/")) {
    return `${targetBase}/snapshots?route=${encodeURIComponent(pathname)}`;
  }
  return `${targetBase}/snapshots`;
}

export function buildCanonicalPageVersionHref(
  item: WorkbenchPageItem,
  rev: number,
  isLatest: boolean,
): string {
  if (item.href.startsWith("/")) {
    const { pathname, search } = stripHrefFragment(item.href);
    const roundMatch = /^(\/s\/[^/]+)\/r\/\d+(\/.*)?$/.exec(pathname);
    if (roundMatch?.[1]) {
      const rest = roundMatch[2] ?? "";
      return isLatest
        ? `${roundMatch[1]}${rest}`
        : `${roundMatch[1]}/r/${rev}${rest}`;
    }
    const params = new URLSearchParams(search);
    if (isLatest) params.delete("rev");
    else params.set("rev", String(rev));
    const qs = params.toString();
    return qs ? `${pathname}?${qs}` : pathname;
  }
  const base = `/a/${encodeURIComponent(item.targetId)}`;
  return isLatest ? base : `${base}?rev=${rev}`;
}

function readStr(rec: Record<string, unknown>, key: string): string | null {
  const val = rec[key];
  return typeof val === "string" && val.trim().length > 0 ? val.trim() : null;
}

function resolveSnapshotSummary(
  rec: Record<string, unknown>,
  pageTitle: string,
): string {
  const direct = readStr(rec, "summary") ?? readStr(rec, "revisionSummary");
  if (direct) return direct;
  const title = readStr(rec, "title");
  if (title && title.toLowerCase() !== pageTitle.trim().toLowerCase()) {
    return title;
  }
  return "";
}

interface RawSnapshotRow {
  readonly revision: number;
  readonly updatedAt: string;
  readonly summary: string;
  readonly href: string | null;
}

function readPositiveInt(value: unknown): number | null {
  return typeof value === "number" && Number.isInteger(value) && value >= 1
    ? value
    : null;
}

function parseRawSnapshotRow(
  raw: unknown,
  pageTitle: string,
): RawSnapshotRow | null {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    return null;
  }
  const rec: Record<string, unknown> = { ...raw };
  const revision = readPositiveInt(rec.revision);
  if (revision === null) return null;
  const rawHref = readStr(rec, "href");
  return {
    revision,
    updatedAt: readStr(rec, "updatedAt") ?? readStr(rec, "createdAt") ?? "",
    summary: resolveSnapshotSummary(rec, pageTitle),
    href: rawHref && isOriginRelativeHref(rawHref) ? rawHref : null,
  };
}

function extractSnapshotList(parsed: unknown): unknown[] | null {
  if (Array.isArray(parsed)) return parsed;
  if (typeof parsed !== "object" || parsed === null) return null;
  const snapshots: unknown = Reflect.get(parsed, "snapshots");
  return Array.isArray(snapshots) ? snapshots : null;
}

function collectUniqueSnapshotRows(
  rawList: readonly unknown[],
  pageTitle: string,
): RawSnapshotRow[] {
  const byRev = new Map<number, RawSnapshotRow>();
  for (const raw of rawList) {
    const row = parseRawSnapshotRow(raw, pageTitle);
    if (row && !byRev.has(row.revision)) byRev.set(row.revision, row);
  }
  return Array.from(byRev.values()).toSorted((a, b) => b.revision - a.revision);
}

export function buildVersionEntriesFromSnapshots(
  rawList: readonly unknown[],
  item: WorkbenchPageItem,
  latestHint: number,
): PageVersionEntry[] {
  const sorted = collectUniqueSnapshotRows(rawList, item.title);
  if (sorted.length === 0) return [];
  const topRev = sorted[0]?.revision ?? 1;
  if (item.isCurrent && latestHint > topRev) {
    sorted.unshift({
      revision: latestHint,
      updatedAt: item.updatedAt,
      summary: "",
      href: null,
    });
  }
  const highestRev = sorted[0]?.revision ?? 1;
  return sorted.map((row) => {
    const isLatest = row.revision === highestRev;
    return {
      revision: row.revision,
      updatedAt: row.updatedAt,
      summary: row.summary,
      href:
        row.href ?? buildCanonicalPageVersionHref(item, row.revision, isLatest),
      isLatest,
    };
  });
}

function buildFallbackVersions(
  item: WorkbenchPageItem,
  latestRev: number,
): PageVersionEntry[] {
  const entries: PageVersionEntry[] = [];
  for (let rev = latestRev; rev >= 1; rev -= 1) {
    const isLatest = rev === latestRev;
    entries.push({
      revision: rev,
      updatedAt: isLatest ? item.updatedAt : "",
      summary: "",
      href: buildCanonicalPageVersionHref(item, rev, isLatest),
      isLatest,
    });
  }
  return entries;
}

function usePageVersionEntries(opts: {
  readonly item: WorkbenchPageItem;
  readonly targetBase: string;
  readonly latestRev: number;
  readonly hasPrevious: boolean;
}): readonly PageVersionEntry[] {
  const { item, targetBase, latestRev, hasPrevious } = opts;
  const proxy = isProxyPageItem(item);
  const [versions, setVersions] = useState<PageVersionEntry[]>([]);

  useEffect(() => {
    if (proxy) return undefined;
    let active = true;
    const url = buildSnapshotsFetchUrl(targetBase, item);
    void fetch(url, { cache: "no-store" })
      .then(async (res) => {
        if (!res.ok) return null;
        const parsed: unknown = await res.json();
        return extractSnapshotList(parsed);
      })
      .catch(() => null)
      .then((list) => {
        if (!active) return;
        if (list !== null) {
          setVersions(buildVersionEntriesFromSnapshots(list, item, latestRev));
        } else if (item.isCurrent && hasPrevious && latestRev > 1) {
          setVersions(buildFallbackVersions(item, latestRev));
        } else {
          setVersions([]);
        }
      });
    return (): void => {
      active = false;
    };
  }, [proxy, targetBase, item, latestRev, hasPrevious]);

  return proxy ? [] : versions;
}

function PinActionButton(props: {
  readonly pinDocId: string;
  readonly isPinned: boolean;
  readonly onTogglePin: (docId: string, currentlyPinned: boolean) => void;
}): ReactElement {
  const label = props.isPinned ? "Unpin" : "Pin";
  return (
    <button
      type="button"
      className="icon-btn cw-pin-btn"
      aria-pressed={props.isPinned}
      aria-label={label}
      data-tip={label}
      data-pinned={props.isPinned ? "" : undefined}
      onClick={() => props.onTogglePin(props.pinDocId, props.isPinned)}
    >
      <Pin size={14} />
    </button>
  );
}

function findSplitMenuActiveIndex(
  menu: HTMLElement,
  items: readonly HTMLButtonElement[],
): number {
  const root = menu.getRootNode();
  const active =
    root instanceof ShadowRoot ? root.activeElement : document.activeElement;
  return active instanceof HTMLButtonElement ? items.indexOf(active) : -1;
}

function stepSplitMenuFocus(
  menu: HTMLElement,
  target: "first" | "last" | -1 | 1,
): void {
  const items = Array.from(
    menu.querySelectorAll<HTMLButtonElement>("button.cw-split-item"),
  );
  if (items.length === 0) return;
  if (target === "first" || target === "last") {
    (target === "first" ? items[0] : items.at(-1))?.focus();
    return;
  }
  const cur = findSplitMenuActiveIndex(menu, items);
  let next: number;
  if (cur < 0) {
    next = target > 0 ? 0 : items.length - 1;
  } else {
    next = (cur + target + items.length) % items.length;
  }
  items[next]?.focus();
}

function handleSplitMenuKeyDown(
  ev: ReactKeyboardEvent<HTMLDivElement>,
  onClose: () => void,
): void {
  if (ev.key === "Escape") {
    ev.preventDefault();
    ev.stopPropagation();
    onClose();
    return;
  }
  if (ev.key === "Home" || ev.key === "End") {
    ev.preventDefault();
    ev.stopPropagation();
    stepSplitMenuFocus(ev.currentTarget, ev.key === "Home" ? "first" : "last");
    return;
  }
  if (ev.key === "ArrowDown" || ev.key === "ArrowUp") {
    ev.preventDefault();
    ev.stopPropagation();
    stepSplitMenuFocus(ev.currentTarget, ev.key === "ArrowDown" ? 1 : -1);
  }
}

function formatVersionItemLabel(entry: PageVersionEntry): string {
  if (entry.summary) return `v${entry.revision} · ${entry.summary}`;
  return entry.isLatest ? `v${entry.revision} · Latest` : `v${entry.revision}`;
}

function SplitOpenButton(props: {
  readonly versions: readonly PageVersionEntry[];
  readonly activeVersion: PageVersionEntry;
  readonly onSelectVersion: (version: PageVersionEntry) => void;
  readonly onOpen: (version: PageVersionEntry) => void;
}): ReactElement {
  const [open, setOpen] = useState(false);
  const wrapRef = useRef<HTMLDivElement | null>(null);
  const menuRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!open) return undefined;
    const onDown = (ev: PointerEvent): void => {
      if (wrapRef.current && !ev.composedPath().includes(wrapRef.current)) {
        setOpen(false);
      }
    };
    const onKey = (ev: KeyboardEvent): void => {
      if (ev.key === "Escape") {
        ev.stopPropagation();
        setOpen(false);
      }
    };
    window.addEventListener("pointerdown", onDown, true);
    window.addEventListener("keydown", onKey, true);
    return (): void => {
      window.removeEventListener("pointerdown", onDown, true);
      window.removeEventListener("keydown", onKey, true);
    };
  }, [open]);

  const { versions, activeVersion } = props;
  const totalRevs = Math.max(versions.length, versions[0]?.revision ?? 1);

  return (
    <div ref={wrapRef} className="cw-split-open">
      <button
        type="button"
        className="cw-split-main"
        onClick={() => props.onOpen(activeVersion)}
      >
        <span>Open</span>
        <ArrowUpRight size={13} aria-hidden="true" />
      </button>
      <span className="cw-split-div" aria-hidden="true" />
      <button
        type="button"
        className="cw-split-rev"
        aria-label={`Choose version (v${activeVersion.revision} of ${totalRevs})`}
        aria-expanded={open}
        aria-haspopup="menu"
        onClick={() => setOpen((prev) => !prev)}
      >
        <span className="cw-rev-lbl">
          v{activeVersion.revision}
          <span className="cw-rev-of"> of </span>
          <span className="cw-rev-slash">/</span>
          {totalRevs}
        </span>
        <ChevronDown size={12} className="cw-split-chev" aria-hidden="true" />
      </button>
      {open && (
        <div
          ref={menuRef}
          className="cw-split-menu cw-split-ver-menu"
          role="menu"
          tabIndex={-1}
          aria-label="Page versions"
          onKeyDown={(ev) => handleSplitMenuKeyDown(ev, () => setOpen(false))}
        >
          {versions.map((entry) => {
            const isCur = entry.revision === activeVersion.revision;
            const age = formatRelativeAge(entry.updatedAt);
            return (
              <button
                key={entry.revision}
                type="button"
                className="cw-split-item"
                role="menuitemradio"
                aria-checked={isCur}
                data-selected={isCur ? "" : undefined}
                onClick={() => {
                  props.onSelectVersion(entry);
                  setOpen(false);
                }}
              >
                <span className="cw-split-item-label">
                  {formatVersionItemLabel(entry)}
                </span>
                {age && <span className="cw-split-item-age">{age}</span>}
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}

function SolidOpenButton(props: { readonly onOpen: () => void }): ReactElement {
  return (
    <button type="button" className="cw-open-solid" onClick={props.onOpen}>
      <span>Open</span>
      <ArrowUpRight size={13} aria-hidden="true" />
    </button>
  );
}

function PageOpenControl(props: {
  readonly item: WorkbenchPageItem;
  readonly apiBase: string;
  readonly revision: number;
  readonly hasPrevious: boolean;
  readonly selectedVersion?: PageVersionEntry | null;
  readonly onSelectVersion?: (version: PageVersionEntry) => void;
  readonly onOpen: (href?: string) => void;
}): ReactElement {
  const { item } = props;
  const targetBase = item.isCurrent
    ? props.apiBase
    : resolveTargetApiBase(props.apiBase, item.targetId);
  const latestRev = Math.max(
    item.isCurrent ? props.revision : 1,
    item.revision ?? 1,
  );
  const versions = usePageVersionEntries({
    item,
    targetBase,
    latestRev,
    hasPrevious: props.hasPrevious,
  });

  const activeVersion =
    (props.selectedVersion &&
      versions.find((v) => v.revision === props.selectedVersion?.revision)) ??
    versions[0];

  if (versions.length > 1 && activeVersion) {
    return (
      <SplitOpenButton
        versions={versions}
        activeVersion={activeVersion}
        onSelectVersion={(version) => props.onSelectVersion?.(version)}
        onOpen={(version) => props.onOpen(version.href)}
      />
    );
  }
  return <SolidOpenButton onOpen={() => props.onOpen()} />;
}

function SecondaryItemAction(props: {
  readonly item: WorkbenchItem;
  readonly onResolveThread: (item: WorkbenchThreadItem) => void;
  readonly onDeleteNote?: (noteId: string) => void;
}): ReactElement | null {
  const { item } = props;
  if (item.kind === "thread") {
    const label = item.resolved ? "Reopen" : "Resolve";
    return (
      <button
        type="button"
        className="icon-btn cw-resolve"
        aria-label={label}
        data-tip={label}
        onClick={() => props.onResolveThread(item)}
      >
        {item.resolved ? <RotateCcw size={14} /> : <Check size={15} />}
      </button>
    );
  }
  if (item.kind === "note" && props.onDeleteNote) {
    const onDelete = props.onDeleteNote;
    return (
      <button
        type="button"
        className="icon-btn danger cw-delete"
        aria-label="Delete"
        data-tip="Delete"
        onClick={() => onDelete(item.note.id)}
      >
        <Trash2 size={14} />
      </button>
    );
  }
  return null;
}

export function WorkbenchPaneActions(
  props: PaneActionsProps,
): ReactElement | null {
  const { item } = props;
  const canOpen = showOpenButton(item);
  const pinDocId = getWorkbenchItemPinDocId(item);
  const isPinned = isWorkbenchItemPinned(item);

  return (
    <div className="cw-open">
      {pinDocId && (
        <PinActionButton
          pinDocId={pinDocId}
          isPinned={isPinned}
          onTogglePin={props.onTogglePin}
        />
      )}
      <SecondaryItemAction
        item={item}
        onResolveThread={props.onResolveThread}
        onDeleteNote={props.onDeleteNote}
      />
      {canOpen &&
        (item.kind === "page" && props.apiBase ? (
          <PageOpenControl
            key={item.key}
            item={item}
            apiBase={props.apiBase}
            revision={props.revision ?? 1}
            hasPrevious={Boolean(props.hasPrevious)}
            selectedVersion={props.selectedVersion}
            onSelectVersion={props.onSelectVersion}
            onOpen={(href) => props.onOpenItem(href ? { ...item, href } : item)}
          />
        ) : (
          <SolidOpenButton onOpen={() => props.onOpenItem(item)} />
        ))}
    </div>
  );
}
