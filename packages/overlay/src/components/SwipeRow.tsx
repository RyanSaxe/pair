import { type ReactElement, type ReactNode, useRef } from "react";
import { closeOpenSwipeRow, useSwipeRow } from "../hooks/useSwipeRow.ts";
import { useVisualViewportSelect } from "../viewport.ts";

export type SwipeActionTone = "accent" | "ok" | "warn" | "neutral" | "danger";

export interface SwipeActionItem {
  readonly key: string;
  readonly label: string;
  readonly ariaLabel?: string;
  readonly tone: SwipeActionTone;
  readonly icon: ReactElement;
  readonly disabled?: boolean;
  readonly onAction: () => void;
}

export interface SwipeRowProps {
  readonly rowId: string;
  readonly className?: string;
  readonly layout?: "stack" | "inline";
  readonly actions: readonly SwipeActionItem[];
  readonly onFullSwipe?: () => void;
  readonly hoverActions?: ReactNode;
  readonly dataAttrs?: Readonly<Record<string, string | undefined>>;
  readonly children: ReactNode;
}

function estimateTrayWidth(count: number, layout: "stack" | "inline"): number {
  if (count <= 0) return 0;
  if (layout === "inline") return count * 92 + 16;
  const itemW = count === 1 ? 86 : 78;
  return count * itemW + (count - 1) * 6 + 16;
}

export interface HoverActionButtonProps {
  readonly label: string;
  readonly tip?: string;
  readonly icon: ReactElement;
  readonly danger?: boolean;
  readonly disabled?: boolean;
  readonly preventFocusSteal?: boolean;
  readonly onClick: () => void;
}

export function HoverActionButton(props: HoverActionButtonProps): ReactElement {
  return (
    <button
      type="button"
      className={props.danger ? "ov-hover-btn is-danger" : "ov-hover-btn"}
      tabIndex={-1}
      disabled={props.disabled}
      aria-label={props.label}
      data-tip={props.tip ?? props.label}
      onMouseDown={
        props.preventFocusSteal ? (ev) => ev.preventDefault() : undefined
      }
      onClick={(ev) => {
        ev.stopPropagation();
        props.onClick();
      }}
    >
      {props.icon}
    </button>
  );
}

export function SwipeRow(props: SwipeRowProps): ReactElement {
  const {
    rowId,
    className,
    layout = "stack",
    actions,
    onFullSwipe,
    hoverActions,
    dataAttrs,
    children,
  } = props;
  const touchOrNarrow = useVisualViewportSelect((s) => s.coarse || s.narrow);
  const swipeEnabled = touchOrNarrow && actions.length > 0;
  const rowRef = useRef<HTMLDivElement | null>(null);
  const fgRef = useRef<HTMLDivElement | null>(null);
  const trayRef = useRef<HTMLDivElement | null>(null);

  const { isOpen } = useSwipeRow({
    rowId,
    enabled: swipeEnabled,
    fallbackTrayWidth: estimateTrayWidth(actions.length, layout),
    onFullSwipe,
    rowRef,
    fgRef,
    trayRef,
  });

  const rootClass = className ? `ov-swipe-row ${className}` : "ov-swipe-row";

  return (
    <div
      ref={rowRef}
      className={rootClass}
      data-layout={layout}
      data-swipe-enabled={swipeEnabled ? "true" : undefined}
      {...dataAttrs}
    >
      {swipeEnabled && (
        <div
          ref={trayRef}
          className="ov-swipe-tray"
          aria-hidden={!isOpen || undefined}
          inert={!isOpen || undefined}
        >
          {actions.map((action) => (
            <button
              key={action.key}
              type="button"
              className="ov-swipe-act"
              data-tone={action.tone}
              disabled={action.disabled}
              tabIndex={isOpen ? 0 : -1}
              aria-label={action.ariaLabel ?? action.label}
              onClick={(ev) => {
                ev.stopPropagation();
                closeOpenSwipeRow();
                action.onAction();
              }}
            >
              <span className="ov-swipe-act-ic" aria-hidden="true">
                {action.icon}
              </span>
              <span className="ov-swipe-act-lb">{action.label}</span>
            </button>
          ))}
        </div>
      )}
      <div ref={fgRef} className="ov-swipe-fg">
        {children}
      </div>
      {hoverActions && (
        <div className="ov-hover-actions" aria-label="Quick actions">
          {hoverActions}
        </div>
      )}
    </div>
  );
}
