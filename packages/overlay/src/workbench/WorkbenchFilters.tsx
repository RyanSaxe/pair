/** Filter toolbars: scope and kind for the lists, status and type for Hubs. */
import type { ReactElement } from "react";
import {
  DropdownMenu,
  type DropdownMenuOption,
  type DropdownMenuProps,
} from "../components/DropdownMenu.tsx";
import { markAllHubsSeen } from "./hubSeen.ts";
import { useWorkbenchContext } from "./useCommandSheet.ts";
import { pluralizeKind } from "./workbenchDerive.ts";
import type { OpenFilterMenu } from "./workbenchModel.ts";
import { keepSearchFocus } from "./workbenchNav.ts";
import type { WorkbenchState } from "./workbenchStore.ts";

function FilterMenu(
  props: Omit<DropdownMenuProps, "open" | "onToggle" | "onDismiss"> & {
    readonly menu: OpenFilterMenu;
  },
): ReactElement {
  const { menu, ...rest } = props;
  const { props: sheet, model, handlers } = useWorkbenchContext();
  const open = model.state.openFilterMenu === menu;
  return (
    <DropdownMenu
      {...rest}
      open={open}
      onToggle={() =>
        sheet.workbenchStore.patch({ openFilterMenu: open ? null : menu })
      }
      onDismiss={handlers.dismissFilterMenu}
    />
  );
}

function formatKindsLabel([first, ...others]: readonly string[]): string {
  if (!first) return "All kinds";
  return others.length === 0
    ? pluralizeKind(first)
    : `${others.length + 1} kinds`;
}

export function WorkbenchFilterBar(): ReactElement {
  const { props, model, handlers } = useWorkbenchContext();
  const { localOnly, selectedKinds } = model.state;
  const { knownNamespaces, parsedQuery, scopedCount, kindCounts } = model.data;
  const { activeNamespace } = parsedQuery;
  const localLabel = `This ${props.scopeLabel?.trim() || "page"}`;
  let scopeLabel = "All scopes";
  if (localOnly) scopeLabel = localLabel;
  else if (activeNamespace) scopeLabel = `in:${activeNamespace}`;

  const toggleKind = (label: string | null): void =>
    props.workbenchStore.dispatch({ type: "toggle_kind", label });
  const scopeItems: DropdownMenuOption[] = [
    {
      key: "__all__",
      label: "All scopes",
      selected: !localOnly && !activeNamespace,
      onSelect: () => handlers.selectScope(false, null),
    },
    {
      key: "__local__",
      label: localLabel,
      selected: localOnly,
      onSelect: () => handlers.selectScope(true, null),
    },
    ...knownNamespaces.map((ns, idx) => ({
      key: `ns:${ns}`,
      label: ns,
      selected: !localOnly && activeNamespace === ns,
      separatorBefore: idx === 0,
      onSelect: () => handlers.selectScope(false, ns),
    })),
  ];
  const kindItems: DropdownMenuOption[] = [
    {
      key: "__all_kinds__",
      label: "All kinds",
      role: "menuitemcheckbox",
      selected: selectedKinds.length === 0,
      count: scopedCount,
      onSelect: () => toggleKind(null),
    },
    ...kindCounts.map(({ label, count }, idx) => ({
      key: label,
      label: pluralizeKind(label),
      role: "menuitemcheckbox" as const,
      selected: selectedKinds.includes(label),
      count,
      separatorBefore: idx === 0,
      onSelect: () => toggleKind(label),
    })),
  ];

  return (
    <div
      className="cw-filters ov-row ov-min0 ov-gap-6"
      role="toolbar"
      aria-label="Filters"
    >
      <FilterMenu
        menu="scope"
        label={scopeLabel}
        isSet={localOnly || activeNamespace !== null}
        menuAriaLabel="Scope filter"
        triggerDataAttrs={{ "data-filter-menu": "scope" }}
        items={scopeItems}
      />
      <FilterMenu
        menu="kind"
        label={formatKindsLabel(selectedKinds)}
        isSet={selectedKinds.length > 0}
        menuAriaLabel="Kind filter"
        triggerDataAttrs={{ "data-filter-menu": "kind" }}
        items={kindItems}
      />
    </div>
  );
}

const HUB_STATUSES = [
  { status: "all", label: "All statuses" },
  { status: "live", label: "Live" },
  { status: "offline", label: "Offline" },
  { status: "archived", label: "Archived" },
] as const;

export function WorkbenchHubFilterBar(): ReactElement {
  const { props, model, handlers } = useWorkbenchContext();
  const { hubStatusFilter, hubSelectedKind } = model.state;
  const { statusCounts, kindCounts, unseenCount, all } = model.hubs;
  const statusActive = hubStatusFilter !== "all";
  const kindActive = hubSelectedKind !== null;
  const pick = (filter: Partial<WorkbenchState>) => (): void => {
    props.workbenchStore.patch(filter);
    handlers.dismissFilterMenu(true);
  };
  const statusItems = HUB_STATUSES.map(({ status, label }) => ({
    key: status,
    label,
    selected: hubStatusFilter === status,
    count: statusCounts[status],
    onSelect: pick({ hubStatusFilter: status }),
  }));
  const kindItems = [
    { label: "All types", count: statusCounts.all, kind: null },
    ...kindCounts.map((opt) => ({ ...opt, kind: opt.label })),
  ].map(({ label, count, kind }) => ({
    key: kind ?? "__all_types__",
    label,
    selected: hubSelectedKind === kind,
    count,
    onSelect: pick({ hubSelectedKind: kind }),
  }));

  return (
    <div
      className="cw-filters ov-row ov-min0 ov-gap-6"
      role="toolbar"
      aria-label="Hub filters"
    >
      <FilterMenu
        menu="status"
        label={statusItems.find((item) => item.selected)?.label ?? ""}
        isSet={statusActive}
        menuAriaLabel="Filter hubs by status"
        triggerDataAttrs={{
          "data-filter": "hub-status",
          "data-active": statusActive ? "" : undefined,
        }}
        preventMouseSteal
        items={statusItems}
      />
      {(kindCounts.length > 1 || kindActive) && (
        <FilterMenu
          menu="kind"
          label={hubSelectedKind ?? "All types"}
          isSet={kindActive}
          menuAriaLabel="Filter hubs by type"
          triggerDataAttrs={{
            "data-filter": "hub-kind",
            "data-active": kindActive ? "" : undefined,
          }}
          preventMouseSteal
          items={kindItems}
        />
      )}
      {unseenCount > 0 && (
        <button
          type="button"
          className="cw-hub-mark-seen ov-fixed ov-nowrap ov-fg-3"
          onMouseDown={keepSearchFocus}
          onClick={() => {
            markAllHubsSeen(all);
            handlers.dismissFilterMenu(true);
          }}
        >
          Mark seen
        </button>
      )}
    </div>
  );
}
