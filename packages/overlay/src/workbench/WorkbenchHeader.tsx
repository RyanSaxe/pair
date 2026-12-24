/**
 * Split Command Workbench header (search bar with synchronized `.cw-q-mirror`
 * `in:<ns>` token wash, anchored namespace completion menu, match stepper,
 * tab strip) plus Scope/Kind and Hub Status/Type filter toolbars.
 * Pure UI — zero `useEffect` / `useLayoutEffect`.
 */
import type { KeyboardEvent, ReactElement, RefObject } from "react";
import { useCallback, useRef, useState } from "react";
import {
  ChevronDown,
  ChevronLeft,
  ChevronUp,
  GripVertical,
  Search,
} from "lucide-react";
import {
  DropdownMenu,
  type DropdownMenuOption,
} from "../components/DropdownMenu.tsx";
import { SurfaceHeader } from "../components/OverlaySurface.tsx";
import { useSearchTokenAnchorSync } from "../hooks/useWorkbenchLifecycle.ts";
import { isCoarsePointer } from "../viewport.ts";
import { markAllHubsSeen } from "./hubDataClient.ts";
import type { HubStatusFilter } from "./hubParsers.ts";
import {
  useWorkbenchContext,
  type WorkbenchContextValue,
} from "./useCommandSheet.ts";
import {
  pluralizeKind,
  type MirrorSegment,
  type NamespaceCompletionState,
  type WorkbenchView,
} from "./workbenchModel.ts";
import {
  isEnterPaneKey,
  listMoveDeltaForKey,
  resolveBackLabel,
  resolveTabSwitchForKey,
} from "./workbenchNav.ts";

const preventMouseFocusSteal = (ev: { preventDefault: () => void }): void => {
  if (!isCoarsePointer()) ev.preventDefault();
};

const SEARCH_PLACEHOLDERS: Readonly<Record<WorkbenchView, string>> = {
  inbox: "Filter inbox…",
  waiting: "Filter waiting…",
  hubs: "Filter hubs…",
  search: "Search…",
};

function WorkbenchTabButton(props: {
  readonly view: WorkbenchView;
  readonly label: string;
  readonly active: boolean;
  readonly count?: number;
  readonly showDot?: boolean;
  readonly icon?: ReactElement;
  readonly onSelect: (next: WorkbenchView) => void;
}): ReactElement {
  return (
    <button
      type="button"
      role="tab"
      className="cw-tab"
      data-tab={props.view}
      aria-selected={props.active}
      data-active={props.active ? "" : undefined}
      onMouseDown={preventMouseFocusSteal}
      onClick={() => props.onSelect(props.view)}
    >
      {props.icon}
      <span>{props.label}</span>
      {props.count !== undefined && (
        <span className="cw-tab-n">({props.count})</span>
      )}
      {props.showDot && <span className="cw-dot" aria-hidden="true" />}
    </button>
  );
}

function WorkbenchTabs(props: {
  readonly effectiveView: WorkbenchView;
  readonly inboxCount: number;
  readonly waitingCount: number;
  readonly hubsCount?: number;
  readonly hubsUpdateCount?: number;
  readonly searchMatchCount?: number;
  readonly query?: string;
  readonly onChangeView: (next: WorkbenchView) => void;
}): ReactElement {
  const activeSearchCount =
    props.effectiveView === "search" && (props.query?.trim().length ?? 0) > 0
      ? props.searchMatchCount
      : undefined;
  return (
    <div className="cw-tabs" role="tablist" aria-label="Workbench view">
      <div className="cw-tabs-list">
        <WorkbenchTabButton
          view="inbox"
          label="Inbox"
          active={props.effectiveView === "inbox"}
          count={props.inboxCount}
          onSelect={props.onChangeView}
        />
        <WorkbenchTabButton
          view="waiting"
          label="Waiting on agent"
          active={props.effectiveView === "waiting"}
          count={props.waitingCount}
          onSelect={props.onChangeView}
        />
        <WorkbenchTabButton
          view="hubs"
          label="Hubs"
          active={props.effectiveView === "hubs"}
          count={props.hubsCount ?? 0}
          showDot={(props.hubsUpdateCount ?? 0) > 0}
          onSelect={props.onChangeView}
        />
        <span className="cw-tabs-sep" aria-hidden="true" />
        <WorkbenchTabButton
          view="search"
          label="Search"
          icon={<Search size={13} className="cw-tab-ic" aria-hidden="true" />}
          active={props.effectiveView === "search"}
          count={activeSearchCount}
          onSelect={props.onChangeView}
        />
      </div>
      <span className="cw-tabs-hint" aria-hidden="true">
        [ ] or Ctrl+1–4
      </span>
    </div>
  );
}

