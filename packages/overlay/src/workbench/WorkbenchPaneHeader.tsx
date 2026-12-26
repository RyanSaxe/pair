import {
  type ReactElement,
  type ReactNode,
  type RefObject,
  type KeyboardEvent,
  useCallback,
  useRef,
  useState,
} from "react";
import {
  formatCompactAge,
  formatRelativeAge,
  formatShortAge,
} from "../state/storeUtils.ts";
import { keepSearchFocus, consumeKey, stepThrough } from "./workbenchStore.ts";
import {
  ArrowUpRight,
  Check,
  ChevronDown,
  ChevronLeft,
  Pin,
  RotateCcw,
  Trash2,
  X,
} from "lucide-react";
import { isSafeLinkHref } from "../lib/markdown.tsx";
import {
  isDuplicateText,
  stripLeadingTitle,
  VIEWS,
  type PageVersionEntry,
  type WorkbenchItem,
  type WorkbenchPageItem,
  type WorkbenchThreadItem,
} from "./workbenchModel.ts";

import { SwipeRow, type SwipeActionItem } from "../components/SwipeRow.tsx";
import {
  MOTION_MENU_EXIT_MS,
  useFoldPresence,
} from "../hooks/surfaceMotion.ts";
import {
  useMenuDismiss,
  usePageVersions,
} from "../hooks/useWorkbenchLifecycle.ts";
import type { WakeRetryRequest } from "../transport.ts";
import { resolveTargetApiBase } from "../transport.ts";
import { useWorkbenchContext } from "./useCommandSheet.ts";
import { isDeliveryFailedItem } from "./workbenchModel.ts";

export function cleanPagePreviewSnippet(
  snippet: string,
  title: string,
): string {
  const cleaned = stripLeadingTitle(snippet, title)
    .replace(/\s+\.{3}$/, "…")
    .trim();
  return isDuplicateText(cleaned, title) ? "" : cleaned;
}

export interface RowDeliveryWarning {
  readonly label: string;
  readonly retryTarget: WakeRetryRequest;
}

export function resolveDeliveryWarning(
  item: WorkbenchItem,
): RowDeliveryWarning | null {
  if (!isDeliveryFailedItem(item) || item.kind !== "thread") return null;
  const last = item.messages.at(-1);
  if (!last) return null;
  return {
    label:
      last.delivery?.state === "wake_unavailable"
        ? "Agent not connected"
        : "Couldn't reach agent",
    retryTarget: {
      targetKind: "thread",
      targetId: item.threadId,
      messageId: last.id,
      artifactId: item.targetId,
    },
  };
}

export function WorkbenchRowMarks(props: {
  readonly resolved: boolean;
  readonly pinned: boolean;
}): ReactElement {
  return (
    <>
      {props.resolved && (
        <Check size={11} className="cw-resolved-ic" aria-label="Resolved" />
      )}
      {props.pinned && (
        <Pin size={11} className="cw-pin-ic" aria-label="Pinned" />
      )}
    </>
  );
}

export function RowRetryButton(props: {
  readonly onRetry: () => Promise<unknown>;
}): ReactElement {
  const [retrying, setRetrying] = useState(false);
  return (
    <button
      type="button"
      className="cw-row-retry-btn inline-warn-btn ov-fixed"
      disabled={retrying}
      onMouseDown={keepSearchFocus}
      onClick={(ev) => {
        ev.stopPropagation();
        if (retrying) return;
        setRetrying(true);
        void props.onRetry().finally(() => setRetrying(false));
      }}
    >
      {retrying ? "Retrying…" : "Retry"}
    </button>
  );
}

