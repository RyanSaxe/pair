/**
 * Unified filter dropdown toolbars for the Split Command Workbench (Scope /
 * Kinds for Inbox & Search; Status / Type for Hubs), built on the shared
 * `<DropdownMenu>` primitive.
 */
import type { ReactElement } from "react";
import { useCallback, useMemo, useState } from "react";
import type { WorkbenchItem } from "../hooks/workbenchTypes.ts";
import {
  collectKindCounts,
  filterItemsByScope,
  filterWorkbenchItems,
  pluralizeKind,
  type KindCountOption,
} from "../state/workbenchFilters.ts";
import { isCoarsePointer } from "../viewport.ts";
import { DropdownMenu, type DropdownMenuOption } from "./DropdownMenu.tsx";

export interface WorkbenchFilterController {
  readonly localOnly: boolean;
  readonly selectedKinds: readonly string[];
  readonly kindCounts: readonly KindCountOption[];
  readonly totalScopedCount: number;
  readonly filteredItems: readonly WorkbenchItem[];
  readonly hasActiveFilters: boolean;
  readonly setLocalOnly: (next: boolean) => void;
  readonly toggleKind: (label: string | null) => void;
  readonly clearFilters: () => void;
}

export function useWorkbenchFilters(options: {
  readonly items: readonly WorkbenchItem[];
  readonly artifactId: string;
}): WorkbenchFilterController {
  const { items, artifactId } = options;
  const [localOnly, setLocalOnly] = useState(false);
  const [selectedKinds, setSelectedKinds] = useState<string[]>([]);

  const scopedItems = useMemo(
    () => filterItemsByScope(items, localOnly, artifactId),
    [items, localOnly, artifactId],
  );
  const kindCounts = useMemo(
    () => collectKindCounts(scopedItems),
    [scopedItems],
  );
  const filteredItems = useMemo(
    () => filterWorkbenchItems(items, { localOnly, selectedKinds }, artifactId),
    [items, localOnly, selectedKinds, artifactId],
  );

  const toggleKind = useCallback((label: string | null): void => {
    if (label === null) {
      setSelectedKinds([]);
      return;
    }
    setSelectedKinds((prev) =>
      prev.includes(label)
        ? prev.filter((item) => item !== label)
        : [...prev, label],
    );
  }, []);

  const clearFilters = useCallback((): void => {
    setLocalOnly(false);
    setSelectedKinds([]);
  }, []);

  return {
    localOnly,
    selectedKinds,
    kindCounts,
    totalScopedCount: scopedItems.length,
    filteredItems,
    hasActiveFilters: localOnly || selectedKinds.length > 0,
    setLocalOnly,
    toggleKind,
    clearFilters,
  };
}

export type OpenFilterMenu = "scope" | "kind" | "status" | null;
export type HubStatusFilter = "all" | "live" | "offline" | "archived";
export type OpenHubFilterMenu = OpenFilterMenu;

export interface HubKindCountOption {
  readonly label: string;
  readonly count: number;
}

export interface WorkbenchFilterBarProps {
  readonly scopeLabel?: string;
  readonly localOnly: boolean;
  readonly activeNamespace: string | null;
  readonly knownNamespaces: readonly string[];
  readonly kindCounts: readonly KindCountOption[];
  readonly totalScopedCount: number;
  readonly selectedKinds: readonly string[];
  readonly openMenu: OpenFilterMenu;
  readonly onOpenMenuChange: (next: OpenFilterMenu) => void;
  readonly onSelectScope: (next: {
    localOnly: boolean;
    namespace: string | null;
  }) => void;
  readonly onToggleKind: (label: string | null) => void;
  readonly onReturnFocus?: () => void;
}

function formatScopeButtonLabel(
  localOnly: boolean,
  activeNamespace: string | null,
  scopeWord: string,
): string {
  if (localOnly) return `This ${scopeWord}`;
  if (activeNamespace) return `in:${activeNamespace}`;
  return "All scopes";
}

function formatKindsButtonLabel(selectedKinds: readonly string[]): string {
  if (selectedKinds.length === 0) return "All kinds";
  if (selectedKinds.length === 1) {
    const only = selectedKinds[0];
    return only ? pluralizeKind(only) : "All kinds";
  }
  return `${selectedKinds.length} kinds`;
}

