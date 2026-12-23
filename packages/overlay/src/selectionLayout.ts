/**
 * Pure selection layout calculations: desktop document-anchored SelectionBar
 * positioning and mobile/sheet dock-aware selection pill placement.
 */

import {
  dockEdgeMargin,
  edgeOfSlot,
  type DockCoord,
  type DockSlot,
  type SafeInsets,
} from "./state/dockModel.ts";

export const DESKTOP_SELECTION_ABOVE_OFFSET_PX = 44;

export interface SelectionBarRect {
  left: number;
  top: number;
  width: number;
  height: number;
  docLeft?: number;
  docTop?: number;
}

export interface SelectionBarLayoutInput {
  rect: SelectionBarRect;
  scrollX: number;
  scrollY: number;
  docWidth: number;
  readOnlyNotes?: boolean;
}

export interface SelectionBarPosition {
  left: number;
  top: number;
  placement: "above" | "below";
}

export function computeSelectionBarPosition(
  input: SelectionBarLayoutInput,
): SelectionBarPosition {
  const { rect } = input;
  const docLeft = rect.docLeft ?? rect.left + input.scrollX;
  const docTop = rect.docTop ?? rect.top + input.scrollY;
  const halfW = input.readOnlyNotes ? 38 : 78;
  const maxRightPad = input.readOnlyNotes ? 96 : 172;
  const left = Math.min(
    Math.max(12, docLeft + rect.width / 2 - halfW),
    Math.max(12, input.docWidth - maxRightPad),
  );
  const preferAbove = rect.top > 52 && docTop > 52;
  return {
    left,
    top: Math.max(
      12,
      preferAbove
        ? docTop - DESKTOP_SELECTION_ABOVE_OFFSET_PX
        : docTop + rect.height + 8,
    ),
    placement: preferAbove ? "above" : "below",
  };
}

export interface DockSelectionPillLayoutInput {
  slot: DockSlot;
  folded: boolean;
  coord: DockCoord;
  size: { w: number; h: number };
  safe: SafeInsets;
  viewportWidth: number;
  viewportHeight: number;
  keyboardOpen?: boolean;
  kb?: number;
}

export interface DockSelectionPillStyle {
  top?: string;
  bottom?: string;
  left?: string;
  right?: string;
  width?: string;
  marginInline?: string;
  maxWidth?: string;
}

const MAX_DOCK_SEL_PILL_WIDTH = 460;

function centeredSafeAnchor(
  edge: number,
  safe: SafeInsets,
): DockSelectionPillStyle {
  const left = edge + safe.left;
  const right = edge + safe.right;
  return {
    left: `${left}px`,
    right: `${right}px`,
    width: "fit-content",
    marginInline: "auto",
    maxWidth: `min(${MAX_DOCK_SEL_PILL_WIDTH}px, calc(100vw - ${left + right}px))`,
  };
}

function horizontalBarAnchor(
  input: DockSelectionPillLayoutInput,
  edge: number,
): DockSelectionPillStyle {
  if (input.slot === "br" || input.slot === "tr") {
    const right = Math.max(
      edge + input.safe.right,
      input.viewportWidth - (input.coord.x + input.size.w),
    );
    return { right: `${right}px` };
  }
  if (input.slot === "bc" || input.slot === "tc") {
    return centeredSafeAnchor(edge, input.safe);
  }
  return { left: `${Math.max(edge + input.safe.left, input.coord.x)}px` };
}

/**
 * Pure dock-aware placement for the mobile selection pill: sits 8px above
 * bottom docks, 8px below top docks, and centered at the bottom safe edge when
 * the dock is on a side rail or folded (or 8px above a folded bottom-center
 * dock) so it never overlaps the dock or iOS's native text callout.
 */
export function computeDockSelectionPillPlacement(
  input: DockSelectionPillLayoutInput,
): { style: DockSelectionPillStyle; direction: "above" | "below" } {
  const edge = dockEdgeMargin(input.viewportWidth);
  if (input.keyboardOpen && (input.kb ?? 0) > 0) {
    return {
      style: {
        bottom: `${Math.round((input.kb ?? 0) + 12)}px`,
        ...centeredSafeAnchor(edge, input.safe),
      },
      direction: "above",
    };
  }
  const side = edgeOfSlot(input.slot);
  if (input.folded) {
    const bottom =
      input.slot === "bc"
        ? Math.max(
            edge + input.safe.bottom,
            input.viewportHeight - input.coord.y + 8,
          )
        : edge + input.safe.bottom;
    return {
      style: { bottom: `${bottom}px`, ...centeredSafeAnchor(edge, input.safe) },
      direction: "above",
    };
  }
  if (side === "left" || side === "right") {
    return {
      style: {
        bottom: `${edge + input.safe.bottom}px`,
        ...centeredSafeAnchor(edge, input.safe),
      },
      direction: "above",
    };
  }
  const horiz = horizontalBarAnchor(input, edge);
  if (side === "top") {
    return {
      style: { top: `${input.coord.y + input.size.h + 8}px`, ...horiz },
      direction: "below",
    };
  }
  const bottom = Math.max(
    edge + input.safe.bottom,
    input.viewportHeight - input.coord.y + 8,
  );
  return {
    style: { bottom: `${bottom}px`, ...horiz },
    direction: "above",
  };
}
