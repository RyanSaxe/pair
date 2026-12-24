/**
 * Reading pane header bar: metadata line (`PaneMetaBar`), primary actions
 * (`Pin`, `Resolve`/`Reopen`, `Delete`), and split `Open` + page version
 * selector (`PageOpenControl`). Pure UI — zero `useEffect`.
 */
import type { KeyboardEvent as ReactKeyboardEvent, ReactElement } from "react";
import { useCallback, useRef, useState } from "react";
import {
  ArrowUpRight,
  Check,
  ChevronDown,
  Pin,
  RotateCcw,
  Trash2,
} from "lucide-react";
import {
  useMenuDismiss,
  usePageVersions,
} from "../hooks/useWorkbenchLifecycle.ts";
import { formatRelativeAge, formatShortAge } from "../state/timeFormat.ts";
import { resolveTargetApiBase } from "../transport.ts";
import {
  getWorkbenchItemPinDocId,
  isWorkbenchItemPinned,
  type PageVersionEntry,
  type WorkbenchItem,
  type WorkbenchNotificationItem,
  type WorkbenchPageItem,
  type WorkbenchThreadItem,
} from "./workbenchModel.ts";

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

function formatThreadMeta(
  item: WorkbenchThreadItem,
  scopedNamespace: string | null,
): string | null {
  const parts: string[] = [];
  if (shouldIncludeTargetTitle(item, scopedNamespace)) {
    parts.push(item.targetTitle);
  }
  if (item.sourceLabel && !parts.includes(item.sourceLabel)) {
    parts.push(item.sourceLabel);
  }
  return parts.length > 0 ? parts.join(" · ") : null;
}

function formatNotificationMeta(
  item: WorkbenchNotificationItem,
  scopedNamespace: string | null,
): string | null {
  const hideNs =
    scopedNamespace !== null &&
    item.namespace.toLowerCase() === scopedNamespace.toLowerCase();
  const bits: string[] = [];
  if (!hideNs && item.namespace && item.namespace !== "artifact") {
    bits.push(item.namespace);
  }
  const age = formatShortAge(item.updatedAt);
  if (age) bits.push(age);
  return bits.length > 0 ? bits.join(" · ") : null;
}

function PaneMetaBar(props: {
  readonly item: WorkbenchItem;
  readonly scopedNamespace: string | null;
  readonly updatedAtOverride?: string;
}): ReactElement | null {
  const { item, scopedNamespace } = props;
  if (item.kind === "thread") {
    const label = formatThreadMeta(item, scopedNamespace);
    return label ? (
      <p className="cw-meta">
        <span>{label}</span>
      </p>
    ) : null;
  }
  if (item.kind === "note") {
    const age = formatShortAge(item.updatedAt);
    return <p className="cw-meta">{age ? `Note · ${age}` : "Note"}</p>;
  }
  if (item.kind === "page") {
    const age = formatRelativeAge(props.updatedAtOverride || item.updatedAt);
    if (!age) return null;
    return (
      <p className="cw-meta">
        {age === "just now" ? "Updated just now" : `Updated ${age}`}
      </p>
    );
  }
  const meta = formatNotificationMeta(item, scopedNamespace);
  return meta ? <p className="cw-meta">{meta}</p> : null;
}

