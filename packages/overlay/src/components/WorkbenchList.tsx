/**
 * Left list column of the Split Command Workbench on `--card`: portrait-phone
 * `[Inbox N | All]` scope strip, subtle `Pinned` / `Recent` section dividers
 * in `All` view, and crisp 2-line Linear-grade rows with distinct semantic
 * icons, compact relative timestamps, pin indicator, unread dot, and quiet
 * metadata/preview line with `<mark>` search highlights.
 */
import type { ReactElement } from "react";
import { Fragment, useEffect, useLayoutEffect, useRef } from "react";
import { useListFlip } from "../hooks/useMotionPrimitives.ts";
import {
  ArrowUp,
  Bell,
  Check,
  CircleHelp,
  FileText,
  GitPullRequest,
  MessageSquare,
  Pin,
  StickyNote,
} from "lucide-react";
import {
  buildRowSubline,
  formatCompactAge,
  groupWorkbenchListSections,
  isWorkbenchItemPinned,
  type WorkbenchItem,
  type WorkbenchListSection,
  type WorkbenchView,
} from "../hooks/workbenchTypes.ts";
import { parseSnippetHighlights } from "../state/search.ts";
import { isCoarsePointer } from "../viewport.ts";
import { type RowDestinationContext } from "./commandSheetHelpers.ts";

export interface WorkbenchListProps {
  readonly items: readonly WorkbenchItem[];
  readonly sections?: readonly WorkbenchListSection[];
  readonly selectedKey: string | null;
  readonly effectiveView: WorkbenchView;
  readonly isSearching: boolean;
  readonly searchText: string;
  readonly scopedNamespace: string | null;
  readonly unknownNamespace: string | null;
  readonly stickyKeys?: ReadonlySet<string>;
  readonly artifactId?: string;
  readonly currentRoute?: string;
  readonly scopeLabel?: string;
  readonly revisionLabel?: string;
  readonly currentRevision?: number;
  readonly incomingUnreadCount?: number;
  readonly incomingPulseSeq?: number;
  readonly incomingAnimKeys?: ReadonlySet<string>;
  readonly onListMount?: (el: HTMLElement | null) => void;
  readonly onListScrollTop?: (scrollTop: number) => void;
  readonly onRevealIncoming?: () => void;
  readonly onSelectItem: (item: WorkbenchItem, fromPointer: boolean) => void;
  readonly onActivateItem?: (item: WorkbenchItem) => void;
}

function RowTypeIcon(props: { readonly item: WorkbenchItem }): ReactElement {
  const { item } = props;
  if (item.kind === "page") return <FileText size={14} />;
  if (item.kind === "note") return <StickyNote size={14} />;
  if (item.kind === "notification") {
    return item.typeLabel === "Proposal" ? (
      <GitPullRequest size={14} />
    ) : (
      <Bell size={14} />
    );
  }
  return item.typeLabel === "Ask" ? (
    <CircleHelp size={14} />
  ) : (
    <MessageSquare size={14} />
  );
}

function HighlightedInline(props: {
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
    <>
      {keyed.map((entry) =>
        entry.match ? (
          <mark key={entry.key}>{entry.text}</mark>
        ) : (
          <span key={entry.key}>{entry.text}</span>
        ),
      )}
    </>
  );
}

function resolveEmptyMessage(options: {
  unknownNamespace: string | null;
  isSearching: boolean;
  view: WorkbenchView;
}): string {
  if (options.unknownNamespace) {
    return `No namespace “${options.unknownNamespace}”.`;
  }
  if (options.isSearching) return "No matching results.";
  if (options.view === "inbox") return "Inbox is clear.";
  if (options.view === "waiting") return "Nothing waiting on agent.";
  return "Nothing here yet.";
}

function preventRowMouseFocus(ev: { preventDefault: () => void }): void {
  if (!isCoarsePointer()) ev.preventDefault();
}

function WorkbenchRowEnd(props: {
  readonly age: string;
  readonly isResolved: boolean;
  readonly pinned: boolean;
}): ReactElement {
  return (
    <span className="cw-row-end">
      {props.age && <span className="cw-row-age">{props.age}</span>}
      {props.isResolved && (
        <Check size={11} className="cw-resolved-ic" aria-label="Resolved" />
      )}
      {props.pinned && (
        <Pin size={11} className="cw-pin-ic" aria-label="Pinned" />
      )}
    </span>
  );
}

function WorkbenchRowBottom(props: {
  readonly subline: string;
  readonly searchText: string;
}): ReactElement | null {
  if (!props.subline) return null;
  return (
    <span className="cw-row-bottom">
      <span className="cw-row-sub">
        <HighlightedInline text={props.subline} query={props.searchText} />
      </span>
    </span>
  );
}

function deriveRowFlags(item: WorkbenchItem): {
  pinned: boolean;
  isOpenAsk: boolean;
  isResolved: boolean;
} {
  return {
    pinned: isWorkbenchItemPinned(item),
    isOpenAsk: item.kind === "thread" && item.isAsk && !item.resolved,
    isResolved: item.kind === "thread" && item.resolved,
  };
}

