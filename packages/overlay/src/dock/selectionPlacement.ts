/**
 * Where the Note / Ask controls go for a text selection: beside the selection
 * on desktop, or next to the dock on phones.
 */
import type { CSSProperties } from "react";
import type { SafeInsets } from "../viewport.ts";
import {
  dockEdgeMargin,
  edgeOfSlot,
  isVerticalEdge,
  type DockCoord,
  type DockSize,
  type DockSlot,
} from "./dockSlots.ts";

export interface SelectionBarRect {
  left: number;
  top: number;
  width: number;
  height: number;
  docLeft?: number;
  docTop?: number;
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

export function computeDockSelectionPillPlacement(input: {
  readonly slot: DockSlot;
  readonly folded: boolean;
  readonly coord: DockCoord;
  readonly size: DockSize;
  readonly safe: SafeInsets;
  readonly viewport: DockSize;
  readonly kb: number;
}): { style: CSSProperties; direction: "above" | "below" } {
  const { slot, folded, coord, size, safe, viewport, kb } = input;
  const edge = dockEdgeMargin(viewport.w);
  const padL = edge + safe.left;
  const padR = edge + safe.right;
  const centered: CSSProperties = {
    left: `${padL}px`,
    right: `${padR}px`,
    width: "fit-content",
    marginInline: "auto",
    maxWidth: `min(460px, calc(100vw - ${padL + padR}px))`,
  };
  const above = (bottom: number, horiz = centered) => ({
    style: { bottom: `${bottom}px`, ...horiz },
    direction: "above" as const,
  });
  if (kb > 0) return above(Math.round(kb + 12));
  const floor = edge + safe.bottom;
  const overDock = Math.max(floor, viewport.h - coord.y + 8);
  const side = edgeOfSlot(slot);
  if (folded || isVerticalEdge(side)) {
    return above(folded && slot === "bc" ? overDock : floor);
  }
  let horiz = centered;
  if (slot.endsWith("r")) {
    const right = Math.max(padR, viewport.w - (coord.x + size.w));
    horiz = { right: `${right}px` };
  } else if (slot.endsWith("l")) {
    horiz = { left: `${Math.max(padL, coord.x)}px` };
  }
  return side === "top"
    ? {
        style: { top: `${coord.y + size.h + 8}px`, ...horiz },
        direction: "below",
      }
    : above(overDock, horiz);
}