export function ListRow(props: {
  readonly rowRef?: RefObject<HTMLButtonElement | null>;
  readonly className?: string;
  readonly rowKey: string;
  readonly title: string;
  readonly selected: boolean;
  readonly unread: boolean;
  readonly dotTone?: "warn";
  readonly updatedAt: string;
  readonly icon: ReactElement;
  readonly tone?: "ask";
  readonly marks: ReactNode;
  readonly dataAttrs?: Readonly<Record<string, string | undefined>>;
  readonly onSelect: () => void;
  readonly onOpen: () => void;
  readonly swipeActions?: readonly SwipeActionItem[];
  readonly onFullSwipe?: () => void;
  readonly hoverActions?: ReactNode;
  readonly trailingAction?: ReactNode;
  readonly children: ReactNode;
}): ReactElement {
  const {
    title,
    unread,
    swipeActions,
    onFullSwipe,
    hoverActions,
    trailingAction,
  } = props;
  const age = formatCompactAge(props.updatedAt);
  const row = (
    <button
      ref={props.rowRef}
      type="button"
      role="tab"
      className={props.className ?? "cw-row ov-col ov-block ov-fg-2 ov-gap-2"}
      aria-selected={props.selected}
      data-flip-key={props.rowKey}
      data-unread={unread ? "" : undefined}
      {...props.dataAttrs}
      title={title}
      onMouseDown={keepSearchFocus}
      onClick={props.onSelect}
      onDoubleClick={props.onOpen}
    >
      <span className="ov-row ov-min0 ov-gap-6">
        <span
          className="cw-unread-gutter ov-center ov-fixed"
          aria-hidden="true"
        >
          <span
            className="cw-dot cw-row-dot ov-fixed"
            data-unread={unread ? "true" : undefined}
            data-tone={props.dotTone}
          />
        </span>
        <span className="ic" data-tone={props.tone} aria-hidden="true">
          {props.icon}
        </span>
        <span className="cw-row-t ov-truncate ov-fill ov-fg-2">{title}</span>
        <span className="ov-inline ov-fixed ov-gap-5">
          {age && <span className="cw-row-age ov-num ov-fg-3">{age}</span>}
          {props.marks}
        </span>
      </span>
      <span className="cw-row-bottom ov-split ov-min0">{props.children}</span>
    </button>
  );
  const content = trailingAction ? (
    <div className="cw-row-shell ov-row ov-min0">
      {row}
      {trailingAction}
    </div>
  ) : (
    row
  );
  if (!swipeActions?.length && !hoverActions) return content;
  return (
    <SwipeRow
      rowId={props.rowKey}
      actions={swipeActions ?? []}
      onFullSwipe={onFullSwipe}
      hoverActions={hoverActions}
      dataAttrs={{ "data-flip-key": props.rowKey }}
    >
      {content}
    </SwipeRow>
  );
}

/** Rows as a vertical tab list, or a line saying why there are none. */
export function RowList(props: {
  readonly listRef: RefObject<HTMLDivElement | null>;
  readonly label: string;
  readonly emptyLabel: string;
  readonly isEmpty: boolean;
  readonly children: ReactNode;
}): ReactElement {
  if (props.isEmpty) {
    return <div className="cw-empty ov-fg-3">{props.emptyLabel}</div>;
  }
  return (
    <div
      ref={props.listRef}
      className="cw-rows"
      role="tablist"
      aria-orientation="vertical"
      aria-label={props.label}
    >
      {props.children}
    </div>
  );
}

export interface UndoToastSpec {
  readonly label: string;
  readonly onUndo: () => void;
}

export function UndoToast(props: {
  readonly className?: string;
  readonly toast: UndoToastSpec | null;
}): ReactElement | null {
  const presence = useFoldPresence(props.toast, MOTION_MENU_EXIT_MS, {
    animateOnMount: true,
  });
  if (!presence.mounted || !presence.value) return null;
  const active = presence.value;
  return (
    <output
      className={
        props.className ?? "cw-toast ov-row ov-nowrap ov-fg-2 ov-gap-8"
      }
      data-open={presence.open ? "true" : "false"}
      aria-hidden={!props.toast || undefined}
      inert={!props.toast || undefined}
    >
      <span>{active.label}</span>
      <button type="button" onClick={active.onUndo}>
        Undo
      </button>
    </output>
  );
}

export function ResolveUndoToastView(props: {
  readonly visible?: boolean;
}): ReactElement | null {
  const { model, handlers } = useWorkbenchContext();
  const toast = props.visible === false ? null : model.state.resolveToast;
  return (
    <UndoToast
      className="cw-toast ov-row ov-nowrap ov-fg-2 ov-gap-8 cw-resolve-toast"
      toast={
        toast ? { label: toast.label, onUndo: handlers.undoResolve } : null
      }
    />
  );
}

