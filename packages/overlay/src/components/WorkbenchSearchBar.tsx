/**
 * 48px borderless header for the Split Command Workbench: phone back button,
 * search icon, combobox input with synchronized `.cw-q-mirror` inline token
 * wash / wavy-red unknown indicator, anchored `in:<ns>` completion menu,
 * integrated `[Inbox N | All]` scope control, and close button.
 */
import type { KeyboardEvent, ReactElement, RefObject } from "react";
import { useLayoutEffect, useRef, useState } from "react";
import {
  ChevronDown,
  ChevronLeft,
  ChevronUp,
  GripVertical,
  Search,
} from "lucide-react";
import type { DragHandleProps } from "../hooks/useDraggableSurface.ts";
import type { SheetHeaderHandle } from "../hooks/useSheetResize.ts";
import type { WorkbenchView } from "../hooks/workbenchTypes.ts";
import type {
  MirrorSegment,
  NamespaceCompletionState,
  ParsedWorkbenchQuery,
} from "../state/workbenchQuery.ts";
import { isCoarsePointer } from "../viewport.ts";
import {
  isEnterPaneKey,
  listMoveDeltaForKey,
  resolveTabSwitchForKey,
} from "./commandSheetHelpers.ts";
import { SurfaceHeader } from "./SurfaceHeader.tsx";

export interface WorkbenchSearchBarProps {
  readonly inputRef: RefObject<HTMLInputElement | null>;
  readonly query: string;
  readonly parsed: ParsedWorkbenchQuery;
  readonly completion: NamespaceCompletionState | null;
  readonly menuOpen: boolean;
  readonly effectiveView: WorkbenchView;
  readonly inboxCount: number;
  readonly waitingCount: number;
  readonly hubsCount?: number;
  readonly hubsUpdateCount?: number;
  readonly searchMatchCount?: number;
  readonly matchTotal?: number;
  readonly matchIndex?: number;
  readonly onStepMatch?: (delta: -1 | 1) => void;
  readonly backLabel: string;
  readonly onQueryChange: (next: string, caret: number) => void;
  readonly onCaretChange: (caret: number) => void;
  readonly onCompleteNamespace: (ns: string) => void;
  readonly onDismissMenu: () => void;
  readonly onChangeView: (next: WorkbenchView) => void;
  readonly onMoveList: (delta: number) => void;
  readonly onEnterPane: () => void;
  readonly onActivateSelected: () => void;
  readonly onBack: () => void;
  readonly onClose: () => void;
  readonly dragHandleProps?: DragHandleProps;
  readonly sheetHandle?: SheetHeaderHandle;
}

function preventMouseFocusSteal(ev: { preventDefault: () => void }): void {
  if (!isCoarsePointer()) ev.preventDefault();
}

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

