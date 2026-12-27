import {
  createContext,
  useContext,
  type PointerEvent as ReactPointerEvent,
  type ReactElement,
  type ReactNode,
  useCallback,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent as ReactKeyboardEvent,
  type MouseEvent as ReactMouseEvent,
  type RefObject,
} from "react";
import { X } from "lucide-react";
import {
  type DragHandleProps,
  composeSurfaceTranslate,
  type ResizeEdge,
  type ResizeHandleControl,
  type SurfaceInteraction,
} from "../hooks/surfaceInteraction.ts";
import {
  type SurfaceMode,
  isCoarsePointer,
  useSurfaceMode,
} from "../viewport.ts";
import { useBlurOnClose, usePresencePhase } from "../hooks/surfaceMotion.ts";
import {
  useModalFocus,
  type ModalFocusOptions,
} from "../hooks/useModalFocus.ts";
import type { OverlaySurface as OverlaySurfaceState } from "../store/overlayStore.ts";

interface SurfaceChrome {
  readonly surfaceMode: SurfaceMode;
  readonly dragHandleProps: DragHandleProps;
}

const SurfaceChromeContext = createContext<SurfaceChrome>({
  surfaceMode: "floating",
  dragHandleProps: {},
});

const joinClass = (base: string, extra?: string): string =>
  extra ? `${base} ${extra}` : base;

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
      {...(chrome.surfaceMode === "floating" ? chrome.dragHandleProps : {})}
    >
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

type SurfaceSlideEdge = "left" | "right";

interface SurfacePresence {
  readonly closing: boolean;
  readonly slideEdge?: SurfaceSlideEdge;
  readonly onExited: () => void;
}
const OPEN_PRESENCE: SurfacePresence = { closing: false, onExited: () => {} };
const SurfacePresenceContext = createContext<SurfacePresence>(OPEN_PRESENCE);

export const useSurfacePresence = (): SurfacePresence =>
  useContext(SurfacePresenceContext);

function resolveHorizontalHandoff(
  from: SurfaceKind,
  to: SurfaceKind,
): {
  readonly exitEdge?: SurfaceSlideEdge;
  readonly enterEdge?: SurfaceSlideEdge;
} {
  if (from === "popover" && to === "sheet") {
    return { exitEdge: "right", enterEdge: "left" };
  }
  if (from === "sheet" && to === "popover") {
    return { exitEdge: "left", enterEdge: "right" };
  }
  return {};
}

type SurfaceKind = OverlaySurfaceState["kind"];
const EXIT_ANIMATED_SURFACES = new Set<SurfaceKind>([
  "sheet",
  "send",
  "outline",
  "compare",
  "comments",
  "settings",
  "host-modal",
  "popover",
  "stage",
  "lightbox",
]);

function createSlotCache() {
  let cached: ReactNode = null;
  return {
    sync: (open: boolean, children: ReactNode): ReactNode => {
      if (open) cached = children;
      return open ? children : cached;
    },
  };
}

function SurfaceLayerSlot(props: {
  readonly presence: SurfacePresence;
  readonly children?: ReactNode;
}): ReactElement {
  const [cache] = useState(createSlotCache);
  return (
    <SurfacePresenceContext.Provider value={props.presence}>
      {cache.sync(!props.presence.closing, props.children)}
    </SurfacePresenceContext.Provider>
  );
}

interface LayerTransition {
  readonly exiting: SurfaceKind | null;
  readonly exitEdge?: SurfaceSlideEdge;
  readonly enterEdge?: SurfaceSlideEdge;
}

const IDLE_TRANSITION: LayerTransition = { exiting: null };

export function SurfaceLayers(props: {
  readonly kind: SurfaceKind;
  readonly children: ReactNode;
}): ReactElement {
  const [prevKind, setPrevKind] = useState(props.kind);
  const [transition, setTransition] =
    useState<LayerTransition>(IDLE_TRANSITION);
  if (prevKind !== props.kind) {
    const handoff = resolveHorizontalHandoff(prevKind, props.kind);
    let nextExiting: SurfaceKind | null =
      transition.exiting === props.kind ? null : transition.exiting;
    if (EXIT_ANIMATED_SURFACES.has(prevKind)) nextExiting = prevKind;
    setPrevKind(props.kind);
    setTransition({
      exiting: nextExiting,
      exitEdge: nextExiting === prevKind ? handoff.exitEdge : undefined,
      enterEdge: handoff.enterEdge,
    });
  }
  const onExited = useCallback((): void => setTransition(IDLE_TRANSITION), []);
  const closingPresence = useMemo<SurfacePresence>(
    () => ({ closing: true, slideEdge: transition.exitEdge, onExited }),
    [transition.exitEdge, onExited],
  );
  const openPresence = useMemo<SurfacePresence>(
    () =>
      transition.enterEdge
        ? {
            closing: false,
            slideEdge: transition.enterEdge,
            onExited: () => {},
          }
        : OPEN_PRESENCE,
    [transition.enterEdge],
  );
  const activeExit =
    transition.exiting === props.kind ? null : transition.exiting;
  return (
    <>
      {activeExit !== null && (
        <SurfaceLayerSlot key={activeExit} presence={closingPresence} />
      )}
      <SurfaceLayerSlot key={props.kind} presence={openPresence}>
        {props.children}
      </SurfaceLayerSlot>
    </>
  );
}

