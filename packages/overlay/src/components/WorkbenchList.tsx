/**
 * 280px left list column of the Split Command Workbench on `--card`:
 * plain view selector (`Inbox 3 ▾` / `Everything ▾`) and ultra-clean 34px
 * single-line rows with monochrome 14px type icon, truncated title, and one
 * 5px `--accent` dot on unread rows.
 */
import type { ReactElement } from "react";
import { useEffect, useRef } from "react";
import { Check, FileText, MessageSquare, StickyNote } from "lucide-react";
import { useMenuDismiss } from "../hooks/useCommandSheetData.ts";
import type { WorkbenchItem, WorkbenchView } from "../hooks/workbenchTypes.ts";

export interface WorkbenchListProps {
  readonly items: readonly WorkbenchItem[];
  readonly selectedKey: string | null;
  readonly view: WorkbenchView;
  readonly effectiveView: WorkbenchView;
  readonly isSearching: boolean;
  readonly unknownNamespace: string | null;
  readonly inboxCount: number;
  readonly viewMenuOpen: boolean;
  readonly onToggleViewMenu: () => void;
  readonly onCloseViewMenu: () => void;
  readonly onChangeView: (next: WorkbenchView) => void;
  readonly onSelectItem: (item: WorkbenchItem, fromPointer: boolean) => void;
}

function RowTypeIcon(props: {
  readonly kind: WorkbenchItem["kind"];
}): ReactElement {
  if (props.kind === "page") return <FileText size={14} />;
  if (props.kind === "note") return <StickyNote size={14} />;
  return <MessageSquare size={14} />;
}

function resolveEmptyMessage(options: {
  unknownNamespace: string | null;
  isSearching: boolean;
  view: WorkbenchView;
}): string {
  if (options.unknownNamespace) {
    return `No namespace “${options.unknownNamespace}”.`;
  }
  if (options.isSearching) return "No matching items.";
  return options.view === "inbox" ? "Inbox is clear." : "Nothing here yet.";
}

export function WorkbenchList(props: WorkbenchListProps): ReactElement {
  const viewWrapRef = useRef<HTMLDivElement | null>(null);
  const listRef = useRef<HTMLDivElement | null>(null);

  useMenuDismiss(props.viewMenuOpen, viewWrapRef, () => {
    props.onCloseViewMenu();
  });

  useEffect(() => {
    const box = listRef.current;
    if (!box || !props.selectedKey) return;
    const active = box.querySelector('[aria-selected="true"]');
    if (active instanceof HTMLElement) {
      active.scrollIntoView({ block: "nearest" });
    }
  }, [props.selectedKey]);

  const label = props.effectiveView === "inbox" ? "Inbox" : "Everything";
  const showCount = props.effectiveView === "inbox" && props.inboxCount > 0;

  return (
    <nav className="cw-list" aria-label="Workbench list">
      <div ref={viewWrapRef} className="cw-view-wrap">
        <button
          type="button"
          className="cw-view"
          aria-haspopup="menu"
          aria-expanded={props.viewMenuOpen}
          onClick={props.onToggleViewMenu}
        >
          <span>{label}</span>
          {showCount && (
            <>
              {" "}
              <i>{props.inboxCount}</i>
            </>
          )}
          <span className="cw-caret" aria-hidden="true">
            ▾
          </span>
        </button>
        {props.viewMenuOpen && (
          <div className="cw-view-menu" role="menu" aria-label="Switch view">
            <button
              type="button"
              role="menuitemradio"
              aria-checked={props.view === "inbox"}
              className="cw-opt"
              onClick={() => props.onChangeView("inbox")}
            >
              <span className="cw-opt-label">
                Inbox
                {props.inboxCount > 0 && <i>{props.inboxCount}</i>}
              </span>
              {props.view === "inbox" && (
                <span className="ic" aria-hidden="true">
                  <Check size={13} />
                </span>
              )}
            </button>
            <button
              type="button"
              role="menuitemradio"
              aria-checked={props.view === "everything"}
              className="cw-opt"
              onClick={() => props.onChangeView("everything")}
            >
              <span className="cw-opt-label">Everything</span>
              {props.view === "everything" && (
                <span className="ic" aria-hidden="true">
                  <Check size={13} />
                </span>
              )}
            </button>
          </div>
        )}
      </div>

      {props.items.length > 0 ? (
        <div
          ref={listRef}
          role="tablist"
          aria-orientation="vertical"
          aria-label={label}
        >
          {props.items.map((item) => {
            const selected = item.key === props.selectedKey;
            return (
              <button
                key={item.key}
                type="button"
                role="tab"
                className="cw-row"
                aria-selected={selected}
                data-unread={item.unread ? "" : undefined}
                title={item.title}
                onClick={() => props.onSelectItem(item, true)}
              >
                <span className="ic" aria-hidden="true">
                  <RowTypeIcon kind={item.kind} />
                </span>
                <span className="cw-row-t">{item.title}</span>
              </button>
            );
          })}
        </div>
      ) : (
        <div className="cw-empty">
          {resolveEmptyMessage({
            unknownNamespace: props.unknownNamespace,
            isSearching: props.isSearching,
            view: props.effectiveView,
          })}
        </div>
      )}
    </nav>
  );
}
