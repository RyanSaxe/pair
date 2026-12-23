/**
 * Shared `.ink`-tinted editorial header bar for all overlay surfaces.
 * Automatically consumes `dragHandleProps` and `sheetHandle` from the enclosing
 * `OverlaySurface` via `useSurfaceChrome()`.
 */
import type { ReactElement, ReactNode } from "react";
import { X } from "lucide-react";
import type {
  DragHandleProps,
  SheetHeaderHandle,
} from "../hooks/useSurfaceInteraction.ts";
import { useSurfaceChrome } from "./OverlaySurface.tsx";

export interface SurfaceHeaderProps {
  readonly className?: string;
  readonly title?: ReactNode;
  readonly actions?: ReactNode;
  readonly actionsClassName?: string;
  readonly onClose?: () => void;
  readonly closeLabel?: string;
  readonly closeClassName?: string;
  readonly closeTip?: string;
  readonly dragHandleProps?: DragHandleProps;
  readonly sheetHandle?: SheetHeaderHandle;
  readonly children?: ReactNode;
}

function joinClass(base: string, extra?: string): string {
  return extra ? `${base} ${extra}` : base;
}

function resolveHeaderHandleProps(
  isSheet: boolean,
  sheetHandle: SheetHeaderHandle | undefined,
  dragHandleProps: DragHandleProps | undefined,
): Record<string, unknown> {
  if (!isSheet) return dragHandleProps ? { ...dragHandleProps } : {};
  if (!sheetHandle?.enabled) return {};
  return {
    "data-sheet-handle": "true",
    "data-sheet-dragging": sheetHandle.dragging ? "true" : undefined,
    "data-detent": sheetHandle.detent,
    onPointerDown: sheetHandle.onPointerDown,
    onPointerMove: sheetHandle.onPointerMove,
    onPointerUp: sheetHandle.onPointerUp,
    onPointerCancel: sheetHandle.onPointerCancel,
    onLostPointerCapture: sheetHandle.onPointerCancel,
    onClick: sheetHandle.onClick,
  };
}

export function SurfaceHeader(props: SurfaceHeaderProps): ReactElement {
  const chrome = useSurfaceChrome();
  const isSheet = chrome.surfaceMode === "sheet";
  const dragHandleProps = props.dragHandleProps ?? chrome.dragHandleProps;
  const sheetHandle = props.sheetHandle ?? chrome.sheetHandle;
  const pointerProps = resolveHeaderHandleProps(
    isSheet,
    sheetHandle,
    dragHandleProps,
  );
  const closeButton = props.onClose ? (
    <button
      type="button"
      className={joinClass("icon-btn ov-close", props.closeClassName)}
      aria-label={props.closeLabel ?? "Close"}
      data-tip={props.closeTip}
      onClick={props.onClose}
    >
      <X size={15} />
    </button>
  ) : null;

  return (
    <header className={joinClass("ov-hd", props.className)} {...pointerProps}>
      {isSheet && sheetHandle?.enabled && (
        <span className="ov-hd-pill" aria-hidden="true" />
      )}
      {props.children ?? <div className="ov-hd-title">{props.title}</div>}
      {props.actions ? (
        <span className={joinClass("ov-hd-actions", props.actionsClassName)}>
          {props.actions}
          {closeButton}
        </span>
      ) : (
        closeButton
      )}
    </header>
  );
}
