/**
 * One interaction hook for every surface: desktop edge resize, desktop header
 * drag, and the mobile bottom-sheet drag, from one viewport subscription.
 */
import { useVisualViewport } from "../viewport.ts";
import {
  isInteractiveHeaderTarget,
  NO_OFFSET,
  type SurfaceInteraction,
  type SurfaceInteractionOptions,
  type SurfaceOffset,
} from "./surfaceGeometry.ts";
import { useDesktopHeaderDrag } from "./surfaceHeaderDrag.ts";
import { useDesktopResize } from "./surfaceResize.ts";
import { useMobileSheetDrag } from "./surfaceSheetDrag.ts";

export { shouldCollapseSheet } from "./surfaceSheetDrag.ts";
export type {
  DragHandleProps,
  ResizeEdge,
  ResizeHandleControl,
  SheetHeaderHandle,
  SurfaceInteraction,
  SurfaceKey,
  SurfaceSize,
} from "./surfaceGeometry.ts";

export function composeSurfaceTranslate(opts: {
  readonly base?: string;
  readonly resize?: SurfaceOffset;
  readonly drag?: SurfaceOffset;
}): string | undefined {
  const r = opts.resize ?? NO_OFFSET;
  const d = opts.drag ?? NO_OFFSET;
  const x = r.x + d.x;
  const y = r.y + d.y;
  if (x === 0 && y === 0) return opts.base;
  return opts.base === "0 -50%"
    ? `${x}px calc(-50% + ${y}px)`
    : `${x}px ${y}px`;
}

export function useSurfaceInteraction(
  opts: SurfaceInteractionOptions,
): SurfaceInteraction {
  const vp = useVisualViewport();
  const resize = useDesktopResize(opts.key, vp);
  const clampKey = `${opts.clampTag ?? ""}:${resize.size?.width ?? ""}:${resize.size?.height ?? ""}`;
  const drag = useDesktopHeaderDrag({
    surfaceRef: opts.surfaceRef,
    vp,
    resetKey: opts.resetKey,
    clampKey,
    pauseClamp: resize.resizing,
  });
  /** Double-clicking a header or edge restores the default size and spot. */
  const resetAll = (): void => {
    resize.resetResize();
    drag.resetDrag();
  };
  const sheet = useMobileSheetDrag({
    key: opts.key,
    vp,
    tall: opts.tall === true,
    bottomPad: opts.bottomPad,
    onCollapse: opts.onCollapse,
  });
  return {
    size: resize.size,
    shift: resize.shift,
    dragOffset: drag.offset,
    resizing: resize.resizing || sheet.dragging,
    draggingAttr: drag.dragging ? "true" : undefined,
    hasExplicitHeight: sheet.hasExplicitHeight,
    dragHandleProps:
      vp.surfaceMode === "floating"
        ? {
            ...drag.handleProps,
            onDoubleClick: (ev) => {
              if (!isInteractiveHeaderTarget(ev.target, ev.currentTarget)) {
                resetAll();
              }
            },
          }
        : {},
    resizeHandles: { ...resize.handles, onReset: resetAll },
    sheetStyle: sheet.style,
    sheetHandle: sheet.handle,
  };
}
