/**
 * Floating drawing toolbar: stage modes, tools, history, colors, and attach.
 */
import type { ComponentType, ReactElement } from "react";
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
import type { StageMode } from "../store/overlayStore.ts";
import type { DrawTool } from "./sceneEdit.ts";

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
