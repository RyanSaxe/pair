/**
 * Expandable Excalidraw-compatible vector drawing stage governed by a single
 * StageInteraction state machine for drawing, moving, resizing, and inline
 * text entry.
 */
import {
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent,
  type PointerEvent,
  type ReactElement,
} from "react";
import type { PageTheme } from "@ryansaxe/pair-protocol/page-theme";
import { useOverlayContext } from "../OverlayContext.tsx";
import { useVisualViewport } from "../viewport.ts";
import {
  setStageAttachStatus,
  useStageAttachStatus,
} from "../drawing/stageSession.ts";
import { renderSvgElement } from "../drawing/render.ts";
import {
  cropRegionSceneForExport,
  EMPTY_SCENE_HISTORY,
  pushSceneHistory,
  redoSceneHistory,
  resolveDrawingTheme,
  undoSceneHistory,
  type ExcalidrawScene,
  type SceneHistory,
  commitTextToScene,
  createDraftElement,
  expandStageCanvas,
  findRenameTarget,
  hitElement,
  moveElementsWithEdges,
  resizeStageScene,
  updateDraftElement,
  type DrawTool,
  type ResizeHandle,
} from "../drawing/scene.ts";
import {
  safeCanvasDimensions,
  StageTextInput,
  formatStageTitle,
  IDLE,
  resolveHistoryKeyAction,
  StageBackground,
  StageErrorBanner,
  StageResizeHandles,
  svgPoint,
  type StageInteraction,
  STAGE_SWATCHES,
  StageToolbar,
} from "../drawing/StageToolbar.tsx";
import { useModalFocus } from "../hooks/useModalFocus.ts";
import { useBlurOnClose, usePresencePhase } from "../hooks/surfaceMotion.ts";
import { useSurfacePresence } from "./OverlaySurface.tsx";
import type { StageEdit, StageMode } from "../store/overlayStore.ts";

interface DrawingStageProps {
  scene: ExcalidrawScene;
  stageMode?: StageMode;
  availableModes?: StageMode[];
  title?: string;
  theme?: PageTheme;
  onEdit: (edit: StageEdit) => void;
  onAttach: (scene: ExcalidrawScene) => void;
}

const STAGE_RESTORE_SELECTOR =
  '.popover [aria-label="Draw"], [data-act="send"]';

function useStagePresence(
  dialogRef: { current: HTMLDialogElement | null },
  scrimRef: { current: HTMLDivElement | null },
) {
  const { closing, onExited } = useSurfacePresence();
  usePresencePhase({
    targets: [dialogRef, scrimRef],
    present: true,
    closing,
    onExited,
  });
  useBlurOnClose(closing, dialogRef);
  useModalFocus(
    dialogRef,
    closing
      ? { autoFocus: false, lockScroll: false }
      : { autoFocus: true, restoreSelector: STAGE_RESTORE_SELECTOR },
  );
  return closing
    ? { "data-closing": "true", "aria-hidden": true, inert: true }
    : {};
}

function resolveFrameScrimPadding(
  frameSelector: string | undefined,
  vp: {
    readonly left: number;
    readonly width: number;
    readonly narrow: boolean;
  },
  minFrameWidth: number,
): CSSProperties | undefined {
  if (!frameSelector || vp.narrow || typeof document === "undefined") {
    return undefined;
  }
  const rect = document.querySelector(frameSelector)?.getBoundingClientRect();
  if (!rect || rect.width < Math.min(minFrameWidth, vp.width * 0.55)) {
    return undefined;
  }
  const padL = Math.max(0, Math.round(rect.left - vp.left));
  const padR = Math.max(0, Math.round(vp.left + vp.width - rect.right));
  if (padL < 16 && padR < 16) return undefined;
  return {
    paddingLeft: `${padL}px`,
    paddingRight: `${padR}px`,
  };
}

const defaultTool = (mode: StageMode | undefined): DrawTool =>
  mode === "diagram" ? "move" : "pen";