const NO_MODAL_FOCUS: ModalFocusOptions = {
  autoFocus: false,
  lockScroll: false,
};

/** Focus policy shared by the panels that open beside a dock button. */
export const dockPanelFocus = (
  dockAct: string,
  surfaceMode: SurfaceMode,
): ModalFocusOptions => ({
  autoFocus: !isCoarsePointer(),
  focusContainer: !isCoarsePointer(),
  restoreSelector: `[data-act="${dockAct}"]`,
  lockScroll: surfaceMode === "sheet",
});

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

type OverlaySurfacePlacement = "center" | "spotlight" | "sheet-top" | "doc";

/** `stage-class` dims through the stage's own CSS class, not the shared scrim. */
type OverlaySurfaceScrim = "always" | "sheet" | "stage-class" | "none";

interface OverlaySurfaceProps {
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
          onLostPointerCapture={control.onPointerUp}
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
  if (!isFloating) return props.sheetStyle ?? {};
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
  return placement === "doc" || (placement === "sheet-top" && !showScrim);
}

function buildInteractionAttrs(
  isFloating: boolean,
  ix: SurfaceInteraction | undefined,
): Record<string, string | undefined> {
  if (!ix) return {};
  return {
    "data-resizable":
      isFloating && ix.resizeHandles.enabled ? "true" : undefined,
    "data-resized": isFloating && ix.size ? "true" : undefined,
    "data-resizing": ix.resizing ? "true" : undefined,
    "data-dragging": ix.draggingAttr,
  };
}

function buildDialogAttrs(opts: {
  readonly surface: OverlaySurfaceProps;
  readonly surfaceMode: SurfaceMode;
  readonly isFloating: boolean;
  readonly closing: boolean;
  readonly slideEdge?: SurfaceSlideEdge;
}): Record<string, string | undefined> {
  return {
    ...opts.surface.dialogAttrs,
    "data-surface-mode": opts.surfaceMode,
    "data-closing": opts.closing ? "true" : undefined,
    "data-slide-edge": opts.slideEdge,
    ...buildInteractionAttrs(opts.isFloating, opts.surface.interaction),
  };
}

function SurfaceDialog(opts: {
  readonly surface: OverlaySurfaceProps;
  readonly dialogRef: RefObject<HTMLDialogElement | null>;
  readonly surfaceMode: SurfaceMode;
  readonly isFloating: boolean;
  readonly closing: boolean;
  readonly slideEdge?: SurfaceSlideEdge;
}): ReactElement {
  const { surface, dialogRef, surfaceMode, isFloating } = opts;
  const ix = surface.interaction;
  const chrome = useMemo<SurfaceChrome>(
    () => ({
      surfaceMode,
      dragHandleProps: isFloating ? (ix?.dragHandleProps ?? {}) : {},
    }),
    [surfaceMode, isFloating, ix?.dragHandleProps],
  );
  return (
    <dialog
      ref={dialogRef}
      open
      tabIndex={-1}
      className={`ov-surface ov-col ov-fg ${surface.className}`}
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
    interactive: (showScrim || props.scrim === "stage-class") && !closing,
    closingAttrs: closing
      ? { "data-closing": "true", "aria-hidden": "true" as const, inert: true }
      : {},
  };
}

function syncClosingKeyboardInset(
  el: HTMLDialogElement | null,
  freeze: boolean,
): void {
  if (!el) return;
  if (!freeze) {
    el.style.removeProperty("--vv-kb-inset");
    el.style.removeProperty("--vv-kb-ms");
    return;
  }
  const inset =
    window.getComputedStyle(el).getPropertyValue("--vv-kb-inset").trim() ||
    "0px";
  el.style.setProperty("--vv-kb-inset", inset);
  el.style.setProperty("--vv-kb-ms", "0ms");
}

export function OverlaySurface(props: OverlaySurfaceProps): ReactElement {
  const fallbackRef = useRef<HTMLDialogElement | null>(null);
  const dialogRef = props.dialogRef ?? fallbackRef;
  const surfaceMode = useSurfaceMode();
  const isFloating = surfaceMode === "floating";
  const stageRef = useRef<HTMLDivElement | null>(null);
  const { closing, slideEdge, onExited } = useContext(SurfacePresenceContext);

  usePresencePhase({
    targets: [dialogRef, stageRef],
    present: true,
    closing,
    deferExitToFirstPaint: Boolean(slideEdge) && !isFloating,
    onBeforePhase: () =>
      syncClosingKeyboardInset(dialogRef.current, closing && !isFloating),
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
      slideEdge={slideEdge}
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
      data-slide-edge={slideEdge}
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
