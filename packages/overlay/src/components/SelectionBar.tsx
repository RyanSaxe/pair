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
  type SelectionBarRect,
} from "../selectionLayout.ts";
import { readVisualViewport } from "../viewport.ts";

function preventMousePointerDown(
  event: ReactPointerEvent<HTMLButtonElement>,
): void {
  if (event.pointerType === "mouse") event.preventDefault();
}

export interface SelectionBarProps {
  rect: SelectionBarRect;
  readOnlyNotes?: boolean;
  dockTop?: number;
  onChoose: (mode: "note" | "ask") => void;
}

export function isMobileOrCoarseViewport(): boolean {
  return readVisualViewport().surfaceMode === "sheet";
}

export function SelectionBar(props: SelectionBarProps): ReactElement {
  const vp = readVisualViewport();
  const docWidth = Math.max(vp.width, document.documentElement.scrollWidth);
  const pos = computeSelectionBarPosition({
    rect: props.rect,
    viewportWidth: vp.width,
    viewportHeight: vp.height,
    scrollX: window.scrollX,
    scrollY: window.scrollY,
    docWidth,
    isMobileOrCoarse: vp.surfaceMode === "sheet",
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
          onPointerDown={preventMousePointerDown}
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
        onPointerDown={preventMousePointerDown}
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
