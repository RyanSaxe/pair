/**
 * Dark-ink document-anchored floating selection toolbar offering Note and Ask
 * on selected text with zero scroll-time JS.
 */
import type { ReactElement } from "react";
import { MessageSquare, Sparkles } from "lucide-react";

export interface SelectionBarProps {
  rect: {
    left: number;
    top: number;
    width: number;
    height: number;
    docLeft?: number;
    docTop?: number;
  };
  readOnlyNotes?: boolean;
  onChoose: (mode: "note" | "ask") => void;
}

export function SelectionBar(props: SelectionBarProps): ReactElement {
  const docLeft = props.rect.docLeft ?? props.rect.left + window.scrollX;
  const docTop = props.rect.docTop ?? props.rect.top + window.scrollY;
  const docWidth = Math.max(
    window.innerWidth,
    document.documentElement.scrollWidth,
  );
  const halfW = props.readOnlyNotes ? 38 : 78;
  const maxRightPad = props.readOnlyNotes ? 96 : 172;
  const left = Math.min(
    Math.max(12, docLeft + props.rect.width / 2 - halfW),
    Math.max(12, docWidth - maxRightPad),
  );
  const preferAbove = props.rect.top > 52 && docTop > 52;
  const top = Math.max(
    12,
    preferAbove ? docTop - 44 : docTop + props.rect.height + 8,
  );

  return (
    <div
      className="seltool ink"
      role="toolbar"
      aria-label="Annotate selection"
      style={{
        position: "absolute",
        left: `${left}px`,
        top: `${top}px`,
        width: "max-content",
      }}
    >
      {!props.readOnlyNotes && (
        <button
          type="button"
          className="pill sm"
          onPointerDown={(event) => event.preventDefault()}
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
        onPointerDown={(event) => event.preventDefault()}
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
