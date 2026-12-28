import {
  type KeyboardEvent,
  type ReactElement,
  type RefObject,
  useCallback,
  useMemo,
  useRef,
  useState,
} from "react";
import { ChevronRight, GripVertical, Search } from "lucide-react";
import {
  OverlaySurface,
  SurfaceHeader,
} from "../components/OverlaySurface.tsx";
import { useTabIndicator } from "../hooks/listMotion.ts";
import { useMobileEdgeSwipeBack } from "../hooks/useSwipeRow.ts";
import { useSurfaceInteraction } from "../hooks/surfaceDragResize.ts";
import {
  MOTION_MENU_EXIT_MS,
  useFoldPresence,
} from "../hooks/surfaceMotion.ts";
import { useDetailSlideView } from "../hooks/listMotion.ts";
import { useSearchTokenAnchorSync } from "../hooks/usePinLifecycle.ts";
import {
  usePaneReturnKey,
  useWorkbenchLifecycle,
} from "../hooks/useLivePagePreview.ts";
import { flagAttr } from "../lib/dom.ts";
import { isCoarsePointer, useVisualViewportSelect } from "../viewport.ts";
import {
  type CommandSheetProps,
  useCommandSheetModel,
  useWorkbenchContext,
  WorkbenchContext,
  type WorkbenchContextValue,
} from "./useCommandSheet.ts";
import { useSheetHandlers } from "./useSheetHandlers.ts";
import { WorkbenchDetailPaneContent } from "./WorkbenchDetailPane.tsx";
import { WorkbenchHubListContent } from "./WorkbenchHubList.tsx";
import { WorkbenchHubPaneContent } from "./WorkbenchHubPane.tsx";
import {
  WorkbenchFilterItems,
  WorkbenchHubFilterItems,
  WorkbenchListContent,
} from "./WorkbenchList.tsx";
import { WorkbenchUndoToast } from "./WorkbenchPaneHeader.tsx";
import {
  hasHeaderMatchNav,
  SearchClearButton,
  WorkbenchMatchNav,
} from "./workbenchRowActions.tsx";
import {
  type MirrorSegment,
  type NamespaceCompletionState,
  VIEWS,
  type WorkbenchView,
} from "./workbenchModel.ts";
import {
  consumeKey,
  handleWorkbenchDialogKeyDown,
  isEnterPaneKey,
  isShiftTab,
  keepSearchFocus,
  listMoveDeltaForKey,
  resolveTabSwitchForKey,
} from "./workbenchStore.ts";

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
  const { data, hubs, state } = useWorkbenchContext().model;
  const listRef = useRef<HTMLDivElement | null>(null);
  const indicatorRef = useRef<HTMLSpanElement | null>(null);
  useTabIndicator(listRef, indicatorRef, state.view);
  return (
    <div
      className="cw-tabs ov-split ov-min0"
      role="tablist"
      aria-label="Workbench view"
    >
      <div ref={listRef} className="cw-tabs-list ov-min0">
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
          icon={
            <Search
              size={13}
              className="cw-tab-ic ov-fixed"
              aria-hidden="true"
            />
          }
        />
        <span
          ref={indicatorRef}
          className="cw-tabs-indicator"
          aria-hidden="true"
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

function focusOpenFilterMenu(input: HTMLInputElement, delta: -1 | 1): boolean {
  const dialog = input.closest("dialog");
  const menu = dialog?.querySelector<HTMLElement>(
    '.cw-fmenu[data-open="true"]',
  );
  if (!menu) return false;
  const items = Array.from(
    menu.querySelectorAll<HTMLButtonElement>("button.cw-fm-row"),
  );
  if (items.length === 0) return false;
  const selected = items.find((btn) => btn.hasAttribute("data-selected"));
  const target = delta < 0 ? items.at(-1) : (selected ?? items[0]);
  target?.focus();
  return true;
}

function handleOpenFilterMenuKey(
  ev: KeyboardEvent<HTMLInputElement>,
  { model, handlers }: WorkbenchContextValue,
): boolean {
  if (model.state.openFilterMenu === null) return false;
  if (ev.key === "Escape") {
    handlers.dismissFilterMenu(true);
    return consumeKey(ev);
  }
  const delta = listMoveDeltaForKey(ev);
  if (delta !== 0) {
    focusOpenFilterMenu(ev.currentTarget, delta);
    return consumeKey(ev);
  }
  return ev.key === "Enter" ? consumeKey(ev) : false;
}

function handleSearchNavKey(
  ev: KeyboardEvent<HTMLInputElement>,
  ctx: WorkbenchContextValue,
): void {
  if (handleOpenFilterMenuKey(ev, ctx)) return;
  const { model, handlers } = ctx;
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
  readonly open: boolean;
  readonly activeIdx: number;
  readonly onHover: (idx: number) => void;
  readonly onSelect: (ns: string) => void;
}): ReactElement {
  const { matches, unknownPrefix } = props.completion;
  return (
    <div
      id="cw-menu"
      className="cw-menu"
      role="menu"
      aria-label="Namespaces"
      data-open={props.open ? "true" : "false"}
      aria-hidden={!props.open || undefined}
      inert={!props.open || undefined}
    >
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
  const menuPresence = useFoldPresence(completion, MOTION_MENU_EXIT_MS, {
    animateOnMount: true,
  });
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

  const showMatchNav = hasHeaderMatchNav(ctx);
  const showClear = state.query !== "";

  return (
    <div
      ref={wrapRef}
      className="cw-q ov-fill"
      data-has-match-nav={flagAttr(showMatchNav)}
      data-has-clear={flagAttr(showClear)}
    >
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
      <div className="cw-q-trail ov-inline ov-fixed ov-gap-4">
        <SearchClearButton visible={showClear} />
        <WorkbenchMatchNav visible={showMatchNav} />
      </div>
      {menuPresence.mounted && menuPresence.value && (
        <NamespaceMenu
          completion={menuPresence.value}
          open={menuPresence.open}
          activeIdx={activeIdx}
          onHover={setActiveIdx}
          onSelect={handlers.completeNamespace}
        />
      )}
    </div>
  );
}

function WorkbenchSearchBar(props: {
  readonly inputRef: RefObject<HTMLInputElement | null>;
}): ReactElement {
  const ctx = useWorkbenchContext();
  return (
    <div className="cw-top ov-col ov-min0">
      <SurfaceHeader
        className="cw-hd"
        closeLabel="Close"
        closeTip="Close"
        onClose={ctx.props.onClose}
      >
        <div className="cw-hd-search ov-row ov-min0 ov-gap-8">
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
        </div>
        <span className="cw-hd-div" aria-hidden="true" />
        <WorkbenchTabs />
      </SurfaceHeader>
    </div>
  );
}

function resolvePaneAriaLabel(
  isHubsView: boolean,
  hubTitle: string | undefined,
): string {
  if (!isHubsView) return "Reading pane";
  return hubTitle ? `Hub details for ${hubTitle}` : "Hub details";
}

function SheetReturnBar(props: {
  readonly returnToPopover: CommandSheetProps["returnToPopover"];
}): ReactElement | null {
  const { returnToPopover } = props;
  if (!returnToPopover) return null;
  return (
    <button
      type="button"
      className="cw-return-bar ov-split ov-block ov-fg-2 ov-gap-8"
      onClick={returnToPopover.onReturn}
    >
      <span className="ov-truncate ov-fill">
        {!returnToPopover.isThread && "Draft · "}
        <strong className="ov-fg">{returnToPopover.label}</strong>
      </span>
      <span className="cw-return-cta ov-inline ov-fixed ov-nowrap ov-gap-2">
        <span>Return</span>
        <ChevronRight size={13} aria-hidden="true" />
      </span>
    </button>
  );
}

function WorkbenchPaneSlot(props: {
  readonly isHubsView: boolean;
  readonly detailHidden: boolean;
  readonly composerRef: RefObject<HTMLTextAreaElement | null>;
}): ReactElement | null {
  const [mounted, setMounted] = useState(!props.detailHidden);
  if (!props.detailHidden && !mounted) setMounted(true);
  if (!mounted) return null;
  return props.isHubsView ? (
    <WorkbenchHubPaneContent />
  ) : (
    <WorkbenchDetailPaneContent composerRef={props.composerRef} />
  );
}

function CommandSheetBody(props: {
  readonly isHubsView: boolean;
  readonly listHidden: boolean;
  readonly detailHidden: boolean;
  readonly searchRef: RefObject<HTMLInputElement | null>;
  readonly paneRef: RefObject<HTMLElement | null>;
  readonly composerRef: RefObject<HTMLTextAreaElement | null>;
}): ReactElement {
  const { props: sheet, model, handlers } = useWorkbenchContext();
  const { isHubsView, listHidden, detailHidden } = props;
  const { onListMount, onListScrollTop } = model.inboxOrder;
  const listStageRef = useRef<HTMLDivElement | null>(null);
  const navRef = useRef<HTMLElement | null>(null);
  const bindNavRef = useCallback(
    (el: HTMLElement | null): void => {
      navRef.current = el;
      onListMount(el);
    },
    [onListMount],
  );
  usePaneReturnKey(props.paneRef, handlers.focusSearch);
  useMobileEdgeSwipeBack({
    enabled: listHidden,
    paneRef: props.paneRef,
    listStageRef,
    onCommitBack: () => sheet.workbenchStore.patch({ mobileView: "list" }),
  });

  return (
    <>
      <div
        ref={listStageRef}
        className="cw-list-stage"
        aria-hidden={flagAttr(listHidden)}
        inert={listHidden || undefined}
      >
        <WorkbenchSearchBar inputRef={props.searchRef} />
        <div
          className="cw-filters ov-row ov-min0 ov-gap-6"
          role="toolbar"
          aria-label={isHubsView ? "Hub filters" : "Filters"}
        >
          {isHubsView ? <WorkbenchHubFilterItems /> : <WorkbenchFilterItems />}
        </div>
        <nav
          ref={bindNavRef}
          className="cw-list ov-scroll"
          aria-label={isHubsView ? "Hubs list" : "Workbench list"}
          onScroll={(ev) => {
            if (!isHubsView) onListScrollTop(ev.currentTarget.scrollTop);
          }}
        >
          <SheetReturnBar returnToPopover={sheet.returnToPopover} />
          {isHubsView ? (
            <WorkbenchHubListContent navRef={navRef} />
          ) : (
            <WorkbenchListContent navRef={navRef} />
          )}
        </nav>
      </div>
      <section
        ref={props.paneRef}
        className="cw-pane ov-col ov-min0"
        aria-label={resolvePaneAriaLabel(
          isHubsView,
          model.hubs.selectedHub?.title,
        )}
        aria-hidden={flagAttr(detailHidden)}
        inert={detailHidden || undefined}
        tabIndex={-1}
      >
        <WorkbenchPaneSlot
          isHubsView={isHubsView}
          detailHidden={detailHidden}
          composerRef={props.composerRef}
        />
      </section>
      <WorkbenchUndoToast scope={isHubsView ? "hubs" : "inbox"} />
    </>
  );
}

export function CommandSheet(props: CommandSheetProps): ReactElement {
  const isNarrow = useVisualViewportSelect((s) => s.narrow);
  const surfaceMode = useVisualViewportSelect((s) => s.surfaceMode);
  const dialogRef = useRef<HTMLDialogElement | null>(null);
  const searchRef = useRef<HTMLInputElement | null>(null);
  const paneRef = useRef<HTMLElement | null>(null);
  const composerRef = useRef<HTMLTextAreaElement | null>(null);
  const { workbenchStore: store } = props;

  const model = useCommandSheetModel(props);
  const { state, data, selected, isHubsView } = model;
  useDetailSlideView(dialogRef, state.mobileView, isNarrow);
  const paneVisible =
    (!isNarrow || state.mobileView === "detail") && !isHubsView;
  const autoFocusSearch = !isCoarsePointer() && !props.initialThreadId;

  const interaction = useSurfaceInteraction({
    key: "sheet",
    surfaceRef: dialogRef,
  });
  const handlers = useSheetHandlers(props, model, {
    searchRef,
    paneRef,
    composerRef,
  });
  useWorkbenchLifecycle({
    store,
    openKey: props.openKey,
    focusSearchOnSessionChange: autoFocusSearch,
    dialogRef,
    escapeHandlerRef: props.escapeHandlerRef,
    onEscape: handlers.handleEscape,
    onCycleUnread: handlers.cycleUnread,
    paneVisible,
    allowAutoMarkRead: state.view === "inbox",
    selected,
    markItemRead: handlers.markItemRead,
    onActiveThreadChange: props.onActiveThreadChange,
    onRestoreSearchFocus: handlers.focusSearchHome,
  });

  const canStepMatches =
    data.parsedQuery.searchText !== "" && !isHubsView && selected !== null;
  const onStepMatch = useMemo(
    () =>
      canStepMatches
        ? (delta: -1 | 1): void => store.dispatch({ type: "step_match", delta })
        : undefined,
    [canStepMatches, store],
  );
  const ctxValue = useMemo(
    () => ({ props, model, handlers, paneVisible, isNarrow, onStepMatch }),
    [props, model, handlers, paneVisible, isNarrow, onStepMatch],
  );

  return (
    <WorkbenchContext.Provider value={ctxValue}>
      <OverlaySurface
        dialogRef={dialogRef}
        className="sheet cw"
        stageClassName="sheet-scrim"
        stageZIndex="var(--z-sheet, 2147483030)"
        placement={surfaceMode === "sheet" ? "sheet-top" : "center"}
        scrim="always"
        ariaLabel="Inbox, hubs and search"
        ariaModal
        dialogAttrs={{
          "data-tray-tall": "true",
          "data-hubs": isHubsView ? "true" : undefined,
        }}
        floatingStyle={interaction.size}
        interaction={interaction}
        modalFocus={{
          autoFocus: autoFocusSearch,
          restoreSelector: '[data-act="bell"]',
        }}
        onDismiss={props.onClose}
        onKeyDown={(ev) => handleWorkbenchDialogKeyDown(ev, ctxValue)}
      >
        <CommandSheetBody
          isHubsView={isHubsView}
          listHidden={isNarrow && state.mobileView === "detail"}
          detailHidden={isNarrow && state.mobileView === "list"}
          searchRef={searchRef}
          paneRef={paneRef}
          composerRef={composerRef}
        />
      </OverlaySurface>
    </WorkbenchContext.Provider>
  );
}
