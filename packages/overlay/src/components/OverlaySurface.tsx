/**
 * Shared visualViewport-bounded stage and dialog shell for overlay surfaces
 * (`CommandSheet`, `SettingsModal`, `HubSwitcher`, `SendPopover`,
 * `OutlinePopover`, `CommentsDrawer`, and `Popover`).
 *
 * Unifies scrim dismissal (pointerdown + click parity with zero click-through),
 * modal focus trap, desktop drag/resize, and mobile sheet grabber sizing from
 * the single `useVisualViewport()` source of truth.
 */
import {
  useRef,
  type CSSProperties,
  type KeyboardEvent as ReactKeyboardEvent,
  type MouseEvent as ReactMouseEvent,
  type PointerEvent as ReactPointerEvent,
  type ReactElement,
  type ReactNode,
  type RefObject,
} from "react";
import {
  composeSurfaceTranslate,
  type DragHandleProps,
  type DraggableSurface,
  type SurfaceOffset,
} from "../hooks/useDraggableSurface.ts";
import {
  useModalFocus,
  type ModalFocusOptions,
} from "../hooks/useModalFocus.ts";
import type { ResizeHandleControl } from "../hooks/useResizableSurface.ts";
import type { SheetGrabberControl } from "../hooks/useSheetResize.ts";
import { useVisualViewportSelect } from "../viewport.ts";
import { ResizeHandles } from "./ResizeHandles.tsx";
import { SheetGrabber } from "./SheetGrabber.tsx";

const NO_MODAL_FOCUS: ModalFocusOptions = {
  autoFocus: false,
  lockScroll: false,
};

export type OverlaySurfacePlacement =
  | "center"
  | "spotlight"
  | "sheet-bottom"
  | "sheet-top"
  | "doc";

export type OverlaySurfaceScrim = "always" | "sheet" | "none";

export interface OverlaySurfaceProps {
  readonly dialogRef?: RefObject<HTMLDialogElement | null>;
  readonly className: string;
  readonly stageClassName?: string;
  readonly ariaLabel?: string;
  readonly ariaLabelledBy?: string;
  readonly ariaModal?: boolean;
  readonly placement: OverlaySurfacePlacement;
  readonly scrim: OverlaySurfaceScrim;
  readonly fullBleedOnNarrow?: boolean;
  readonly stageZIndex?: string;
  readonly stageTopClear?: number;
  readonly stageBottomClear?: number;
  /** Inline positioning used ONLY when `surfaceMode === "floating"` (e.g. dock-anchored or doc-anchored). */
  readonly floatingStyle?: CSSProperties;
  /** Inline style applied to `<dialog>` in sheet mode (e.g. `sheetResize.style`). */
  readonly sheetStyle?: CSSProperties;
  /** Base CSS `translate` (e.g. `"0 -50%"`) composed with drag/resize offsets in floating mode. */
  readonly floatingBaseTranslate?: string;
  readonly dialogAttrs?: Readonly<Record<string, string | undefined>>;
  readonly drag?: DraggableSurface;
  readonly resizeShift?: SurfaceOffset;
  readonly resizeHandles?: ResizeHandleControl;
  readonly resizing?: boolean;
  readonly sheetGrabber?: SheetGrabberControl;
  readonly sheetGrabberEdge?: "top" | "bottom" | "none";
  readonly modalFocus?: ModalFocusOptions | false;
  readonly onDismiss?: () => void;
  readonly onKeyDown?: (event: ReactKeyboardEvent<HTMLDialogElement>) => void;
  readonly children:
    | ReactNode
    | ((ctx: {
        readonly surfaceMode: "floating" | "sheet";
        readonly dragHandleProps: DragHandleProps;
      }) => ReactNode);
}

const selectSurfaceMode = (snap: {
  readonly surfaceMode: "floating" | "sheet";
}): "floating" | "sheet" => snap.surfaceMode;

function buildStageStyle(
  stageZIndex: string | undefined,
  stageTopClear: number | undefined,
  stageBottomClear: number | undefined,
): CSSProperties {
  const vars: Record<string, string> = {};
  if (stageZIndex) vars["--stage-z"] = stageZIndex;
  if (stageTopClear !== undefined) {
    vars["--stage-top-clear"] = `${Math.max(0, Math.round(stageTopClear))}px`;
  }
  if (stageBottomClear !== undefined) {
    vars["--stage-bottom-clear"] =
      `${Math.max(0, Math.round(stageBottomClear))}px`;
  }
  return vars;
}

function resolveDialogStyle(
  isFloating: boolean,
  props: OverlaySurfaceProps,
): CSSProperties {
  if (!isFloating) return props.sheetStyle ?? {};
  const translate = composeSurfaceTranslate({
    base: props.floatingBaseTranslate,
    resize: props.resizeShift,
    drag: props.drag?.offset,
  });
  return {
    ...props.floatingStyle,
    ...(translate ? { translate } : {}),
  };
}

