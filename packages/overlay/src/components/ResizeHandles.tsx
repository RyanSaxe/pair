/**
 * Invisible edge strips and corner grips that drag-resize their parent
 * surface. Double-clicking any of them restores the default size.
 */
import type { ReactElement } from "react";
import type {
  ResizeEdge,
  ResizeHandleControl,
} from "../hooks/useResizableSurface.ts";

const EDGES: readonly ResizeEdge[] = [
  "n",
  "s",
  "e",
  "w",
  "ne",
  "nw",
  "se",
  "sw",
];

export function ResizeHandles(props: {
  control: ResizeHandleControl;
}): ReactElement | null {
  const { control } = props;
  if (!control.enabled) return null;
  return (
    <>
      {EDGES.map((edge) => (
        <div
          key={edge}
          className="rz"
          data-edge={edge}
          data-active={control.activeEdge === edge ? "true" : undefined}
          aria-hidden="true"
          // Keeps focus and the caret in the composer
          onMouseDown={(event) => event.preventDefault()}
          onPointerDown={(event) => control.onPointerDown(edge, event)}
          onPointerMove={control.onPointerMove}
          onPointerUp={control.onPointerUp}
          onPointerCancel={control.onPointerCancel}
          onDoubleClick={control.onReset}
        />
      ))}
    </>
  );
}
