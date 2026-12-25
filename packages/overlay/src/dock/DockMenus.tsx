/**
 * Pure floating pieces around the dock: the `…` overflow menu, the mobile
 * selection pill, and the drag landing preview. DOM measurement and dismissal
 * listeners live in `hooks/useDockLifecycle.ts`.
 */
import type {
  MouseEvent,
  PointerEvent as ReactPointerEvent,
  ReactElement,
  RefObject,
} from "react";
import { useRef } from "react";
import { MessageSquare, Sparkles, X } from "lucide-react";
import { useOverflowMenuLifecycle } from "../hooks/useDockLifecycle.ts";
import { useVisualViewport, type SafeInsets } from "../viewport.ts";
import {
  resolveDockEdgeFlushState,
  resolveDockPlacement,
  resolveDockTargetCoord,
  settledDockSize,
  type SettledExpandedSizes,
} from "./dockGeometry.ts";
import type { DockOverflowItem } from "./dockItems.tsx";
import type { DockDragSession } from "./dockMachine.ts";
import {
  computeOverflowMenuPosition,
  formatShortcutBadge,
} from "./dockPacking.ts";
import {
  dockEdgeMargin,
  edgeOfSlot,
  type DockCoord,
  type DockSize,
  type DockSlot,
} from "./dockSlots.ts";
import type { FrameSeamSnapshot } from "./frameSeam.ts";
import { computeDockSelectionPillPlacement } from "./selectionPlacement.ts";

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

  return (
    <div
      ref={menuRef}
      className="dock-overflow-menu ov-col ov-gap-2 ink"
      data-side={edgeOfSlot(props.slot)}
      role="menu"
      aria-label="More dock actions"
      style={pos}
    >
      {props.items.map((item) => (
        <button
          key={item.id}
          type="button"
          role="menuitem"
          className={`dock-overflow-item ov-row ov-block ov-fg${item.active ? " on" : ""}`}
          data-act={item.id}
          onMouseDown={(event) => event.preventDefault()}
          onClick={() => {
            props.onClose();
            item.onClick();
          }}
        >
          <span className="ic" aria-hidden="true">
            {item.icon}
          </span>
          <span className="ov-truncate ov-fill">{item.label}</span>
          {item.badge && (
            <span
              className="dock-overflow-badge ov-glyph ov-num"
              aria-hidden="true"
            >
              {item.badge}
            </span>
          )}
          {item.shortcut && (
            <kbd className="dock-overflow-kbd ov-fixed ov-fg-3">
              {formatShortcutBadge(item.shortcut)}
            </kbd>
          )}
        </button>
      ))}
    </div>
  );
}

const keepSelection = {
  onPointerDown: (event: ReactPointerEvent<HTMLButtonElement>): void => {
    if (event.pointerType === "mouse") event.preventDefault();
  },
  onMouseDown: (event: MouseEvent<HTMLButtonElement>): void =>
    event.preventDefault(),
};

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
    viewport: { w: vp.width, h: vp.height },
    kb: vp.keyboardOpen ? vp.kb : 0,
  });
  const choice = (
    mode: "note" | "ask",
    label: string,
    icon: ReactElement,
  ): ReactElement => (
    <>
      <button
        type="button"
        className="sel-dock-btn ov-inline ov-nowrap ov-fg ov-gap-6"
        data-act={`sel-${mode}`}
        {...keepSelection}
        onClick={() => props.onChoose(mode)}
      >
        <span className="ic">{icon}</span>
        <span className="lb">{label}</span>
      </button>
      <span className="sel-dock-sep ov-fixed" aria-hidden="true" />
    </>
  );

  return (
    <div
      className="sel-dock-pill ov-inline ov-gap-2 ink"
      role="toolbar"
      aria-label="Annotate selection"
      data-direction={direction}
      style={style}
    >
      {!props.readOnlyNotes &&
        choice("note", "Note", <MessageSquare size={14} />)}
      {choice("ask", "Ask", <Sparkles size={14} />)}
      <button
        type="button"
        className="sel-dock-x ov-glyph ov-fg-2"
        aria-label="Clear selection"
        {...keepSelection}
        onClick={props.onCancel}
      >
        <X size={15} />
      </button>
    </div>
  );
}

/** Outline of where the dock lands if the drag ends now. */
export function DockDragPreviewGhost(props: {
  readonly drag: DockDragSession;
  readonly seamSnapshot: FrameSeamSnapshot | null;
  readonly folded: boolean;
  readonly compact: boolean;
  readonly viewport: DockSize;
  readonly safe: SafeInsets;
  readonly settled: SettledExpandedSizes;
}): ReactElement | null {
  const { drag, folded, compact, seamSnapshot } = props;
  const seamEdge = seamSnapshot ? drag.previewSeamEdge : null;
  if (!drag.active || (!seamEdge && !drag.previewSlot)) return null;
  const target = { seamEdge, effectiveSlot: drag.previewSlot ?? "rm" };
  const { orientation } = resolveDockPlacement(target);
  const size = settledDockSize({ orientation, folded, compact }, props.settled);
  const pos = resolveDockTargetCoord({
    ...target,
    seamSnapshot,
    size,
    viewport: props.viewport,
    safe: props.safe,
  });
  return (
    <div
      className={folded ? "dock-snap-ghost is-min" : "dock-snap-ghost"}
      data-edge-flush={resolveDockEdgeFlushState({
        ...target,
        dragging: false,
      })}
      aria-hidden="true"
      style={{ left: pos.x, top: pos.y, width: size.w, height: size.h }}
    />
  );
}
