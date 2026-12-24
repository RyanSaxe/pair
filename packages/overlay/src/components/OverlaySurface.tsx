/**
 * Shared visualViewport-bounded stage, dialog shell, 8-edge desktop resize
 * handles, and `SurfaceChromeContext` for all overlay surfaces.
 */
import {
  createContext,
  useCallback,
  useContext,
  useMemo,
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
import { X } from "lucide-react";
import {
  composeSurfaceTranslate,
  type DragHandleProps,
  type ResizeEdge,
  type ResizeHandleControl,
  type SheetHeaderHandle,
  type SurfaceInteraction,
} from "../hooks/surfaceInteraction.ts";
import { useBlurOnClose, usePresencePhase } from "../hooks/surfaceMotion.ts";
import {
  useModalFocus,
  type ModalFocusOptions,
} from "../hooks/useModalFocus.ts";
import type { OverlaySurface as OverlaySurfaceState } from "../store/overlayStore.ts";
import { useVisualViewportSelect } from "../viewport.ts";

export interface SurfacePresence {
  readonly closing: boolean;
  readonly onExited: () => void;
}
const OPEN_PRESENCE: SurfacePresence = { closing: false, onExited: () => {} };
export const SurfacePresenceContext =
  createContext<SurfacePresence>(OPEN_PRESENCE);

type SurfaceKind = OverlaySurfaceState["kind"];
const EXIT_ANIMATED_SURFACES = new Set<SurfaceKind>([
  "sheet",
  "send",
  "outline",
  "comments",
  "settings",
  "host-modal",
  "popover",
]);

function SurfaceLayerSlot(props: {
  readonly presence: SurfacePresence;
  readonly children?: ReactNode;
}): ReactElement {
  const [lastOpen, setLastOpen] = useState(props.children);
  if (!props.presence.closing && lastOpen !== props.children) {
    setLastOpen(props.children);
  }
  return (
    <SurfacePresenceContext.Provider value={props.presence}>
      {props.presence.closing ? lastOpen : props.children}
    </SurfacePresenceContext.Provider>
  );
}

export function SurfaceLayers(props: {
  readonly kind: SurfaceKind;
  readonly children: ReactNode;
}): ReactElement {
  const [prevKind, setPrevKind] = useState(props.kind);
  const [exiting, setExiting] = useState<SurfaceKind | null>(null);
  if (prevKind !== props.kind) {
    setPrevKind(props.kind);
    let next: SurfaceKind | null = exiting === props.kind ? null : exiting;
    if (EXIT_ANIMATED_SURFACES.has(prevKind)) next = prevKind;
    if (next !== exiting) setExiting(next);
  }
  const onExited = useCallback((): void => setExiting(null), []);
  const closingPresence = useMemo<SurfacePresence>(
    () => ({ closing: true, onExited }),
    [onExited],
  );
  const activeExit = exiting === props.kind ? null : exiting;
  return (
    <>
      {activeExit !== null && (
        <SurfaceLayerSlot key={activeExit} presence={closingPresence} />
      )}
      <SurfaceLayerSlot key={props.kind} presence={OPEN_PRESENCE}>
        {props.children}
      </SurfaceLayerSlot>
    </>
  );
}

const NO_MODAL_FOCUS: ModalFocusOptions = {
  autoFocus: false,
  lockScroll: false,
};
const RESIZE_EDGES: readonly ResizeEdge[] = [
  "n",
  "s",
  "e",
  "w",
  "ne",
  "nw",
  "se",
  "sw",
];

export interface SurfaceChrome {
  readonly surfaceMode: "floating" | "sheet";
  readonly dragHandleProps: DragHandleProps;
  readonly sheetHandle?: SheetHeaderHandle;
}

const DEFAULT_SURFACE_CHROME: SurfaceChrome = {
  surfaceMode: "floating",
  dragHandleProps: {},
};

const SurfaceChromeContext = createContext<SurfaceChrome>(
  DEFAULT_SURFACE_CHROME,
);

export function useSurfaceChrome(): SurfaceChrome {
  return useContext(SurfaceChromeContext);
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
  readonly floatingStyle?: CSSProperties;
  readonly sheetStyle?: CSSProperties;
  readonly floatingBaseTranslate?: string;
  readonly dialogAttrs?: Readonly<Record<string, string | undefined>>;
  readonly interaction?: SurfaceInteraction;
  readonly modalFocus?: ModalFocusOptions | false;
  readonly onDismiss?: () => void;
  readonly onKeyDown?: (event: ReactKeyboardEvent<HTMLDialogElement>) => void;
  readonly children: ReactNode;
}

const selectSurfaceMode = (snap: {
  readonly surfaceMode: "floating" | "sheet";
}): "floating" | "sheet" => snap.surfaceMode;

function ResizeHandles(props: {
  readonly control: ResizeHandleControl;
}): ReactElement | null {
  const { control } = props;
  if (!control.enabled) return null;
  return (
    <>
      {RESIZE_EDGES.map((edge) => (
        <div
          key={edge}
          className="rz"
          data-edge={edge}
          data-active={control.activeEdge === edge ? "true" : undefined}
          aria-hidden="true"
          onMouseDown={(event) => event.preventDefault()}
          onPointerDown={(event) => control.onPointerDown(edge, event)}
          onPointerMove={control.onPointerMove}
          onPointerUp={control.onPointerUp}
          onPointerCancel={control.onPointerCancel}
          onLostPointerCapture={control.onPointerCancel}
          onDoubleClick={control.onReset}
        />
      ))}
    </>
  );
}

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
  if (!isFloating) {
    if (props.sheetStyle) return props.sheetStyle;
    return props.placement === "sheet-bottom"
      ? (props.interaction?.sheetStyle ?? {})
      : {};
  }
  const translate = composeSurfaceTranslate({
    base: props.floatingBaseTranslate,
    resize: props.interaction?.shift,
    drag: props.interaction?.dragOffset,
  });
  return {
    ...props.floatingStyle,
    ...(translate ? { translate } : {}),
  };
}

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
  const resting = dialog.dataset.phase !== "open";
  if (resting) dialog.style.transition = "none";
  dialog.style.setProperty("--ov-sheet-rest", value);
  if (resting) {
    dialog.getBoundingClientRect();
    dialog.style.transition = "";
  }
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