function handleMenuKeyDown(
  event: KeyboardEvent<HTMLInputElement>,
  ctx: {
    readonly matches: readonly string[];
    readonly activeIdx: number;
    readonly setActiveIdx: (next: number) => void;
    readonly onComplete: (ns: string) => void;
    readonly onDismiss: () => void;
  },
): boolean {
  if (event.key === "Escape") {
    event.preventDefault();
    event.stopPropagation();
    ctx.onDismiss();
    return true;
  }
  if (ctx.matches.length === 0) return false;
  const delta = listMoveDeltaForKey(event);
  if (delta !== 0) {
    event.preventDefault();
    event.stopPropagation();
    ctx.setActiveIdx(
      (ctx.activeIdx + delta + ctx.matches.length) % ctx.matches.length,
    );
    return true;
  }
  if (event.key === "Tab" || event.key === "Enter") {
    const picked = ctx.matches[ctx.activeIdx] ?? ctx.matches[0];
    if (!picked) return false;
    event.preventDefault();
    event.stopPropagation();
    ctx.onComplete(picked);
    return true;
  }
  return false;
}

function shouldEnterPaneFromInput(
  ev: KeyboardEvent<HTMLInputElement>,
): boolean {
  const atEnd =
    ev.currentTarget.selectionStart === ev.currentTarget.value.length &&
    ev.currentTarget.selectionEnd === ev.currentTarget.value.length;
  return (
    isEnterPaneKey(ev) ||
    (ev.key === "Tab" && !ev.shiftKey) ||
    (ev.key === "ArrowRight" && atEnd)
  );
}

function handleSearchNavKey(
  event: KeyboardEvent<HTMLInputElement>,
  ctx: WorkbenchContextValue,
): void {
  const { state } = ctx.model;
  const nextTab = resolveTabSwitchForKey(
    event,
    state.view,
    state.query.length === 0,
  );
  if (nextTab) {
    event.preventDefault();
    event.stopPropagation();
    ctx.handlers.changeView(nextTab);
    return;
  }
  const moveDelta = listMoveDeltaForKey(event);
  if (moveDelta !== 0) {
    event.preventDefault();
    event.stopPropagation();
    ctx.handlers.moveActiveList(moveDelta);
    return;
  }
  if (
    event.key === "Tab" &&
    event.shiftKey &&
    !event.ctrlKey &&
    !event.metaKey &&
    !event.altKey
  ) {
    event.preventDefault();
    event.stopPropagation();
    event.nativeEvent.stopImmediatePropagation();
    return;
  }
  if (shouldEnterPaneFromInput(event)) {
    event.preventDefault();
    event.stopPropagation();
    event.nativeEvent.stopImmediatePropagation();
    ctx.handlers.enterRightPane();
    return;
  }
  if (event.key === "Enter") {
    event.preventDefault();
    event.stopPropagation();
    ctx.handlers.activateActive();
  }
}

