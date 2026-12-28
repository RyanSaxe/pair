/**
 * Expandable Excalidraw-compatible vector drawing stage governed by a single
 * StageInteraction state machine for drawing, moving, resizing, and inline
 * text entry.
 */
import {
  useRef,
  useState,
  type ComponentType,
  type KeyboardEvent,
  type PointerEvent,
  type ReactElement,
} from "react";
import {
  ArrowUpRight,
  Maximize2,
  MousePointer2,
  Pencil,
  Redo2,
  Square,
  Trash2,
  Type,
  Undo2,
  X,
} from "lucide-react";
import type { PageTheme } from "@ryansaxe/pair-protocol/page-theme";
import { renderSvgElement } from "../drawing/render.ts";
import {
  commitTextToScene,
  createDraftElement,
  cropRegionSceneForExport,
  EMPTY_SCENE_HISTORY,
  expandStageCanvas,
  findRenameTarget,
  hitElement,
  moveElementsWithEdges,
  pushSceneHistory,
  redoSceneHistory,
  RESIZE_HANDLES,
  resizeStageScene,
  resolveDrawingTheme,
  undoSceneHistory,
  updateDraftElement,
  type DrawTool,
  type ExcalidrawScene,
  type ResizeHandle,
  type SceneHistory,
} from "../drawing/scene.ts";
import {
  formatStageTitle,
  IDLE_STAGE as IDLE,
  resolveFrameScrimPadding,
  resolveHistoryKeyAction,
  safeCanvasDimensions,
  setStageAttachStatus,
  svgPoint,
  useStageAttachStatus,
  type StageInteraction,
} from "../drawing/stageSession.ts";
import { usePresencePhase } from "../hooks/surfaceMotion.ts";
import { capturePointer } from "../hooks/useDomPrimitives.ts";
import { useBlurOnClose, useModalFocus } from "../hooks/useModalFocus.ts";
import { useOverlayContext } from "../OverlayContext.tsx";
import type { StageEdit, StageMode } from "../store/overlayStore.ts";
import { useVisualViewport } from "../viewport.ts";
import { useSurfacePresence } from "./OverlaySurface.tsx";

interface DrawingStageProps {
  scene: ExcalidrawScene;
  stageMode?: StageMode;
  availableModes?: StageMode[];
  title?: string;
  theme?: PageTheme;
  preserveBounds?: boolean;
  onEdit: (edit: StageEdit) => void;
  onAttach: (scene: ExcalidrawScene) => void;
}

const STAGE_RESTORE_SELECTOR =
  '.popover [aria-label="Draw"], [data-act="send"]';
const STAGE_SWATCHES = ["#d20f39", "#df8e1d", "#1e66f5", "#40a02b"] as const;
const STAGE_MODE_LABELS: Record<StageMode, string> = {
  diagram: "Diagram",
  region: "Screenshot",
  blank: "Canvas",
};
const DRAW_TOOLS: readonly {
  id: DrawTool;
  label: string;
  Icon: ComponentType<{ size?: number }>;
}[] = [
  { id: "pen", label: "Pen", Icon: Pencil },
  { id: "arrow", label: "Arrow", Icon: ArrowUpRight },
  { id: "rect", label: "Box", Icon: Square },
  { id: "text", label: "Text", Icon: Type },
  { id: "move", label: "Move", Icon: MousePointer2 },
];

const defaultTool = (mode: StageMode | undefined): DrawTool =>
  mode === "diagram" ? "move" : "pen";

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

function ToolBtn(props: {
  label: string;
  tip?: string;
  pressed?: boolean;
  disabled?: boolean;
  Icon: ComponentType<{ size?: number }>;
  onClick: () => void;
}): ReactElement {
  return (
    <button
      type="button"
      className="tool-btn ov-fg-2"
      aria-pressed={props.pressed}
      disabled={props.disabled}
      data-tip={props.tip ?? props.label}
      aria-label={props.label}
      onClick={props.onClick}
    >
      <props.Icon size={15} />
    </button>
  );
}

