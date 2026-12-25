/**
 * Inline label editor placed over the point being labelled, and the stage's
 * canvas-to-screen dimensions.
 */
import type { ReactElement } from "react";
import { fitSizeToViewport, type ExcalidrawScene } from "./scene.ts";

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