function NamespaceMenu(props: {
  readonly completion: NamespaceCompletionState;
  readonly activeIdx: number;
  readonly onHover: (idx: number) => void;
  readonly onSelect: (ns: string) => void;
}): ReactElement {
  const { completion, activeIdx } = props;
  return (
    <div id="cw-menu" className="cw-menu" role="menu" aria-label="Namespaces">
      {completion.matches.length > 0 ? (
        completion.matches.map((ns, idx) => (
          <button
            key={ns}
            id={`cw-opt-${ns}`}
            type="button"
            className="cw-opt"
            role="menuitem"
            data-active={idx === activeIdx ? "" : undefined}
            onMouseEnter={() => props.onHover(idx)}
            onMouseDown={(ev) => ev.preventDefault()}
            onClick={() => props.onSelect(ns)}
          >
            {ns}
          </button>
        ))
      ) : (
        <div className="cw-opt" aria-disabled="true">
          {completion.unknownPrefix
            ? `No namespace “${completion.unknownPrefix}”`
            : "No namespaces"}
        </div>
      )}
    </div>
  );
}

function keyMirrorSegments(segments: readonly MirrorSegment[]) {
  const out: Array<{ readonly seg: MirrorSegment; readonly key: string }> = [];
  let offset = 0;
  for (const seg of segments) {
    out.push({ seg, key: `${seg.kind}:${offset}:${seg.text}` });
    offset += seg.text.length;
  }
  return out;
}

function QueryMirror(props: {
  readonly segments: readonly MirrorSegment[];
  readonly scrollLeft: number;
  readonly tokRef: RefObject<HTMLSpanElement | null>;
}): ReactElement {
  const keyed = keyMirrorSegments(props.segments);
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
      {keyed.map(({ seg, key }) =>
        seg.kind === "token" ? (
          <span
            key={key}
            ref={props.tokRef}
            className="cw-tok"
            data-unknown={seg.unknown ? "" : undefined}
          >
            {seg.text}
          </span>
        ) : (
          <span key={key}>{seg.text}</span>
        ),
      )}
    </div>
  );
}

function WorkbenchMatchNav(props: {
  readonly total?: number;
  readonly index?: number;
  readonly onStepMatch?: (delta: -1 | 1) => void;
}): ReactElement | null {
  const total = props.total ?? 0;
  if (total <= 0 || !props.onStepMatch) return null;
  const onStep = props.onStepMatch;
  return (
    <div className="cw-match-nav" aria-label="Search matches">
      <span className="cw-match-count">
        <span className="cw-match-cur">
          {Math.max(1, (props.index ?? 0) + 1)}
        </span>
        <span className="cw-match-sep-ch">/</span>
        <span>{total}</span>
      </span>
      <span className="cw-match-div" aria-hidden="true" />
      <button
        type="button"
        className="cw-match-btn"
        aria-label="Previous match"
        data-tip="Previous match (Ctrl+P)"
        onMouseDown={preventMouseFocusSteal}
        onClick={() => onStep(-1)}
      >
        <ChevronUp size={13} />
      </button>
      <button
        type="button"
        className="cw-match-btn"
        aria-label="Next match"
        data-tip="Next match (Ctrl+N)"
        onMouseDown={preventMouseFocusSteal}
        onClick={() => onStep(1)}
      >
        <ChevronDown size={13} />
      </button>
    </div>
  );
}

function computeClampedIdx(
  menuSel: { readonly prefix: string; readonly idx: number },
  completion: NamespaceCompletionState | null,
): number {
  const prefix = completion?.prefix ?? "";
  const count = completion?.matches.length ?? 0;
  if (count === 0 || menuSel.prefix !== prefix) return 0;
  return Math.min(menuSel.idx, count - 1);
}

function dispatchSearchKey(
  ev: KeyboardEvent<HTMLInputElement>,
  ctx: WorkbenchContextValue,
  menu: {
    readonly activeIdx: number;
    readonly setActiveIdx: (next: number) => void;
  },
): void {
  if (ev.nativeEvent.isComposing) return;
  const { model, handlers, props } = ctx;
  const completion = model.state.view === "hubs" ? null : model.completion;
  if (
    model.state.view !== "hubs" &&
    model.menuOpen &&
    completion &&
    handleMenuKeyDown(ev, {
      matches: completion.matches,
      activeIdx: menu.activeIdx,
      setActiveIdx: menu.setActiveIdx,
      onComplete: (ns) => handlers.completeNamespace(completion, ns),
      onDismiss: () =>
        props.workbenchStore.patch({ completionDismissed: true }),
    })
  ) {
    return;
  }
  handleSearchNavKey(ev, ctx);
}

