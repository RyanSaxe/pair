/**
 * Dark-ink document-anchored floating selection toolbar offering Note and Ask
 * on selected text with zero scroll-time JS (desktop / non-sheet mode).
 */
import type { PointerEvent as ReactPointerEvent, ReactElement } from "react";
import { MessageSquare, Sparkles } from "lucide-react";
import {
  computeSelectionBarPosition,
  type SelectionBarRect,
} from "../dock/dockAnchor.ts";
import { readVisualViewport } from "../viewport.ts";

function preventMousePointerDown(
  event: ReactPointerEvent<HTMLButtonElement>,
): void {
  if (event.pointerType === "mouse") event.preventDefault();
}

interface SelectionBarProps {
  rect: SelectionBarRect;
  readOnlyNotes?: boolean;
  onChoose: (mode: "note" | "ask") => void;
}

export function SelectionBar(props: SelectionBarProps): ReactElement {
  const vp = readVisualViewport();
  const docWidth = Math.max(vp.width, document.documentElement.scrollWidth);
  const pos = computeSelectionBarPosition({
    rect: props.rect,
    scrollX: window.scrollX,
    scrollY: window.scrollY,
    docWidth,
    readOnlyNotes: props.readOnlyNotes,
  });

  return (
    <div
      className="seltool ov-gap-2 ink"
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
