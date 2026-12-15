/**
 * Dark-ink document-anchored floating selection toolbar offering Note and Ask
 * on selected text with zero scroll-time JS. On mobile / coarse pointers,
 * places the toolbar 36px below the selection (clear of the native iOS
 * Copy | Look Up | Translate callout above the text), flipping above only
 * when there is not enough room above the bottom dock.
 */
import type { PointerEvent as ReactPointerEvent, ReactElement } from "react";
import { MessageSquare, Sparkles } from "lucide-react";
import {
  computeSelectionBarPosition,
  MOBILE_SELECTION_BREAKPOINT_PX,
  type SelectionBarRect,
} from "../selectionLayout.ts";

function preventNonTouchPointerDown(
  event: ReactPointerEvent<HTMLButtonElement>,
): void {
  if (event.pointerType !== "touch") event.preventDefault();
}

export {
  computeSelectionBarPosition,
  DESKTOP_SELECTION_ABOVE_OFFSET_PX,
  MOBILE_SELECTION_BELOW_GAP_PX,
  SELECTION_BAR_HEIGHT_PX,
  type SelectionBarLayoutInput,
  type SelectionBarPosition,
  type SelectionBarRect,
} from "../selectionLayout.ts";

export interface SelectionBarProps {
  rect: SelectionBarRect;
  readOnlyNotes?: boolean;
  dockTop?: number;
  onChoose: (mode: "note" | "ask") => void;
}

export function isMobileOrCoarseViewport(): boolean {
  if (typeof window === "undefined") return false;
  if (window.innerWidth <= MOBILE_SELECTION_BREAKPOINT_PX) return true;
  return (
    typeof window.matchMedia === "function" &&
    window.matchMedia("(pointer: coarse)").matches
  );
}

export function SelectionBar(props: SelectionBarProps): ReactElement {
  const docWidth = Math.max(
    window.innerWidth,
    document.documentElement.scrollWidth,
  );
  const pos = computeSelectionBarPosition({
    rect: props.rect,
    viewportWidth: window.innerWidth,
    viewportHeight: window.innerHeight,
    scrollX: window.scrollX,
    scrollY: window.scrollY,
    docWidth,
    isMobileOrCoarse: isMobileOrCoarseViewport(),
    readOnlyNotes: props.readOnlyNotes,
    dockTop: props.dockTop,
  });

  return (
    <div
      className="seltool ink"
      role="toolbar"
      aria-label="Annotate selection"
      data-placement={pos.placement}
      style={{
        position: "absolute",
        left: `${pos.left}px`,
        top: `${pos.top}px`,
        width: "max-content",
      }}
    >
      {!props.readOnlyNotes && (
        <button
          type="button"
          className="pill sm"
          onPointerDown={preventNonTouchPointerDown}
          onMouseDown={(event) => event.preventDefault()}
          onClick={() => props.onChoose("note")}
        >
          <span className="ic">
            <MessageSquare size={15} />
          </span>
          <span className="lb">Note</span>
        </button>
      )}
      <button
        type="button"
        className="pill sm"
        onPointerDown={preventNonTouchPointerDown}
        onMouseDown={(event) => event.preventDefault()}
        onClick={() => props.onChoose("ask")}
      >
        <span className="ic">
          <Sparkles size={15} />
        </span>
        <span className="lb">Ask</span>
      </button>
    </div>
  );
}