function formatThreadMeta(
  item: WorkbenchThreadItem,
  isScopedNamespace: boolean,
): string {
  const { targetTitle, sourceLabel, sourceHref } = item;
  const isGenericAsk =
    item.typeLabel === "Ask" && !sourceHref && targetTitle === "Question";
  const repeatsScope = isScopedNamespace && targetTitle === item.namespace;
  const title = isGenericAsk || repeatsScope ? null : targetTitle;
  return Array.from(new Set([title, sourceLabel]))
    .filter(Boolean)
    .join(" · ");
}

function formatItemMeta(
  item: WorkbenchItem,
  scopedNamespace: string | null,
  version: PageVersionEntry | null,
): string {
  const isScopedNamespace =
    item.namespace.toLowerCase() === scopedNamespace?.toLowerCase();
  if (item.kind === "thread") return formatThreadMeta(item, isScopedNamespace);
  if (item.kind === "page") {
    const age = formatRelativeAge(version?.updatedAt || item.updatedAt);
    return age && `Updated ${age}`;
  }
  const showNamespace = !isScopedNamespace && item.namespace !== "artifact";
  const lead = showNamespace ? item.namespace : "";
  return [item.kind === "note" ? "Note" : lead, formatShortAge(item.updatedAt)]
    .filter(Boolean)
    .join(" · ");
}

function handleVersionMenuKey(
  ev: KeyboardEvent<HTMLDivElement>,
  onClose: () => void,
): void {
  if (ev.key === "Escape") {
    consumeKey(ev);
    onClose();
    return;
  }
  const items = Array.from(
    ev.currentTarget.querySelectorAll<HTMLButtonElement>(".cw-split-item"),
  );
  const focused = items.find((el) => el.matches(":focus")) ?? null;
  const last = items.at(-1) ?? null;
  const targets: Readonly<Record<string, HTMLButtonElement | null>> = {
    Home: items[0] ?? null,
    End: last,
    ArrowDown: stepThrough(items, focused, 1),
    ArrowUp: focused ? stepThrough(items, focused, -1) : last,
  };
  if (!(ev.key in targets)) return;
  consumeKey(ev);
  targets[ev.key]?.focus();
}

function formatVersionLabel(entry: PageVersionEntry): string {
  const detail = entry.summary || (entry.isLatest ? "Latest" : "");
  return detail ? `v${entry.revision} · ${detail}` : `v${entry.revision}`;
}

