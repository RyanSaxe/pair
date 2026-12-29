import { useRef, type ReactElement } from "react";
import type {
  ResizeEdge,
  ResizeHandleControl,
} from "../hooks/surfaceDragResize.ts";

const RESIZE_EDGES: readonly ResizeEdge[] = [
  "n",
  "s",
  "e",
  "w",
  "ne",
  "nw",
  "se",
  "sw",
];

function CoarseCornerGrip(props: {
  readonly control: ResizeHandleControl;
}): ReactElement {
  const { control } = props;
  const lastTapRef = useRef<{ time: number; x: number; y: number } | null>(
    null,
  );
  const startRef = useRef<{ x: number; y: number } | null>(null);
  return (
    <div
      className="rz rz-corner-grip"
      data-edge="se"
      data-active={control.activeEdge === "se" ? "true" : undefined}
      aria-hidden="true"
      onMouseDown={(event) => event.preventDefault()}
      onPointerDown={(event) => {
        event.stopPropagation();
        startRef.current = { x: event.clientX, y: event.clientY };
        control.onPointerDown("se", event);
      }}
      onPointerMove={control.onPointerMove}
      onPointerUp={(event) => {
        control.onPointerUp(event);
        const start = startRef.current;
        startRef.current = null;
        if (
          event.pointerType !== "touch" ||
          !start ||
          Math.hypot(event.clientX - start.x, event.clientY - start.y) >= 8
        ) {
          lastTapRef.current = null;
          return;
        }
        const now = event.timeStamp;
        const prev = lastTapRef.current;
        const isDoubleTap =
          prev !== null &&
          now - prev.time <= 340 &&
          Math.hypot(event.clientX - prev.x, event.clientY - prev.y) <= 24;
        lastTapRef.current = isDoubleTap
          ? null
          : { time: now, x: event.clientX, y: event.clientY };
        if (isDoubleTap) control.onReset();
      }}
      onPointerCancel={(event) => {
        startRef.current = null;
        control.onPointerCancel(event);
      }}
      onLostPointerCapture={control.onPointerUp}
      onDoubleClick={control.onReset}
    >
      <svg
        className="rz-corner-arc"
        viewBox="0 0 20 20"
        width="20"
        height="20"
        aria-hidden="true"
      >
        <path d="M 17.7 8.5 A 12 12 0 0 1 8.5 17.7" />
      </svg>
    </div>
  );
}

export function ResizeHandles(props: {
  readonly control: ResizeHandleControl;
  readonly coarse: boolean;
}): ReactElement | null {
  const { control, coarse } = props;
  if (!control.enabled) return null;
  if (coarse) return <CoarseCornerGrip control={control} />;
  return (
    <>
      {RESIZE_EDGES.map((edge) => (
        <div
          key={edge}
          className="rz"
          data-edge={edge}
          data-active={control.activeEdge === edge ? "true" : undefined}
          aria-hidden="true"
          onMouseDown={(event) => event.preventDefault()}
          onPointerDown={(event) => control.onPointerDown(edge, event)}
          onPointerMove={control.onPointerMove}
          onPointerUp={control.onPointerUp}
          onPointerCancel={control.onPointerCancel}
          onLostPointerCapture={control.onPointerUp}
          onDoubleClick={control.onReset}
        />
      ))}
    </>
  );
}