function StageTextInput(props: {
  x: number;
  y: number;
  value: string;
  dims: ReturnType<typeof safeCanvasDimensions>;
  onChange: (value: string) => void;
  onCommit: () => void;
  onBlurCommit: () => void;
  onCancel: () => void;
}): ReactElement {
  const { dims } = props;
  const pad = 8;
  const maxW = Math.max(64, Math.min(220, dims.frameWidth - pad * 2));
  const width = Math.min(maxW, Math.max(128, props.value.length * 8 + 28));
  const clamp = (at: number, room: number): number =>
    Math.max(pad, Math.min(at, room - pad));
  const left = clamp(
    Math.round((props.x * dims.frameWidth) / dims.width),
    dims.frameWidth - width,
  );
  const top = clamp(
    Math.round((props.y * dims.frameHeight) / dims.height),
    dims.frameHeight - 30,
  );
  return (
    <input
      ref={(el) => {
        if (!el) return;
        const root = el.getRootNode();
        const active =
          root instanceof ShadowRoot
            ? root.activeElement
            : document.activeElement;
        if (active !== el) el.focus({ preventScroll: true });
      }}
      className="stage-text-input ov-fg"
      style={{ left, top, width, maxWidth: maxW }}
      value={props.value}
      placeholder="Label…"
      onChange={(e) => props.onChange(e.target.value)}
      onBlur={props.onBlurCommit}
      onKeyDown={(e) => {
        if (e.key !== "Enter" && e.key !== "Escape") return;
        e.preventDefault();
        e.stopPropagation();
        if (e.key === "Enter") props.onCommit();
        else props.onCancel();
      }}
    />
  );
}

