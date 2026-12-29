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
import { edgeOfSlot, type DockSlot } from "../dock/dockGeometry.ts";
import {
  type DragHandleProps,
  type SurfaceInteraction,
  type SurfaceKey,
  type SurfaceOffset,
  useSurfaceInteraction,
} from "../hooks/surfaceDragResize.ts";
import { computeDesktopDockPanelStyle } from "../dockPanelLayout.ts";
import { ResizeHandles } from "./SurfaceResizeHandles.tsx";
import {
  type SurfaceMode,
  isCoarsePointer,
  useSurfaceMode,
  useVisualViewportSelect,
} from "../viewport.ts";
import { usePresencePhase } from "../hooks/surfaceMotion.ts";
import {
  useBlurOnClose,
  useModalFocus,
  type ModalFocusOptions,
} from "../hooks/useModalFocus.ts";
import {
  type SurfaceSlideEdge,
  type SurfaceTransitionStore,
  useSurfaceTransition,
} from "../state/surfaceStack.ts";
import type { OverlaySurface as OverlaySurfaceState } from "../store/overlayStore.ts";

const axisExpr = (px: number, cssVar: string): string =>
  px === 0 ? `var(${cssVar}, 0px)` : `calc(${px}px + var(${cssVar}, 0px))`;

function formatOffsetTranslate(
  x: number,
  y: number,
  centered: boolean,
): string {
  return centered ? `${x}px calc(-50% + ${y}px)` : `${x}px ${y}px`;
}

function formatResizeTranslate(
  x: number,
  y: number,
  centered: boolean,
): string {
  const tx = axisExpr(x, "--rz-dx");
  const dy = y === 0 ? "var(--rz-dy, 0px)" : `${y}px + var(--rz-dy, 0px)`;
  return `${tx} ${centered ? `calc(-50% + ${dy})` : axisExpr(y, "--rz-dy")}`;
}

function composeSurfaceTranslate(opts: {
  readonly base?: string;
  readonly drag?: SurfaceOffset;
  readonly hasResize?: boolean;
}): string | undefined {
  const x = opts.drag?.x ?? 0;
  const y = opts.drag?.y ?? 0;
  const centered = opts.base === "0 -50%";
  if (opts.hasResize) return formatResizeTranslate(x, y, centered);
  return x === 0 && y === 0 ? opts.base : formatOffsetTranslate(x, y, centered);
}

export function useDockAnchoredSurface(opts: {
  readonly surfaceKey: SurfaceKey;
  readonly dialogRef: RefObject<HTMLElement | null>;
  readonly dockSlot: DockSlot;
  readonly dockFolded: boolean;
  readonly defaultWidth: number;
  readonly maxHeightCap?: number;
  readonly openBottomClearPx?: number;
  readonly clampTag: string;
}) {
  let bottomClear = 0;
  if (edgeOfSlot(opts.dockSlot) === "bottom") {
    bottomClear = opts.dockFolded ? 56 : (opts.openBottomClearPx ?? 68);
  }
  const interaction = useSurfaceInteraction({
    key: opts.surfaceKey,
    surfaceRef: opts.dialogRef,
    clampTag: opts.clampTag,
  });
  const { translate, ...floatingStyle } = computeDesktopDockPanelStyle({
    dockSlot: opts.dockSlot,
    dockFolded: opts.dockFolded,
    defaultWidth: opts.defaultWidth,
    maxHeightCap: opts.maxHeightCap,
    size: interaction.size,
  });
  return {
    interaction,
    floatingStyle,
    floatingBaseTranslate:
      typeof translate === "string" ? translate : undefined,
    bottomClear,
  };
}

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

interface SurfacePresence {
  readonly closing: boolean;
  readonly handoffExit?: boolean;
  readonly slideEdge?: SurfaceSlideEdge;
  readonly onExited: () => void;
}
const OPEN_PRESENCE: SurfacePresence = { closing: false, onExited: () => {} };
const SurfacePresenceContext = createContext<SurfacePresence>(OPEN_PRESENCE);

export const useSurfacePresence = (): SurfacePresence =>
  useContext(SurfacePresenceContext);

type SurfaceKind = OverlaySurfaceState["kind"];

function createSlotCache<T>(initial: T) {
  let cached: T = initial;
  return {
    sync: (open: boolean, value: T): T => {
      if (open) cached = value;
      return open ? value : cached;
    },
  };
}

