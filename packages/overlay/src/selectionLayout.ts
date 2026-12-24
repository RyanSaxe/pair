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

export interface SelectionBarRect {
  left: number;
  top: number;
  width: number;
  height: number;
  docLeft?: number;
  docTop?: number;
}

interface DockSelectionPillStyle {
  top?: string;
  bottom?: string;
  left?: string;
  right?: string;
  width?: string;
  marginInline?: string;
  maxWidth?: string;
}

export function computeSelectionBarPosition(input: {
  rect: SelectionBarRect;
  scrollX: number;
  scrollY: number;
  docWidth: number;
  readOnlyNotes?: boolean;
}): { left: number; top: number; placement: "above" | "below" } {
  const { rect } = input;
  const docLeft = rect.docLeft ?? rect.left + input.scrollX;
  const docTop = rect.docTop ?? rect.top + input.scrollY;
  const halfW = input.readOnlyNotes ? 38 : 78;
  const maxRightPad = input.readOnlyNotes ? 96 : 172;
  const preferAbove = rect.top > 52 && docTop > 52;
  return {
    left: Math.min(
      Math.max(12, docLeft + rect.width / 2 - halfW),
      Math.max(12, input.docWidth - maxRightPad),
    ),
    top: Math.max(12, preferAbove ? docTop - 44 : docTop + rect.height + 8),
    placement: preferAbove ? "above" : "below",
  };
}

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
    maxWidth: `min(460px, calc(100vw - ${left + right}px))`,
  };
}

function horizontalBarAnchor(
  input: {
    slot: DockSlot;
    coord: DockCoord;
    size: { w: number; h: number };
    safe: SafeInsets;
    viewportWidth: number;
  },
  edge: number,
  centered: DockSelectionPillStyle,
): DockSelectionPillStyle {
  if (input.slot === "br" || input.slot === "tr") {
    const right = Math.max(
      edge + input.safe.right,
      input.viewportWidth - (input.coord.x + input.size.w),
    );
    return { right: `${right}px` };
  }
  if (input.slot === "bc" || input.slot === "tc") return centered;
  return { left: `${Math.max(edge + input.safe.left, input.coord.x)}px` };
}

export function computeDockSelectionPillPlacement(input: {
  slot: DockSlot;
  folded: boolean;
  coord: DockCoord;
  size: { w: number; h: number };
  safe: SafeInsets;
  viewportWidth: number;
  viewportHeight: number;
  keyboardOpen?: boolean;
  kb?: number;
}): { style: DockSelectionPillStyle; direction: "above" | "below" } {
  const edge = dockEdgeMargin(input.viewportWidth);
  const centered = centeredSafeAnchor(edge, input.safe);
  const aboveBottom = Math.max(
    edge + input.safe.bottom,
    input.viewportHeight - input.coord.y + 8,
  );
  const kb = input.kb ?? 0;
  if (input.keyboardOpen && kb > 0) {
    return {
      style: { bottom: `${Math.round(kb + 12)}px`, ...centered },
      direction: "above",
    };
  }
  const side = edgeOfSlot(input.slot);
  if (input.folded || side === "left" || side === "right") {
    const bottom =
      input.folded && input.slot === "bc"
        ? aboveBottom
        : edge + input.safe.bottom;
    return {
      style: { bottom: `${bottom}px`, ...centered },
      direction: "above",
    };
  }
  const horiz = horizontalBarAnchor(input, edge, centered);
  return side === "top"
    ? {
        style: { top: `${input.coord.y + input.size.h + 8}px`, ...horiz },
        direction: "below",
      }
    : { style: { bottom: `${aboveBottom}px`, ...horiz }, direction: "above" };
}
