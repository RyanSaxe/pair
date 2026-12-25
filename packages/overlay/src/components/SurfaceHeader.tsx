/**
 * Title band shared by every overlay surface. It is the desktop drag handle
 * and the touch sheet handle, both supplied by the surrounding surface.
 */
import {
  createContext,
  useContext,
  type PointerEvent as ReactPointerEvent,
  type ReactElement,
  type ReactNode,
} from "react";
import { X } from "lucide-react";
import type {
  DragHandleProps,
  SheetHeaderHandle,
} from "../hooks/surfaceInteraction.ts";
import type { SurfaceMode } from "../viewport.ts";

export interface SurfaceChrome {
  readonly surfaceMode: SurfaceMode;
  readonly dragHandleProps: DragHandleProps;
  readonly sheetHandle?: SheetHeaderHandle;
}

export const SurfaceChromeContext = createContext<SurfaceChrome>({
  surfaceMode: "floating",
  dragHandleProps: {},
});

const joinClass = (base: string, extra?: string): string =>
  extra ? `${base} ${extra}` : base;

function resolveHandleProps(chrome: SurfaceChrome): Record<string, unknown> {
  const { sheetHandle } = chrome;
  if (chrome.surfaceMode !== "sheet") return { ...chrome.dragHandleProps };
  if (!sheetHandle?.enabled) return {};
  return {
    "data-sheet-handle": "true",
    "data-sheet-dragging": sheetHandle.dragging ? "true" : undefined,
    "data-detent": sheetHandle.detent,
    onPointerDown: sheetHandle.onPointerDown,
    onPointerMove: sheetHandle.onPointerMove,
    onPointerUp: sheetHandle.onPointerUp,
    onPointerCancel: sheetHandle.onPointerCancel,
    onLostPointerCapture: (event: ReactPointerEvent<HTMLElement>) => {
      if (event.target !== event.currentTarget) return;
      sheetHandle.onPointerCancel(event);
    },
    onClick: sheetHandle.onClick,
  };
}

export function SurfaceHeader(props: {
  readonly className?: string;
  readonly title?: ReactNode;
  readonly actions?: ReactNode;
  readonly actionsClassName?: string;
  readonly onClose?: () => void;
  readonly closeLabel?: string;
  readonly closeClassName?: string;
  readonly closeTip?: string;
  readonly children?: ReactNode;
}): ReactElement {
  const chrome = useContext(SurfaceChromeContext);
  const showPill =
    chrome.surfaceMode === "sheet" && Boolean(chrome.sheetHandle?.enabled);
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
    <header
      className={joinClass("ov-hd ov-split ov-min0 ov-gap-8", props.className)}
      {...resolveHandleProps(chrome)}
    >
      {showPill && <span className="ov-hd-pill" aria-hidden="true" />}
      {props.children ?? (
        <div className="ov-hd-title ov-inline ov-fill ov-fg">{props.title}</div>
      )}
      {props.actions ? (
        <span
          className={joinClass(
            "ov-inline ov-fixed ov-gap-2",
            props.actionsClassName,
          )}
        >
          {props.actions}
          {closeButton}
        </span>
      ) : (
        closeButton
      )}
    </header>
  );
}