function PageVersionPicker(props: {
  readonly versions: readonly PageVersionEntry[];
  readonly activeVersion: PageVersionEntry;
  readonly onSelect: (version: PageVersionEntry) => void;
  readonly onReturnFocus: () => void;
}): ReactElement {
  const [open, setOpen] = useState(false);
  const wrapRef = useRef<HTMLDivElement | null>(null);
  const { versions, activeVersion, onReturnFocus } = props;
  const dismiss = useCallback(
    (viaKeyboard: boolean): void => {
      setOpen(false);
      if (viaKeyboard) onReturnFocus();
    },
    [onReturnFocus],
  );
  useMenuDismiss(open, wrapRef, dismiss);
  const presence = useFoldPresence(
    open ? versions : null,
    MOTION_MENU_EXIT_MS,
    { animateOnMount: true },
  );

  const total = Math.max(versions.length, versions[0]?.revision ?? 1);
  return (
    <div ref={wrapRef} className="cw-ver-picker ov-fixed">
      <button
        type="button"
        className="cw-ver-btn ov-inline ov-num ov-nowrap ov-fg-2"
        aria-label={`Choose version (v${activeVersion.revision} of ${total})`}
        aria-expanded={open}
        aria-haspopup="menu"
        onClick={() => setOpen(!open)}
      >
        <span>
          v{activeVersion.revision}
          <span className="cw-rev-of"> of </span>
          <span className="cw-rev-slash">/</span>
          {total}
        </span>
        <ChevronDown
          size={12}
          className="cw-split-chev ov-fixed"
          aria-hidden="true"
        />
      </button>
      {presence.mounted && presence.value && (
        <div
          className="cw-split-menu ov-col ov-gap-2 cw-split-ver-menu"
          role="menu"
          tabIndex={-1}
          aria-label="Page versions"
          data-open={presence.open ? "true" : "false"}
          aria-hidden={!open || undefined}
          inert={!open || undefined}
          onKeyDown={(ev) => handleVersionMenuKey(ev, () => dismiss(true))}
        >
          {presence.value.map((entry) => {
            const isActive = entry === activeVersion;
            const age = formatRelativeAge(entry.updatedAt);
            return (
              <button
                key={entry.revision}
                type="button"
                className="cw-split-item ov-split ov-block ov-num ov-nowrap ov-fg"
                role="menuitemradio"
                aria-checked={isActive}
                data-selected={isActive ? "" : undefined}
                onClick={() => {
                  setOpen(false);
                  props.onSelect(entry);
                }}
              >
                <span className="ov-truncate ov-min0">
                  {formatVersionLabel(entry)}
                </span>
                {age && (
                  <span className="cw-split-item-age ov-num ov-fixed ov-fg-3">
                    {age}
                  </span>
                )}
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}

export function PaneOpenTitle(props: {
  readonly title: string;
  readonly onOpen: () => void;
}): ReactElement {
  return (
    <button
      type="button"
      className="cw-pane-open"
      aria-label={`Open ${props.title}`}
      title={props.title}
      onClick={props.onOpen}
    >
      <span className="cw-pane-open-text">{props.title}</span>
      <ArrowUpRight size={13} className="cw-pane-open-ic" aria-hidden="true" />
    </button>
  );
}

export function PaneActionSep(): ReactElement {
  return <span className="cw-pane-sep" aria-hidden="true" />;
}

interface ItemProps<T extends WorkbenchItem = WorkbenchItem> {
  readonly item: T;
}

function IconAction(props: {
  readonly label: string;
  readonly className: string;
  readonly pressed?: boolean;
  readonly icon: ReactElement;
  readonly onClick: () => void;
}): ReactElement {
  const { label, pressed } = props;
  return (
    <button
      type="button"
      className={`icon-btn ${props.className}`}
      aria-pressed={pressed}
      aria-label={label}
      data-tip={label}
      data-pinned={pressed ? "" : undefined}
      onClick={props.onClick}
    >
      {props.icon}
    </button>
  );
}

function ItemActions({ item }: ItemProps): ReactElement {
  const { props: sheet, model, handlers } = useWorkbenchContext();
  const { isPinned } = item;
  const { onDeleteNote } = sheet;
  return (
    <>
      <IconAction
        label={isPinned ? "Unpin" : "Pin"}
        className="cw-pin-btn"
        pressed={isPinned}
        icon={<Pin size={14} />}
        onClick={() =>
          model.client.togglePinByDocId(
            item.kind === "page" ? item.docId : item.key,
            isPinned,
          )
        }
      />
      {item.kind === "thread" && (
        <IconAction
          label={item.resolved ? "Reopen" : "Resolve"}
          className="cw-resolve"
          icon={item.resolved ? <RotateCcw size={14} /> : <Check size={15} />}
          onClick={() => handlers.resolveThread(item)}
        />
      )}
      {item.kind === "note" && onDeleteNote && (
        <IconAction
          label="Delete"
          className="danger cw-delete"
          icon={<Trash2 size={14} />}
          onClick={() => handlers.deleteNote(item)}
        />
      )}
    </>
  );
}

function PagePaneHeader({ item }: ItemProps<WorkbenchPageItem>): ReactElement {
  const { props: sheet, model, handlers } = useWorkbenchContext();
  const versions = usePageVersions({
    item,
    targetBase: item.isCurrent
      ? sheet.apiBase
      : resolveTargetApiBase(sheet.apiBase, item.targetId),
    latestRev: Math.max(item.isCurrent ? sheet.revision : 1, item.revision),
    hasPrevious: sheet.hasPrevious,
    proxy: item.hubHit?.document.tags.includes("proxy") ?? false,
  });
  const chosen = model.active.pageVersion?.revision;
  const activeVersion =
    versions.find((v) => v.revision === chosen) ?? versions[0];
  const openPage = (): void =>
    handlers.openItem(
      activeVersion ? { ...item, href: activeVersion.href } : item,
    );
  return (
    <div className="cw-pane-bar ov-row ov-fixed ov-min0">
      <PaneBackButton />
      <PaneOpenTitle title={item.title} onOpen={openPage} />
      <div className="cw-open ov-inline ov-fixed ov-gap-4">
        {versions.length > 1 && activeVersion && (
          <PageVersionPicker
            versions={versions}
            activeVersion={activeVersion}
            onSelect={(version) => {
              sheet.workbenchStore.patch({
                selectedPageVersion: { itemKey: item.key, version },
              });
              handlers.focusSearchHome();
            }}
            onReturnFocus={handlers.focusSearchHome}
          />
        )}
        <ItemActions item={item} />
        <PaneActionSep />
        <PaneCloseButton />
      </div>
    </div>
  );
}

export function PaneBackButton(): ReactElement {
  const { props: sheet, model } = useWorkbenchContext();
  const { state, data, isHubsView } = model;
  const showsResults = data.isSearching && !isHubsView;
  return (
    <button
      type="button"
      className="cw-back"
      onClick={() => sheet.workbenchStore.patch({ mobileView: "list" })}
    >
      <ChevronLeft size={16} aria-hidden="true" />
      <span>{showsResults ? "Results" : VIEWS[state.view].back}</span>
    </button>
  );
}

export function PaneCloseButton(): ReactElement {
  const { props: sheet } = useWorkbenchContext();
  return (
    <button
      type="button"
      className="icon-btn ov-close cw-pane-close"
      aria-label="Close"
      onClick={sheet.onClose}
    >
      <X size={15} aria-hidden="true" />
    </button>
  );
}

function PaneMeta(props: {
  readonly item: WorkbenchItem;
  readonly meta: string;
}): ReactElement | null {
  const { item, meta } = props;
  const href =
    item.kind === "thread" &&
    item.contextHref &&
    isSafeLinkHref(item.contextHref)
      ? item.contextHref
      : null;
  if (!meta && !href) return null;
  if (!href) {
    return <p className="cw-meta ov-truncate ov-fill ov-fg-3">{meta}</p>;
  }
  const external = /^https?:\/\//i.test(href);
  return (
    <p className="cw-meta ov-truncate ov-fill ov-fg-3">
      <a
        href={href}
        target={external ? "_blank" : undefined}
        rel={external ? "noopener noreferrer" : undefined}
      >
        {meta || href}
      </a>
    </p>
  );
}

export function isAnswerOnlyItem(item: WorkbenchItem): boolean {
  return (
    item.kind === "thread" &&
    item.sourceHref === null &&
    (item.isExternal || !item.isOnCurrentRoute)
  );
}

function resolveOpenTitle(item: WorkbenchItem, meta: string): string {
  return item.kind === "thread"
    ? meta || item.targetTitle || item.title
    : item.title;
}

export function WorkbenchPaneHeader({ item }: ItemProps): ReactElement {
  const { model, handlers } = useWorkbenchContext();
  if (item.kind === "page") {
    return <PagePaneHeader key={item.key} item={item} />;
  }
  const { activeNamespace } = model.data.parsedQuery;
  const meta = formatItemMeta(item, activeNamespace, model.active.pageVersion);
  return (
    <div className="cw-pane-bar ov-row ov-fixed ov-min0">
      <PaneBackButton />
      {isAnswerOnlyItem(item) ? (
        <PaneMeta item={item} meta={meta} />
      ) : (
        <PaneOpenTitle
          title={resolveOpenTitle(item, meta)}
          onOpen={() => handlers.openItem(item)}
        />
      )}
      <div className="cw-open ov-inline ov-fixed ov-gap-4">
        <ItemActions item={item} />
        <PaneActionSep />
        <PaneCloseButton />
      </div>
    </div>
  );
}