function resolveSearchMenuState(
  model: WorkbenchContextValue["model"],
  menuSel: { readonly prefix: string; readonly idx: number },
) {
  const isHubs = model.state.view === "hubs";
  const completion = isHubs ? null : model.completion;
  const menuOpen = !isHubs && model.menuOpen;
  const clampedIdx = computeClampedIdx(menuSel, completion);
  return {
    completion,
    menuOpen,
    prefix: completion?.prefix ?? "",
    clampedIdx,
    activeMatch: menuOpen ? completion?.matches[clampedIdx] : undefined,
  };
}

export function WorkbenchSearchBar(barProps: {
  readonly inputRef: RefObject<HTMLInputElement | null>;
}): ReactElement {
  const ctx = useWorkbenchContext();
  const { props, model, handlers, onStepMatch } = ctx;
  const { state, data, hubsDerived, visibleItems } = model;
  const { workbenchStore: store } = props;

  const [scrollLeft, setScrollLeft] = useState(0);
  const [menuSel, setMenuSel] = useState({ prefix: "", idx: 0 });
  const tokRef = useRef<HTMLSpanElement | null>(null);
  const wrapRef = useRef<HTMLDivElement | null>(null);
  const menu = resolveSearchMenuState(model, menuSel);
  const setActiveIdx = (idx: number): void =>
    setMenuSel({ prefix: menu.prefix, idx });

  useSearchTokenAnchorSync({
    wrapRef,
    tokRef,
    tokenStart: data.parsedQuery.token?.start ?? -1,
    scrollLeft,
  });

  return (
    <div className="cw-top">
      <SurfaceHeader
        className="cw-hd"
        closeLabel="Close"
        closeTip="Close"
        onClose={props.onClose}
      >
        <div className="cw-hd-search">
          <button
            type="button"
            className="cw-back"
            onClick={() => store.patch({ mobileView: "list" })}
          >
            <ChevronLeft size={16} aria-hidden="true" />
            <span>{resolveBackLabel(model.isSearching, state.view)}</span>
          </button>
          <span className="ic cw-grip" aria-hidden="true" title="Drag to move">
            <GripVertical size={14} />
          </span>
          <span className="ic cw-hd-ic" aria-hidden="true">
            <Search size={15} />
          </span>
          <div ref={wrapRef} className="cw-q">
            <QueryMirror
              segments={data.parsedQuery.segments}
              scrollLeft={scrollLeft}
              tokRef={tokRef}
            />
            <input
              ref={barProps.inputRef}
              type="text"
              role="combobox"
              aria-label="Search or filter by namespace"
              aria-autocomplete="list"
              aria-expanded={menu.menuOpen}
              aria-controls="cw-menu"
              aria-activedescendant={
                menu.activeMatch ? `cw-opt-${menu.activeMatch}` : undefined
              }
              autoComplete="off"
              spellCheck={false}
              placeholder={SEARCH_PLACEHOLDERS[state.view]}
              value={state.query}
              onChange={(ev) => {
                const el = ev.currentTarget;
                setScrollLeft(el.scrollLeft);
                store.dispatch({
                  type: "set_query",
                  query: el.value,
                  caret: el.selectionStart ?? el.value.length,
                });
              }}
              onSelect={(ev) => {
                const el = ev.currentTarget;
                setScrollLeft(el.scrollLeft);
                store.patch({ caret: el.selectionStart ?? el.value.length });
              }}
              onScroll={(ev) => setScrollLeft(ev.currentTarget.scrollLeft)}
              onKeyDown={(ev) =>
                dispatchSearchKey(ev, ctx, {
                  activeIdx: menu.clampedIdx,
                  setActiveIdx,
                })
              }
            />
            {menu.menuOpen && menu.completion && (
              <NamespaceMenu
                completion={menu.completion}
                activeIdx={menu.clampedIdx}
                onHover={setActiveIdx}
                onSelect={(ns) =>
                  handlers.completeNamespace(menu.completion, ns)
                }
              />
            )}
          </div>
          <WorkbenchMatchNav
            total={
              onStepMatch && visibleItems.length > 0 && model.selected !== null
                ? state.matchTotal
                : 0
            }
            index={state.matchIndex}
            onStepMatch={onStepMatch}
          />
        </div>
        <span className="cw-hd-div" aria-hidden="true" />
        <WorkbenchTabs
          effectiveView={state.view}
          inboxCount={data.inboxCount}
          waitingCount={data.waitingCount}
          hubsCount={hubsDerived.activeCount}
          hubsUpdateCount={model.unseenUpdateCount}
          searchMatchCount={visibleItems.length}
          query={state.query}
          onChangeView={handlers.changeView}
        />
      </SurfaceHeader>
    </div>
  );
}

