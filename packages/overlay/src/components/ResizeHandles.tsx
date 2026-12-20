/**
 * Invisible edge strips and corner grips that drag-resize their parent
 * surface. Double-clicking any of them restores the default size and notifies
 * the surface's drag controller to re-clamp / re-center cleanly.
 */
import type { ReactElement } from "react";
import { useEffect, useRef } from "react";
import type {
  ResizeEdge,
  ResizeHandleControl,
} from "../hooks/useResizableSurface.ts";

export const SURFACE_RESET_EVENT = "pair-overlay:surface-reset";
export const RESIZE_RESET_EVENT = "pair-overlay:resize-reset";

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
  const firstRef = useRef<HTMLDivElement | null>(null);
  const resetRef = useRef(control.onReset);

  useEffect(() => {
    resetRef.current = control.onReset;
  });

  useEffect(() => {
    if (!control.enabled) return undefined;
    const surface = firstRef.current?.parentElement;
    if (!surface) return undefined;
    const onSurfaceReset = (): void => {
      resetRef.current();
    };
    surface.addEventListener(SURFACE_RESET_EVENT, onSurfaceReset);
    return (): void => {
      surface.removeEventListener(SURFACE_RESET_EVENT, onSurfaceReset);
    };
  }, [control.enabled]);

  if (!control.enabled) return null;
  return (
    <>
      {EDGES.map((edge, idx) => (
        <div
          key={edge}
          ref={idx === 0 ? firstRef : undefined}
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
          onLostPointerCapture={control.onPointerCancel}
          onDoubleClick={(event) => {
            control.onReset();
            event.currentTarget.parentElement?.dispatchEvent(
              new CustomEvent(RESIZE_RESET_EVENT),
            );
          }}
        />
      ))}
    </>
  );
}
