/**
 * Expandable Excalidraw-compatible vector drawing stage governed by a single
 * StageInteraction state machine for drawing, moving, resizing, and text entry.
 */
import type { KeyboardEvent, PointerEvent, ReactElement } from "react";
import { useRef, useState, useSyncExternalStore } from "react";
import {
  detectDocumentTheme,
  type PageTheme,
} from "@ryansaxe/pair-protocol/page-theme";
import { cropRegionSceneForExport } from "../drawing/scene.ts";
import {
  commitTextToScene,
  createDraftElement,
  expandStageCanvas,
  findRenameTarget,
  hitElement,
  renderSvgElement,
  RESIZE_HANDLES,
  resizeStageScene,
  updateDraftElement,
  type ResizeOrigin,
} from "../drawing/geometry.ts";
import {
  getStageAttachStatus,
  moveElementsWithEdges,
  setStageAttachStatus,
  subscribeStageAttachStatus,
  validateSceneForExport,
  type DrawTool,
  type ExcalidrawScene,
  type SceneElement,
} from "../drawing/scene.ts";
import { useModalFocus } from "../hooks/useModalFocus.ts";
import type { StageEdit, StageMode } from "../store/overlayStore.ts";
import { readViewportSize } from "../viewport.ts";
import { STAGE_SWATCHES, StageToolbar } from "./StageToolbar.tsx";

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
    }
  | ({ kind: "resizing" } & ResizeOrigin)
  | { kind: "text"; x: number; y: number; value: string; renameId?: string };

const IDLE: StageInteraction = { kind: "idle" };

function svgPoint(
  svg: SVGSVGElement | null,
  client: { x: number; y: number },
  canvas: { width: number; height: number },
): { x: number; y: number } {
  const rect = svg?.getBoundingClientRect();
  if (!rect || rect.width <= 0 || rect.height <= 0) {
    return { x: 0, y: 0 };
  }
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
  if (typeof window === "undefined") {
    return { width, height, frameWidth: width, frameHeight: height };
  }
  const vp = readViewportSize();
  const maxW = Math.max(240, vp.width - 24);
  const maxH = Math.max(180, vp.height - 190);
  const scale = Math.min(1, maxW / width, maxH / height);
  return {
    width,
    height,
    frameWidth: Math.round(width * scale),
    frameHeight: Math.round(height * scale),
  };
}