function StageToolbar(props: {
  tool: DrawTool;
  color: string;
  canUndo: boolean;
  canRedo: boolean;
  canClear: boolean;
  attaching: boolean;
  stageMode?: StageMode;
  availableModes: readonly StageMode[];
  onSwitchStageMode: (mode: StageMode) => void;
  onSelectTool: (tool: DrawTool) => void;
  onSelectColor: (color: string) => void;
  onUndo: () => void;
  onRedo: () => void;
  onClear: () => void;
  onMoreCanvas: () => void;
  onAttach: () => void;
  onCancel: () => void;
}): ReactElement {
  return (
    <div
      className="stage-bar ov-row ov-gap-2 ink"
      role="toolbar"
      aria-label="Drawing tools"
    >
      {props.availableModes.length > 1 && (
        <>
          <div className="stage-row">
            {props.availableModes.map((mode) => (
              <button
                key={mode}
                type="button"
                className="pill sm"
                disabled={props.attaching}
                aria-pressed={props.stageMode === mode}
                onClick={() => props.onSwitchStageMode(mode)}
              >
                <span className="lb">{STAGE_MODE_LABELS[mode]}</span>
              </button>
            ))}
          </div>
          <span className="sep stage-sep" aria-hidden="true" />
        </>
      )}
      <div className="stage-row stage-tools">
        {DRAW_TOOLS.map(({ id, label, Icon }) => (
          <ToolBtn
            key={id}
            label={label}
            Icon={Icon}
            pressed={props.tool === id}
            onClick={() => props.onSelectTool(id)}
          />
        ))}
        <span className="sep stage-sep" aria-hidden="true" />
        <ToolBtn
          label="Undo"
          Icon={Undo2}
          disabled={!props.canUndo}
          onClick={props.onUndo}
        />
        <ToolBtn
          label="Redo"
          Icon={Redo2}
          disabled={!props.canRedo}
          onClick={props.onRedo}
        />
        <ToolBtn
          label="Clear drawing"
          Icon={Trash2}
          disabled={!props.canClear}
          onClick={props.onClear}
        />
        <ToolBtn
          label="More canvas"
          Icon={Maximize2}
          onClick={props.onMoreCanvas}
        />
      </div>
      <span className="sep stage-sep" aria-hidden="true" />
      <div className="stage-row stage-actions">
        <div className="stage-swatches">
          {STAGE_SWATCHES.map((swatch) => (
            <button
              key={swatch}
              type="button"
              className="tool-btn ov-fg-2 swatch"
              aria-pressed={props.color === swatch}
              aria-label={`Color ${swatch}`}
              style={{ color: swatch }}
              onClick={() => props.onSelectColor(swatch)}
            >
              <i style={{ background: swatch }} />
            </button>
          ))}
        </div>
        <span className="sep stage-sep" aria-hidden="true" />
        <div className="stage-commit">
          <button
            type="button"
            className="pill sm primary"
            disabled={props.attaching}
            onClick={props.onAttach}
          >
            <span className="lb">
              {props.attaching ? (
                "Attaching…"
              ) : (
                <>
                  Attach <kbd className="k">↵</kbd>
                </>
              )}
            </span>
          </button>
          <ToolBtn
            label="Close drawing"
            tip="Close"
            Icon={X}
            disabled={props.attaching}
            onClick={props.onCancel}
          />
        </div>
      </div>
    </div>
  );
}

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
  const manuallyResizedRef = useRef(Boolean(props.preserveBounds));
  const skipBlurCommitRef = useRef(false);
  const scrimDownRef = useRef<{ x: number; y: number } | null>(null);
  const presenceAttrs = useStagePresence(dialogRef, scrimRef);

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
  const editScene = (edit: (cur: ExcalidrawScene) => ExcalidrawScene): void => {
    const current = commitText();
    setHistory(pushSceneHistory(current.history, current.scene));
    onChangeScene(edit(current.scene));
  };
  const holdFocus = (): void =>
    dialogRef.current?.focus({ preventScroll: true });
  const stepHistory = (dir: "undo" | "redo"): void => {
    const current = commitText();
    const step =
      dir === "undo"
        ? undoSceneHistory(current.history, current.scene)
        : redoSceneHistory(current.history, current.scene);
    if (!step) return;
    if (step.history[dir].length === 0) holdFocus();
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
    if (!interaction.changed) setInteraction({ ...interaction, changed: true });
    onChangeScene(
      resizeStageScene(scene, interaction, {
        x: event.clientX,
        y: event.clientY,
      }),
    );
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
    const { scene: latest } = commitText();
    if (latest.elements.length > 0 || manuallyResizedRef.current) {
      attemptAttach(latest);
    } else {
      onCancel();
    }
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

  const { backgroundDataUrl, backgroundRect: bg } = scene;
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
          <div className="stage-error ov-row ov-gap-8 ink" role="alert">
            <span>{attachStatus.message}</span>
            {stageMode === "diagram" && availableModes.includes("region") && (
              <button
                type="button"
                className="pill sm"
                onClick={() => switchMode("region")}
              >
                <span className="lb">Switch to Screenshot</span>
              </button>
            )}
          </div>
        )}
        <div
          className="stage-frame"
          style={{
            width: dims.frameWidth,
            height: dims.frameHeight,
            backgroundColor: scene.backgroundColor,
          }}
        >
          {backgroundDataUrl && bg && (
            <img
              className="stage-bg"
              src={backgroundDataUrl}
              alt=""
              draggable={false}
              style={{
                left: `${(bg.x / dims.width) * 100}%`,
                top: `${(bg.y / dims.height) * 100}%`,
                width: `${(bg.w / dims.width) * 100}%`,
                height: `${(bg.h / dims.height) * 100}%`,
              }}
            />
          )}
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
          {RESIZE_HANDLES.map((handle) => (
            <div
              key={handle}
              className="stage-handle"
              data-h={handle}
              onPointerDown={(event) => {
                event.stopPropagation();
                capturePointer(event.currentTarget, event.pointerId);
                startResize(handle, event);
              }}
              onPointerMove={onResizeMove}
              onPointerUp={finishDrag}
              onPointerCancel={cancelDrag}
              onLostPointerCapture={finishDrag}
            />
          ))}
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
