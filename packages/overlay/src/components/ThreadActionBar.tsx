import type {
  MouseEvent as ReactMouseEvent,
  PointerEvent as ReactPointerEvent,
  ReactElement,
} from "react";
import { CircleCheck } from "lucide-react";
import { lockTapGeometry } from "../viewport.ts";
import { OverlayCheckbox } from "./OverlayControls.tsx";

interface ThreadActionBarProps {
  readonly resolved: boolean;
  readonly resolveDisabled?: boolean;
  readonly includeInReview?: boolean;
  readonly onToggleResolve: () => void;
  readonly onToggleIncludeInReview?: () => void;
  readonly onResolveMouseDown?: (
    event: ReactMouseEvent<HTMLButtonElement>,
  ) => void;
}

function handleResolvePointerDown(
  event: ReactPointerEvent<HTMLButtonElement>,
): void {
  if (event.pointerType === "touch") lockTapGeometry();
}

export function ThreadActionBar(props: ThreadActionBarProps): ReactElement {
  const { resolved, resolveDisabled, onToggleIncludeInReview } = props;
  return (
    <div className="thread-action-fold">
      <div className="thread-action-fold-inner">
        <div className="thread-action-bar ov-split ov-gap-8">
          <button
            type="button"
            className="thread-resolve-btn ov-inline ov-fixed ov-nowrap"
            aria-pressed={resolved}
            data-resolved={resolved ? "true" : undefined}
            title={resolved ? "Click to reopen" : undefined}
            disabled={resolveDisabled}
            onPointerDown={handleResolvePointerDown}
            onMouseDown={props.onResolveMouseDown}
            onClick={props.onToggleResolve}
          >
            <CircleCheck size={15} aria-hidden="true" />
            <span>{resolved ? "Resolved" : "Resolve"}</span>
          </button>
          {onToggleIncludeInReview && (
            <OverlayCheckbox
              label="Include in review"
              checked={props.includeInReview === true}
              onChange={() => onToggleIncludeInReview()}
            />
          )}
        </div>
      </div>
    </div>
  );
}
