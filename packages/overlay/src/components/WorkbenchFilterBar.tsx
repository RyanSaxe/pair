/**
 * Compact generic filter dropdown bar (Scope / Revision / Kinds) for the Split
 * Command Workbench. Driven purely by generic primitives (`artifactId`,
 * `knownNamespaces`, `snapshots`, and dynamic `item.typeLabel` counts), with
 * optional host display labels (`scopeLabel`, `revisionLabel`).
 */
import type { ReactElement, RefObject } from "react";
import { useCallback, useMemo, useRef, useState } from "react";
import { Check, ChevronDown } from "lucide-react";
import { useMenuDismiss } from "../hooks/useCommandSheetData.ts";
import type { WorkbenchItem } from "../hooks/workbenchTypes.ts";
import {
  collectAvailableRevisions,
  collectKindCounts,
  filterItemsByScopeAndRevision,
  filterWorkbenchItems,
  pluralizeKind,
  type KindCountOption,
} from "../state/workbenchFilters.ts";

export interface WorkbenchFilterController {
  readonly localOnly: boolean;
  readonly selectedKinds: readonly string[];
  readonly revisionFilter: number | null;
  readonly availableRevisions: readonly number[];
  readonly kindCounts: readonly KindCountOption[];
  readonly totalScopedCount: number;
  readonly filteredItems: readonly WorkbenchItem[];
  readonly hasActiveFilters: boolean;
  readonly setLocalOnly: (next: boolean) => void;
  readonly setRevisionFilter: (rev: number | null) => void;
  readonly toggleKind: (label: string | null) => void;
  readonly clearFilters: () => void;
}

function selectRevisionSourceItems(
  items: readonly WorkbenchItem[],
  allItems: readonly WorkbenchItem[] | undefined,
  activeNamespace: string | null | undefined,
): readonly WorkbenchItem[] {
  if (!allItems) return items;
  if (!activeNamespace) return allItems;
  const lower = activeNamespace.toLowerCase();
  return allItems.filter((item) => item.namespace.toLowerCase() === lower);
}

export function useWorkbenchFilters(options: {
  readonly items: readonly WorkbenchItem[];
  readonly allItems?: readonly WorkbenchItem[];
  readonly activeNamespace?: string | null;
  readonly artifactId: string;
  readonly revisionLabel?: string;
}): WorkbenchFilterController {
  const { items, allItems, activeNamespace, artifactId, revisionLabel } =
    options;
  const [localOnly, setLocalOnly] = useState(false);
  const [selectedKinds, setSelectedKinds] = useState<string[]>([]);
  const [revisionFilter, setRevisionFilter] = useState<number | null>(null);

  const availableRevisions = useMemo(
    () =>
      collectAvailableRevisions(
        selectRevisionSourceItems(items, allItems, activeNamespace),
        { artifactId, revisionLabel },
      ),
    [items, allItems, activeNamespace, artifactId, revisionLabel],
  );
  const activeRevisionFilter =
    revisionFilter !== null && availableRevisions.includes(revisionFilter)
      ? revisionFilter
      : null;

  const scopedItems = useMemo(
    () =>
      filterItemsByScopeAndRevision(
        items,
        { localOnly, revisionFilter: activeRevisionFilter, revisionLabel },
        artifactId,
      ),
    [items, localOnly, activeRevisionFilter, artifactId, revisionLabel],
  );

  const kindCounts = useMemo(
    () => collectKindCounts(scopedItems),
    [scopedItems],
  );

  const filteredItems = useMemo(
    () =>
      filterWorkbenchItems(
        items,
        {
          localOnly,
          selectedKinds,
          revisionFilter: activeRevisionFilter,
          revisionLabel,
        },
        artifactId,
      ),
    [
      items,
      localOnly,
      selectedKinds,
      activeRevisionFilter,
      artifactId,
      revisionLabel,
    ],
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
    setRevisionFilter(null);
  }, []);

  return {
    localOnly,
    selectedKinds,
    revisionFilter: activeRevisionFilter,
    availableRevisions,
    kindCounts,
    totalScopedCount: scopedItems.length,
    filteredItems,
    hasActiveFilters:
      localOnly || selectedKinds.length > 0 || activeRevisionFilter !== null,
    setLocalOnly,
    setRevisionFilter,
    toggleKind,
    clearFilters,
  };
}

