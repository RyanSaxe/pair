/**
 * Workbench header: the search input with its `in:<ns>` token wash and
 * namespace menu, the match stepper, and the view tabs.
 */
import type { KeyboardEvent, ReactElement, RefObject } from "react";
import { useRef, useState } from "react";
import {
  ChevronDown,
  ChevronLeft,
  ChevronUp,
  GripVertical,
  Search,
} from "lucide-react";
import { SurfaceHeader } from "../components/OverlaySurface.tsx";
import { useSearchTokenAnchorSync } from "../hooks/useWorkbenchLifecycle.ts";
import {
  useWorkbenchContext,
  type WorkbenchContextValue,
} from "./useCommandSheet.ts";
import type {
  MirrorSegment,
  NamespaceCompletionState,
  WorkbenchView,
} from "./workbenchModel.ts";
import {
  consumeKey,
  isEnterPaneKey,
  isShiftTab,
  keepSearchFocus,
  listMoveDeltaForKey,
  resolveTabSwitchForKey,
} from "./workbenchNav.ts";

export const VIEWS: Readonly<
  Record<WorkbenchView, { label: string; back: string; placeholder: string }>
> = {
  inbox: { label: "Inbox", back: "Inbox", placeholder: "Filter inbox…" },
  waiting: {
    label: "Waiting on agent",
    back: "Waiting",
    placeholder: "Filter waiting…",
  },
  hubs: { label: "Hubs", back: "Hubs", placeholder: "Filter hubs…" },
  search: { label: "Search", back: "Search", placeholder: "Search…" },
};

// ── Tabs ──

function WorkbenchTab(props: {
  readonly view: WorkbenchView;
  readonly count?: number;
  readonly showDot?: boolean;
  readonly icon?: ReactElement;
}): ReactElement {
  const { model, handlers } = useWorkbenchContext();
  const { view, count } = props;
  const active = model.state.view === view;
  return (
    <button
      type="button"
      role="tab"
      className="cw-tab ov-inline ov-fixed ov-nowrap ov-fg-3 ov-gap-4"
      data-tab={view}
      aria-selected={active}
      data-active={active ? "" : undefined}
      onMouseDown={keepSearchFocus}
      onClick={() => handlers.changeView(view)}
    >
      {props.icon}
      <span>{VIEWS[view].label}</span>
      {count !== undefined && (
        <span className="cw-tab-n ov-num ov-fg-3">({count})</span>
      )}
      {props.showDot && <span className="cw-dot ov-fixed" aria-hidden="true" />}
    </button>
  );
}

function WorkbenchTabs(): ReactElement {
  const { data, hubs, state, visibleItems } = useWorkbenchContext().model;
  const showMatchCount = state.view === "search" && state.query.trim() !== "";
  return (
    <div
      className="cw-tabs ov-split ov-min0"
      role="tablist"
      aria-label="Workbench view"
    >
      <div className="cw-tabs-list ov-min0">
        <WorkbenchTab view="inbox" count={data.inboxCount} />
        <WorkbenchTab view="waiting" count={data.waitingCount} />
        <WorkbenchTab
          view="hubs"
          count={hubs.activeCount}
          showDot={hubs.unseenCount > 0}
        />
        <span className="cw-tabs-sep ov-fixed" aria-hidden="true" />
        <WorkbenchTab
          view="search"
          count={showMatchCount ? visibleItems.length : undefined}
          icon={
            <Search
              size={13}
              className="cw-tab-ic ov-fixed"
              aria-hidden="true"
            />
          }
        />
      </div>
      <span
        className="cw-tabs-hint ov-fixed ov-nowrap ov-fg-3"
        aria-hidden="true"
      >
        [ ] or Ctrl+1–4
      </span>
    </div>
  );
}

// ── Search input keys ──

function handleCompletionKey(
  ev: KeyboardEvent<HTMLInputElement>,
  { model, handlers }: WorkbenchContextValue,
  menu: {
    readonly activeIdx: number;
    readonly setActiveIdx: (next: number) => void;
  },
): boolean {
  const { completion } = model;
  if (!completion) return false;
  if (ev.key === "Escape") {
    handlers.handleEscape();
    return consumeKey(ev);
  }
  const { matches } = completion;
  if (matches.length === 0) return false;
  const delta = listMoveDeltaForKey(ev);
  if (delta !== 0) {
    menu.setActiveIdx(
      (menu.activeIdx + delta + matches.length) % matches.length,
    );
    return consumeKey(ev);
  }
  const picked = matches[menu.activeIdx];
  if (!picked || (ev.key !== "Tab" && ev.key !== "Enter")) return false;
  handlers.completeNamespace(picked);
  return consumeKey(ev);
}