function resolveGrabberEdge(
  isFloating: boolean,
  props: OverlaySurfaceProps,
): "top" | "bottom" | "none" {
  if (isFloating || !props.sheetGrabber || props.sheetGrabberEdge === "none") {
    return "none";
  }
  return props.sheetGrabberEdge ?? props.sheetGrabber.edge;
}

function resolveSurfaceDialogAttrs(
  isFloating: boolean,
  surfaceMode: "floating" | "sheet",
  props: OverlaySurfaceProps,
): Record<string, string | undefined> {
  return {
    ...props.dialogAttrs,
    "data-surface-mode": surfaceMode,
    "data-resizable":
      isFloating && props.resizeHandles?.enabled ? "true" : undefined,
    "data-resizing": props.resizing ? "true" : undefined,
    "data-dragging": props.drag?.draggingAttr,
  };
}

function renderDialogContent(
  props: OverlaySurfaceProps,
  surfaceMode: "floating" | "sheet",
  isFloating: boolean,
): ReactNode {
  const dragHandleProps: DragHandleProps = isFloating
    ? (props.drag?.handleProps ?? {})
    : {};
  return typeof props.children === "function"
    ? props.children({ surfaceMode, dragHandleProps })
    : props.children;
}

function SurfaceDialog(opts: {
  readonly surface: OverlaySurfaceProps;
  readonly dialogRef: RefObject<HTMLDialogElement | null>;
  readonly surfaceMode: "floating" | "sheet";
  readonly isFloating: boolean;
}): ReactElement {
  const { surface, dialogRef, surfaceMode, isFloating } = opts;
  const grabberEdge = resolveGrabberEdge(isFloating, surface);
  const grabber = surface.sheetGrabber;
  const attrs = resolveSurfaceDialogAttrs(isFloating, surfaceMode, surface);

  return (
    <dialog
      ref={dialogRef}
      open
      tabIndex={-1}
      className={`ov-surface ${surface.className}`}
      aria-label={surface.ariaLabel}
      aria-labelledby={surface.ariaLabelledBy}
      aria-modal={surface.ariaModal ? "true" : undefined}
      {...attrs}
      style={resolveDialogStyle(isFloating, surface)}
      onKeyDown={surface.onKeyDown}
    >
      {grabberEdge === "top" && grabber && <SheetGrabber control={grabber} />}
      {renderDialogContent(surface, surfaceMode, isFloating)}
      {grabberEdge === "bottom" && grabber && (
        <SheetGrabber control={grabber} />
      )}
      {isFloating && surface.resizeHandles && (
        <ResizeHandles control={surface.resizeHandles} />
      )}
    </dialog>
  );
}

function shouldShowScrim(
  scrim: OverlaySurfaceScrim,
  isFloating: boolean,
): boolean {
  return scrim === "always" || (scrim === "sheet" && !isFloating);
}

function shouldBypassStage(
  placement: OverlaySurfacePlacement,
  isFloating: boolean,
  showScrim: boolean,
): boolean {
  if (!isFloating) return false;
  return placement === "doc" || (placement === "sheet-bottom" && !showScrim);
}

export function OverlaySurface(props: OverlaySurfaceProps): ReactElement {
  const fallbackRef = useRef<HTMLDialogElement | null>(null);
  const dialogRef = props.dialogRef ?? fallbackRef;
  const surfaceMode = useVisualViewportSelect(selectSurfaceMode);
  const isFloating = surfaceMode === "floating";

  const focusOpts =
    props.modalFocus === false ? NO_MODAL_FOCUS : props.modalFocus;
  useModalFocus(dialogRef, focusOpts);
  const scrimDownRef = useRef(false);

  const showScrim = shouldShowScrim(props.scrim, isFloating);
  const dialog = (
    <SurfaceDialog
      surface={props}
      dialogRef={dialogRef}
      surfaceMode={surfaceMode}
      isFloating={isFloating}
    />
  );

  if (shouldBypassStage(props.placement, isFloating, showScrim)) {
    return dialog;
  }

  const onStagePointerDown = (
    event: ReactPointerEvent<HTMLDivElement>,
  ): void => {
    scrimDownRef.current = event.target === event.currentTarget;
  };

  const onStageClick = (event: ReactMouseEvent<HTMLDivElement>): void => {
    const valid = scrimDownRef.current && event.target === event.currentTarget;
    scrimDownRef.current = false;
    if (!valid || !props.onDismiss) return;
    props.onDismiss();
  };

  const stagePlacement =
    props.placement === "doc" ? "sheet-top" : props.placement;
  const stageClass = props.stageClassName
    ? `ov-stage ${props.stageClassName}`
    : "ov-stage";

  return (
    <div
      className={stageClass}
      role="presentation"
      data-placement={stagePlacement}
      data-scrim={showScrim ? "true" : "false"}
      data-full-bleed={props.fullBleedOnNarrow ? "true" : undefined}
      style={buildStageStyle(
        props.stageZIndex,
        props.stageTopClear,
        props.stageBottomClear,
      )}
      onPointerDown={showScrim ? onStagePointerDown : undefined}
      onClick={showScrim ? onStageClick : undefined}
    >
      {dialog}
    </div>
  );
}
