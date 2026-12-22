/**
 * Top filter dropdown bar (Status / Type) for the Workbench Hubs tab, built on
 * the exact same `.cw-filters` / `.cw-fbtn` / `.cw-fmenu` design system as
 * `WorkbenchFilterBar` so switching between Inbox, Waiting, Hubs, and Search
 * has zero layout shift and one cohesive visual language.
 */
import type { ReactElement } from "react";
import { useRef } from "react";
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
  readonly openMenu: OpenHubFilterMenu;
  readonly onOpenMenuChange: (next: OpenHubFilterMenu) => void;
  readonly onSelectStatus: (next: HubStatusFilter) => void;
  readonly onSelectKind: (next: string | null) => void;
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

function HubStatusDropdown(props: {
  readonly statusFilter: HubStatusFilter;
  readonly counts: WorkbenchHubFilterBarProps["statusCounts"];
  readonly open: boolean;
  readonly onToggle: () => void;
  readonly onSelect: (next: HubStatusFilter) => void;
  readonly onClose: () => void;
}): ReactElement {
  const anchorRef = useRef<HTMLDivElement | null>(null);
  useMenuDismiss(props.open, anchorRef, () => props.onClose());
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
        onClick={props.onToggle}
      >
        <span>{STATUS_LABELS[props.statusFilter]}</span>
        <ChevronDown size={12} className="cw-fchev" aria-hidden="true" />
      </button>
      {props.open && (
        <div
          className="cw-fmenu"
          role="menu"
          aria-label="Filter hubs by status"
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
  readonly onClose: () => void;
}): ReactElement | null {
  const anchorRef = useRef<HTMLDivElement | null>(null);
  useMenuDismiss(props.open, anchorRef, () => props.onClose());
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
        onClick={props.onToggle}
      >
        <span>{label}</span>
        <ChevronDown size={12} className="cw-fchev" aria-hidden="true" />
      </button>
      {props.open && (
        <div className="cw-fmenu" role="menu" aria-label="Filter hubs by type">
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
        onClose={() => props.onOpenMenuChange(null)}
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
        onClose={() => props.onOpenMenuChange(null)}
      />
    </div>
  );
}
