/**
 * The expanded dock's row of icon, overflow, and Send buttons.
 */
import { Fragment, type ReactElement, type RefObject } from "react";
import { MoreHorizontal, Send } from "lucide-react";
import { formatSendBadgeCount } from "../store/reviewHelpers.ts";
import type { DockOverflowItem } from "./dockItems.tsx";

function DockIconButton(props: {
  readonly item: DockOverflowItem;
  readonly folded: boolean;
}): ReactElement {
  const { item, folded } = props;
  return (
    <button
      type="button"
      className={item.className}
      data-act={item.id}
      data-tip={item.tip}
      aria-label={item.ariaLabel}
      aria-pressed={item.ariaPressed}
      aria-expanded={item.ariaExpanded}
      onMouseDown={(event) => event.preventDefault()}
      onClick={item.onClick}
    >
      <span className="ic">
        {item.icon}
        {!folded && item.badge && (
          <span
            className="bell-cnt"
            data-wide={item.badge.length > 1 ? "true" : undefined}
          >
            {item.badge}
          </span>
        )}
      </span>
    </button>
  );
}

function DockSendButton(props: {
  readonly reviewCount: number;
  readonly folded: boolean;
  readonly readOnlyNotes?: boolean;
  readonly onOpenSend: () => void;
}): ReactElement {
  const readonly = props.readOnlyNotes === true;
  const badge = readonly ? undefined : formatSendBadgeCount(props.reviewCount);
  return (
    <button
      type="button"
      className={badge ? "pill primary has-drafts" : "pill primary"}
      data-act="send"
      data-tip={readonly ? "Read-only snapshot" : "Send · ⌘↵"}
      aria-label={
        badge ? `Send feedback (${props.reviewCount})` : "Send feedback"
      }
      disabled={readonly}
      onMouseDown={(event) => event.preventDefault()}
      onClick={props.onOpenSend}
    >
      <span className="ic">
        <Send size={15} />
      </span>
      {!props.folded && badge && (
        <span
          className="send-cnt"
          data-wide={badge.length > 1 ? "true" : undefined}
        >
          {badge}
        </span>
      )}
    </button>
  );
}

export function DockItemsStrip(props: {
  readonly folded: boolean;
  readonly visibleItems: readonly DockOverflowItem[];
  readonly hasOverflow: boolean;
  readonly showOverflowMenu: boolean;
  readonly overflowTriggerRef: RefObject<HTMLButtonElement | null>;
  readonly reviewCount: number;
  readonly readOnlyNotes?: boolean;
  readonly onToggleOverflow: () => void;
  readonly onOpenSend: () => void;
}): ReactElement {
  const startAndCore = props.visibleItems.filter((item) => item.slot !== "end");
  const endItems = props.visibleItems.filter((item) => item.slot === "end");
  return (
    <div
      className="dock-items ov-row"
      aria-hidden={props.folded || undefined}
      inert={props.folded || undefined}
    >
      <div className="dock-items-inner ov-row ov-min0 ov-gap-2">
        {startAndCore.map((item, idx) => {
          const prev = idx > 0 ? startAndCore[idx - 1] : undefined;
          const showSep = prev !== undefined && prev.group !== item.group;
          return (
            <Fragment key={item.id}>
              {showSep && (
                <span className="dock-group-sep ov-fixed" aria-hidden="true" />
              )}
              <DockIconButton item={item} folded={props.folded} />
            </Fragment>
          );
        })}
        {props.hasOverflow && (
          <button
            ref={props.overflowTriggerRef}
            type="button"
            className={
              props.showOverflowMenu
                ? "pill overflow-btn on"
                : "pill overflow-btn"
            }
            data-act="more"
            data-tip="More actions"
            aria-label="More dock actions"
            aria-haspopup="menu"
            aria-expanded={props.showOverflowMenu}
            onMouseDown={(event) => event.preventDefault()}
            onClick={props.onToggleOverflow}
          >
            <span className="ic">
              <MoreHorizontal size={16} />
            </span>
          </button>
        )}
        <span className="dock-sep" aria-hidden="true" />
        <DockSendButton
          reviewCount={props.reviewCount}
          folded={props.folded}
          readOnlyNotes={props.readOnlyNotes}
          onOpenSend={props.onOpenSend}
        />
        {endItems.map((item) => (
          <DockIconButton key={item.id} item={item} folded={props.folded} />
        ))}
      </div>
    </div>
  );
}