export type OpenFilterMenu = "scope" | "revision" | "kind" | null;

export interface WorkbenchFilterBarProps {
  readonly scopeLabel?: string;
  readonly revisionLabel?: string;
  readonly localOnly: boolean;
  readonly activeNamespace: string | null;
  readonly knownNamespaces: readonly string[];
  readonly availableRevisions: readonly number[];
  readonly currentRevision: number;
  readonly revisionFilter: number | null;
  readonly kindCounts: readonly KindCountOption[];
  readonly totalScopedCount: number;
  readonly selectedKinds: readonly string[];
  readonly openMenu: OpenFilterMenu;
  readonly onOpenMenuChange: (next: OpenFilterMenu) => void;
  readonly onSelectScope: (next: {
    localOnly: boolean;
    namespace: string | null;
  }) => void;
  readonly onSelectRevision: (rev: number | null) => void;
  readonly onToggleKind: (label: string | null) => void;
  readonly onReturnFocus?: () => void;
}

function formatScopeButtonLabel(opts: {
  localOnly: boolean;
  activeNamespace: string | null;
  scopeWord: string;
}): string {
  if (opts.localOnly) return `This ${opts.scopeWord}`;
  if (opts.activeNamespace) return `in:${opts.activeNamespace}`;
  return "All scopes";
}

function formatRevisionButtonLabel(
  revisionFilter: number | null,
  currentRevision: number,
  revWord: string,
): string {
  const cap = revWord.charAt(0).toUpperCase() + revWord.slice(1);
  if (revisionFilter === null) return `All ${revWord}s`;
  if (revisionFilter === currentRevision) return `Latest ${revWord}`;
  return `${cap} ${revisionFilter}`;
}

function formatKindsButtonLabel(selectedKinds: readonly string[]): string {
  if (selectedKinds.length === 0) return "All kinds";
  if (selectedKinds.length === 1) {
    const only = selectedKinds[0];
    return only ? pluralizeKind(only) : "All kinds";
  }
  return `${selectedKinds.length} kinds`;
}

