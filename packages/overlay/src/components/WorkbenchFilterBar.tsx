/**
 * Compact generic filter dropdown bar (Scope / Revision / Kinds) for the Split
 * Command Workbench. Driven purely by generic primitives (`artifactId`,
 * `knownNamespaces`, `snapshots`, and dynamic `item.typeLabel` counts), with
 * optional host display labels (`scopeLabel`, `revisionLabel`).
 */
import type { ReactElement } from "react";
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

export function useWorkbenchFilters(options: {
  readonly items: readonly WorkbenchItem[];
  readonly artifactId: string;
}): WorkbenchFilterController {
  const { items, artifactId } = options;
  const [localOnly, setLocalOnly] = useState(false);
  const [selectedKinds, setSelectedKinds] = useState<string[]>([]);
  const [revisionFilter, setRevisionFilter] = useState<number | null>(null);

  const availableRevisions = useMemo(
    () => collectAvailableRevisions(items),
    [items],
  );
  const activeRevisionFilter =
    revisionFilter !== null && availableRevisions.includes(revisionFilter)
      ? revisionFilter
      : null;

  const scopedItems = useMemo(
    () =>
      filterItemsByScopeAndRevision(
        items,
        { localOnly, revisionFilter: activeRevisionFilter },
        artifactId,
      ),
    [items, localOnly, activeRevisionFilter, artifactId],
  );

  const kindCounts = useMemo(
    () => collectKindCounts(scopedItems),
    [scopedItems],
  );

  const filteredItems = useMemo(
    () =>
      filterWorkbenchItems(
        items,
        { localOnly, selectedKinds, revisionFilter: activeRevisionFilter },
        artifactId,
      ),
    [items, localOnly, selectedKinds, activeRevisionFilter, artifactId],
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
  readonly dismissSeq?: number;
  readonly onSelectScope: (next: {
    localOnly: boolean;
    namespace: string | null;
  }) => void;
  readonly onSelectRevision: (rev: number | null) => void;
  readonly onToggleKind: (label: string | null) => void;
}

type OpenMenu = "scope" | "revision" | "kind" | null;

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
    <div className="cw-fanchor">
      <button
        type="button"
        className={props.isSet ? "cw-fbtn is-set" : "cw-fbtn"}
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
    <div className="cw-fanchor">
      <button
        type="button"
        className={props.isSet ? "cw-fbtn is-set" : "cw-fbtn"}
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

function KindsDropdown(props: {
  readonly open: boolean;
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
    <div className="cw-fanchor">
      <button
        type="button"
        className={props.isSet ? "cw-fbtn is-set" : "cw-fbtn"}
        aria-expanded={props.open}
        aria-haspopup="menu"
        onClick={props.onToggle}
      >
        <span>{props.label}</span>
        <ChevronDown size={12} className="cw-fchev" aria-hidden="true" />
      </button>
      {props.open && (
        <div className="cw-fmenu" role="menu" aria-label="Kind filter">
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
  const [menuState, setMenuState] = useState<{
    menu: OpenMenu;
    seq: number | undefined;
  }>({ menu: null, seq: props.dismissSeq });
  const openMenu = menuState.seq === props.dismissSeq ? menuState.menu : null;
  const setOpenMenu = (
    next: OpenMenu | ((prev: OpenMenu) => OpenMenu),
  ): void => {
    setMenuState((prev) => {
      const current = prev.seq === props.dismissSeq ? prev.menu : null;
      const resolved = typeof next === "function" ? next(current) : next;
      return { menu: resolved, seq: props.dismissSeq };
    });
  };
  const barRef = useRef<HTMLDivElement | null>(null);
  useMenuDismiss(openMenu !== null, barRef, () => setOpenMenu(null));

  const scopeWord = props.scopeLabel?.trim() || "page";
  const revWord = props.revisionLabel?.trim() || "rev";
  const showRevision = props.availableRevisions.length > 1;
  const scopeSet = props.localOnly || props.activeNamespace !== null;

  return (
    <div
      ref={barRef}
      className="cw-filters"
      role="toolbar"
      aria-label="Filters"
    >
      <ScopeDropdown
        open={openMenu === "scope"}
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
        onToggle={() => setOpenMenu((m) => (m === "scope" ? null : "scope"))}
        onSelect={(next) => {
          props.onSelectScope(next);
          setOpenMenu(null);
        }}
      />
      {showRevision && (
        <RevisionDropdown
          open={openMenu === "revision"}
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
            setOpenMenu((m) => (m === "revision" ? null : "revision"))
          }
          onSelect={(rev) => {
            props.onSelectRevision(rev);
            setOpenMenu(null);
          }}
        />
      )}
      <KindsDropdown
        open={openMenu === "kind"}
        label={formatKindsButtonLabel(props.selectedKinds)}
        isSet={props.selectedKinds.length > 0}
        kindCounts={props.kindCounts}
        totalScopedCount={props.totalScopedCount}
        selectedKinds={props.selectedKinds}
        onToggle={() => setOpenMenu((m) => (m === "kind" ? null : "kind"))}
        onToggleKind={props.onToggleKind}
      />
    </div>
  );
}
