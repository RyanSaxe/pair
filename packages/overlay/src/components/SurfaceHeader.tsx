/**
 * Shared `.ink`-tinted editorial header bar for all overlay surfaces.
 *
 * In desktop floating mode, acts as the header drag handle (`dragHandleProps`).
 * In sheet mode (`surfaceMode === "sheet"`), renders an integrated centered
 * 32x3.5px top drag pill (which never hides when the virtual keyboard opens)
 * and serves directly as the touch drag/dismiss handle (`sheetHandle`),
 * ignoring pointerdowns on buttons, links, or inputs inside the header.
 */
import type { ReactElement, ReactNode } from "react";
import { X } from "lucide-react";
import type { DragHandleProps } from "../hooks/useDraggableSurface.ts";
import type { SheetHeaderHandle } from "../hooks/useSheetResize.ts";
import { useVisualViewportSelect } from "../viewport.ts";

const selectSurfaceMode = (snap: {
  readonly surfaceMode: "floating" | "sheet";
}): "floating" | "sheet" => snap.surfaceMode;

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

function SurfaceCloseButton(props: {
  readonly className?: string;
  readonly label?: string;
  readonly tip?: string;
  readonly onClose?: () => void;
}): ReactElement | null {
  if (!props.onClose) return null;
  return (
    <button
      type="button"
      className={joinClass("icon-btn ov-close", props.className)}
      aria-label={props.label ?? "Close"}
      data-tip={props.tip}
      onClick={props.onClose}
    >
      <X size={15} />
    </button>
  );
}

export function SurfaceHeader(props: SurfaceHeaderProps): ReactElement {
  const surfaceMode = useVisualViewportSelect(selectSurfaceMode);
  const isSheet = surfaceMode === "sheet";
  const pointerProps = resolveHeaderHandleProps(
    isSheet,
    props.sheetHandle,
    props.dragHandleProps,
  );
  const closeButton = (
    <SurfaceCloseButton
      className={props.closeClassName}
      label={props.closeLabel}
      tip={props.closeTip}
      onClose={props.onClose}
    />
  );

  return (
    <header className={joinClass("ov-hd", props.className)} {...pointerProps}>
      {isSheet && props.sheetHandle?.enabled && (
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