function entersPane(ev: KeyboardEvent<HTMLInputElement>): boolean {
  const { selectionStart, selectionEnd, value } = ev.currentTarget;
  const caretAtEnd =
    selectionStart === value.length && selectionEnd === value.length;
  return (
    isEnterPaneKey(ev) ||
    (ev.key === "Tab" && !ev.shiftKey) ||
    (ev.key === "ArrowRight" && caretAtEnd)
  );
}

function handleSearchNavKey(
  ev: KeyboardEvent<HTMLInputElement>,
  { model, handlers }: WorkbenchContextValue,
): void {
  const { view, query } = model.state;
  const nextTab = resolveTabSwitchForKey(ev, view, query === "");
  const delta = listMoveDeltaForKey(ev);
  if (nextTab) {
    consumeKey(ev);
    handlers.changeView(nextTab);
  } else if (delta !== 0) {
    consumeKey(ev);
    handlers.moveActiveList(delta);
  } else if (isShiftTab(ev)) {
    // Search is the first stop, so stepping back from it stays put.
    consumeKey(ev, { native: true });
  } else if (entersPane(ev)) {
    consumeKey(ev, { native: true });
    handlers.enterPane();
  } else if (ev.key === "Enter") {
    consumeKey(ev);
    handlers.activateActive();
  }
}

// ── Search input ──

function NamespaceMenu(props: {
  readonly completion: NamespaceCompletionState;
  readonly activeIdx: number;
  readonly onHover: (idx: number) => void;
  readonly onSelect: (ns: string) => void;
}): ReactElement {
  const { matches, unknownPrefix } = props.completion;
  return (
    <div id="cw-menu" className="cw-menu" role="menu" aria-label="Namespaces">
      {matches.map((ns, idx) => (
        <button
          key={ns}
          id={`cw-opt-${ns}`}
          type="button"
          className="cw-opt ov-row ov-block ov-fg ov-gap-8"
          role="menuitem"
          data-active={idx === props.activeIdx ? "" : undefined}
          onMouseEnter={() => props.onHover(idx)}
          onMouseDown={(ev) => ev.preventDefault()}
          onClick={() => props.onSelect(ns)}
        >
          {ns}
        </button>
      ))}
      {matches.length === 0 && (
        <div
          className="cw-opt ov-row ov-block ov-fg ov-gap-8"
          aria-disabled="true"
        >
          {unknownPrefix ? `No namespace “${unknownPrefix}”` : "No namespaces"}
        </div>
      )}
    </div>
  );
}

function QueryMirror(props: {
  readonly segments: readonly MirrorSegment[];
  readonly scrollLeft: number;
  readonly tokRef: RefObject<HTMLSpanElement | null>;
}): ReactElement {
  const tokenIdx = props.segments.findIndex((seg) => seg.kind === "token");
  return (
    <div
      className="cw-q-mirror"
      aria-hidden="true"
      style={
        props.scrollLeft > 0
          ? { transform: `translateX(${-props.scrollLeft}px)` }
          : undefined
      }
    >
      {props.segments.map((seg, idx) =>
        idx === tokenIdx ? (
          <span
            key="token"
            ref={props.tokRef}
            className="cw-tok"
            data-unknown={seg.unknown ? "" : undefined}
          >
            {seg.text}
          </span>
        ) : (
          <span key={idx < tokenIdx ? "before" : "after"}>{seg.text}</span>
        ),
      )}
    </div>
  );
}

function WorkbenchMatchNav(): ReactElement | null {
  const { model, onStepMatch } = useWorkbenchContext();
  const { matchTotal, matchIndex } = model.state;
  if (matchTotal <= 0 || !onStepMatch) return null;
  const stepButton = (delta: -1 | 1): ReactElement => {
    const label = delta < 0 ? "Previous match" : "Next match";
    return (
      <button
        type="button"
        className="cw-match-btn ov-glyph ov-fg-2"
        aria-label={label}
        data-tip={`${label} (Ctrl+${delta < 0 ? "P" : "N"})`}
        onMouseDown={keepSearchFocus}
        onClick={() => onStepMatch(delta)}
      >
        {delta < 0 ? <ChevronUp size={13} /> : <ChevronDown size={13} />}
      </button>
    );
  };
  return (
    <div
      className="cw-match-nav ov-inline ov-fixed ov-fg-2"
      aria-label="Search matches"
    >
      <span className="cw-match-count ov-num ov-nowrap ov-fg-3">
        <span className="ov-fg">{matchIndex + 1}</span>
        <span className="cw-match-sep-ch">/</span>
        <span>{matchTotal}</span>
      </span>
      <span className="cw-match-div ov-fixed" aria-hidden="true" />
      {stepButton(-1)}
      {stepButton(1)}
    </div>
  );
}

