/** Shared types and header rules for surface resize, drag, and sheet detents. */
import type {
  CSSProperties,
  MouseEvent as ReactMouseEvent,
  PointerEvent as ReactPointerEvent,
  RefObject,
} from "react";

export type SurfaceKey =
  | "popover"
  | "thread"
  | "sheet"
  | "send"
  | "settings"
  | "host-modal"
  | "outline"
  | "comments";

export type ResizeEdge = "n" | "s" | "e" | "w" | "ne" | "nw" | "se" | "sw";

export type SheetDetent = "fit" | "expanded";

export interface SurfaceSize {
  readonly width?: number;
  readonly height?: number;
}

export interface SurfaceOffset {
  readonly x: number;
  readonly y: number;
}

export interface DragHandleProps {
  readonly "data-drag-handle"?: "true";
  readonly onMouseDown?: (event: ReactMouseEvent<HTMLElement>) => void;
  readonly onPointerDown?: (event: ReactPointerEvent<HTMLElement>) => void;
  readonly onDoubleClick?: (event: ReactMouseEvent<HTMLElement>) => void;
  readonly onClickCapture?: (event: ReactMouseEvent<HTMLElement>) => void;
}

export interface ResizeHandleControl {
  readonly enabled: boolean;
  readonly activeEdge: ResizeEdge | null;
  readonly onPointerDown: (
    edge: ResizeEdge,
    event: ReactPointerEvent<HTMLElement>,
  ) => void;
  readonly onPointerMove: (event: ReactPointerEvent<HTMLElement>) => void;
  readonly onPointerUp: (event?: ReactPointerEvent<HTMLElement>) => void;
  readonly onPointerCancel: (event?: ReactPointerEvent<HTMLElement>) => void;
  readonly onReset: () => void;
}

export interface SheetHeaderHandle {
  readonly enabled: boolean;
  readonly dragging: boolean;
  readonly detent: SheetDetent;
  readonly onPointerDown: (event: ReactPointerEvent<HTMLElement>) => void;
  readonly onPointerMove: (event: ReactPointerEvent<HTMLElement>) => void;
  readonly onPointerUp: (event: ReactPointerEvent<HTMLElement>) => void;
  readonly onPointerCancel: (event?: ReactPointerEvent<HTMLElement>) => void;
  readonly onClick: (event: ReactMouseEvent<HTMLElement>) => void;
}

export interface SurfaceInteraction {
  readonly size: SurfaceSize | undefined;
  readonly shift: SurfaceOffset;
  readonly dragOffset: SurfaceOffset;
  readonly resizing: boolean;
  readonly draggingAttr: "true" | undefined;
  readonly hasExplicitHeight: boolean;
  readonly dragHandleProps: DragHandleProps;
  readonly resizeHandles: ResizeHandleControl;
  readonly sheetStyle: CSSProperties | undefined;
  readonly sheetHandle: SheetHeaderHandle;
}

export interface SurfaceInteractionOptions {
  readonly key: SurfaceKey;
  readonly surfaceRef: RefObject<HTMLElement | null>;
  readonly resetKey?: string;
  readonly clampTag?: string;
  readonly tall?: boolean;
  readonly bottomPad?: number;
  readonly onCollapse?: () => void;
}

export const NO_OFFSET: SurfaceOffset = { x: 0, y: 0 };

const INTERACTIVE_HEADER_SELECTOR =
  'button, a, input, textarea, select, option, label, [role="button"], [role="tab"], [role="menuitem"], [role="menu"], [role="combobox"], [contenteditable="true"], .pop-whisper-actions, .icon-btn, .seg, .cw-seg, .cw-q, .cw-menu';

/** Whether a header press belongs to a control inside it, not to dragging. */
export function isInteractiveHeaderTarget(
  target: EventTarget | null,
  header: HTMLElement,
): boolean {
  if (!(target instanceof Element)) return false;
  const hit = target.closest(INTERACTIVE_HEADER_SELECTOR);
  return hit !== null && header.contains(hit);
}

export function clampRange(value: number, min: number, max: number): number {
  return Math.round(Math.min(max, Math.max(min, value)));
}
