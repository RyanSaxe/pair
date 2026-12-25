/**
 * Stateless pieces of the drawing stage: its interaction states, title, error
 * banner, backdrop, resize handles, pointer mapping, and undo shortcuts.
 */
import type { KeyboardEvent, PointerEvent, ReactElement } from "react";
import type { StageMode } from "../store/overlayStore.ts";
import { capturePointer } from "../hooks/pointer/pointerCapture.ts";
import type { ExcalidrawScene, SceneElement } from "./scene.ts";
import {
  RESIZE_HANDLES,
  type ResizeHandle,
  type ResizeOrigin,
} from "./sceneEdit.ts";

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