function SurfaceLayerSlot(props: {
  readonly presence: SurfacePresence;
  readonly children?: ReactNode;
}): ReactElement {
  const [cache] = useState(() => createSlotCache<ReactNode>(null));
  return (
    <SurfacePresenceContext.Provider value={props.presence}>
      {cache.sync(!props.presence.closing, props.children)}
    </SurfacePresenceContext.Provider>
  );
}

export function SurfaceLayers(props: {
  readonly kind: SurfaceKind;
  readonly transitionStore: SurfaceTransitionStore;
  readonly children: ReactNode;
}): ReactElement {
  const transition = useSurfaceTransition(props.transitionStore);
  const onExited = useCallback(
    (): void => props.transitionStore.markExited(),
    [props.transitionStore],
  );
  const closingPresence = useMemo<SurfacePresence>(
    () => ({
      closing: true,
      handoffExit: props.kind !== "idle",
      slideEdge: transition.exitEdge,
      onExited,
    }),
    [props.kind, transition.exitEdge, onExited],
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
    transition.exitingKind === props.kind ? null : transition.exitingKind;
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
    drag: props.interaction?.dragOffset,
    hasResize: Boolean(props.interaction?.size || props.interaction?.resizing),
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
  readonly coarse: boolean;
  readonly closing: boolean;
  readonly slideEdge?: SurfaceSlideEdge;
}): ReactElement {
  const { surface, dialogRef, surfaceMode, isFloating, coarse, closing } = opts;
  const ix = surface.interaction;
  const chrome = useMemo<SurfaceChrome>(
    () => ({
      surfaceMode,
      dragHandleProps: isFloating ? (ix?.dragHandleProps ?? {}) : {},
    }),
    [surfaceMode, isFloating, ix?.dragHandleProps],
  );
  const openStyle = resolveDialogStyle(isFloating, surface);
  const [styleCache] = useState(() =>
    createSlotCache<CSSProperties>(openStyle),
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
      style={styleCache.sync(!closing, openStyle)}
      onKeyDown={surface.onKeyDown}
    >
      <SurfaceChromeContext.Provider value={chrome}>
        {surface.children}
      </SurfaceChromeContext.Provider>
      {isFloating && ix && (
        <ResizeHandles control={ix.resizeHandles} coarse={coarse} />
      )}
    </dialog>
  );
}

function resolveStageProps(opts: {
  readonly props: OverlaySurfaceProps;
  readonly showScrim: boolean;
  readonly closing: boolean;
  readonly handoffExit?: boolean;
}) {
  const { props, showScrim, closing, handoffExit } = opts;
  return {
    className: props.stageClassName
      ? `ov-stage ${props.stageClassName}`
      : "ov-stage",
    placement: props.placement === "doc" ? "sheet-top" : props.placement,
    interactive: (showScrim || props.scrim === "stage-class") && !closing,
    closingAttrs: {
      ...(handoffExit ? { "data-handoff-exit": "true" as const } : {}),
      ...(closing
        ? {
            "data-closing": "true" as const,
            "aria-hidden": "true" as const,
            inert: true,
          }
        : {}),
    },
  };
}

const EXIT_LOCK_STAGE_VARS = ["--vv-left", "--vv-w", "--vv-lh"] as const;
const EXIT_LOCK_DIALOG_PROPS = [
  "--vv-kb-inset",
  "--vv-kb-ms",
  "padding-bottom",
  "height",
  "max-height",
  "position",
  "top",
  "left",
  "right",
  "bottom",
  "width",
  "transform",
  "translate",
] as const;

function syncStageExitVars(
  stage: HTMLDivElement | null,
  freeze: boolean,
): void {
  if (!stage) return;
  if (!freeze) {
    if (stage.dataset.exitLocked !== "true") return;
    delete stage.dataset.exitLocked;
    for (const prop of [
      ...EXIT_LOCK_STAGE_VARS,
      "padding-top",
      "padding-bottom",
      "--vv-kb-ms",
    ]) {
      stage.style.removeProperty(prop);
    }
    return;
  }
  if (stage.dataset.exitLocked === "true") return;
  const stageCs = window.getComputedStyle(stage);
  for (const prop of EXIT_LOCK_STAGE_VARS) {
    const val = stageCs.getPropertyValue(prop).trim();
    if (val) stage.style.setProperty(prop, val);
  }
  stage.style.paddingTop = stageCs.paddingTop;
  stage.style.paddingBottom = stageCs.paddingBottom;
  stage.style.setProperty("--vv-kb-ms", "0ms");
  stage.dataset.exitLocked = "true";
}

