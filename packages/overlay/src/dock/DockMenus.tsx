/**
 * Pure Dock floating menus: anchored `…` overflow action menu and dock-aware
 * mobile selection pill. Zero `useEffect` / `useLayoutEffect` (all DOM
 * measurement and dismissal listeners live in `hooks/useDockLifecycle.ts`).
 */
import type {
  CSSProperties,
  PointerEvent as ReactPointerEvent,
  ReactElement,
  RefObject,
} from "react";
import { useRef } from "react";
import { MessageSquare, Sparkles, X } from "lucide-react";
import { useOverflowMenuLifecycle } from "../hooks/useDockLifecycle.ts";
import { useVisualViewport } from "../viewport.ts";
import { computeDockSelectionPillPlacement } from "./dockAnchor.ts";
import {
  computeOverflowMenuPosition,
  dockEdgeMargin,
  edgeOfSlot,
  formatShortcutBadge,
  type DockCoord,
  type DockSize,
  type DockSlot,
  type SafeInsets,
} from "./dockGeometry.ts";
import type { DockOverflowItem } from "./dockItems.tsx";

export function DockOverflowMenu(props: {
  readonly items: readonly DockOverflowItem[];
  readonly slot: DockSlot;
  readonly coord: DockCoord;
  readonly size: DockSize;
  readonly safe: SafeInsets;
  readonly triggerRef: RefObject<HTMLButtonElement | null>;
  readonly onClose: () => void;
}): ReactElement {
  const menuRef = useRef<HTMLDivElement | null>(null);
  const measured = useOverflowMenuLifecycle({
    menuRef,
    triggerRef: props.triggerRef,
    itemCount: props.items.length,
    onClose: props.onClose,
  });
  const pos = computeOverflowMenuPosition({
    slot: props.slot,
    coord: props.coord,
    dockSize: props.size,
    menuSize: { w: measured.menuW, h: measured.menuH },
    viewport: { w: measured.vw, h: measured.vh },
    safe: props.safe,
    edge: dockEdgeMargin(measured.vw),
    triggerTop: measured.triggerTop,
  });
  const style: CSSProperties = {};
  if (typeof pos.left === "number") style.left = `${pos.left}px`;
  if (typeof pos.right === "number") style.right = `${pos.right}px`;
  if (typeof pos.top === "number") style.top = `${pos.top}px`;
  if (typeof pos.bottom === "number") style.bottom = `${pos.bottom}px`;

  return (
    <div
      ref={menuRef}
      className="dock-overflow-menu ink"
      data-side={edgeOfSlot(props.slot)}
      role="menu"
      aria-label="More dock actions"
      style={style}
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
          {item.badge && (
            <span className="dock-overflow-badge" aria-hidden="true">
              {item.badge}
            </span>
          )}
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

function preventMousePointerDown(
  event: ReactPointerEvent<HTMLButtonElement>,
): void {
  if (event.pointerType === "mouse") event.preventDefault();
}

export function DockSelectionPill(props: {
  readonly slot: DockSlot;
  readonly folded: boolean;
  readonly coord: DockCoord;
  readonly size: DockSize;
  readonly safe: SafeInsets;
  readonly readOnlyNotes?: boolean;
  readonly onChoose: (mode: "note" | "ask") => void;
  readonly onCancel?: () => void;
}): ReactElement {
  const vp = useVisualViewport();
  const { style, direction } = computeDockSelectionPillPlacement({
    slot: props.slot,
    folded: props.folded,
    coord: props.coord,
    size: props.size,
    safe: props.safe,
    viewportWidth: vp.width,
    viewportHeight: vp.height,
    keyboardOpen: vp.keyboardOpen,
    kb: vp.kb,
  });

  return (
    <div
      className="sel-dock-pill ink"
      role="toolbar"
      aria-label="Annotate selection"
      data-direction={direction}
      style={style}
    >
      {!props.readOnlyNotes && (
        <>
          <button
            type="button"
            className="sel-dock-btn"
            data-act="sel-note"
            onPointerDown={preventMousePointerDown}
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => props.onChoose("note")}
          >
            <span className="ic">
              <MessageSquare size={14} />
            </span>
            <span className="lb">Note</span>
          </button>
          <span className="sel-dock-sep" aria-hidden="true" />
        </>
      )}
      <button
        type="button"
        className="sel-dock-btn"
        data-act="sel-ask"
        onPointerDown={preventMousePointerDown}
        onMouseDown={(e) => e.preventDefault()}
        onClick={() => props.onChoose("ask")}
      >
        <span className="ic">
          <Sparkles size={14} />
        </span>
        <span className="lb">Ask</span>
      </button>
      <span className="sel-dock-sep" aria-hidden="true" />
      <button
        type="button"
        className="sel-dock-x"
        aria-label="Clear selection"
        onPointerDown={preventMousePointerDown}
        onMouseDown={(e) => e.preventDefault()}
        onClick={props.onCancel}
      >
        <X size={15} />
      </button>
    </div>
  );
}
