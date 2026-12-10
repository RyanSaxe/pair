/**
 * Data-driven floating toolbar for DrawingStage: optional Region/Diagram
 * mode tabs, drawing tool buttons, undo/clear/expand, ink swatches, and
 * attach/close grouped into 2 responsive rows on compact viewports.
 */
import type { ComponentType, ReactElement } from "react";
import {
  ArrowUpRight,
  Maximize2,
  MousePointer2,
  Pencil,
  Square,
  Trash2,
  Type,
  Undo2,
  X,
} from "lucide-react";
import type { DrawTool } from "../drawing/scene.ts";
import type { StageMode } from "../state/surface.ts";

export const STAGE_SWATCHES: readonly string[] = [
  "#d20f39",
  "#df8e1d",
  "#1e66f5",
  "#40a02b",
];

const STAGE_MODE_LABELS: Record<StageMode, string> = {
  diagram: "Diagram",
  region: "Screenshot",
  blank: "Canvas",
};

interface DrawToolDef {
  id: DrawTool;
  label: string;
  Icon: ComponentType<{ size?: number }>;
}

const DRAW_TOOLS: readonly DrawToolDef[] = [
  { id: "pen", label: "Pen", Icon: Pencil },
  { id: "arrow", label: "Arrow", Icon: ArrowUpRight },
  { id: "rect", label: "Box", Icon: Square },
  { id: "text", label: "Text", Icon: Type },
  { id: "move", label: "Move", Icon: MousePointer2 },
];

export interface StageToolbarProps {
  tool: DrawTool;
  color: string;
  canUndo: boolean;
  canClear: boolean;
  attaching?: boolean;
  stageMode?: StageMode;
  availableModes?: StageMode[];
  onSwitchStageMode?: (mode: StageMode) => void;
  onSelectTool: (tool: DrawTool) => void;
  onSelectColor: (color: string) => void;
  onUndo: () => void;
  onClear: () => void;
  onMoreCanvas: () => void;
  onAttach: () => void;
  onCancel: () => void;
}

export function StageToolbar(props: StageToolbarProps): ReactElement {
  return (
    <div className="stage-bar ink" role="toolbar" aria-label="Drawing tools">
      {props.availableModes &&
        props.availableModes.length > 1 &&
        props.onSwitchStageMode && (
          <>
            <div className="stage-row stage-modes">
              {props.availableModes.map((mode) => (
                <button
                  key={mode}
                  type="button"
                  className="pill sm"
                  disabled={props.attaching}
                  aria-pressed={props.stageMode === mode}
                  onClick={() => {
                    props.onSwitchStageMode?.(mode);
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
          <button
            key={id}
            type="button"
            className="tool-btn"
            aria-pressed={props.tool === id}
            data-tip={label}
            aria-label={label}
            onClick={() => props.onSelectTool(id)}
          >
            <Icon size={15} />
          </button>
        ))}

        <span className="sep stage-sep" aria-hidden="true" />

        <button
          type="button"
          className="tool-btn"
          disabled={!props.canUndo}
          data-tip="Undo"
          aria-label="Undo"
          onClick={props.onUndo}
        >
          <Undo2 size={15} />
        </button>
        <button
          type="button"
          className="tool-btn"
          disabled={!props.canClear}
          data-tip="Clear drawing"
          aria-label="Clear drawing"
          onClick={props.onClear}
        >
          <Trash2 size={15} />
        </button>
        <button
          type="button"
          className="tool-btn"
          data-tip="More canvas"
          aria-label="More canvas"
          onClick={props.onMoreCanvas}
        >
          <Maximize2 size={15} />
        </button>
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
          <button
            type="button"
            className="tool-btn"
            disabled={props.attaching}
            data-tip="Close"
            aria-label="Close drawing"
            onClick={props.onCancel}
          >
            <X size={15} />
          </button>
        </div>
      </div>
    </div>
  );
}
