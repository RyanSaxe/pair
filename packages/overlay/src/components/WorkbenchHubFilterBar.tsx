/**
 * Top filter dropdown bar (Status / Type) for the Workbench Hubs tab, built on
 * the exact same `.cw-filters` / `.cw-fbtn` / `.cw-fmenu` design system as
 * `WorkbenchFilterBar` so switching between Inbox, Waiting, Hubs, and Search
 * has zero layout shift and one cohesive visual language.
 */
import type { KeyboardEvent as ReactKeyboardEvent, ReactElement } from "react";
import { useEffect, useRef } from "react";
import { Check, ChevronDown } from "lucide-react";
import { useMenuDismiss } from "../hooks/useCommandSheetData.ts";
import { isCoarsePointer } from "../viewport.ts";

export type HubStatusFilter = "all" | "live" | "offline" | "archived";
export type OpenHubFilterMenu = "scope" | "status" | "kind" | null;

export interface HubKindCountOption {
  readonly label: string;
  readonly count: number;
}

export interface WorkbenchHubFilterBarProps {
  readonly statusFilter: HubStatusFilter;
  readonly statusCounts: {
    readonly all: number;
    readonly live: number;
    readonly offline: number;
    readonly archived: number;
  };
  readonly kindCounts: readonly HubKindCountOption[];
  readonly selectedKind: string | null;
  readonly hubsUpdateCount?: number;
  readonly openMenu: OpenHubFilterMenu;
  readonly onOpenMenuChange: (next: OpenHubFilterMenu) => void;
  readonly onSelectStatus: (next: HubStatusFilter) => void;
  readonly onSelectKind: (next: string | null) => void;
  readonly onMarkAllSeen?: () => void;
  readonly onReturnFocus: () => void;
}

function preventMouseSteal(ev: { preventDefault: () => void }): void {
  if (!isCoarsePointer()) ev.preventDefault();
}

const STATUS_LABELS: Readonly<Record<HubStatusFilter, string>> = {
  all: "All statuses",
  live: "Live",
  offline: "Offline",
  archived: "Archived",
};

const STATUS_OPTIONS: readonly HubStatusFilter[] = [
  "all",
  "live",
  "offline",
  "archived",
];

function focusHubMenuItem(
  menu: HTMLElement | null,
  target: "selected" | "first" | "last",
): void {
  if (!menu) return;
  const items = Array.from(
    menu.querySelectorAll<HTMLButtonElement>("button.cw-fm-row"),
  );
  if (items.length === 0) return;
  if (target === "last") {
    items.at(-1)?.focus();
    return;
  }
  if (target === "selected") {
    const selected = items.find((btn) => btn.hasAttribute("data-selected"));
    (selected ?? items[0])?.focus();
    return;
  }
  items[0]?.focus();
}

function findActiveMenuIndex(
  menu: HTMLElement,
  items: readonly HTMLButtonElement[],
): number {
  const root = menu.getRootNode();
  const active =
    root instanceof ShadowRoot ? root.activeElement : document.activeElement;
  return active instanceof HTMLButtonElement ? items.indexOf(active) : -1;
}

function stepMenuFocus(menu: HTMLElement, delta: -1 | 1): void {
  const items = Array.from(
    menu.querySelectorAll<HTMLButtonElement>("button.cw-fm-row"),
  );
  if (items.length === 0) return;
  const cur = findActiveMenuIndex(menu, items);
  let next: number;
  if (cur < 0) {
    next = delta > 0 ? 0 : items.length - 1;
  } else {
    next = (cur + delta + items.length) % items.length;
  }
  items[next]?.focus();
}

function handleHubMenuKeyDown(
  ev: ReactKeyboardEvent<HTMLDivElement>,
  onClose: (viaKeyboard: boolean) => void,
): void {
  if (ev.key === "Escape") {
    ev.preventDefault();
    ev.stopPropagation();
    onClose(true);
    return;
  }
  if (ev.key === "Home" || ev.key === "End") {
    ev.preventDefault();
    ev.stopPropagation();
    focusHubMenuItem(ev.currentTarget, ev.key === "Home" ? "first" : "last");
    return;
  }
  if (ev.key === "ArrowDown" || ev.key === "ArrowUp") {
    ev.preventDefault();
    ev.stopPropagation();
    stepMenuFocus(ev.currentTarget, ev.key === "ArrowDown" ? 1 : -1);
  }
}