// ── Scope / Kind & Hub Status / Type Filter Toolbars ──

function formatKindsButtonLabel(selectedKinds: readonly string[]): string {
  if (selectedKinds.length === 0) return "All kinds";
  if (selectedKinds.length === 1 && selectedKinds[0]) {
    return pluralizeKind(selectedKinds[0]);
  }
  return `${selectedKinds.length} kinds`;
}

export function WorkbenchFilterBar(): ReactElement {
  const { props, model, handlers } = useWorkbenchContext();
  const { state, data } = model;
  const { workbenchStore: store } = props;
  const { openFilterMenu: openMenu } = state;
  const dismissMenu = useCallback(
    (viaKeyboard: boolean): void => {
      store.patch({ openFilterMenu: null });
      if (viaKeyboard) handlers.focusSearchHome();
    },
    [store, handlers],
  );
  const scopeWord = props.scopeLabel?.trim() || "page";
  const activeNamespace = data.parsedQuery.activeNamespace;
  let scopeLabel = "All scopes";
  if (state.localOnly) scopeLabel = `This ${scopeWord}`;
  else if (activeNamespace) scopeLabel = `in:${activeNamespace}`;

  const selectScope = (localOnly: boolean, namespace: string | null): void => {
    store.dispatch({ type: "set_scope", localOnly, namespace });
    handlers.focusSearchHome({ caretToEnd: true });
  };
  const scopeItems: DropdownMenuOption[] = [
    {
      key: "__all__",
      label: "All scopes",
      selected: !state.localOnly && !activeNamespace,
      onSelect: () => selectScope(false, null),
    },
    {
      key: "__local__",
      label: `This ${scopeWord}`,
      selected: state.localOnly,
      onSelect: () => selectScope(true, null),
    },
    ...data.knownNamespaces.map((ns, idx) => ({
      key: `ns:${ns}`,
      label: ns,
      selected: !state.localOnly && activeNamespace === ns,
      separatorBefore: idx === 0,
      onSelect: () => selectScope(false, ns),
    })),
  ];
  const selectedSet = new Set(state.selectedKinds);
  const kindItems: DropdownMenuOption[] = [
    {
      key: "__all_kinds__",
      label: "All kinds",
      role: "menuitemcheckbox",
      selected: selectedSet.size === 0,
      count: model.scopedCount,
      onSelect: () => store.dispatch({ type: "toggle_kind", label: null }),
    },
    ...model.kindCounts.map((opt, idx) => ({
      key: opt.label,
      label: opt.plural,
      role: "menuitemcheckbox" as const,
      selected: selectedSet.has(opt.label),
      count: opt.count,
      separatorBefore: idx === 0,
      onSelect: () => store.dispatch({ type: "toggle_kind", label: opt.label }),
    })),
  ];

  return (
    <div className="cw-filters" role="toolbar" aria-label="Filters">
      <DropdownMenu
        label={scopeLabel}
        isSet={state.localOnly || activeNamespace !== null}
        open={openMenu === "scope"}
        menuAriaLabel="Scope filter"
        triggerDataAttrs={{ "data-filter-menu": "scope" }}
        items={scopeItems}
        onToggle={() =>
          store.patch({ openFilterMenu: openMenu === "scope" ? null : "scope" })
        }
        onDismiss={dismissMenu}
      />
      <DropdownMenu
        label={formatKindsButtonLabel(state.selectedKinds)}
        isSet={state.selectedKinds.length > 0}
        open={openMenu === "kind"}
        menuAriaLabel="Kind filter"
        triggerDataAttrs={{ "data-filter-menu": "kind" }}
        items={kindItems}
        onToggle={() =>
          store.patch({ openFilterMenu: openMenu === "kind" ? null : "kind" })
        }
        onDismiss={dismissMenu}
      />
    </div>
  );
}