/** The highlighted row belongs to the prefix it was picked for. */
function useCompletionHighlight(completion: NamespaceCompletionState | null) {
  const { prefix, matches } = completion ?? { prefix: "", matches: [] };
  const [highlight, setHighlight] = useState({ prefix, idx: 0 });
  const isCurrent =
    highlight.prefix === prefix && highlight.idx < matches.length;
  const activeIdx = isCurrent ? highlight.idx : 0;
  return {
    activeIdx,
    activeMatch: matches[activeIdx],
    setActiveIdx: (idx: number): void => setHighlight({ prefix, idx }),
  };
}

function SearchInput(props: {
  readonly inputRef: RefObject<HTMLInputElement | null>;
}): ReactElement {
  const ctx = useWorkbenchContext();
  const { model, handlers } = ctx;
  const { state, completion } = model;
  const { segments, token } = model.data.parsedQuery;
  const store = ctx.props.workbenchStore;

  const [scrollLeft, setScrollLeft] = useState(0);
  const tokRef = useRef<HTMLSpanElement | null>(null);
  const wrapRef = useRef<HTMLDivElement | null>(null);
  const { activeIdx, activeMatch, setActiveIdx } =
    useCompletionHighlight(completion);
  const readCaret = (el: HTMLInputElement): number => {
    setScrollLeft(el.scrollLeft);
    return el.selectionStart ?? el.value.length;
  };

  useSearchTokenAnchorSync({
    wrapRef,
    tokRef,
    tokenStart: token?.start ?? -1,
    scrollLeft,
  });

  return (
    <div ref={wrapRef} className="cw-q ov-fill">
      <QueryMirror
        segments={segments}
        scrollLeft={scrollLeft}
        tokRef={tokRef}
      />
      <input
        ref={props.inputRef}
        type="text"
        role="combobox"
        aria-label="Search or filter by namespace"
        aria-autocomplete="list"
        aria-expanded={completion !== null}
        aria-controls="cw-menu"
        aria-activedescendant={
          activeMatch ? `cw-opt-${activeMatch}` : undefined
        }
        autoComplete="off"
        spellCheck={false}
        placeholder={VIEWS[state.view].placeholder}
        value={state.query}
        onChange={(ev) =>
          store.dispatch({
            type: "set_query",
            query: ev.currentTarget.value,
            caret: readCaret(ev.currentTarget),
          })
        }
        onSelect={(ev) => store.patch({ caret: readCaret(ev.currentTarget) })}
        onScroll={(ev) => setScrollLeft(ev.currentTarget.scrollLeft)}
        onKeyDown={(ev) => {
          if (ev.nativeEvent.isComposing) return;
          if (!handleCompletionKey(ev, ctx, { activeIdx, setActiveIdx })) {
            handleSearchNavKey(ev, ctx);
          }
        }}
      />
      {completion && (
        <NamespaceMenu
          completion={completion}
          activeIdx={activeIdx}
          onHover={setActiveIdx}
          onSelect={handlers.completeNamespace}
        />
      )}
    </div>
  );
}

export function WorkbenchSearchBar(props: {
  readonly inputRef: RefObject<HTMLInputElement | null>;
}): ReactElement {
  const ctx = useWorkbenchContext();
  const { state, data, isHubsView } = ctx.model;
  const showsResults = data.isSearching && !isHubsView;
  return (
    <div className="cw-top ov-col ov-min0">
      <SurfaceHeader
        className="cw-hd"
        closeLabel="Close"
        closeTip="Close"
        onClose={ctx.props.onClose}
      >
        <div className="cw-hd-search ov-row ov-min0 ov-gap-8">
          <button
            type="button"
            className="cw-back"
            onClick={() =>
              ctx.props.workbenchStore.patch({ mobileView: "list" })
            }
          >
            <ChevronLeft size={16} aria-hidden="true" />
            <span>{showsResults ? "Results" : VIEWS[state.view].back}</span>
          </button>
          <span
            className="ic cw-grip ov-fixed ov-fg-3"
            aria-hidden="true"
            title="Drag to move"
          >
            <GripVertical size={14} />
          </span>
          <span className="ic cw-hd-ic ov-fg-3" aria-hidden="true">
            <Search size={15} />
          </span>
          <SearchInput inputRef={props.inputRef} />
          <WorkbenchMatchNav />
        </div>
        <span className="cw-hd-div" aria-hidden="true" />
        <WorkbenchTabs />
      </SurfaceHeader>
    </div>
  );
}