function HubStatusDropdown(props: {
  readonly statusFilter: HubStatusFilter;
  readonly counts: WorkbenchHubFilterBarProps["statusCounts"];
  readonly open: boolean;
  readonly onToggle: () => void;
  readonly onSelect: (next: HubStatusFilter) => void;
  readonly onClose: (viaKeyboard: boolean) => void;
}): ReactElement {
  const anchorRef = useRef<HTMLDivElement | null>(null);
  const menuRef = useRef<HTMLDivElement | null>(null);
  const keyboardOpenRef = useRef<"selected" | "last" | null>(null);
  useMenuDismiss(props.open, anchorRef, (viaKeyboard) =>
    props.onClose(viaKeyboard),
  );
  useEffect(() => {
    if (!props.open || !keyboardOpenRef.current) return;
    const target = keyboardOpenRef.current;
    keyboardOpenRef.current = null;
    focusHubMenuItem(menuRef.current, target);
  }, [props.open]);
  const active = props.statusFilter !== "all";
  return (
    <div className="cw-fanchor" ref={anchorRef}>
      <button
        type="button"
        className={`cw-fbtn${active ? " is-set" : ""}`}
        data-filter="hub-status"
        data-active={active ? "" : undefined}
        aria-haspopup="menu"
        aria-expanded={props.open}
        onMouseDown={preventMouseSteal}
        onKeyDown={(ev) => {
          if (ev.key !== "ArrowDown" && ev.key !== "ArrowUp") return;
          ev.preventDefault();
          ev.stopPropagation();
          const target = ev.key === "ArrowUp" ? "last" : "selected";
          if (props.open) {
            focusHubMenuItem(menuRef.current, target);
          } else {
            keyboardOpenRef.current = target;
            props.onToggle();
          }
        }}
        onClick={props.onToggle}
      >
        <span>{STATUS_LABELS[props.statusFilter]}</span>
        <ChevronDown size={12} className="cw-fchev" aria-hidden="true" />
      </button>
      {props.open && (
        <div
          ref={menuRef}
          className="cw-fmenu"
          role="menu"
          tabIndex={-1}
          aria-label="Filter hubs by status"
          onKeyDown={(ev) => handleHubMenuKeyDown(ev, props.onClose)}
        >
          {STATUS_OPTIONS.map((opt) => {
            const count = props.counts[opt];
            const checked = props.statusFilter === opt;
            return (
              <button
                key={opt}
                type="button"
                role="menuitemradio"
                className="cw-fm-row"
                aria-checked={checked}
                data-selected={checked ? "" : undefined}
                onMouseDown={preventMouseSteal}
                onClick={() => props.onSelect(opt)}
              >
                <span className="cw-fm-lbl">
                  <Check size={12} className="cw-fm-chk" aria-hidden="true" />
                  <span>{STATUS_LABELS[opt]}</span>
                </span>
                <b>{count}</b>
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}

function HubKindDropdown(props: {
  readonly kindCounts: readonly HubKindCountOption[];
  readonly totalCount: number;
  readonly selectedKind: string | null;
  readonly open: boolean;
  readonly onToggle: () => void;
  readonly onSelect: (next: string | null) => void;
  readonly onClose: (viaKeyboard: boolean) => void;
}): ReactElement | null {
  const anchorRef = useRef<HTMLDivElement | null>(null);
  const menuRef = useRef<HTMLDivElement | null>(null);
  const keyboardOpenRef = useRef<"selected" | "last" | null>(null);
  useMenuDismiss(props.open, anchorRef, (viaKeyboard) =>
    props.onClose(viaKeyboard),
  );
  useEffect(() => {
    if (!props.open || !keyboardOpenRef.current) return;
    const target = keyboardOpenRef.current;
    keyboardOpenRef.current = null;
    focusHubMenuItem(menuRef.current, target);
  }, [props.open]);
  if (props.kindCounts.length <= 1 && !props.selectedKind) return null;
  const label = props.selectedKind ?? "All types";
  const active = props.selectedKind !== null;
  return (
    <div className="cw-fanchor" ref={anchorRef}>
      <button
        type="button"
        className={`cw-fbtn${active ? " is-set" : ""}`}
        data-filter="hub-kind"
        data-active={active ? "" : undefined}
        aria-haspopup="menu"
        aria-expanded={props.open}
        onMouseDown={preventMouseSteal}
        onKeyDown={(ev) => {
          if (ev.key !== "ArrowDown" && ev.key !== "ArrowUp") return;
          ev.preventDefault();
          ev.stopPropagation();
          const target = ev.key === "ArrowUp" ? "last" : "selected";
          if (props.open) {
            focusHubMenuItem(menuRef.current, target);
          } else {
            keyboardOpenRef.current = target;
            props.onToggle();
          }
        }}
        onClick={props.onToggle}
      >
        <span>{label}</span>
        <ChevronDown size={12} className="cw-fchev" aria-hidden="true" />
      </button>
      {props.open && (
        <div
          ref={menuRef}
          className="cw-fmenu"
          role="menu"
          tabIndex={-1}
          aria-label="Filter hubs by type"
          onKeyDown={(ev) => handleHubMenuKeyDown(ev, props.onClose)}
        >
          <button
            type="button"
            role="menuitemradio"
            className="cw-fm-row"
            aria-checked={!active}
            data-selected={active ? undefined : ""}
            onMouseDown={preventMouseSteal}
            onClick={() => props.onSelect(null)}
          >
            <span className="cw-fm-lbl">
              <Check size={12} className="cw-fm-chk" aria-hidden="true" />
              <span>All types</span>
            </span>
            <b>{props.totalCount}</b>
          </button>
          {props.kindCounts.map((opt) => {
            const checked = props.selectedKind === opt.label;
            return (
              <button
                key={opt.label}
                type="button"
                role="menuitemradio"
                className="cw-fm-row"
                aria-checked={checked}
                data-selected={checked ? "" : undefined}
                onMouseDown={preventMouseSteal}
                onClick={() => props.onSelect(opt.label)}
              >
                <span className="cw-fm-lbl">
                  <Check size={12} className="cw-fm-chk" aria-hidden="true" />
                  <span>{opt.label}</span>
                </span>
                <b>{opt.count}</b>
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}

export function WorkbenchHubFilterBar(
  props: WorkbenchHubFilterBarProps,
): ReactElement {
  const handleDismiss = (viaKeyboard: boolean): void => {
    props.onOpenMenuChange(null);
    if (viaKeyboard) props.onReturnFocus();
  };
  return (
    <div className="cw-filters" role="toolbar" aria-label="Hub filters">
      <HubStatusDropdown
        statusFilter={props.statusFilter}
        counts={props.statusCounts}
        open={props.openMenu === "status"}
        onToggle={() =>
          props.onOpenMenuChange(props.openMenu === "status" ? null : "status")
        }
        onSelect={(next) => {
          props.onSelectStatus(next);
          props.onOpenMenuChange(null);
          props.onReturnFocus();
        }}
        onClose={handleDismiss}
      />
      <HubKindDropdown
        kindCounts={props.kindCounts}
        totalCount={props.statusCounts.all}
        selectedKind={props.selectedKind}
        open={props.openMenu === "kind"}
        onToggle={() =>
          props.onOpenMenuChange(props.openMenu === "kind" ? null : "kind")
        }
        onSelect={(next) => {
          props.onSelectKind(next);
          props.onOpenMenuChange(null);
          props.onReturnFocus();
        }}
        onClose={handleDismiss}
      />
      {(props.hubsUpdateCount ?? 0) > 0 && props.onMarkAllSeen && (
        <button
          type="button"
          className="cw-hub-mark-seen"
          onMouseDown={preventMouseSteal}
          onClick={() => {
            props.onOpenMenuChange(null);
            props.onMarkAllSeen?.();
            props.onReturnFocus();
          }}
        >
          Mark seen
        </button>
      )}
    </div>
  );
}