const HUB_STATUS_LABELS: Readonly<Record<HubStatusFilter, string>> = {
  all: "All statuses",
  live: "Live",
  offline: "Offline",
  archived: "Archived",
};
const HUB_STATUS_OPTIONS: readonly HubStatusFilter[] = [
  "all",
  "live",
  "offline",
  "archived",
];

export function WorkbenchHubFilterBar(): ReactElement {
  const { props, model, handlers } = useWorkbenchContext();
  const { state, hubsDerived } = model;
  const { workbenchStore: store } = props;
  const { openFilterMenu: openMenu } = state;
  const dismiss = (viaKeyboard: boolean): void => {
    store.patch({ openFilterMenu: null });
    if (viaKeyboard) handlers.focusSearchNow();
  };
  const statusActive = state.hubStatusFilter !== "all";
  const kindActive = state.hubSelectedKind !== null;
  const pickFilter = (partial: Partial<typeof state>): void => {
    store.patch({ ...partial, openFilterMenu: null });
    handlers.focusSearchNow();
  };
  const statusItems: DropdownMenuOption[] = HUB_STATUS_OPTIONS.map((opt) => ({
    key: opt,
    label: HUB_STATUS_LABELS[opt],
    selected: state.hubStatusFilter === opt,
    count: hubsDerived.statusCounts[opt],
    onSelect: () => pickFilter({ hubStatusFilter: opt }),
  }));
  const kindItems: DropdownMenuOption[] = [
    {
      key: "__all_types__",
      label: "All types",
      selected: !kindActive,
      count: hubsDerived.statusCounts.all,
      onSelect: () => pickFilter({ hubSelectedKind: null }),
    },
    ...hubsDerived.kindCounts.map((opt) => ({
      key: opt.label,
      label: opt.label,
      selected: state.hubSelectedKind === opt.label,
      count: opt.count,
      onSelect: () => pickFilter({ hubSelectedKind: opt.label }),
    })),
  ];

  return (
    <div className="cw-filters" role="toolbar" aria-label="Hub filters">
      <DropdownMenu
        label={HUB_STATUS_LABELS[state.hubStatusFilter]}
        isSet={statusActive}
        open={openMenu === "status"}
        menuAriaLabel="Filter hubs by status"
        triggerDataAttrs={{
          "data-filter": "hub-status",
          "data-active": statusActive ? "" : undefined,
        }}
        preventMouseSteal
        items={statusItems}
        onToggle={() =>
          store.patch({
            openFilterMenu: openMenu === "status" ? null : "status",
          })
        }
        onDismiss={dismiss}
      />
      {(hubsDerived.kindCounts.length > 1 || kindActive) && (
        <DropdownMenu
          label={state.hubSelectedKind ?? "All types"}
          isSet={kindActive}
          open={openMenu === "kind"}
          menuAriaLabel="Filter hubs by type"
          triggerDataAttrs={{
            "data-filter": "hub-kind",
            "data-active": kindActive ? "" : undefined,
          }}
          preventMouseSteal
          items={kindItems}
          onToggle={() =>
            store.patch({ openFilterMenu: openMenu === "kind" ? null : "kind" })
          }
          onDismiss={dismiss}
        />
      )}
      {model.unseenUpdateCount > 0 && (
        <button
          type="button"
          className="cw-hub-mark-seen"
          onMouseDown={preventMouseFocusSteal}
          onClick={() => {
            store.patch({ openFilterMenu: null });
            markAllHubsSeen(model.hubsSnap.hubs);
            handlers.focusSearchNow();
          }}
        >
          Mark seen
        </button>
      )}
    </div>
  );
}
