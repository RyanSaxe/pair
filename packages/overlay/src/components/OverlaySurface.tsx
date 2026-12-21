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
  createContext,
  useContext,
  useEffect,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent as ReactKeyboardEvent,
  type MouseEvent as ReactMouseEvent,
  type PointerEvent as ReactPointerEvent,
  type ReactElement,
  type ReactNode,
  type RefObject,
} from "react";
import type { OverlaySurface as OverlaySurfaceState } from "../state/surface.ts";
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
import { useVisualViewportSelect } from "../viewport.ts";
import { ResizeHandles } from "./ResizeHandles.tsx";

const NO_MODAL_FOCUS: ModalFocusOptions = {
  autoFocus: false,
  lockScroll: false,
};

const SHEET_EXIT_MS = 270;
const ANIMATABLE_SHEET_SURFACES = new Set<OverlaySurfaceState["kind"]>([
  "sheet",
  "send",
  "outline",
  "comments",
  "settings",
  "host-modal",
  "popover",
]);

function prefersReducedMotion(): boolean {
  return (
    typeof window !== "undefined" &&
    typeof window.matchMedia === "function" &&
    window.matchMedia("(prefers-reduced-motion: reduce)").matches
  );
}

export const SurfaceClosingContext = createContext(false);

/**
 * Retains the closing sheet surface briefly when transitioning to idle in
 * sheet mode so every mobile/touch drawer shares the exact same smooth
 * open and close slider animation.
 */
export function useClosingSheetSurface(
  surface: OverlaySurfaceState,
  isSheetMode: boolean,
): { readonly surface: OverlaySurfaceState; readonly closing: boolean } {
  const [prevSurface, setPrevSurface] = useState<OverlaySurfaceState>(surface);
  const [exiting, setExiting] = useState<OverlaySurfaceState | null>(null);

  if (prevSurface !== surface) {
    const prev = prevSurface;
    setPrevSurface(surface);
    if (
      surface.kind === "idle" &&
      isSheetMode &&
      ANIMATABLE_SHEET_SURFACES.has(prev.kind) &&
      !prefersReducedMotion()
    ) {
      setExiting(prev);
    } else if (exiting !== null) {
      setExiting(null);
    }
  }

  useEffect(() => {
    if (!exiting) return undefined;
    const id = window.setTimeout(() => setExiting(null), SHEET_EXIT_MS);
    return (): void => window.clearTimeout(id);
  }, [exiting]);

  if (surface.kind === "idle" && exiting) {
    return { surface: exiting, closing: true };
  }
  return { surface, closing: false };
}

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

const CONSOLE_EXIT_MS = 280;

/**
 * Keeps the last visible value mounted briefly while transitioning to hidden
 * so floating chrome (such as TopEdgeConsole) can slide smoothly off-edge
 * instead of snapping out of existence.
 */
function nextRetainedExitState<T>(
  state: { readonly retained: T | undefined; readonly exiting: boolean },
  active: T | undefined,
): { readonly retained: T | undefined; readonly exiting: boolean } | null {
  if (active !== undefined) {
    return state.retained !== active || state.exiting
      ? { retained: active, exiting: false }
      : null;
  }
  if (state.retained === undefined || state.exiting) return null;
  return prefersReducedMotion()
    ? { retained: undefined, exiting: false }
    : { retained: state.retained, exiting: true };
}

export function useRetainedExit<T>(
  value: T | undefined,
  visible: boolean,
  durationMs = CONSOLE_EXIT_MS,
): { readonly value: T | undefined; readonly exited: boolean } {
  const active = visible ? value : undefined;
  const [state, setState] = useState<{
    readonly retained: T | undefined;
    readonly exiting: boolean;
  }>(() => ({ retained: active, exiting: false }));

  const next = nextRetainedExitState(state, active);
  if (next) setState(next);

  useEffect(() => {
    if (!state.exiting) return undefined;
    const id = window.setTimeout(
      () => setState({ retained: undefined, exiting: false }),
      durationMs,
    );
    return (): void => window.clearTimeout(id);
  }, [durationMs, state.exiting]);

  if (active !== undefined) return { value: active, exited: false };
  return {
    value: state.exiting ? state.retained : undefined,
    exited: state.exiting,
  };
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
  const closing = useContext(SurfaceClosingContext);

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
