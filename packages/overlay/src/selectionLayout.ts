/**
 * Pure selection toolbar layout calculation. On mobile / coarse pointers,
 * places the toolbar 36px below the bottom of the selection rect so it stays
 * clear of the native iOS Copy | Look Up | Translate callout above the text,
 * flipping above only when there is not enough room above the bottom dock.
 */

export const MOBILE_SELECTION_BELOW_GAP_PX = 36;
export const SELECTION_BAR_HEIGHT_PX = 38;
export const DESKTOP_SELECTION_ABOVE_OFFSET_PX = 44;
export const MOBILE_SELECTION_BREAKPOINT_PX = 720;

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
  viewportWidth: number;
  viewportHeight: number;
  scrollX: number;
  scrollY: number;
  docWidth: number;
  isMobileOrCoarse: boolean;
  readOnlyNotes?: boolean;
  dockTop?: number;
  barHeight?: number;
}

export interface SelectionBarPosition {
  left: number;
  top: number;
  placement: "above" | "below";
}

function computeMobileVertical(
  input: SelectionBarLayoutInput,
  docTop: number,
  barHeight: number,
): { top: number; placement: "above" | "below" } {
  const { rect } = input;
  const bottom = rect.top + rect.height;
  const dockTop = input.dockTop ?? input.viewportHeight - 68;
  const fitsBelow =
    bottom + MOBILE_SELECTION_BELOW_GAP_PX + barHeight <= dockTop - 8;
  if (fitsBelow) {
    return {
      top: Math.max(12, docTop + rect.height + MOBILE_SELECTION_BELOW_GAP_PX),
      placement: "below",
    };
  }
  return {
    top: Math.max(12, input.scrollY + 12, docTop - barHeight - 8),
    placement: "above",
  };
}

function computeDesktopVertical(
  rect: SelectionBarRect,
  docTop: number,
): { top: number; placement: "above" | "below" } {
  const preferAbove = rect.top > 52 && docTop > 52;
  return {
    top: Math.max(
      12,
      preferAbove
        ? docTop - DESKTOP_SELECTION_ABOVE_OFFSET_PX
        : docTop + rect.height + 8,
    ),
    placement: preferAbove ? "above" : "below",
  };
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
  const barHeight = input.barHeight ?? SELECTION_BAR_HEIGHT_PX;
  const vertical = input.isMobileOrCoarse
    ? computeMobileVertical(input, docTop, barHeight)
    : computeDesktopVertical(rect, docTop);
  return { left, ...vertical };
}