function ScopeDropdown(props: {
  readonly open: boolean;
  readonly anchorRef?: RefObject<HTMLDivElement | null>;
  readonly label: string;
  readonly isSet: boolean;
  readonly scopeWord: string;
  readonly localOnly: boolean;
  readonly activeNamespace: string | null;
  readonly knownNamespaces: readonly string[];
  readonly onToggle: () => void;
  readonly onSelect: (next: {
    localOnly: boolean;
    namespace: string | null;
  }) => void;
}): ReactElement {
  return (
    <div ref={props.anchorRef} className="cw-fanchor">
      <button
        type="button"
        className={props.isSet ? "cw-fbtn is-set" : "cw-fbtn"}
        data-filter-menu="scope"
        aria-expanded={props.open}
        aria-haspopup="menu"
        onClick={props.onToggle}
      >
        <span>{props.label}</span>
        <ChevronDown size={12} className="cw-fchev" aria-hidden="true" />
      </button>
      {props.open && (
        <div className="cw-fmenu" role="menu" aria-label="Scope filter">
          <button
            type="button"
            role="menuitemradio"
            aria-checked={!props.localOnly && !props.activeNamespace}
            className="cw-fm-row"
            data-selected={
              !props.localOnly && !props.activeNamespace ? "" : undefined
            }
            onClick={() =>
              props.onSelect({ localOnly: false, namespace: null })
            }
          >
            <span className="cw-fm-lbl">
              <Check size={12} className="cw-fm-chk" aria-hidden="true" />
              <span>All scopes</span>
            </span>
          </button>
          <button
            type="button"
            role="menuitemradio"
            aria-checked={props.localOnly}
            className="cw-fm-row"
            data-selected={props.localOnly ? "" : undefined}
            onClick={() => props.onSelect({ localOnly: true, namespace: null })}
          >
            <span className="cw-fm-lbl">
              <Check size={12} className="cw-fm-chk" aria-hidden="true" />
              <span>This {props.scopeWord}</span>
            </span>
          </button>
          {props.knownNamespaces.length > 0 && <div className="cw-fm-sep" />}
          {props.knownNamespaces.map((ns) => {
            const on = !props.localOnly && props.activeNamespace === ns;
            return (
              <button
                key={ns}
                type="button"
                role="menuitemradio"
                aria-checked={on}
                className="cw-fm-row"
                data-selected={on ? "" : undefined}
                onClick={() =>
                  props.onSelect({ localOnly: false, namespace: ns })
                }
              >
                <span className="cw-fm-lbl">
                  <Check size={12} className="cw-fm-chk" aria-hidden="true" />
                  <span>{ns}</span>
                </span>
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}

function RevisionDropdown(props: {
  readonly open: boolean;
  readonly anchorRef?: RefObject<HTMLDivElement | null>;
  readonly label: string;
  readonly isSet: boolean;
  readonly revWord: string;
  readonly currentRevision: number;
  readonly revisionFilter: number | null;
  readonly availableRevisions: readonly number[];
  readonly onToggle: () => void;
  readonly onSelect: (rev: number | null) => void;
}): ReactElement {
  const cap = props.revWord.charAt(0).toUpperCase() + props.revWord.slice(1);
  return (
    <div ref={props.anchorRef} className="cw-fanchor">
      <button
        type="button"
        className={props.isSet ? "cw-fbtn is-set" : "cw-fbtn"}
        data-filter-menu="revision"
        aria-expanded={props.open}
        aria-haspopup="menu"
        onClick={props.onToggle}
      >
        <span>{props.label}</span>
        <ChevronDown size={12} className="cw-fchev" aria-hidden="true" />
      </button>
      {props.open && (
        <div className="cw-fmenu" role="menu" aria-label="Revision filter">
          <button
            type="button"
            role="menuitemradio"
            aria-checked={props.revisionFilter === null}
            className="cw-fm-row"
            data-selected={props.revisionFilter === null ? "" : undefined}
            onClick={() => props.onSelect(null)}
          >
            <span className="cw-fm-lbl">
              <Check size={12} className="cw-fm-chk" aria-hidden="true" />
              <span>All {props.revWord}s</span>
            </span>
          </button>
          <div className="cw-fm-sep" />
          {props.availableRevisions.map((rev) => {
            const on = props.revisionFilter === rev;
            const title =
              rev === props.currentRevision
                ? `Latest (${cap} ${rev})`
                : `${cap} ${rev}`;
            return (
              <button
                key={rev}
                type="button"
                role="menuitemradio"
                aria-checked={on}
                className="cw-fm-row"
                data-selected={on ? "" : undefined}
                onClick={() => props.onSelect(rev)}
              >
                <span className="cw-fm-lbl">
                  <Check size={12} className="cw-fm-chk" aria-hidden="true" />
                  <span>{title}</span>
                </span>
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}

function handleMenuArrowKey(ev: React.KeyboardEvent<HTMLDivElement>): void {
  if (ev.key !== "ArrowDown" && ev.key !== "ArrowUp") return;
  ev.preventDefault();
  ev.stopPropagation();
  const items = Array.from(
    ev.currentTarget.querySelectorAll<HTMLButtonElement>("button.cw-fm-row"),
  );
  if (items.length === 0) return;
  const root = ev.currentTarget.getRootNode();
  const active =
    root instanceof ShadowRoot ? root.activeElement : document.activeElement;
  const cur = active instanceof HTMLButtonElement ? items.indexOf(active) : -1;
  const delta = ev.key === "ArrowDown" ? 1 : -1;
  let next: number;
  if (cur < 0) {
    next = delta > 0 ? 0 : items.length - 1;
  } else {
    next = (cur + delta + items.length) % items.length;
  }
  items[next]?.focus();
}

function KindsDropdown(props: {
  readonly open: boolean;
  readonly anchorRef?: RefObject<HTMLDivElement | null>;
  readonly label: string;
  readonly isSet: boolean;
  readonly kindCounts: readonly KindCountOption[];
  readonly totalScopedCount: number;
  readonly selectedKinds: readonly string[];
  readonly onToggle: () => void;
  readonly onToggleKind: (label: string | null) => void;
}): ReactElement {
  const selectedSet = new Set(props.selectedKinds);
  return (
    <div ref={props.anchorRef} className="cw-fanchor">
      <button
        type="button"
        className={props.isSet ? "cw-fbtn is-set" : "cw-fbtn"}
        data-filter-menu="kind"
        aria-expanded={props.open}
        aria-haspopup="menu"
        onClick={props.onToggle}
      >
        <span>{props.label}</span>
        <ChevronDown size={12} className="cw-fchev" aria-hidden="true" />
      </button>
      {props.open && (
        <div
          className="cw-fmenu"
          role="menu"
          tabIndex={-1}
          aria-label="Kind filter"
          onKeyDown={handleMenuArrowKey}
        >
          <button
            type="button"
            role="menuitemcheckbox"
            aria-checked={selectedSet.size === 0}
            className="cw-fm-row"
            data-selected={selectedSet.size === 0 ? "" : undefined}
            onClick={() => props.onToggleKind(null)}
          >
            <span className="cw-fm-lbl">
              <Check size={12} className="cw-fm-chk" aria-hidden="true" />
              <span>All kinds</span>
            </span>
            <b>{props.totalScopedCount}</b>
          </button>
          {props.kindCounts.length > 0 && <div className="cw-fm-sep" />}
          {props.kindCounts.map((opt) => {
            const on = selectedSet.has(opt.label);
            return (
              <button
                key={opt.label}
                type="button"
                role="menuitemcheckbox"
                aria-checked={on}
                className="cw-fm-row"
                data-selected={on ? "" : undefined}
                onClick={() => props.onToggleKind(opt.label)}
              >
                <span className="cw-fm-lbl">
                  <Check size={12} className="cw-fm-chk" aria-hidden="true" />
                  <span>{opt.plural}</span>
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

export function WorkbenchFilterBar(
  props: WorkbenchFilterBarProps,
): ReactElement {
  const { openMenu, onOpenMenuChange, onReturnFocus } = props;
  const activeAnchorRef = useRef<HTMLDivElement | null>(null);
  const dismissMenu = useCallback(
    (viaKeyboard: boolean): void => {
      onOpenMenuChange(null);
      if (viaKeyboard) onReturnFocus?.();
    },
    [onOpenMenuChange, onReturnFocus],
  );
  useMenuDismiss(openMenu !== null, activeAnchorRef, dismissMenu);

  const scopeWord = props.scopeLabel?.trim() || "page";
  const revWord = props.revisionLabel?.trim() || "rev";
  const showRevision = props.availableRevisions.length > 1;
  const scopeSet = props.localOnly || props.activeNamespace !== null;

  return (
    <div className="cw-filters" role="toolbar" aria-label="Filters">
      <ScopeDropdown
        open={openMenu === "scope"}
        anchorRef={openMenu === "scope" ? activeAnchorRef : undefined}
        label={formatScopeButtonLabel({
          localOnly: props.localOnly,
          activeNamespace: props.activeNamespace,
          scopeWord,
        })}
        isSet={scopeSet}
        scopeWord={scopeWord}
        localOnly={props.localOnly}
        activeNamespace={props.activeNamespace}
        knownNamespaces={props.knownNamespaces}
        onToggle={() => onOpenMenuChange(openMenu === "scope" ? null : "scope")}
        onSelect={(next) => {
          props.onSelectScope(next);
          onOpenMenuChange(null);
        }}
      />
      {showRevision && (
        <RevisionDropdown
          open={openMenu === "revision"}
          anchorRef={openMenu === "revision" ? activeAnchorRef : undefined}
          label={formatRevisionButtonLabel(
            props.revisionFilter,
            props.currentRevision,
            revWord,
          )}
          isSet={props.revisionFilter !== null}
          revWord={revWord}
          currentRevision={props.currentRevision}
          revisionFilter={props.revisionFilter}
          availableRevisions={props.availableRevisions}
          onToggle={() =>
            onOpenMenuChange(openMenu === "revision" ? null : "revision")
          }
          onSelect={(rev) => {
            props.onSelectRevision(rev);
            onOpenMenuChange(null);
          }}
        />
      )}
      <KindsDropdown
        open={openMenu === "kind"}
        anchorRef={openMenu === "kind" ? activeAnchorRef : undefined}
        label={formatKindsButtonLabel(props.selectedKinds)}
        isSet={props.selectedKinds.length > 0}
        kindCounts={props.kindCounts}
        totalScopedCount={props.totalScopedCount}
        selectedKinds={props.selectedKinds}
        onToggle={() => onOpenMenuChange(openMenu === "kind" ? null : "kind")}
        onToggleKind={props.onToggleKind}
      />
    </div>
  );
}