function buildDialogAttrs(opts: {
  readonly surface: OverlaySurfaceProps;
  readonly surfaceMode: "floating" | "sheet";
  readonly isFloating: boolean;
  readonly closing: boolean;
}): Record<string, string | undefined> {
  const ix = opts.surface.interaction;
  return {
    ...opts.surface.dialogAttrs,
    "data-surface-mode": opts.surfaceMode,
    "data-closing": opts.closing ? "true" : undefined,
    "data-resizable":
      opts.isFloating && ix?.resizeHandles.enabled ? "true" : undefined,
    "data-resizing": ix?.resizing ? "true" : undefined,
    "data-dragging": ix?.draggingAttr,
  };
}

function SurfaceDialog(opts: {
  readonly surface: OverlaySurfaceProps;
  readonly dialogRef: RefObject<HTMLDialogElement | null>;
  readonly surfaceMode: "floating" | "sheet";
  readonly isFloating: boolean;
  readonly closing: boolean;
}): ReactElement {
  const { surface, dialogRef, surfaceMode, isFloating } = opts;
  const ix = surface.interaction;
  const chrome = useMemo<SurfaceChrome>(
    () => ({
      surfaceMode,
      dragHandleProps: isFloating ? (ix?.dragHandleProps ?? {}) : {},
      sheetHandle: ix?.sheetHandle,
    }),
    [surfaceMode, isFloating, ix?.dragHandleProps, ix?.sheetHandle],
  );
  return (
    <dialog
      ref={dialogRef}
      open
      tabIndex={-1}
      className={`ov-surface ${surface.className}`}
      aria-label={surface.ariaLabel}
      aria-labelledby={surface.ariaLabelledBy}
      aria-modal={surface.ariaModal ? "true" : undefined}
      {...buildDialogAttrs(opts)}
      style={resolveDialogStyle(isFloating, surface)}
      onKeyDown={surface.onKeyDown}
    >
      <SurfaceChromeContext.Provider value={chrome}>
        {surface.children}
      </SurfaceChromeContext.Provider>
      {isFloating && ix && <ResizeHandles control={ix.resizeHandles} />}
    </dialog>
  );
}

function resolveStageProps(
  props: OverlaySurfaceProps,
  showScrim: boolean,
  closing: boolean,
) {
  return {
    className: props.stageClassName
      ? `ov-stage ${props.stageClassName}`
      : "ov-stage",
    placement: props.placement === "doc" ? "sheet-top" : props.placement,
    interactive: showScrim && !closing,
    closingAttrs: closing
      ? { "data-closing": "true", "aria-hidden": "true" as const, inert: true }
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
  useModalFocus(
    dialogRef,
    closing || props.modalFocus === false ? NO_MODAL_FOCUS : props.modalFocus,
  );
  useBlurOnClose(closing, dialogRef);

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
  if (shouldBypassStage(props.placement, isFloating, showScrim)) return dialog;

  const stage = resolveStageProps(props, showScrim, closing);
  const onStagePointerDown = (ev: ReactPointerEvent<HTMLDivElement>): void => {
    scrimDownRef.current = ev.target === ev.currentTarget;
  };
  const onStageClick = (ev: ReactMouseEvent<HTMLDivElement>): void => {
    const valid = scrimDownRef.current && ev.target === ev.currentTarget;
    scrimDownRef.current = false;
    if (valid) props.onDismiss?.();
  };
  return (
    <div
      ref={stageRef}
      className={stage.className}
      role="presentation"
      data-placement={stage.placement}
      data-scrim={showScrim ? "true" : "false"}
      {...stage.closingAttrs}
      style={buildStageStyle(
        props.stageZIndex,
        props.stageTopClear,
        props.stageBottomClear,
      )}
      onPointerDown={stage.interactive ? onStagePointerDown : undefined}
      onClick={stage.interactive ? onStageClick : undefined}
    >
      {dialog}
    </div>
  );
}

// ── Shared Surface Header ──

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

const joinClass = (base: string, extra?: string): string =>
  extra ? `${base} ${extra}` : base;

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
    onLostPointerCapture: (event: ReactPointerEvent<HTMLElement>) => {
      if (event.target !== event.currentTarget) return;
      sheetHandle.onPointerCancel(event);
    },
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