function findActiveButtonIndex(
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
  const cur = findActiveButtonIndex(menu, items);
  let next: number;
  if (cur < 0) next = target > 0 ? 0 : items.length - 1;
  else next = (cur + target + items.length) % items.length;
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
  readonly onReturnFocus?: () => void;
  readonly onOpen: (version: PageVersionEntry) => void;
}): ReactElement {
  const [open, setOpen] = useState(false);
  const wrapRef = useRef<HTMLDivElement | null>(null);
  const { onReturnFocus } = props;
  const dismiss = useCallback(
    (viaKeyboard = false) => {
      setOpen(false);
      if (viaKeyboard) onReturnFocus?.();
    },
    [onReturnFocus],
  );
  useMenuDismiss(open, wrapRef, dismiss);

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
        <span>
          v{activeVersion.revision}
          <span className="cw-rev-of"> of </span>
          <span className="cw-rev-slash">/</span>
          {totalRevs}
        </span>
        <ChevronDown size={12} className="cw-split-chev" aria-hidden="true" />
      </button>
      {open && (
        <div
          className="cw-split-menu cw-split-ver-menu"
          role="menu"
          tabIndex={-1}
          aria-label="Page versions"
          onKeyDown={(ev) => handleSplitMenuKeyDown(ev, () => dismiss(true))}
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
  readonly selectedVersion: PageVersionEntry | null;
  readonly onSelectVersion: (version: PageVersionEntry) => void;
  readonly onReturnFocus?: () => void;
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
  const versions = usePageVersions({
    item,
    targetBase,
    latestRev,
    hasPrevious: props.hasPrevious,
    proxy: Boolean(item.hubHit?.document.tags.includes("proxy")),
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
        onSelectVersion={props.onSelectVersion}
        onReturnFocus={props.onReturnFocus}
        onOpen={(version) => props.onOpen(version.href)}
      />
    );
  }
  return <SolidOpenButton onOpen={() => props.onOpen()} />;
}

function SecondaryItemButton(props: {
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
    return (
      <button
        type="button"
        className="icon-btn danger cw-delete"
        aria-label="Delete"
        data-tip="Delete"
        onClick={() => props.onDeleteNote?.(item.note.id)}
      >
        <Trash2 size={14} />
      </button>
    );
  }
  return null;
}

function PinButton(props: {
  readonly docId: string;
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
      onClick={() => props.onTogglePin(props.docId, props.isPinned)}
    >
      <Pin size={14} />
    </button>
  );
}

export function WorkbenchPaneHeader(props: {
  readonly item: WorkbenchItem;
  readonly scopedNamespace: string | null;
  readonly apiBase: string;
  readonly revision: number;
  readonly hasPrevious: boolean;
  readonly selectedVersion: PageVersionEntry | null;
  readonly onSelectVersion: (version: PageVersionEntry) => void;
  readonly onReturnFocus?: () => void;
  readonly onOpenItem: (item: WorkbenchItem) => void;
  readonly onResolveThread: (item: WorkbenchThreadItem) => void;
  readonly onDeleteNote?: (noteId: string) => void;
  readonly onTogglePin: (docId: string, currentlyPinned: boolean) => void;
}): ReactElement {
  const { item } = props;
  const canOpen =
    item.kind !== "thread" || item.canLocateOnPage || item.sourceHref !== null;
  const pinDocId = getWorkbenchItemPinDocId(item);
  const isPinned = isWorkbenchItemPinned(item);

  return (
    <div className="cw-pane-bar">
      {item.kind === "thread" && item.resolved && (
        <span className="cw-resolved">
          <Check size={13} />
          Resolved
        </span>
      )}
      <PaneMetaBar
        item={item}
        scopedNamespace={props.scopedNamespace}
        updatedAtOverride={props.selectedVersion?.updatedAt}
      />
      <div className="cw-open">
        {pinDocId && (
          <PinButton
            docId={pinDocId}
            isPinned={isPinned}
            onTogglePin={props.onTogglePin}
          />
        )}
        <SecondaryItemButton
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
              revision={props.revision}
              hasPrevious={props.hasPrevious}
              selectedVersion={props.selectedVersion}
              onSelectVersion={props.onSelectVersion}
              onReturnFocus={props.onReturnFocus}
              onOpen={(href) =>
                props.onOpenItem(href ? { ...item, href } : item)
              }
            />
          ) : (
            <SolidOpenButton onOpen={() => props.onOpenItem(item)} />
          ))}
      </div>
    </div>
  );
}