export function DrawingStage(props: DrawingStageProps): ReactElement {
  const { scene, stageMode, onEdit } = props;
  const { config } = useOverlayContext();
  const vp = useVisualViewport();
  const availableModes = props.availableModes ?? [];
  const activeTheme = resolveDrawingTheme(props.theme);
  const attachStatus = useStageAttachStatus();
  const attaching = attachStatus.kind === "attaching";
  const dims = safeCanvasDimensions(scene);
  const scrimStyle = resolveFrameScrimPadding(
    config.frameSelector,
    vp,
    dims.frameWidth + 32,
  );
  const [tool, setTool] = useState<DrawTool>(defaultTool(stageMode));
  const [color, setColor] = useState<string>(STAGE_SWATCHES[0]);
  const [history, setHistory] = useState<SceneHistory>(EMPTY_SCENE_HISTORY);
  const [interaction, setInteraction] = useState<StageInteraction>(IDLE);
  const dialogRef = useRef<HTMLDialogElement | null>(null);
  const scrimRef = useRef<HTMLDivElement | null>(null);
  const svgRef = useRef<SVGSVGElement | null>(null);
  const manuallyResizedRef = useRef(false);
  const skipBlurCommitRef = useRef(false);
  const scrimDownRef = useRef<{ x: number; y: number } | null>(null);
  const presenceAttrs = useStagePresence(dialogRef, scrimRef);

  const showRegionFallback =
    stageMode === "diagram" && availableModes.includes("region");

  const onChangeScene = (next: ExcalidrawScene): void => {
    if (attachStatus.kind === "error") setStageAttachStatus({ kind: "idle" });
    onEdit({ kind: "set_scene", scene: next });
  };

  const onCancel = (): void => {
    setStageAttachStatus({ kind: "idle" });
    onEdit({ kind: "cancel" });
  };

  const switchMode = (mode: StageMode): void => {
    setStageAttachStatus({ kind: "idle" });
    setInteraction(IDLE);
    setHistory(EMPTY_SCENE_HISTORY);
    setTool(defaultTool(mode));
    onEdit({ kind: "switch_mode", mode });
  };

  const attemptAttach = (target: ExcalidrawScene): void => {
    if (attaching) return;
    props.onAttach(
      stageMode === "region" && !manuallyResizedRef.current
        ? cropRegionSceneForExport(target)
        : target,
    );
  };

  /** Saves an open label first, so the next step starts from what is shown. */
  const commitText = () => {
    const current = { scene, history };
    if (interaction.kind !== "text") return current;
    skipBlurCommitRef.current = true;
    const updated = commitTextToScene(scene, interaction, color);
    setInteraction(IDLE);
    if (!updated) return current;
    const nextHistory = pushSceneHistory(history, scene);
    setHistory(nextHistory);
    onChangeScene(updated);
    return { scene: updated, history: nextHistory };
  };

  const editScene = (
    edit: (current: ExcalidrawScene) => ExcalidrawScene,
  ): void => {
    const current = commitText();
    setHistory(pushSceneHistory(current.history, current.scene));
    onChangeScene(edit(current.scene));
  };

  // A button that disables itself drops focus to the page, so hold the dialog.
  const holdFocus = (): void =>
    dialogRef.current?.focus({ preventScroll: true });

  const stepHistory = (direction: "undo" | "redo"): void => {
    const current = commitText();
    const step =
      direction === "undo"
        ? undoSceneHistory(current.history, current.scene)
        : redoSceneHistory(current.history, current.scene);
    if (!step) return;
    if (step.history[direction].length === 0) holdFocus();
    setHistory(step.history);
    onChangeScene(step.scene);
  };

  const onSvgDown = (event: PointerEvent<SVGSVGElement>): void => {
    if (event.button !== 0 || attaching) return;
    const pt = svgPoint(svgRef.current, event, dims);
    if (tool === "text") {
      event.preventDefault();
      skipBlurCommitRef.current = false;
      setInteraction({ kind: "text", ...pt, value: "" });
      return;
    }
    const hit = tool === "move" ? hitElement(scene.elements, pt.x, pt.y) : null;
    if (tool === "move" && !hit) return;
    event.currentTarget.setPointerCapture(event.pointerId);
    if (hit) {
      setInteraction({
        kind: "moving",
        id: hit.id,
        startX: pt.x,
        startY: pt.y,
        origX: hit.x,
        origY: hit.y,
        beforeScene: scene,
        changed: false,
      });
    } else if (tool !== "move") {
      setInteraction({
        kind: "drawing",
        element: createDraftElement(tool, pt, color),
      });
    }
  };

  const onSvgMove = (event: PointerEvent<SVGSVGElement>): void => {
    const pt = svgPoint(svgRef.current, event, dims);
    if (interaction.kind === "moving") {
      const dx = pt.x - interaction.startX;
      const dy = pt.y - interaction.startY;
      if (!interaction.changed && (dx !== 0 || dy !== 0)) {
        setInteraction({ ...interaction, changed: true });
      }
      onChangeScene({
        ...scene,
        elements: moveElementsWithEdges(scene.elements, interaction, {
          dx,
          dy,
        }),
      });
    } else if (interaction.kind === "drawing") {
      setInteraction({
        kind: "drawing",
        element: updateDraftElement(interaction.element, pt),
      });
    }
  };

  const startResize = (
    handle: ResizeHandle,
    event: PointerEvent<HTMLElement>,
  ): void => {
    const committed = commitText();
    setInteraction({
      kind: "resizing",
      handle,
      startX: event.clientX,
      startY: event.clientY,
      origW: dims.width,
      origH: dims.height,
      beforeScene: committed.scene,
      changed: false,
    });
  };

  const onResizeMove = (event: PointerEvent<HTMLElement>): void => {
    if (interaction.kind !== "resizing") return;
    manuallyResizedRef.current = true;
    if (!interaction.changed) {
      setInteraction({ ...interaction, changed: true });
    }
    const client = { x: event.clientX, y: event.clientY };
    onChangeScene(resizeStageScene(scene, interaction, client));
  };

  const finishDrag = (): void => {
    if (interaction.kind === "text") return;
    if (interaction.kind === "drawing") {
      setHistory(pushSceneHistory(history, scene));
      onChangeScene({
        ...scene,
        elements: [...scene.elements, interaction.element],
      });
    } else if (interaction.kind !== "idle" && interaction.changed) {
      setHistory(pushSceneHistory(history, interaction.beforeScene));
    }
    setInteraction(IDLE);
  };

  const cancelDrag = (): void => {
    if (interaction.kind === "text") return;
    if ("beforeScene" in interaction && interaction.changed) {
      onChangeScene(interaction.beforeScene);
    }
    setInteraction(IDLE);
  };

  const finishFromScrim = (): void => {
    if (attaching) return;
    if (scene.elements.length > 0) attemptAttach(scene);
    else onCancel();
  };

  const onScrimKeyDown = (event: KeyboardEvent<HTMLDivElement>): void => {
    const { target } = event;
    if (
      target instanceof HTMLInputElement ||
      target instanceof HTMLTextAreaElement
    ) {
      return;
    }
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      finishFromScrim();
      return;
    }
    if (interaction.kind === "text") return;
    const historyAction = resolveHistoryKeyAction(event);
    if (historyAction) {
      event.preventDefault();
      stepHistory(historyAction);
    } else if (
      event.key === "Enter" &&
      !(target instanceof HTMLButtonElement)
    ) {
      event.preventDefault();
      attemptAttach(scene);
    }
  };

  return (
    <div
      ref={scrimRef}
      className="stage-scrim"
      style={scrimStyle}
      data-stage-active="true"
      {...presenceAttrs}
      role="presentation"
      onPointerDown={(e) => {
        scrimDownRef.current =
          e.target === e.currentTarget ? { x: e.clientX, y: e.clientY } : null;
      }}
      onClick={(e) => {
        const down = scrimDownRef.current;
        scrimDownRef.current = null;
        if (e.target !== e.currentTarget || !down) return;
        if (Math.hypot(e.clientX - down.x, e.clientY - down.y) < 14) {
          finishFromScrim();
        }
      }}
      onKeyDown={onScrimKeyDown}
    >
      <dialog
        ref={dialogRef}
        open
        className="stage-wrap ov-row"
        aria-modal="true"
        aria-label={formatStageTitle(stageMode, props.title)}
        tabIndex={-1}
      >
        {attachStatus.kind === "error" && (
          <StageErrorBanner
            message={attachStatus.message}
            showRegionSwitch={showRegionFallback}
            onSwitchToRegion={() => switchMode("region")}
          />
        )}
        <div
          className="stage-frame"
          style={{
            width: dims.frameWidth,
            height: dims.frameHeight,
            backgroundColor: scene.backgroundColor,
          }}
        >
          <StageBackground scene={scene} dims={dims} />
          <svg
            ref={svgRef}
            className={tool === "move" ? "stage-svg move" : "stage-svg"}
            viewBox={`0 0 ${dims.width} ${dims.height}`}
            onPointerDown={onSvgDown}
            onPointerMove={onSvgMove}
            onPointerUp={finishDrag}
            onPointerCancel={cancelDrag}
            onDoubleClick={(e) => {
              const target = findRenameTarget(
                scene.elements,
                svgPoint(svgRef.current, e, dims),
              );
              if (!target) return;
              skipBlurCommitRef.current = false;
              setInteraction({ kind: "text", ...target });
            }}
          >
            {scene.elements.map((el) => renderSvgElement(el, activeTheme))}
            {interaction.kind === "drawing" &&
              renderSvgElement(interaction.element, activeTheme)}
          </svg>
          {interaction.kind === "text" && (
            <StageTextInput
              x={interaction.x}
              y={interaction.y}
              value={interaction.value}
              dims={dims}
              onChange={(value) => setInteraction({ ...interaction, value })}
              onCommit={commitText}
              onBlurCommit={() => {
                if (!skipBlurCommitRef.current) commitText();
                skipBlurCommitRef.current = false;
              }}
              onCancel={() => {
                skipBlurCommitRef.current = true;
                setInteraction(IDLE);
              }}
            />
          )}
          <StageResizeHandles
            onStart={startResize}
            onMove={onResizeMove}
            onEnd={finishDrag}
            onCancel={cancelDrag}
          />
        </div>
        <StageToolbar
          tool={tool}
          color={color}
          canUndo={history.undo.length > 0}
          canRedo={history.redo.length > 0}
          canClear={scene.elements.length > 0}
          attaching={attaching}
          stageMode={stageMode}
          availableModes={availableModes}
          onSwitchStageMode={switchMode}
          onSelectTool={(nextTool) => {
            commitText();
            setTool(nextTool);
          }}
          onSelectColor={setColor}
          onUndo={() => stepHistory("undo")}
          onRedo={() => stepHistory("redo")}
          onClear={() => {
            holdFocus();
            editScene((current) => ({ ...current, elements: [] }));
          }}
          onMoreCanvas={() => {
            manuallyResizedRef.current = true;
            editScene(expandStageCanvas);
          }}
          onAttach={() => attemptAttach(commitText().scene)}
          onCancel={onCancel}
        />
      </dialog>
    </div>
  );
}
