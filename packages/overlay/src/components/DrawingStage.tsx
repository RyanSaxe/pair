/**
 * Expandable Excalidraw-compatible vector drawing stage and floating toolbar
 * governed by a single StageInteraction state machine for drawing, moving,
 * resizing, and inline text entry.
 */
import type {
  ComponentType,
  KeyboardEvent,
  PointerEvent,
  ReactElement,
} from "react";
import { useRef, useState, useSyncExternalStore } from "react";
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
  fitSizeToViewport,
  getStageAttachStatus,
  hitElement,
  moveElementsWithEdges,
  pushSceneHistory,
  redoSceneHistory,
  RESIZE_HANDLES,
  resizeStageScene,
  resolveDrawingTheme,
  setStageAttachStatus,
  subscribeStageAttachStatus,
  undoSceneHistory,
  updateDraftElement,
  validateSceneForExport,
  type DrawTool,
  type ExcalidrawScene,
  type ResizeOrigin,
  type SceneElement,
  type SceneHistory,
} from "../drawing/scene.ts";
import { useModalFocus } from "../hooks/useModalFocus.ts";
import type { StageEdit, StageMode } from "../store/overlayStore.ts";

export interface DrawingStageProps {
  scene: ExcalidrawScene;
  stageMode?: StageMode;
  availableModes?: StageMode[];
  title?: string;
  theme?: PageTheme;
  onEdit: (edit: StageEdit) => void;
  onAttach: (scene: ExcalidrawScene) => void;
}

type StageInteraction =
  | { kind: "idle" }
  | { kind: "drawing"; element: SceneElement }
  | {
      kind: "moving";
      id: string;
      startX: number;
      startY: number;
      origX: number;
      origY: number;
      beforeScene: ExcalidrawScene;
      moved: boolean;
    }
  | ({
      kind: "resizing";
      beforeScene: ExcalidrawScene;
      resized: boolean;
    } & ResizeOrigin)
  | { kind: "text"; x: number; y: number; value: string; renameId?: string };

const IDLE: StageInteraction = { kind: "idle" };
const STAGE_SWATCHES = ["#d20f39", "#df8e1d", "#1e66f5", "#40a02b"] as const;
const STAGE_MODE_LABELS: Record<StageMode, string> = {
  diagram: "Diagram",
  region: "Screenshot",
  blank: "Canvas",
};
const DRAW_TOOLS: ReadonlyArray<{
  id: DrawTool;
  label: string;
  Icon: ComponentType<{ size?: number }>;
}> = [
  { id: "pen", label: "Pen", Icon: Pencil },
  { id: "arrow", label: "Arrow", Icon: ArrowUpRight },
  { id: "rect", label: "Box", Icon: Square },
  { id: "text", label: "Text", Icon: Type },
  { id: "move", label: "Move", Icon: MousePointer2 },
];

function svgPoint(
  svg: SVGSVGElement | null,
  client: { x: number; y: number },
  canvas: { width: number; height: number },
): { x: number; y: number } {
  const rect = svg?.getBoundingClientRect();
  if (!rect || rect.width <= 0 || rect.height <= 0) return { x: 0, y: 0 };
  return {
    x: Math.round(((client.x - rect.left) * canvas.width) / rect.width),
    y: Math.round(((client.y - rect.top) * canvas.height) / rect.height),
  };
}

function safeCanvasDimensions(scene: ExcalidrawScene): {
  width: number;
  height: number;
  frameWidth: number;
  frameHeight: number;
} {
  const width =
    Number.isFinite(scene.canvasWidth) && scene.canvasWidth >= 1
      ? scene.canvasWidth
      : 520;
  const height =
    Number.isFinite(scene.canvasHeight) && scene.canvasHeight >= 1
      ? scene.canvasHeight
      : 320;
  const fitted = fitSizeToViewport({ width, height }, { x: 24, y: 190 });
  return {
    width,
    height,
    frameWidth: fitted.width,
    frameHeight: fitted.height,
  };
}

