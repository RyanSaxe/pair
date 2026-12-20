/**
 * Dock-aware mobile selection pill offering equal neutral Note and Ask actions
 * with a crisp light hairline border, positioned cleanly in the dock lane so
 * iOS's native selection callout never covers it and the dock never morphs.
 */
import type { PointerEvent as ReactPointerEvent, ReactElement } from "react";
import { MessageSquare, Sparkles, X } from "lucide-react";
import type {
  DockCoord,
  DockPlace,
  SafeInsets,
} from "../hooks/useDockPosition.ts";
import { computeDockSelectionPillPlacement } from "../selectionLayout.ts";
import { useVisualViewport } from "../viewport.ts";

function preventMousePointerDown(
  event: ReactPointerEvent<HTMLButtonElement>,
): void {
  if (event.pointerType === "mouse") event.preventDefault();
}

export interface DockSelectionPillProps {
  place: DockPlace;
  folded: boolean;
  coord: DockCoord;
  size: { w: number; h: number };
  safe: SafeInsets;
  readOnlyNotes?: boolean;
  onChoose: (mode: "note" | "ask") => void;
  onCancel?: () => void;
}

export function DockSelectionPill(props: DockSelectionPillProps): ReactElement {
  const vp = useVisualViewport();
  const { style, direction } = computeDockSelectionPillPlacement({
    place: props.place,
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
