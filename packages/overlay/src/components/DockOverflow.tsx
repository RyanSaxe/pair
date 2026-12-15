/**
 * Priority-based dock icon partitioning and anchored `…` overflow popover menu
 * across desktop side rails and horizontal bars. Keeps high-frequency core
 * tools directly on the dock while placing lower-frequency actions in a crisp,
 * viewport-clamped menu with icons, active states, and shortcut badges.
 */
import type { CSSProperties, ReactElement, RefObject } from "react";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import {
  dockEdgeMargin,
  type DockCoord,
  type DockPlace,
  type SafeInsets,
} from "../hooks/useDockPosition.ts";
import {
  CORE_DOCK_VISIBLE_ICONS,
  DOCK_ICON_PRIORITIES,
  HIGH_PRIORITY_HOST_THRESHOLD,
  MAX_DOCK_VISIBLE_ICONS,
  computeDockVisibleLimit,
  computeOverflowMenuPosition,
  formatActionTip,
  formatShortcutBadge,
  partitionByPriority,
  type PriorityItem,
} from "../state/dockPriority.ts";

export {
  CORE_DOCK_VISIBLE_ICONS,
  DOCK_ICON_PRIORITIES,
  HIGH_PRIORITY_HOST_THRESHOLD,
  MAX_DOCK_VISIBLE_ICONS,
  computeDockVisibleLimit,
  computeOverflowMenuPosition,
  formatActionTip,
  formatShortcutBadge,
  partitionByPriority,
  type PriorityItem,
};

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
  readonly badge?: string;
  readonly icon: ReactElement;
  readonly onClick: () => void;
}

const DEFAULT_MENU_WIDTH_PX = 212;
const ESTIMATED_ITEM_HEIGHT_PX = 38;
const MENU_PADDING_PX = 10;

interface MenuMeasurement {
  readonly menuW: number;
  readonly menuH: number;
  readonly triggerTop: number | undefined;
  readonly vw: number;
  readonly vh: number;
}

function readMenuMeasurement(
  menuEl: HTMLDivElement | null,
  triggerEl: HTMLButtonElement | null,
  itemCount: number,
): MenuMeasurement {
  const menuRect = menuEl?.getBoundingClientRect();
  const triggerRect = triggerEl?.getBoundingClientRect();
  return {
    menuW:
      menuRect && menuRect.width > 0
        ? Math.round(menuRect.width)
        : DEFAULT_MENU_WIDTH_PX,
    menuH:
      menuRect && menuRect.height > 0
        ? Math.round(menuRect.height)
        : itemCount * ESTIMATED_ITEM_HEIGHT_PX + MENU_PADDING_PX,
    triggerTop:
      triggerRect && triggerRect.height > 0
        ? Math.round(triggerRect.top)
        : undefined,
    vw: window.innerWidth,
    vh: window.innerHeight,
  };
}

function sameMeasurement(a: MenuMeasurement, b: MenuMeasurement): boolean {
  return (
    a.menuW === b.menuW &&
    a.menuH === b.menuH &&
    a.triggerTop === b.triggerTop &&
    a.vw === b.vw &&
    a.vh === b.vh
  );
}

function overflowMenuStyle(input: {
  place: DockPlace;
  coord: DockCoord;
  size: { w: number; h: number };
  safe: SafeInsets;
  measured: MenuMeasurement;
}): CSSProperties {
  const pos = computeOverflowMenuPosition({
    place: input.place,
    coord: input.coord,
    dockSize: input.size,
    menuSize: { w: input.measured.menuW, h: input.measured.menuH },
    viewport: { w: input.measured.vw, h: input.measured.vh },
    safe: input.safe,
    edge: dockEdgeMargin(input.measured.vw),
    triggerTop: input.measured.triggerTop,
  });
  const style: CSSProperties = {};
  if (pos.left !== undefined) style.left = `${pos.left}px`;
  if (pos.right !== undefined) style.right = `${pos.right}px`;
  if (pos.top !== undefined) style.top = `${pos.top}px`;
  if (pos.bottom !== undefined) style.bottom = `${pos.bottom}px`;
  return style;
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
  const [measured, setMeasured] = useState<MenuMeasurement>(() => ({
    menuW: DEFAULT_MENU_WIDTH_PX,
    menuH: props.items.length * ESTIMATED_ITEM_HEIGHT_PX + MENU_PADDING_PX,
    triggerTop: undefined,
    vw: window.innerWidth,
    vh: window.innerHeight,
  }));

  useLayoutEffect(() => {
    const sync = (): void => {
      const next = readMenuMeasurement(
        menuRef.current,
        triggerRef.current,
        props.items.length,
      );
      setMeasured((prev) => (sameMeasurement(prev, next) ? prev : next));
    };
    sync();
    window.addEventListener("resize", sync, { passive: true });
    return (): void => {
      window.removeEventListener("resize", sync);
    };
  }, [props.items.length, triggerRef]);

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
        measured,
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
          onMouseDown={(event) => event.preventDefault()}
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
