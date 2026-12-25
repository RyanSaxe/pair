import type {
  ReactElement,
  KeyboardEvent,
  PointerEvent,
  ComponentType,
} from "react";
import {
  fitSizeToViewport,
  type ExcalidrawScene,
  type SceneElement,
  RESIZE_HANDLES,
  type ResizeHandle,
  type ResizeOrigin,
  type DrawTool,
} from "./scene.ts";
import type { StageMode } from "../store/overlayStore.ts";
import { capturePointer } from "../hooks/pointerTapSelection.ts";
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

interface StageDimensions {
  readonly width: number;
  readonly height: number;
  readonly frameWidth: number;
  readonly frameHeight: number;
}

export function safeCanvasDimensions(scene: ExcalidrawScene): StageDimensions {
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

export function StageTextInput(props: {
  x: number;
  y: number;
  value: string;
  dims: StageDimensions;
  onChange: (value: string) => void;
  onCommit: () => void;
  onBlurCommit: () => void;
  onCancel: () => void;
}): ReactElement {
  const { dims } = props;
  const pad = 8;
  const maxW = Math.max(64, Math.min(220, dims.frameWidth - pad * 2));
  const width = Math.min(maxW, Math.max(128, props.value.length * 8 + 28));
  const clampInside = (at: number, room: number): number =>
    Math.max(pad, Math.min(at, room - pad));
  const left = clampInside(
    Math.round((props.x * dims.frameWidth) / dims.width),
    dims.frameWidth - width,
  );
  const top = clampInside(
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

export type StageInteraction =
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
      changed: boolean;
    }
  | ({
      kind: "resizing";
      beforeScene: ExcalidrawScene;
      changed: boolean;
    } & ResizeOrigin)
  | { kind: "text"; x: number; y: number; value: string; renameId?: string };

export const IDLE: StageInteraction = { kind: "idle" };

export function svgPoint(
  svg: SVGSVGElement | null,
  event: { readonly clientX: number; readonly clientY: number },
  canvas: { readonly width: number; readonly height: number },
): { x: number; y: number } {
  const rect = svg?.getBoundingClientRect();
  if (!rect || rect.width <= 0 || rect.height <= 0) return { x: 0, y: 0 };
  return {
    x: Math.round(((event.clientX - rect.left) * canvas.width) / rect.width),
    y: Math.round(((event.clientY - rect.top) * canvas.height) / rect.height),
  };
}

export function formatStageTitle(
  stageMode: StageMode | undefined,
  title?: string,
): string {
  const name = title?.trim();
  if (stageMode === "diagram") return `Diagram · ${name || "Flowchart"}`;
  if (stageMode === "blank") return `Canvas · ${name || "Sketch"}`;
  return `Screenshot · ${name || "Selection"}`;
}

export function StageErrorBanner(props: {
  message: string;
  showRegionSwitch: boolean;
  onSwitchToRegion: () => void;
}): ReactElement {
  return (
    <div className="stage-error ov-row ov-gap-8 ink" role="alert">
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

/** The captured page image, placed as fractions so it scales with the frame. */
export function StageBackground(props: {
  readonly scene: ExcalidrawScene;
  readonly dims: { readonly width: number; readonly height: number };
}): ReactElement | null {
  const { scene, dims } = props;
  const { backgroundDataUrl, backgroundRect: bg } = scene;
  if (!backgroundDataUrl || !bg) return null;
  return (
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
  );
}

export function resolveHistoryKeyAction(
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

export function StageResizeHandles(props: {
  readonly onStart: (
    handle: ResizeHandle,
    event: PointerEvent<HTMLElement>,
  ) => void;
  readonly onMove: (event: PointerEvent<HTMLElement>) => void;
  readonly onEnd: () => void;
  readonly onCancel: () => void;
}): ReactElement {
  return (
    <>
      {RESIZE_HANDLES.map((handle) => (
        <div
          key={handle}
          className="stage-handle"
          data-h={handle}
          onPointerDown={(event) => {
            event.stopPropagation();
            capturePointer(event.currentTarget, event.pointerId);
            props.onStart(handle, event);
          }}
          onPointerMove={props.onMove}
          onPointerUp={props.onEnd}
          onPointerCancel={props.onCancel}
          onLostPointerCapture={props.onEnd}
        />
      ))}
    </>
  );
}

export const STAGE_SWATCHES = [
  "#d20f39",
  "#df8e1d",
  "#1e66f5",
  "#40a02b",
] as const;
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

export function StageToolbar(props: {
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