function WorkbenchRow(props: {
  readonly item: WorkbenchItem;
  readonly selected: boolean;
  readonly incoming: boolean;
  readonly searchText: string;
  readonly scopedNamespace: string | null;
  readonly destinationCtx: RowDestinationContext | null;
  readonly onSelect: (item: WorkbenchItem) => void;
  readonly onActivate?: (item: WorkbenchItem) => void;
}): ReactElement {
  const { item, incoming, onActivate } = props;
  const rowRef = useRef<HTMLButtonElement | null>(null);
  const { pinned, isOpenAsk, isResolved } = deriveRowFlags(item);
  const age = formatCompactAge(item.updatedAt);
  const subline = buildRowSubline(item, props.scopedNamespace);

  useLayoutEffect(() => {
    if (!incoming) return undefined;
    const el = rowRef.current;
    if (!el || typeof el.animate !== "function") return undefined;
    if (
      typeof window !== "undefined" &&
      window.matchMedia?.("(prefers-reduced-motion: reduce)").matches
    ) {
      return undefined;
    }
    const fullH = el.getBoundingClientRect().height;
    if (fullH <= 0) return undefined;
    const prevOverflow = el.style.overflow;
    el.style.overflow = "hidden";
    const anim = el.animate(
      [
        {
          height: "0px",
          minHeight: "0px",
          paddingTop: "0px",
          paddingBottom: "0px",
          opacity: 0,
          transform: "translateY(-4px)",
        },
        {
          height: `${fullH}px`,
          minHeight: "54px",
          paddingTop: "9px",
          paddingBottom: "9px",
          opacity: 1,
          transform: "translateY(0)",
        },
      ],
      { duration: 220, easing: "cubic-bezier(0.22, 1, 0.36, 1)" },
    );
    const restore = (): void => {
      el.style.overflow = prevOverflow;
    };
    anim.addEventListener("finish", restore, { once: true });
    anim.addEventListener("cancel", restore, { once: true });
    return (): void => {
      anim.cancel();
      restore();
    };
  }, [incoming]);

  return (
    <button
      ref={rowRef}
      type="button"
      role="tab"
      className="cw-row"
      aria-selected={props.selected}
      data-flip-key={item.key}
      data-unread={item.unread ? "" : undefined}
      data-incoming={incoming ? "true" : undefined}
      data-pinned={pinned ? "" : undefined}
      data-resolved={isResolved ? "" : undefined}
      title={item.title}
      onMouseDown={preventRowMouseFocus}
      onClick={() => props.onSelect(item)}
      onDoubleClick={onActivate ? () => onActivate(item) : undefined}
    >
      <span className="cw-row-top">
        <span className="cw-unread-gutter" aria-hidden="true">
          {item.unread && <span className="cw-dot" />}
        </span>
        <span
          className="ic"
          data-tone={isOpenAsk ? "ask" : undefined}
          aria-hidden="true"
        >
          <RowTypeIcon item={item} />
        </span>
        <span className="cw-row-t">{item.title}</span>
        <WorkbenchRowEnd age={age} isResolved={isResolved} pinned={pinned} />
      </span>
      <WorkbenchRowBottom subline={subline} searchText={props.searchText} />
    </button>
  );
}

function buildDestinationContext(
  props: Pick<
    WorkbenchListProps,
    "artifactId" | "currentRoute" | "revisionLabel" | "currentRevision"
  >,
): RowDestinationContext | null {
  if (!props.artifactId || !props.currentRoute) return null;
  return {
    artifactId: props.artifactId,
    currentRoute: props.currentRoute,
    revisionLabel: props.revisionLabel,
    currentRevision: props.currentRevision,
  };
}

function renderListItems(props: {
  readonly items: readonly WorkbenchItem[];
  readonly sections?: readonly WorkbenchListSection[];
  readonly selectedKey: string | null;
  readonly effectiveView: WorkbenchView;
  readonly isSearching: boolean;
  readonly searchText: string;
  readonly scopedNamespace: string | null;
  readonly stickyKeys?: ReadonlySet<string>;
  readonly incomingAnimKeys?: ReadonlySet<string>;
  readonly destinationCtx: RowDestinationContext | null;
  readonly scopeLabel?: string;
  readonly onSelectItem: (item: WorkbenchItem) => void;
  readonly onActivateItem?: (item: WorkbenchItem) => void;
}): ReactElement {
  const sections =
    props.sections ??
    groupWorkbenchListSections(props.items, {
      view: props.effectiveView,
      isSearching: props.isSearching,
      stickyKeys: props.stickyKeys,
      distance: props.destinationCtx
        ? {
            artifactId: props.destinationCtx.artifactId,
            currentRoute: props.destinationCtx.currentRoute,
            scopeLabel: props.scopeLabel,
          }
        : undefined,
    });

  return (
    <>
      {sections.map((section) => (
        <Fragment key={section.title ?? "__all__"}>
          {section.title && <div className="cw-sec">{section.title}</div>}
          {section.items.map((item) => (
            <WorkbenchRow
              key={item.key}
              item={item}
              selected={item.key === props.selectedKey}
              incoming={Boolean(props.incomingAnimKeys?.has(item.key))}
              searchText={props.searchText}
              scopedNamespace={props.scopedNamespace}
              destinationCtx={props.destinationCtx}
              onSelect={props.onSelectItem}
              onActivate={props.onActivateItem}
            />
          ))}
        </Fragment>
      ))}
    </>
  );
}

