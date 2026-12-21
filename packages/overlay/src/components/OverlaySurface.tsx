/**
 * Shared visualViewport-bounded stage and dialog shell for overlay surfaces
 * (`CommandSheet`, `SettingsModal`, `HostModal`, `SendPopover`,
 * `OutlinePopover`, `CommentsDrawer`, and `Popover`).
 *
 * Unifies scrim dismissal (pointerdown + click parity with zero click-through),
 * modal focus trap, desktop drag/resize, and bottom-anchored editorial tray
 * positioning from the single `useVisualViewport()` source of truth.
 */
import {
  useContext,
  useEffect,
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
import { usePresencePhase } from "../hooks/usePresencePhase.ts";
import type { ResizeHandleControl } from "../hooks/useResizableSurface.ts";
import { useVisualViewportSelect } from "../viewport.ts";
import { ResizeHandles } from "./ResizeHandles.tsx";
import { SurfacePresenceContext } from "./surfacePresence.ts";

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

function resolveSurfaceDialogAttrs(opts: {
  readonly isFloating: boolean;
  readonly surfaceMode: "floating" | "sheet";
  readonly props: OverlaySurfaceProps;
  readonly closing: boolean;
}): Record<string, string | undefined> {
  return {
    ...opts.props.dialogAttrs,
    "data-surface-mode": opts.surfaceMode,
    "data-closing": opts.closing ? "true" : undefined,
    "data-resizable":
      opts.isFloating && opts.props.resizeHandles?.enabled ? "true" : undefined,
    "data-resizing": opts.props.resizing ? "true" : undefined,
    "data-dragging": opts.props.drag?.draggingAttr,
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
  readonly closing: boolean;
}): ReactElement {
  const { surface, dialogRef, surfaceMode, isFloating, closing } = opts;
  const attrs = resolveSurfaceDialogAttrs({
    isFloating,
    surfaceMode,
    props: surface,
    closing,
  });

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
      {renderDialogContent(surface, surfaceMode, isFloating)}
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
  return (
    placement === "doc" ||
    ((placement === "sheet-bottom" || placement === "sheet-top") && !showScrim)
  );
}

/**
 * Publishes how far a sheet has to travel to leave its stage edge, so the
 * closed resting state sits fully off-screen whatever clearance the stage
 * keeps around the sheet.
 */
function setSheetRestOffset(
  dialog: HTMLDialogElement | null,
  stage: HTMLDivElement | null,
): void {
  if (!dialog || !stage) return;
  const rest =
    stage.dataset.placement === "sheet-top"
      ? -(dialog.offsetTop + dialog.offsetHeight)
      : stage.clientHeight - dialog.offsetTop;
  const value = `${Math.round(rest)}px`;
  if (dialog.style.getPropertyValue("--ov-sheet-rest") === value) return;
  // A closed sheet takes its new resting place at once. Only the phase
  // change itself should move it.
  const resting = dialog.dataset.phase !== "open";
  if (resting) dialog.style.transition = "none";
  dialog.style.setProperty("--ov-sheet-rest", value);
  if (resting) {
    dialog.getBoundingClientRect();
    dialog.style.transition = "";
  }
}

function resolveStageMeta(
  props: OverlaySurfaceProps,
  showScrim: boolean,
  closing: boolean,
): {
  readonly className: string;
  readonly placement: OverlaySurfacePlacement;
  readonly scrimInteractive: boolean;
  readonly closingAttrs: Record<string, string | boolean | undefined>;
} {
  return {
    className: props.stageClassName
      ? `ov-stage ${props.stageClassName}`
      : "ov-stage",
    placement: props.placement === "doc" ? "sheet-top" : props.placement,
    scrimInteractive: showScrim && !closing,
    closingAttrs: closing
      ? { "data-closing": "true", "aria-hidden": "true", inert: true }
      : {},
  };
}

export function OverlaySurface(props: OverlaySurfaceProps): ReactElement {
  const fallbackRef = useRef<HTMLDialogElement | null>(null);
  const dialogRef = props.dialogRef ?? fallbackRef;
  const surfaceMode = useVisualViewportSelect(selectSurfaceMode);
  const isFloating = surfaceMode === "floating";
  const stageRef = useRef<HTMLDivElement | null>(null);
  const { closing, onExited } = useContext(SurfacePresenceContext);
  usePresencePhase({
    targets: [dialogRef, stageRef],
    present: true,
    closing,
    onBeforePhase: () =>
      setSheetRestOffset(dialogRef.current, stageRef.current),
    onExited,
  });

  const focusOpts =
    closing || props.modalFocus === false ? NO_MODAL_FOCUS : props.modalFocus;
  useModalFocus(dialogRef, focusOpts);
  useEffect(() => {
    if (!closing) return;
    const container = dialogRef.current;
    if (!container) return;
    const root = container.getRootNode();
    const active =
      root instanceof ShadowRoot ? root.activeElement : document.activeElement;
    if (active instanceof HTMLElement && container.contains(active)) {
      active.blur();
    }
  }, [closing, dialogRef]);
  const scrimDownRef = useRef(false);

  const showScrim = shouldShowScrim(props.scrim, isFloating);
  const dialog = (
    <SurfaceDialog
      surface={props}
      dialogRef={dialogRef}
      surfaceMode={surfaceMode}
      isFloating={isFloating}
      closing={closing}
    />
  );

  if (shouldBypassStage(props.placement, isFloating, showScrim)) {
    return dialog;
  }

  const meta = resolveStageMeta(props, showScrim, closing);
  const onStagePointerDown = (
    event: ReactPointerEvent<HTMLDivElement>,
  ): void => {
    scrimDownRef.current = event.target === event.currentTarget;
  };
  const onStageClick = (event: ReactMouseEvent<HTMLDivElement>): void => {
    const valid = scrimDownRef.current && event.target === event.currentTarget;
    scrimDownRef.current = false;
    if (valid) props.onDismiss?.();
  };

  return (
    <div
      ref={stageRef}
      className={meta.className}
      role="presentation"
      data-placement={meta.placement}
      data-scrim={showScrim ? "true" : "false"}
      {...meta.closingAttrs}
      style={buildStageStyle(
        props.stageZIndex,
        props.stageTopClear,
        props.stageBottomClear,
      )}
      onPointerDown={meta.scrimInteractive ? onStagePointerDown : undefined}
      onClick={meta.scrimInteractive ? onStageClick : undefined}
    >
      {dialog}
    </div>
  );
}