function lockFloatingExitRect(dialog: HTMLDialogElement, rect: DOMRect): void {
  if (rect.width <= 0 || rect.height <= 0) return;
  Object.assign(dialog.style, {
    position: "fixed",
    top: `${Math.round(rect.top)}px`,
    left: `${Math.round(rect.left)}px`,
    right: "auto",
    bottom: "auto",
    width: `${Math.round(rect.width)}px`,
    transform: "none",
    translate: "0px 0px",
  });
}

/** Locks stage + dialog geometry during exit so soft-keyboard collapse never causes close bounce. */
function syncClosingExitGeometry(opts: {
  readonly dialog: HTMLDialogElement | null;
  readonly stage: HTMLDivElement | null;
  readonly freeze: boolean;
  readonly isFloating: boolean;
}): void {
  const { dialog, stage, freeze, isFloating } = opts;
  syncStageExitVars(stage, freeze);
  if (!dialog) return;
  if (!freeze) {
    if (dialog.dataset.exitLocked !== "true") return;
    delete dialog.dataset.exitLocked;
    for (const prop of EXIT_LOCK_DIALOG_PROPS) {
      dialog.style.removeProperty(prop);
    }
    return;
  }
  const cs = window.getComputedStyle(dialog);
  const rect = dialog.getBoundingClientRect();
  dialog.dataset.exitLocked = "true";
  dialog.style.setProperty(
    "--vv-kb-inset",
    cs.getPropertyValue("--vv-kb-inset").trim() || "0px",
  );
  dialog.style.setProperty("--vv-kb-ms", "0ms");
  if (cs.paddingBottom) dialog.style.paddingBottom = cs.paddingBottom;
  if (rect.height > 0) {
    dialog.style.height = `${Math.round(rect.height)}px`;
    dialog.style.maxHeight = `${Math.round(rect.height)}px`;
  }
  if (isFloating) lockFloatingExitRect(dialog, rect);
}

export function OverlaySurface(props: OverlaySurfaceProps): ReactElement {
  const fallbackRef = useRef<HTMLDialogElement | null>(null);
  const dialogRef = props.dialogRef ?? fallbackRef;
  const surfaceMode = useSurfaceMode();
  const isNarrow = useVisualViewportSelect((s) => s.narrow);
  const isCoarse = useVisualViewportSelect((s) => s.coarse);
  const isFloating = surfaceMode === "floating";
  const stageRef = useRef<HTMLDivElement | null>(null);
  const { closing, handoffExit, slideEdge, onExited } = useContext(
    SurfacePresenceContext,
  );
  const effectiveSlideEdge = isNarrow && !isFloating ? slideEdge : undefined;
  const showScrim = shouldShowScrim(props.scrim, isFloating);
  const bypassStage = shouldBypassStage(props.placement, isFloating, showScrim);

  usePresencePhase({
    targets: [dialogRef, stageRef],
    present: true,
    closing,
    retargetKey: bypassStage,
    deferExitToFirstPaint: Boolean(effectiveSlideEdge),
    onBeforePhase: () =>
      syncClosingExitGeometry({
        dialog: dialogRef.current,
        stage: stageRef.current,
        freeze: closing && (!isFloating || isCoarse),
        isFloating,
      }),
    onExited,
  });
  useModalFocus(
    dialogRef,
    closing || props.modalFocus === false ? NO_MODAL_FOCUS : props.modalFocus,
  );
  useBlurOnClose(closing, dialogRef);

  const scrimDownRef = useRef(false);
  const dialog = (
    <SurfaceDialog
      surface={props}
      dialogRef={dialogRef}
      surfaceMode={surfaceMode}
      isFloating={isFloating}
      coarse={isCoarse}
      closing={closing}
      slideEdge={effectiveSlideEdge}
    />
  );
  if (bypassStage) return dialog;

  const stage = resolveStageProps({ props, showScrim, closing, handoffExit });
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
      data-slide-edge={effectiveSlideEdge}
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