export function WorkbenchList(props: WorkbenchListProps): ReactElement {
  const listRef = useRef<HTMLDivElement | null>(null);
  const pillRef = useRef<HTMLButtonElement | null>(null);
  const incomingCount = props.incomingUnreadCount ?? 0;
  const incomingPulseSeq = props.incomingPulseSeq ?? 0;
  const prevPulseSeqRef = useRef(incomingPulseSeq);
  const scrollKey = props.selectedKey
    ? `${props.effectiveView}:${props.isSearching ? 1 : 0}:${props.selectedKey}`
    : null;
  const flipEpoch = `${props.effectiveView}:${props.isSearching ? 1 : 0}:${props.searchText}:${props.scopedNamespace ?? ""}`;
  const flipOrder = props.items.map((item) => item.key).join("\0");
  useListFlip(listRef, flipEpoch, flipOrder);

  useEffect(() => {
    if (incomingPulseSeq === prevPulseSeqRef.current) return;
    prevPulseSeqRef.current = incomingPulseSeq;
    if (incomingCount <= 0) return;
    const btn = pillRef.current;
    if (!btn || typeof btn.animate !== "function") return;
    if (
      typeof window !== "undefined" &&
      window.matchMedia?.("(prefers-reduced-motion: reduce)").matches
    ) {
      return;
    }
    btn.animate(
      [
        { transform: "translateY(0) scale(1)" },
        { transform: "translateY(0) scale(1.06)" },
        { transform: "translateY(0) scale(1)" },
      ],
      { duration: 180, easing: "cubic-bezier(0.22, 1, 0.36, 1)" },
    );
  }, [incomingPulseSeq, incomingCount]);

  useEffect(() => {
    const box = listRef.current;
    if (!box || !scrollKey) return;
    const active = box.querySelector('[aria-selected="true"]');
    if (!(active instanceof HTMLElement)) return;
    active.scrollIntoView({ block: "nearest" });
    const root = box.getRootNode();
    const focused =
      root instanceof ShadowRoot || root instanceof Document
        ? root.activeElement
        : null;
    if (
      focused instanceof HTMLElement &&
      focused !== active &&
      box.contains(focused)
    ) {
      active.focus({ preventScroll: true });
    }
  }, [scrollKey]);

  const VIEW_LABELS: Record<WorkbenchView, string> = {
    inbox: "Inbox",
    waiting: "Waiting on agent",
    hubs: "Hubs",
    search: "Search",
  };
  const label = VIEW_LABELS[props.effectiveView];
  const destinationCtx = buildDestinationContext(props);

  return (
    <nav
      ref={props.onListMount}
      className="cw-list"
      aria-label="Workbench list"
      onScroll={(ev) => props.onListScrollTop?.(ev.currentTarget.scrollTop)}
    >
      <div className="cw-incoming-anchor" aria-live="polite">
        <button
          ref={pillRef}
          type="button"
          className="cw-incoming-pill"
          data-visible={incomingCount > 0 ? "true" : undefined}
          tabIndex={incomingCount > 0 ? 0 : -1}
          aria-hidden={incomingCount <= 0}
          onMouseDown={preventRowMouseFocus}
          onClick={() => props.onRevealIncoming?.()}
        >
          <ArrowUp size={12} aria-hidden="true" />
          <span>{incomingCount} new unread</span>
        </button>
      </div>
      {props.items.length > 0 ? (
        <div
          ref={listRef}
          role="tablist"
          aria-orientation="vertical"
          aria-label={label}
        >
          {renderListItems({
            items: props.items,
            sections: props.sections,
            selectedKey: props.selectedKey,
            effectiveView: props.effectiveView,
            isSearching: props.isSearching,
            searchText: props.searchText,
            scopedNamespace: props.scopedNamespace,
            stickyKeys: props.stickyKeys,
            incomingAnimKeys: props.incomingAnimKeys,
            destinationCtx,
            scopeLabel: props.scopeLabel,
            onSelectItem: (item) => props.onSelectItem(item, true),
            onActivateItem: props.onActivateItem,
          })}
        </div>
      ) : (
        <div className="cw-empty">
          {resolveEmptyMessage({
            unknownNamespace: props.unknownNamespace,
            isSearching: props.isSearching,
            view: props.effectiveView,
          })}
        </div>
      )}
    </nav>
  );
}
