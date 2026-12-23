/**
 * Shared dock-anchored panel surface hook uniting desktop edge-resize, header
 * drag, mobile bottom-sheet resize, dock-aware bottom clearance, and desktop
 * floating translate extraction for OutlinePopover and CommentsDrawer.
 */
import type { CSSProperties, RefObject } from "react";
import { computeDesktopDockPanelStyle } from "../dockAnchorLayout.ts";
import { dockSide, readSafeInsets, type DockPlace } from "./useDockPosition.ts";
import {
  surfaceSizeKey,
  useDraggableSurface,
  type DraggableSurface,
} from "./useDraggableSurface.ts";
import {
  useResizableSurface,
  type ResizableSurface,
  type ResizableSurfaceKey,
} from "./useResizableSurface.ts";
import {
  useSheetResize,
  type SheetHeaderHandle,
  type SheetResizeKey,
} from "./useSheetResize.ts";

export interface DockAnchoredPanelOptions {
  readonly surfaceKey: ResizableSurfaceKey & SheetResizeKey;
  readonly dialogRef: RefObject<HTMLElement | null>;
  readonly dockPlace: DockPlace;
  readonly dockFolded: boolean;
  readonly defaultWidth: number;
  readonly maxHeightCap?: number;
  readonly openBottomClearPx?: number;
  readonly clampTag: string;
  readonly onClose: () => void;
}

export interface DockAnchoredPanelResult {
  readonly resize: ResizableSurface;
  readonly drag: DraggableSurface;
  readonly sheetResize: {
    readonly style: CSSProperties | undefined;
    readonly dragging: boolean;
    readonly handle: SheetHeaderHandle;
  };
  readonly floatingStyle: CSSProperties;
  readonly floatingBaseTranslate: string | undefined;
  readonly bottomClear: number;
}

function resolveDockBottomClear(
  dockPlace: DockPlace,
  dockFolded: boolean,
  openClearPx: number,
): number {
  if (dockSide(dockPlace) !== "bottom") return 0;
  return dockFolded ? 56 : openClearPx;
}

export function useDockAnchoredPanel(
  opts: DockAnchoredPanelOptions,
): DockAnchoredPanelResult {
  const safe = readSafeInsets();
  const bottomClear = resolveDockBottomClear(
    opts.dockPlace,
    opts.dockFolded,
    opts.openBottomClearPx ?? 68,
  );
  const resize = useResizableSurface(opts.surfaceKey);
  const drag = useDraggableSurface({
    surfaceRef: opts.dialogRef,
    clampKey: `${opts.clampTag}:${surfaceSizeKey(resize.size)}`,
    pauseClamp: resize.resizing,
  });
  const sheetResize = useSheetResize({
    key: opts.surfaceKey,
    bottomPad: bottomClear + safe.bottom + 12,
    onCollapse: opts.onClose,
  });
  const floatingRaw = computeDesktopDockPanelStyle({
    dockPlace: opts.dockPlace,
    dockFolded: opts.dockFolded,
    defaultWidth: opts.defaultWidth,
    maxHeightCap: opts.maxHeightCap,
    size: resize.size,
  });
  const floatingBaseTranslate =
    typeof floatingRaw.translate === "string"
      ? floatingRaw.translate
      : undefined;
  const { translate: _unusedTranslate, ...floatingStyle } = floatingRaw;

  return {
    resize,
    drag,
    sheetResize,
    floatingStyle,
    floatingBaseTranslate,
    bottomClear,
  };
}
