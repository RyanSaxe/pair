import type { RefObject } from "react";
import { useVisualViewport } from "../viewport.ts";
import {
  isInteractiveHeaderTarget,
  type SurfaceKey,
  NO_OFFSET,
  type SurfaceInteraction,
  type SurfaceInteractionOptions,
  type SurfaceOffset,
  useDesktopHeaderDrag,
  useDesktopResize,
} from "./surfaceDragResize.ts";
import { computeDesktopDockPanelStyle } from "../dock/dockAnchor.ts";
import { edgeOfSlot, type DockSlot } from "../dock/dockGeometry.ts";

export type {
  DragHandleProps,
  ResizeEdge,
  ResizeHandleControl,
  SurfaceInteraction,
  SurfaceSize,
} from "./surfaceDragResize.ts";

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
  return {
    size: resize.size,
    shift: resize.shift,
    dragOffset: drag.offset,
    resizing: resize.resizing,
    draggingAttr: drag.dragging ? "true" : undefined,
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
  };
}

export function useDockAnchoredSurface(opts: {
  readonly surfaceKey: SurfaceKey;
  readonly dialogRef: RefObject<HTMLElement | null>;
  readonly dockSlot: DockSlot;
  readonly dockFolded: boolean;
  readonly defaultWidth: number;
  readonly maxHeightCap?: number;
  readonly openBottomClearPx?: number;
  readonly clampTag: string;
}) {
  let bottomClear = 0;
  if (edgeOfSlot(opts.dockSlot) === "bottom") {
    bottomClear = opts.dockFolded ? 56 : (opts.openBottomClearPx ?? 68);
  }
  const interaction = useSurfaceInteraction({
    key: opts.surfaceKey,
    surfaceRef: opts.dialogRef,
    clampTag: opts.clampTag,
  });
  const { translate, ...floatingStyle } = computeDesktopDockPanelStyle({
    dockSlot: opts.dockSlot,
    dockFolded: opts.dockFolded,
    defaultWidth: opts.defaultWidth,
    maxHeightCap: opts.maxHeightCap,
    size: interaction.size,
  });
  return {
    interaction,
    floatingStyle,
    floatingBaseTranslate:
      typeof translate === "string" ? translate : undefined,
    bottomClear,
  };
}
