/**
 * Pointer edits on a stage scene: hit-testing, drafting, moving with attached
 * edges, resizing the canvas, and committing or renaming text.
 */
import { readViewportSize } from "../viewport.ts";
import {
  shiftSceneContents,
  type ExcalidrawScene,
  type SceneElement,
} from "./scene.ts";

export type DrawTool = "pen" | "arrow" | "rect" | "text" | "move";
export type ResizeHandle = "e" | "s" | "nw" | "ne" | "sw" | "se";

export const RESIZE_HANDLES: readonly ResizeHandle[] = [
  "e",
  "s",
  "nw",
  "ne",
  "sw",
  "se",
];

export interface ResizeOrigin {
  handle: ResizeHandle;
  startX: number;
  startY: number;
  origW: number;
  origH: number;
}

export function moveElementsWithEdges(
  elements: SceneElement[],
  moving: { id: string; origX: number; origY: number },
  delta: { dx: number; dy: number },
): SceneElement[] {
  const nextX = moving.origX + delta.dx;
  const nextY = moving.origY + delta.dy;
  const movedNode = elements.find((el) => el.id === moving.id);
  const stepX = movedNode ? nextX - movedNode.x : 0;
  const stepY = movedNode ? nextY - movedNode.y : 0;
  return elements.map((el) => {
    if (el.id === moving.id) return { ...el, x: nextX, y: nextY };
    if (el.type === "arrow" && el.fromId === moving.id) {
      return {
        ...el,
        x: el.x + stepX,
        y: el.y + stepY,
        width: el.width - stepX,
        height: el.height - stepY,
      };
    }
    if (el.type === "arrow" && el.toId === moving.id) {
      return { ...el, width: el.width + stepX, height: el.height + stepY };
    }
    return el;
  });
}

const HIT_SLOP_PX = 8;

const withinReach = (value: number, start: number, length: number): boolean =>
  value >= Math.min(start, start + length) - HIT_SLOP_PX &&
  value <= Math.max(start, start + length) + HIT_SLOP_PX;

const pointHitsElement = (el: SceneElement, x: number, y: number): boolean =>
  withinReach(x, el.x, el.width) && withinReach(y, el.y, el.height);

export function hitElement(
  elements: readonly SceneElement[],
  x: number,
  y: number,
): SceneElement | null {
  const hits = elements.filter((el) => pointHitsElement(el, x, y));
  // Prefer diagram boxes and labels over crossing arrows/strokes
  return (
    hits.findLast((el) => el.type === "rectangle" || el.type === "text") ??
    hits.at(-1) ??
    null
  );
}

export function createDraftElement(
  tool: Exclude<DrawTool, "move" | "text">,
  pt: { x: number; y: number },
  color: string,
): SceneElement {
  const id = `el-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
  if (tool === "pen") {
    return {
      id,
      type: "freedraw",
      x: pt.x,
      y: pt.y,
      width: 1,
      height: 1,
      strokeColor: color,
      points: [[0, 0]],
    };
  }
  return {
    id,
    type: tool === "arrow" ? "arrow" : "rectangle",
    x: pt.x,
    y: pt.y,
    width: 0,
    height: 0,
    strokeColor: color,
  };
}

export function updateDraftElement(
  el: SceneElement,
  pt: { x: number; y: number },
): SceneElement {
  if (el.type === "freedraw") {
    return {
      ...el,
      points: [...(el.points ?? []), [pt.x - el.x, pt.y - el.y]],
    };
  }
  return { ...el, width: pt.x - el.x, height: pt.y - el.y };
}

export function resizeStageScene(
  scene: ExcalidrawScene,
  origin: ResizeOrigin,
  client: { x: number; y: number },
): ExcalidrawScene {
  const vp = readViewportSize();
  const dx = origin.handle.includes("w")
    ? origin.startX - client.x
    : client.x - origin.startX;
  const dy = origin.handle.includes("n")
    ? origin.startY - client.y
    : client.y - origin.startY;
  const width =
    origin.handle === "s"
      ? origin.origW
      : Math.max(260, Math.min(vp.width - 48, origin.origW + dx));
  const height =
    origin.handle === "e"
      ? origin.origH
      : Math.max(180, Math.min(vp.height - 120, origin.origH + dy));
  const shiftX = origin.handle.includes("w") ? width - scene.canvasWidth : 0;
  const shiftY = origin.handle.includes("n") ? height - scene.canvasHeight : 0;
  return {
    ...shiftSceneContents(scene, shiftX, shiftY),
    canvasWidth: width,
    canvasHeight: height,
  };
}

export function expandStageCanvas(scene: ExcalidrawScene): ExcalidrawScene {
  const vp = readViewportSize();
  return {
    ...scene,
    canvasWidth: Math.min(
      Math.max(240, vp.width - 28),
      scene.canvasWidth + 140,
    ),
    canvasHeight: Math.min(
      Math.max(180, vp.height - 130),
      scene.canvasHeight + 100,
    ),
  };
}

export function commitTextToScene(
  scene: ExcalidrawScene,
  input: { x: number; y: number; value: string; renameId?: string },
  color: string,
): ExcalidrawScene | null {
  const trimmed = input.value.trim();
  if (trimmed.length === 0) return null;
  if (input.renameId) {
    const existing = scene.elements.find((el) => el.id === input.renameId);
    if (!existing || existing.text === trimmed) return null;
    return {
      ...scene,
      elements: scene.elements.map((el) =>
        el.id === input.renameId ? { ...el, text: trimmed } : el,
      ),
    };
  }
  const estWidth = Math.max(24, Math.ceil(trimmed.length * 8.6));
  const next: SceneElement = {
    id: `el-${Date.now()}`,
    type: "text",
    x: Math.max(
      8,
      Math.min(input.x, Math.max(8, scene.canvasWidth - estWidth - 8)),
    ),
    y: Math.max(4, Math.min(input.y, Math.max(4, scene.canvasHeight - 24))),
    width: estWidth,
    height: 20,
    strokeColor: color,
    text: trimmed,
  };
  return { ...scene, elements: [...scene.elements, next] };
}

export function findRenameTarget(
  elements: SceneElement[],
  pt: { x: number; y: number },
): { x: number; y: number; value: string; renameId: string } | null {
  const hit = hitElement(elements, pt.x, pt.y);
  if (!hit || hit.type !== "rectangle" || !hit.text) return null;
  return {
    x: hit.x + 8,
    y: hit.y + Math.round(hit.height / 2) - 12,
    value: hit.text,
    renameId: hit.id,
  };
}