function formatStageTitle(
  stageMode: StageMode | undefined,
  title?: string,
): string {
  const name = title?.trim();
  if (stageMode === "diagram") return `Diagram · ${name || "Flowchart"}`;
  if (stageMode === "blank") return `Canvas · ${name || "Sketch"}`;
  return `Screenshot · ${name || "Selection"}`;
}

function StageErrorBanner(props: {
  message: string;
  showRegionSwitch: boolean;
  onSwitchToRegion: () => void;
}): ReactElement {
  return (
    <div className="stage-error ink" role="alert">
      <span>{props.message}</span>
      {props.showRegionSwitch && (
        <button
          type="button"
          className="pill sm"
          onClick={props.onSwitchToRegion}
        >
          <span className="lb">Switch to Screenshot</span>
        </button>
      )}
    </div>
  );
}

function StageTextInput(props: {
  x: number;
  y: number;
  value: string;
  dims: {
    width: number;
    height: number;
    frameWidth: number;
    frameHeight: number;
  };
  onChange: (value: string) => void;
  onCommit: () => void;
  onBlurCommit: () => void;
  onCancel: () => void;
}): ReactElement {
  const { dims } = props;
  const pad = 8;
  const maxW = Math.max(64, Math.min(220, dims.frameWidth - pad * 2));
  const width = Math.min(maxW, Math.max(128, props.value.length * 8 + 28));
  const rawLeft = Math.round((props.x * dims.frameWidth) / dims.width);
  const rawTop = Math.round((props.y * dims.frameHeight) / dims.height);
  const left = Math.max(
    pad,
    Math.min(rawLeft, Math.max(pad, dims.frameWidth - width - pad)),
  );
  const top = Math.max(
    pad,
    Math.min(rawTop, Math.max(pad, dims.frameHeight - 30 - pad)),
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
      className="stage-text-input"
      style={{
        left: `${left}px`,
        top: `${top}px`,
        width: `${width}px`,
        maxWidth: `${maxW}px`,
      }}
      value={props.value}
      placeholder="Label…"
      onChange={(e) => props.onChange(e.target.value)}
      onBlur={props.onBlurCommit}
      onKeyDown={(e) => {
        if (e.key === "Enter") {
          e.preventDefault();
          e.stopPropagation();
          props.onCommit();
        } else if (e.key === "Escape") {
          e.preventDefault();
          e.stopPropagation();
          props.onCancel();
        }
      }}
    />
  );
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
      className="tool-btn"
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

function StageToolbar(props: {
  tool: DrawTool;
  color: string;
  canUndo: boolean;
  canRedo: boolean;
  canClear: boolean;
  attaching: boolean;
  stageMode?: StageMode;
  availableModes?: StageMode[];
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
    <div className="stage-bar ink" role="toolbar" aria-label="Drawing tools">
      {props.availableModes && props.availableModes.length > 1 && (
        <>
          <div className="stage-row">
            {props.availableModes.map((mode) => (
              <button
                key={mode}
                type="button"
                className="pill sm"
                disabled={props.attaching}
                aria-pressed={props.stageMode === mode}
                onClick={() => {
                  props.onSwitchStageMode(mode);
                  props.onSelectTool(mode === "diagram" ? "move" : "pen");
                }}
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
              className="tool-btn swatch"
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

function initialStageTool(stageMode: StageMode | undefined): DrawTool {
  return stageMode === "diagram" ? "move" : "pen";
}

function canSwitchToRegion(
  stageMode: StageMode | undefined,
  availableModes: StageMode[] | undefined,
): boolean {
  return stageMode === "diagram" && Boolean(availableModes?.includes("region"));
}

function resolveHistoryKeyAction(
  event: KeyboardEvent<HTMLDivElement>,
): "undo" | "redo" | null {
  if (event.altKey) return null;
  const key = event.key.toLowerCase();
  if ((event.metaKey || event.ctrlKey) && key === "z") {
    return event.shiftKey ? "redo" : "undo";
  }
  if (event.ctrlKey && !event.metaKey && !event.shiftKey && key === "y") {
    return "redo";
  }
  return null;
}

export function DrawingStage(props: DrawingStageProps): ReactElement {
  const { scene, onEdit } = props;
  const activeTheme = resolveDrawingTheme(props.theme);
  const attachStatus = useSyncExternalStore(
    subscribeStageAttachStatus,
    getStageAttachStatus,
    getStageAttachStatus,
  );
  const attaching = attachStatus.kind === "attaching";
  const dims = safeCanvasDimensions(scene);
  const [tool, setTool] = useState<DrawTool>(initialStageTool(props.stageMode));
  const [color, setColor] = useState<string>(STAGE_SWATCHES[0]);
  const [history, setHistory] = useState<SceneHistory>(EMPTY_SCENE_HISTORY);
  const [interaction, setInteraction] = useState<StageInteraction>(IDLE);
  const dialogRef = useRef<HTMLDialogElement | null>(null);
  const svgRef = useRef<SVGSVGElement | null>(null);
  const manuallyResizedRef = useRef(false);
  const skipBlurCommitRef = useRef(false);
  const scrimDownRef = useRef<{ x: number; y: number } | null>(null);
  useModalFocus(dialogRef, {
    autoFocus: true,
    restoreSelector: '.popover [aria-label="Draw"], [data-act="send"]',
  });

  const showRegionFallback = canSwitchToRegion(
    props.stageMode,
    props.availableModes,
  );

  const onChangeScene = (next: ExcalidrawScene): void => {
    if (attachStatus.kind === "error") setStageAttachStatus({ kind: "idle" });
    onEdit({ kind: "set_scene", scene: next });
  };

  const onCancel = (): void => {
    setStageAttachStatus({ kind: "idle" });
    onEdit({ kind: "cancel" });
  };

  const attemptAttach = (target: ExcalidrawScene): void => {
    if (attaching) return;
    const invalid = validateSceneForExport(target);
    if (invalid) {
      const hint = showRegionFallback
        ? "Try again or switch to Region mode."
        : "Try again.";
      setStageAttachStatus({
        kind: "error",
        message: `Could not attach drawing: ${invalid} ${hint}`,
      });
      return;
    }
    setStageAttachStatus({ kind: "idle" });
    props.onAttach(
      props.stageMode === "region" && !manuallyResizedRef.current
        ? cropRegionSceneForExport(target)
        : target,
    );
  };

  const commitText = (): {
    readonly scene: ExcalidrawScene;
    readonly history: SceneHistory;
  } => {
    if (interaction.kind !== "text") return { scene, history };
    skipBlurCommitRef.current = true;
    const updated = commitTextToScene(scene, interaction, color);
    setInteraction(IDLE);
    if (!updated) return { scene, history };
    const nextHistory = pushSceneHistory(history, scene);
    setHistory(nextHistory);
    onChangeScene(updated);
    return { scene: updated, history: nextHistory };
  };

  const onSvgDown = (event: PointerEvent<SVGSVGElement>): void => {
    if (event.button !== 0 || attaching) return;
    const pt = svgPoint(
      svgRef.current,
      { x: event.clientX, y: event.clientY },
      dims,
    );
    if (tool === "text") {
      event.preventDefault();
      skipBlurCommitRef.current = false;
      setInteraction({ kind: "text", x: pt.x, y: pt.y, value: "" });
      return;
    }
    if (tool === "move") {
      const hit = hitElement(scene.elements, pt.x, pt.y);
      if (!hit) return;
      event.currentTarget.setPointerCapture(event.pointerId);
      setInteraction({
        kind: "moving",
        id: hit.id,
        startX: pt.x,
        startY: pt.y,
        origX: hit.x,
        origY: hit.y,
        beforeScene: scene,
        moved: false,
      });
      return;
    }
    event.currentTarget.setPointerCapture(event.pointerId);
    setInteraction({
      kind: "drawing",
      element: createDraftElement(tool, pt, color),
    });
  };

  const onSvgMove = (event: PointerEvent<SVGSVGElement>): void => {
    const pt = svgPoint(
      svgRef.current,
      { x: event.clientX, y: event.clientY },
      dims,
    );
    if (interaction.kind === "moving") {
      const dx = pt.x - interaction.startX;
      const dy = pt.y - interaction.startY;
      if (!interaction.moved && (dx !== 0 || dy !== 0)) {
        setInteraction({ ...interaction, moved: true });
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

  const onSvgUp = (): void => {
    if (interaction.kind === "drawing") {
      setHistory((prev) => pushSceneHistory(prev, scene));
      onChangeScene({
        ...scene,
        elements: [...scene.elements, interaction.element],
      });
    } else if (interaction.kind === "moving" && interaction.moved) {
      setHistory((prev) => pushSceneHistory(prev, interaction.beforeScene));
    }
    if (interaction.kind === "drawing" || interaction.kind === "moving") {
      setInteraction(IDLE);
    }
  };

  const onSvgCancel = (): void => {
    if (interaction.kind === "moving" && interaction.moved) {
      onChangeScene(interaction.beforeScene);
    }
    if (interaction.kind === "drawing" || interaction.kind === "moving") {
      setInteraction(IDLE);
    }
  };

  const finishFromScrim = (): void => {
    if (attaching) return;
    if (scene.elements.length > 0) attemptAttach(scene);
    else onCancel();
  };

  const performUndo = (): void => {
    const committed = commitText();
    const step = undoSceneHistory(committed.history, committed.scene);
    if (!step) return;
    if (step.history.undo.length === 0) {
      dialogRef.current?.focus({ preventScroll: true });
    }
    setHistory(step.history);
    onChangeScene(step.scene);
  };

  const performRedo = (): void => {
    const committed = commitText();
    const step = redoSceneHistory(committed.history, committed.scene);
    if (!step) return;
    if (step.history.redo.length === 0) {
      dialogRef.current?.focus({ preventScroll: true });
    }
    setHistory(step.history);
    onChangeScene(step.scene);
  };

  const onScrimKeyDown = (event: KeyboardEvent<HTMLDivElement>): void => {
    if (
      event.target instanceof HTMLInputElement ||
      event.target instanceof HTMLTextAreaElement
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
    if (historyAction === "undo") {
      event.preventDefault();
      performUndo();
    } else if (historyAction === "redo") {
      event.preventDefault();
      performRedo();
    } else if (
      event.key === "Enter" &&
      !(event.target instanceof HTMLButtonElement)
    ) {
      event.preventDefault();
      attemptAttach(scene);
    }
  };

  return (
    <div
      className="stage-scrim"
      data-stage-active="true"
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
        className="stage-wrap"
        aria-modal="true"
        aria-label={formatStageTitle(props.stageMode, props.title)}
        tabIndex={-1}
      >
        {attachStatus.kind === "error" && (
          <StageErrorBanner
            message={attachStatus.message}
            showRegionSwitch={showRegionFallback}
            onSwitchToRegion={() => {
              setStageAttachStatus({ kind: "idle" });
              setHistory(EMPTY_SCENE_HISTORY);
              onEdit({ kind: "switch_mode", mode: "region" });
              setTool("pen");
            }}
          />
        )}
        <div
          className="stage-frame"
          style={{
            width: `${dims.frameWidth}px`,
            height: `${dims.frameHeight}px`,
            ...(scene.backgroundColor
              ? { backgroundColor: scene.backgroundColor }
              : {}),
          }}
        >
          {scene.backgroundDataUrl && scene.backgroundRect && (
            <img
              className="stage-bg"
              src={scene.backgroundDataUrl}
              alt=""
              draggable={false}
              style={{
                left: `${(scene.backgroundRect.x / dims.width) * 100}%`,
                top: `${(scene.backgroundRect.y / dims.height) * 100}%`,
                width: `${(scene.backgroundRect.w / dims.width) * 100}%`,
                height: `${(scene.backgroundRect.h / dims.height) * 100}%`,
              }}
            />
          )}
          <svg
            ref={svgRef}
            className={tool === "move" ? "stage-svg move" : "stage-svg"}
            viewBox={`0 0 ${dims.width} ${dims.height}`}
            onPointerDown={onSvgDown}
            onPointerMove={onSvgMove}
            onPointerUp={onSvgUp}
            onPointerCancel={onSvgCancel}
            onDoubleClick={(e) => {
              const target = findRenameTarget(
                scene.elements,
                svgPoint(svgRef.current, { x: e.clientX, y: e.clientY }, dims),
              );
              if (target) {
                skipBlurCommitRef.current = false;
                setInteraction({ kind: "text", ...target });
              }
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
                if (skipBlurCommitRef.current) {
                  skipBlurCommitRef.current = false;
                  return;
                }
                commitText();
              }}
              onCancel={() => {
                skipBlurCommitRef.current = true;
                setInteraction(IDLE);
              }}
            />
          )}
          {RESIZE_HANDLES.map((h) => (
            <div
              key={h}
              className="stage-handle"
              data-h={h}
              onPointerDown={(e) => {
                const committed = commitText();
                e.stopPropagation();
                try {
                  e.currentTarget.setPointerCapture(e.pointerId);
                } catch {
                  // Ignore capture failures
                }
                setInteraction({
                  kind: "resizing",
                  handle: h,
                  startX: e.clientX,
                  startY: e.clientY,
                  origW: dims.width,
                  origH: dims.height,
                  beforeScene: committed.scene,
                  resized: false,
                });
              }}
              onPointerMove={(e) => {
                if (interaction.kind !== "resizing") return;
                manuallyResizedRef.current = true;
                if (!interaction.resized) {
                  setInteraction({ ...interaction, resized: true });
                }
                onChangeScene(
                  resizeStageScene(scene, interaction, {
                    x: e.clientX,
                    y: e.clientY,
                  }),
                );
              }}
              onPointerUp={() => {
                if (interaction.kind === "resizing" && interaction.resized) {
                  setHistory((prev) =>
                    pushSceneHistory(prev, interaction.beforeScene),
                  );
                }
                setInteraction(IDLE);
              }}
              onPointerCancel={() => {
                if (interaction.kind === "resizing" && interaction.resized) {
                  onChangeScene(interaction.beforeScene);
                }
                setInteraction(IDLE);
              }}
              onLostPointerCapture={() => {
                if (interaction.kind === "resizing" && interaction.resized) {
                  setHistory((prev) =>
                    pushSceneHistory(prev, interaction.beforeScene),
                  );
                }
                setInteraction(IDLE);
              }}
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
          stageMode={props.stageMode}
          availableModes={props.availableModes}
          onSwitchStageMode={(mode) => {
            setStageAttachStatus({ kind: "idle" });
            setHistory(EMPTY_SCENE_HISTORY);
            onEdit({ kind: "switch_mode", mode });
          }}
          onSelectTool={(nextTool) => {
            commitText();
            setTool(nextTool);
          }}
          onSelectColor={setColor}
          onUndo={performUndo}
          onRedo={performRedo}
          onClear={() => {
            const committed = commitText();
            if (committed.scene.elements.length === 0) return;
            dialogRef.current?.focus({ preventScroll: true });
            setHistory(pushSceneHistory(committed.history, committed.scene));
            onChangeScene({ ...committed.scene, elements: [] });
          }}
          onMoreCanvas={() => {
            const committed = commitText();
            manuallyResizedRef.current = true;
            setHistory(pushSceneHistory(committed.history, committed.scene));
            onChangeScene(expandStageCanvas(committed.scene));
          }}
          onAttach={() => attemptAttach(commitText().scene)}
          onCancel={onCancel}
        />
      </dialog>
    </div>
  );
}
