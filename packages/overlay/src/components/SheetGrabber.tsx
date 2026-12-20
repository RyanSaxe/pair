/**
 * Native iOS-style bottom-sheet drag grabber with a 44px touch target zone
 * and centered 36x4 pill bar. Supports smooth pointer dragging and single-tap
 * / VoiceOver detent cycling.
 */
import type { ReactElement } from "react";
import type { SheetGrabberControl } from "../hooks/useSheetResize.ts";

export function SheetGrabber(props: {
  readonly control: SheetGrabberControl;
}): ReactElement | null {
  const { control } = props;
  if (!control.enabled) return null;
  return (
    <button
      type="button"
      className="sheet-grabber"
      data-edge={control.edge}
      data-detent={control.detent}
      data-dragging={control.dragging ? "true" : undefined}
      aria-label="Resize sheet"
      onPointerDown={control.onPointerDown}
      onPointerMove={control.onPointerMove}
      onPointerUp={control.onPointerUp}
      onPointerCancel={control.onPointerCancel}
      onLostPointerCapture={control.onPointerCancel}
      onClick={control.onClick}
    >
      <span className="sheet-grabber-bar" aria-hidden="true" />
    </button>
  );
}