function formatStageTitle(
  stageMode: StageMode | undefined,
  title?: string,
): string {
  if (stageMode === "diagram") {
    return `Diagram · ${title?.trim() || "Flowchart"}`;
  }
  if (stageMode === "blank") {
    return `Canvas · ${title?.trim() || "Sketch"}`;
  }
  return `Screenshot · ${title?.trim() || "Selection"}`;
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

function resolveActiveTheme(theme?: PageTheme): PageTheme {
  if (theme) return theme;
  return typeof document === "undefined" ? "light" : detectDocumentTheme();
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

export function DrawingStage(props: DrawingStageProps): ReactElement {
  const { scene, onEdit } = props;
  const activeTheme = resolveActiveTheme(props.theme);
  const stageTitle = formatStageTitle(props.stageMode, props.title);
  const attachStatus = useSyncExternalStore(
    subscribeStageAttachStatus,
    getStageAttachStatus,
    getStageAttachStatus,
  );
  const attaching = attachStatus.kind === "attaching";
  const dims = safeCanvasDimensions(scene);
  const onChangeScene = (next: ExcalidrawScene): void => {
    if (attachStatus.kind === "error") setStageAttachStatus({ kind: "idle" });
    onEdit({ kind: "set_scene", scene: next });
  };
  const onCancel = (): void => {
    setStageAttachStatus({ kind: "idle" });
    onEdit({ kind: "cancel" });
  };
  const [tool, setTool] = useState<DrawTool>(initialStageTool(props.stageMode));
  const [color, setColor] = useState(STAGE_SWATCHES[0] ?? "#d20f39");
  const [undoSnapshot, setUndoSnapshot] = useState<SceneElement[] | null>(null);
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
    const exportScene =
      props.stageMode === "region" && !manuallyResizedRef.current
        ? cropRegionSceneForExport(target)
        : target;
    props.onAttach(exportScene);
  };

  const commitText = (): ExcalidrawScene => {
    if (interaction.kind !== "text") return scene;
    skipBlurCommitRef.current = true;
    const updated = commitTextToScene(scene, interaction, color);
    if (updated) onChangeScene(updated);
    setInteraction(IDLE);
    return updated ?? scene;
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
      onChangeScene({
        ...scene,
        elements: moveElementsWithEdges(scene.elements, interaction, {
          dx: pt.x - interaction.startX,
          dy: pt.y - interaction.startY,
        }),
      });
      return;
    }
    if (interaction.kind === "drawing") {
      setInteraction({
        kind: "drawing",
        element: updateDraftElement(interaction.element, pt),
      });
    }
  };

  const onSvgUp = (): void => {
    if (interaction.kind === "drawing") {
      onChangeScene({
        ...scene,
        elements: [...scene.elements, interaction.element],
      });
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
    commitText();
    if (undoSnapshot !== null && scene.elements.length === 0) {
      onChangeScene({ ...scene, elements: undoSnapshot });
      setUndoSnapshot(null);
      return;
    }
    setUndoSnapshot(null);
    if (scene.elements.length > 0) {
      onChangeScene({ ...scene, elements: scene.elements.slice(0, -1) });
    }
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
    if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "z") {
      event.preventDefault();
      performUndo();
    } else if (event.key === "Enter") {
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
        if (e.target === e.currentTarget) {
          scrimDownRef.current = { x: e.clientX, y: e.clientY };
        } else {
          scrimDownRef.current = null;
        }
      }}
      onClick={(e) => {
        const down = scrimDownRef.current;
        scrimDownRef.current = null;
        if (e.target !== e.currentTarget || !down) return;
        if (Math.hypot(e.clientX - down.x, e.clientY - down.y) >= 14) return;
        finishFromScrim();
      }}
      onKeyDown={onScrimKeyDown}
    >
      <dialog
        ref={dialogRef}
        open
        className="stage-wrap"
        aria-modal="true"
        aria-label={stageTitle}
        tabIndex={-1}
      >
        {attachStatus.kind === "error" && (
          <StageErrorBanner
            message={attachStatus.message}
            showRegionSwitch={showRegionFallback}
            onSwitchToRegion={() => {
              setStageAttachStatus({ kind: "idle" });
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
          {interaction.kind === "text" &&
            ((): ReactElement => {
              const pad = 8;
              const maxW = Math.max(
                64,
                Math.min(220, dims.frameWidth - pad * 2),
              );
              const width = Math.min(
                maxW,
                Math.max(128, interaction.value.length * 8 + 28),
              );
              const rawLeft = Math.round(
                (interaction.x * dims.frameWidth) / dims.width,
              );
              const rawTop = Math.round(
                (interaction.y * dims.frameHeight) / dims.height,
              );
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
                  value={interaction.value}
                  placeholder="Label…"
                  onChange={(e) =>
                    setInteraction({ ...interaction, value: e.target.value })
                  }
                  onBlur={() => {
                    if (skipBlurCommitRef.current) {
                      skipBlurCommitRef.current = false;
                      return;
                    }
                    commitText();
                  }}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") {
                      e.preventDefault();
                      e.stopPropagation();
                      commitText();
                    } else if (e.key === "Escape") {
                      e.preventDefault();
                      e.stopPropagation();
                      skipBlurCommitRef.current = true;
                      setInteraction(IDLE);
                    }
                  }}
                />
              );
            })()}
          {RESIZE_HANDLES.map((h) => (
            <div
              key={h}
              className="stage-handle"
              data-h={h}
              onPointerDown={(e) => {
                commitText();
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
                });
              }}
              onPointerMove={(e) => {
                if (interaction.kind === "resizing") {
                  manuallyResizedRef.current = true;
                  onChangeScene(
                    resizeStageScene(scene, interaction, {
                      x: e.clientX,
                      y: e.clientY,
                    }),
                  );
                }
              }}
              onPointerUp={() => setInteraction(IDLE)}
              onPointerCancel={() => setInteraction(IDLE)}
              onLostPointerCapture={() => setInteraction(IDLE)}
            />
          ))}
        </div>
        <StageToolbar
          tool={tool}
          color={color}
          canUndo={scene.elements.length > 0 || undoSnapshot !== null}
          canClear={scene.elements.length > 0}
          attaching={attaching}
          stageMode={props.stageMode}
          availableModes={props.availableModes}
          onSwitchStageMode={(mode) => {
            setStageAttachStatus({ kind: "idle" });
            onEdit({ kind: "switch_mode", mode });
          }}
          onSelectTool={(nextTool) => {
            commitText();
            setTool(nextTool);
          }}
          onSelectColor={setColor}
          onUndo={performUndo}
          onClear={() => {
            commitText();
            setUndoSnapshot(scene.elements);
            onChangeScene({ ...scene, elements: [] });
          }}
          onMoreCanvas={() => {
            commitText();
            manuallyResizedRef.current = true;
            onChangeScene(expandStageCanvas(scene));
          }}
          onAttach={() => {
            const committed = commitText();
            attemptAttach(committed);
          }}
          onCancel={onCancel}
        />
      </dialog>
    </div>
  );
}