export function WorkbenchTabs(props: {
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

interface KeyedSegment {
  readonly seg: MirrorSegment;
  readonly key: string;
}

function keyMirrorSegments(segments: readonly MirrorSegment[]): KeyedSegment[] {
  const out: KeyedSegment[] = [];
  let offset = 0;
  for (const seg of segments) {
    out.push({ seg, key: `${seg.kind}:${offset}:${seg.text}` });
    offset += seg.text.length;
  }
  return out;
}

function handleMenuKeyDown(
  event: KeyboardEvent<HTMLInputElement>,
  ctx: {
    matches: readonly string[];
    activeIdx: number;
    setActiveIdx: (next: number) => void;
    onComplete: (ns: string) => void;
    onDismiss: () => void;
  },
): boolean {
  const { matches, activeIdx } = ctx;
  if (event.key === "Escape") {
    event.preventDefault();
    event.stopPropagation();
    ctx.onDismiss();
    return true;
  }
  if (matches.length === 0) return false;
  const delta = listMoveDeltaForKey(event);
  if (delta !== 0) {
    event.preventDefault();
    event.stopPropagation();
    ctx.setActiveIdx((activeIdx + delta + matches.length) % matches.length);
    return true;
  }
  if (event.key === "Tab" || event.key === "Enter") {
    const picked = matches[activeIdx] ?? matches[0];
    if (!picked) return false;
    event.preventDefault();
    event.stopPropagation();
    ctx.onComplete(picked);
    return true;
  }
  return false;
}

function isCaretAtInputEnd(input: HTMLInputElement): boolean {
  return (
    input.selectionStart === input.value.length &&
    input.selectionEnd === input.value.length
  );
}

function isPlainShiftTab(event: KeyboardEvent<HTMLInputElement>): boolean {
  return (
    event.key === "Tab" &&
    event.shiftKey &&
    !event.ctrlKey &&
    !event.metaKey &&
    !event.altKey
  );
}

function shouldEnterPaneFromInput(
  event: KeyboardEvent<HTMLInputElement>,
): boolean {
  return (
    isEnterPaneKey(event) ||
    (event.key === "Tab" && !event.shiftKey) ||
    (event.key === "ArrowRight" && isCaretAtInputEnd(event.currentTarget))
  );
}

function handleNavigationKey(
  event: KeyboardEvent<HTMLInputElement>,
  props: WorkbenchSearchBarProps,
): void {
  const nextTab = resolveTabSwitchForKey(
    event,
    props.effectiveView,
    props.query.length === 0,
  );
  if (nextTab) {
    event.preventDefault();
    event.stopPropagation();
    props.onChangeView(nextTab);
    return;
  }
  const moveDelta = listMoveDeltaForKey(event);
  if (moveDelta !== 0) {
    event.preventDefault();
    event.stopPropagation();
    props.onMoveList(moveDelta);
    return;
  }
  if (isPlainShiftTab(event)) {
    event.preventDefault();
    event.stopPropagation();
    event.nativeEvent.stopImmediatePropagation();
    return;
  }
  if (shouldEnterPaneFromInput(event)) {
    event.preventDefault();
    event.stopPropagation();
    event.nativeEvent.stopImmediatePropagation();
    props.onEnterPane();
    return;
  }
  if (event.key === "Enter") {
    event.preventDefault();
    event.stopPropagation();
    props.onActivateSelected();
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
            onMouseDown={(ev) => {
              ev.preventDefault();
            }}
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

function syncTokenAnchor(
  wrapEl: HTMLDivElement | null,
  tokEl: HTMLSpanElement | null,
  scrollLeft: number,
): void {
  if (!wrapEl) return;
  if (!tokEl) {
    wrapEl.style.setProperty("--tok-x", "0px");
    return;
  }
  const maxOffset = Math.max(0, wrapEl.clientWidth - 180);
  const next = Math.max(0, Math.min(maxOffset, tokEl.offsetLeft - scrollLeft));
  wrapEl.style.setProperty("--tok-x", `${next}px`);
}

function computeClampedIndex(
  menuSel: { prefix: string; idx: number },
  completion: NamespaceCompletionState | null,
): number {
  const prefix = completion?.prefix ?? "";
  const count = completion?.matches.length ?? 0;
  if (count === 0 || menuSel.prefix !== prefix) return 0;
  return Math.min(menuSel.idx, count - 1);
}

function dispatchSearchInputKey(
  ev: KeyboardEvent<HTMLInputElement>,
  props: WorkbenchSearchBarProps,
  menu: { activeIdx: number; setActiveIdx: (next: number) => void },
): void {
  if (ev.nativeEvent.isComposing) return;
  if (props.menuOpen && props.completion) {
    const handled = handleMenuKeyDown(ev, {
      matches: props.completion.matches,
      activeIdx: menu.activeIdx,
      setActiveIdx: menu.setActiveIdx,
      onComplete: props.onCompleteNamespace,
      onDismiss: props.onDismissMenu,
    });
    if (handled) return;
  }
  handleNavigationKey(ev, props);
}

const SEARCH_PLACEHOLDERS: Readonly<Record<WorkbenchView, string>> = {
  inbox: "Filter inbox…",
  waiting: "Filter waiting…",
  hubs: "Filter hubs…",
  search: "Search…",
};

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

export function WorkbenchSearchBar(
  props: WorkbenchSearchBarProps,
): ReactElement {
  const [scrollLeft, setScrollLeft] = useState(0);
  const [menuSel, setMenuSel] = useState({ prefix: "", idx: 0 });
  const tokRef = useRef<HTMLSpanElement | null>(null);
  const wrapRef = useRef<HTMLDivElement | null>(null);

  const prefix = props.completion?.prefix ?? "";
  const clampedIdx = computeClampedIndex(menuSel, props.completion);
  const setActiveIdx = (next: number): void =>
    setMenuSel({ prefix, idx: next });

  const tokenStart = props.parsed.token?.start ?? -1;
  useLayoutEffect(() => {
    syncTokenAnchor(
      wrapRef.current,
      tokenStart >= 0 ? tokRef.current : null,
      scrollLeft,
    );
  }, [tokenStart, scrollLeft]);

  const activeMatch = props.menuOpen
    ? props.completion?.matches[clampedIdx]
    : undefined;
  const placeholder = SEARCH_PLACEHOLDERS[props.effectiveView];

  return (
    <div className="cw-top">
      <SurfaceHeader
        className="cw-hd"
        closeLabel="Close"
        closeTip="Close"
        dragHandleProps={props.dragHandleProps}
        sheetHandle={props.sheetHandle}
        onClose={props.onClose}
      >
        <div className="cw-hd-search">
          <button type="button" className="cw-back" onClick={props.onBack}>
            <ChevronLeft size={16} aria-hidden="true" />
            <span>{props.backLabel}</span>
          </button>
          <span className="ic cw-grip" aria-hidden="true" title="Drag to move">
            <GripVertical size={14} />
          </span>
          <span className="ic cw-hd-ic" aria-hidden="true">
            <Search size={15} />
          </span>
          <div ref={wrapRef} className="cw-q">
            <QueryMirror
              segments={props.parsed.segments}
              scrollLeft={scrollLeft}
              tokRef={tokRef}
            />
            <input
              ref={props.inputRef}
              type="text"
              role="combobox"
              aria-label="Search or filter by namespace"
              aria-autocomplete="list"
              aria-expanded={props.menuOpen}
              aria-controls="cw-menu"
              aria-activedescendant={
                activeMatch ? `cw-opt-${activeMatch}` : undefined
              }
              autoComplete="off"
              spellCheck={false}
              placeholder={placeholder}
              value={props.query}
              onChange={(ev) => {
                const el = ev.currentTarget;
                setScrollLeft(el.scrollLeft);
                props.onQueryChange(
                  el.value,
                  el.selectionStart ?? el.value.length,
                );
              }}
              onSelect={(ev) => {
                const el = ev.currentTarget;
                setScrollLeft(el.scrollLeft);
                props.onCaretChange(el.selectionStart ?? el.value.length);
              }}
              onScroll={(ev) => setScrollLeft(ev.currentTarget.scrollLeft)}
              onKeyDown={(ev) =>
                dispatchSearchInputKey(ev, props, {
                  activeIdx: clampedIdx,
                  setActiveIdx,
                })
              }
            />
            {props.menuOpen && props.completion && (
              <NamespaceMenu
                completion={props.completion}
                activeIdx={clampedIdx}
                onHover={setActiveIdx}
                onSelect={props.onCompleteNamespace}
              />
            )}
          </div>
          <WorkbenchMatchNav
            total={props.matchTotal}
            index={props.matchIndex}
            onStepMatch={props.onStepMatch}
          />
        </div>
        <span className="cw-hd-div" aria-hidden="true" />
        <WorkbenchTabs
          effectiveView={props.effectiveView}
          inboxCount={props.inboxCount}
          waitingCount={props.waitingCount}
          hubsCount={props.hubsCount}
          hubsUpdateCount={props.hubsUpdateCount}
          searchMatchCount={props.searchMatchCount}
          query={props.query}
          onChangeView={props.onChangeView}
        />
      </SurfaceHeader>
    </div>
  );
}