export function WorkbenchFilterBar(
  props: WorkbenchFilterBarProps,
): ReactElement {
  const { openMenu, onOpenMenuChange, onReturnFocus } = props;
  const dismissMenu = useCallback(
    (viaKeyboard: boolean): void => {
      onOpenMenuChange(null);
      if (viaKeyboard) onReturnFocus?.();
    },
    [onOpenMenuChange, onReturnFocus],
  );
  const scopeWord = props.scopeLabel?.trim() || "page";
  const scopeSet = props.localOnly || props.activeNamespace !== null;
  const selectScope = (next: {
    localOnly: boolean;
    namespace: string | null;
  }): void => {
    props.onSelectScope(next);
    onOpenMenuChange(null);
  };
  const scopeItems: DropdownMenuOption[] = [
    {
      key: "__all__",
      label: "All scopes",
      selected: !props.localOnly && !props.activeNamespace,
      onSelect: () => selectScope({ localOnly: false, namespace: null }),
    },
    {
      key: "__local__",
      label: `This ${scopeWord}`,
      selected: props.localOnly,
      onSelect: () => selectScope({ localOnly: true, namespace: null }),
    },
    ...props.knownNamespaces.map((ns, idx) => ({
      key: `ns:${ns}`,
      label: ns,
      selected: !props.localOnly && props.activeNamespace === ns,
      separatorBefore: idx === 0,
      onSelect: () => selectScope({ localOnly: false, namespace: ns }),
    })),
  ];
  const selectedSet = new Set(props.selectedKinds);
  const kindItems: DropdownMenuOption[] = [
    {
      key: "__all_kinds__",
      label: "All kinds",
      role: "menuitemcheckbox",
      selected: selectedSet.size === 0,
      count: props.totalScopedCount,
      onSelect: () => props.onToggleKind(null),
    },
    ...props.kindCounts.map((opt, idx) => ({
      key: opt.label,
      label: opt.plural,
      role: "menuitemcheckbox" as const,
      selected: selectedSet.has(opt.label),
      count: opt.count,
      separatorBefore: idx === 0,
      onSelect: () => props.onToggleKind(opt.label),
    })),
  ];

  return (
    <div className="cw-filters" role="toolbar" aria-label="Filters">
      <DropdownMenu
        label={formatScopeButtonLabel(
          props.localOnly,
          props.activeNamespace,
          scopeWord,
        )}
        isSet={scopeSet}
        open={openMenu === "scope"}
        menuAriaLabel="Scope filter"
        triggerDataAttrs={{ "data-filter-menu": "scope" }}
        items={scopeItems}
        onToggle={() => onOpenMenuChange(openMenu === "scope" ? null : "scope")}
        onDismiss={dismissMenu}
      />
      <DropdownMenu
        label={formatKindsButtonLabel(props.selectedKinds)}
        isSet={props.selectedKinds.length > 0}
        open={openMenu === "kind"}
        menuAriaLabel="Kind filter"
        triggerDataAttrs={{ "data-filter-menu": "kind" }}
        items={kindItems}
        onToggle={() => onOpenMenuChange(openMenu === "kind" ? null : "kind")}
        onDismiss={dismissMenu}
      />
    </div>
  );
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

function preventMouseSteal(ev: { preventDefault: () => void }): void {
  if (!isCoarsePointer()) ev.preventDefault();
}

export function WorkbenchHubFilterBar(
  props: WorkbenchHubFilterBarProps,
): ReactElement {
  const dismiss = (viaKeyboard: boolean): void => {
    props.onOpenMenuChange(null);
    if (viaKeyboard) props.onReturnFocus();
  };
  const statusActive = props.statusFilter !== "all";
  const statusItems: DropdownMenuOption[] = HUB_STATUS_OPTIONS.map((opt) => ({
    key: opt,
    label: HUB_STATUS_LABELS[opt],
    selected: props.statusFilter === opt,
    count: props.statusCounts[opt],
    onSelect: () => {
      props.onSelectStatus(opt);
      props.onOpenMenuChange(null);
      props.onReturnFocus();
    },
  }));
  const kindActive = props.selectedKind !== null;
  const showKindMenu = props.kindCounts.length > 1 || kindActive;
  const kindItems: DropdownMenuOption[] = [
    {
      key: "__all_types__",
      label: "All types",
      selected: !kindActive,
      count: props.statusCounts.all,
      onSelect: () => {
        props.onSelectKind(null);
        props.onOpenMenuChange(null);
        props.onReturnFocus();
      },
    },
    ...props.kindCounts.map((opt) => ({
      key: opt.label,
      label: opt.label,
      selected: props.selectedKind === opt.label,
      count: opt.count,
      onSelect: () => {
        props.onSelectKind(opt.label);
        props.onOpenMenuChange(null);
        props.onReturnFocus();
      },
    })),
  ];

  return (
    <div className="cw-filters" role="toolbar" aria-label="Hub filters">
      <DropdownMenu
        label={HUB_STATUS_LABELS[props.statusFilter]}
        isSet={statusActive}
        open={props.openMenu === "status"}
        menuAriaLabel="Filter hubs by status"
        triggerDataAttrs={{
          "data-filter": "hub-status",
          "data-active": statusActive ? "" : undefined,
        }}
        preventMouseSteal
        items={statusItems}
        onToggle={() =>
          props.onOpenMenuChange(props.openMenu === "status" ? null : "status")
        }
        onDismiss={dismiss}
      />
      {showKindMenu && (
        <DropdownMenu
          label={props.selectedKind ?? "All types"}
          isSet={kindActive}
          open={props.openMenu === "kind"}
          menuAriaLabel="Filter hubs by type"
          triggerDataAttrs={{
            "data-filter": "hub-kind",
            "data-active": kindActive ? "" : undefined,
          }}
          preventMouseSteal
          items={kindItems}
          onToggle={() =>
            props.onOpenMenuChange(props.openMenu === "kind" ? null : "kind")
          }
          onDismiss={dismiss}
        />
      )}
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
