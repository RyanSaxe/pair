/**
 * Priority-based mobile dock icon partitioning and anchored `…` overflow
 * popover menu for narrow viewports (<= 480px). Keeps the highest-priority
 * icon actions directly on the bar while collapsing lower-priority actions
 * into a crisp anchored menu with icons, active states, and shortcut badges.
 */
import type { CSSProperties, ReactElement, RefObject } from "react";
import { useEffect, useRef, useState } from "react";
import {
  dockEdgeMargin,
  dockSide,
  type DockCoord,
  type DockPlace,
  type SafeInsets,
} from "../hooks/useDockPosition.ts";
import {
  DOCK_ICON_PRIORITIES,
  MAX_MOBILE_DOCK_ICONS,
  MOBILE_OVERFLOW_MAX_WIDTH,
  formatActionTip,
  formatShortcutBadge,
  partitionByPriority,
  type PriorityItem,
} from "../state/dockPriority.ts";

export {
  DOCK_ICON_PRIORITIES,
  MAX_MOBILE_DOCK_ICONS,
  MOBILE_OVERFLOW_MAX_WIDTH,
  formatActionTip,
  formatShortcutBadge,
  partitionByPriority,
  type PriorityItem,
};

export function useNarrowViewport(
  maxWidth: number = MOBILE_OVERFLOW_MAX_WIDTH,
): boolean {
  const [narrow, setNarrow] = useState<boolean>(() =>
    typeof window === "undefined" ? false : window.innerWidth <= maxWidth,
  );

  useEffect(() => {
    if (typeof window === "undefined") return undefined;
    const sync = (): void => {
      setNarrow(window.innerWidth <= maxWidth);
    };
    sync();
    const mq =
      typeof window.matchMedia === "function"
        ? window.matchMedia(`(max-width: ${maxWidth}px)`)
        : null;
    mq?.addEventListener("change", sync);
    window.addEventListener("resize", sync, { passive: true });
    return (): void => {
      mq?.removeEventListener("change", sync);
      window.removeEventListener("resize", sync);
    };
  }, [maxWidth]);

  return narrow;
}

export interface DockOverflowItem {
  readonly id: string;
  readonly slot: "start" | "core" | "end";
  readonly priority: number;
  readonly label: string;
  readonly tip: string;
  readonly ariaLabel: string;
  readonly dataAct: string;
  readonly className: string;
  readonly active?: boolean;
  readonly ariaPressed?: boolean;
  readonly shortcut?: string;
  readonly icon: ReactElement;
  readonly onClick: () => void;
}

function horizontalBarAnchor(
  input: {
    place: DockPlace;
    coord: DockCoord;
    size: { w: number; h: number };
    safe: SafeInsets;
  },
  vw: number,
  edge: number,
): CSSProperties {
  if (input.place.endsWith("l")) {
    return { left: `${Math.max(edge + input.safe.left, input.coord.x)}px` };
  }
  if (input.place.endsWith("r")) {
    const right = Math.max(
      edge + input.safe.right,
      vw - (input.coord.x + input.size.w),
    );
    return { right: `${right}px` };
  }
  return { left: "50%", translate: "-50% 0" };
}

function overflowMenuStyle(input: {
  place: DockPlace;
  coord: DockCoord;
  size: { w: number; h: number };
  safe: SafeInsets;
}): CSSProperties {
  const vw = window.innerWidth;
  const vh = window.innerHeight;
  const edge = dockEdgeMargin(vw);
  const side = dockSide(input.place);
  if (side === "left") {
    return {
      left: `${input.coord.x + input.size.w + 8}px`,
      top: `${Math.max(edge + input.safe.top, input.coord.y)}px`,
    };
  }
  if (side === "right") {
    return {
      right: `${Math.max(edge + input.safe.right, vw - input.coord.x + 8)}px`,
      top: `${Math.max(edge + input.safe.top, input.coord.y)}px`,
    };
  }
  const horiz = horizontalBarAnchor(input, vw, edge);
  if (side === "top") {
    return { top: `${input.coord.y + input.size.h + 8}px`, ...horiz };
  }
  const bottom = Math.max(edge + input.safe.bottom, vh - input.coord.y + 8);
  return { bottom: `${bottom}px`, ...horiz };
}

export function DockOverflowMenu(props: {
  items: readonly DockOverflowItem[];
  place: DockPlace;
  coord: DockCoord;
  size: { w: number; h: number };
  safe: SafeInsets;
  triggerRef: RefObject<HTMLButtonElement | null>;
  onClose: () => void;
}): ReactElement {
  const { triggerRef, onClose } = props;
  const menuRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    const onPointerDown = (event: PointerEvent): void => {
      const path = event.composedPath();
      if (menuRef.current && path.includes(menuRef.current)) return;
      if (triggerRef.current && path.includes(triggerRef.current)) {
        return;
      }
      onClose();
    };
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      event.stopPropagation();
      event.stopImmediatePropagation();
      onClose();
      triggerRef.current?.focus({ preventScroll: true });
    };
    window.addEventListener("pointerdown", onPointerDown, true);
    window.addEventListener("keydown", onKeyDown, true);
    return (): void => {
      window.removeEventListener("pointerdown", onPointerDown, true);
      window.removeEventListener("keydown", onKeyDown, true);
    };
  }, [onClose, triggerRef]);

  return (
    <div
      ref={menuRef}
      className="dock-overflow-menu ink"
      role="menu"
      aria-label="More dock actions"
      style={overflowMenuStyle({
        place: props.place,
        coord: props.coord,
        size: props.size,
        safe: props.safe,
      })}
    >
      {props.items.map((item) => (
        <button
          key={item.id}
          type="button"
          role="menuitem"
          className={
            item.active ? "dock-overflow-item on" : "dock-overflow-item"
          }
          data-act={item.dataAct}
          onClick={() => {
            props.onClose();
            item.onClick();
          }}
        >
          <span className="ic" aria-hidden="true">
            {item.icon}
          </span>
          <span className="dock-overflow-label">{item.label}</span>
          {item.shortcut && (
            <kbd className="dock-overflow-kbd">
              {formatShortcutBadge(item.shortcut)}
            </kbd>
          )}
        </button>
      ))}
    </div>
  );
}
