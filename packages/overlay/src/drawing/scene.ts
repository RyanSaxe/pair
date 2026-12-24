/**
 * Excalidraw v2-compatible scene model, light/dark diagram palette, pure
 * coordinate transforms, hit-testing, draft/text/resize geometry, export
 * validation, and reactive stage-attach upload status store.
 */
import {
  detectDocumentTheme,
  type PageTheme,
} from "@ryansaxe/pair-protocol/page-theme";
import { readViewportSize } from "../viewport.ts";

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

export interface DiagramPalette {
  fill: string;
  stroke: string;
  text: string;
  edge: string;
}

export interface SceneElement {
  id: string;
  type: "freedraw" | "arrow" | "rectangle" | "text";
  x: number;
  y: number;
  width: number;
  height: number;
  strokeColor: string;
  points?: Array<[number, number]>;
  text?: string;
  fromId?: string;
  toId?: string;
  curveOffset?: number;
}

export interface ExcalidrawScene {
  type: "excalidraw";
  version: 2;
  source: "pair-mcp";
  canvasWidth: number;
  canvasHeight: number;
  backgroundDataUrl?: string;
  backgroundColor?: string;
  backgroundRect?: { x: number; y: number; w: number; h: number };
  elements: SceneElement[];
}

export function getDiagramPalette(theme: PageTheme): DiagramPalette {
  if (theme === "dark") {
    return {
      fill: "#1f2430",
      stroke: "#7aa2f7",
      text: "#e6edf3",
      edge: "#9aa5ce",
    };
  }
  return {
    fill: "#f8fafc",
    stroke: "#3b82f6",
    text: "#0f172a",
    edge: "#475569",
  };
}

export function resolveDrawingTheme(theme?: PageTheme): PageTheme {
  if (theme) return theme;
  return typeof document === "undefined" ? "light" : detectDocumentTheme();
}

export function isExcalidrawScene(value: unknown): value is ExcalidrawScene {
  return (
    typeof value === "object" &&
    value !== null &&
    "type" in value &&
    value.type === "excalidraw" &&
    "elements" in value &&
    Array.isArray(value.elements)
  );
}

export function fitSizeToViewport(
  raw: { width: number; height: number },
  margins: { x: number; y: number },
): { width: number; height: number } {
  if (typeof window === "undefined") return raw;
  const vp = readViewportSize();
  const maxW = Math.max(240, vp.width - margins.x);
  const maxH = Math.max(180, vp.height - margins.y);
  const scale = Math.min(1, maxW / raw.width, maxH / raw.height);
  return {
    width: Math.round(raw.width * scale),
    height: Math.round(raw.height * scale),
  };
}

export function createBlankScene(options: {
  width: number;
  height: number;
  backgroundDataUrl?: string;
  backgroundColor?: string;
  backgroundRect?: { x: number; y: number; w: number; h: number };
  elements?: SceneElement[];
}): ExcalidrawScene {
  return {
    type: "excalidraw",
    version: 2,
    source: "pair-mcp",
    canvasWidth: options.width,
    canvasHeight: options.height,
    backgroundDataUrl: options.backgroundDataUrl,
    backgroundColor: options.backgroundColor,
    backgroundRect: options.backgroundDataUrl
      ? (options.backgroundRect ?? {
          x: 0,
          y: 0,
          w: options.width,
          h: options.height,
        })
      : undefined,
    elements: options.elements ?? [],
  };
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

export function shiftSceneContents(
  scene: ExcalidrawScene,
  shiftX: number,
  shiftY: number,
): ExcalidrawScene {
  if (shiftX === 0 && shiftY === 0) return scene;
  const bg = scene.backgroundRect;
  return {
    ...scene,
    backgroundRect: bg ? { ...bg, x: bg.x + shiftX, y: bg.y + shiftY } : bg,
    elements: scene.elements.map((el) => ({
      ...el,
      x: el.x + shiftX,
      y: el.y + shiftY,
    })),
  };
}

function isValidSceneElement(el: SceneElement): boolean {
  if (![el.x, el.y, el.width, el.height].every(Number.isFinite)) return false;
  if (el.curveOffset !== undefined && !Number.isFinite(el.curveOffset)) {
    return false;
  }
  return (
    !el.points ||
    el.points.every((pt) => Number.isFinite(pt[0]) && Number.isFinite(pt[1]))
  );
}

export function validateSceneForExport(scene: ExcalidrawScene): string | null {
  const validSize =
    Number.isFinite(scene.canvasWidth) &&
    Number.isFinite(scene.canvasHeight) &&
    scene.canvasWidth >= 1 &&
    scene.canvasHeight >= 1;
  if (!validSize) return "Drawing has invalid canvas dimensions.";
  const bg = scene.backgroundRect;
  if (bg && ![bg.x, bg.y, bg.w, bg.h].every(Number.isFinite)) {
    return "Drawing background bounds are invalid.";
  }
  if (!scene.elements.every(isValidSceneElement)) {
    return "Drawing contains invalid coordinates.";
  }
  return null;
}

export interface SceneBounds {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}

function curvedArrowApexBounds(el: SceneElement): SceneBounds | null {
  if (el.type !== "arrow" || !el.curveOffset) return null;
  const len = Math.hypot(el.width, el.height);
  if (len < 1) return null;
  const ax = el.x + el.width / 2 - (el.height / len) * el.curveOffset * 0.5;
  const ay = el.y + el.height / 2 + (el.width / len) * el.curveOffset * 0.5;
  const px = el.text ? Math.ceil(el.text.length * 3.5) + 10 : 12;
  const py = el.text ? 18 : 12;
  return { minX: ax - px, minY: ay - py, maxX: ax + px, maxY: ay + py };
}

function freedrawBounds(
  el: SceneElement,
  points: readonly [number, number][],
  pad: number,
): SceneBounds {
  let minX = Number.POSITIVE_INFINITY;
  let minY = Number.POSITIVE_INFINITY;
  let maxX = Number.NEGATIVE_INFINITY;
  let maxY = Number.NEGATIVE_INFINITY;
  for (const [px, py] of points) {
    minX = Math.min(minX, el.x + px);
    minY = Math.min(minY, el.y + py);
    maxX = Math.max(maxX, el.x + px);
    maxY = Math.max(maxY, el.y + py);
  }
  return {
    minX: minX - pad,
    minY: minY - pad,
    maxX: maxX + pad,
    maxY: maxY + pad,
  };
}

function sceneElementBounds(el: SceneElement, padded: boolean): SceneBounds {
  if (el.type === "freedraw" && el.points && el.points.length > 0) {
    return freedrawBounds(el, el.points, padded ? 4 : 0);
  }
  if (el.type === "text" && padded) {
    return {
      minX: el.x - 2,
      minY: el.y - 2,
      maxX: el.x + Math.max(24, el.width) + 2,
      maxY: el.y + Math.max(20, el.height) + 2,
    };
  }
  let pad = 0;
  if (padded) pad = el.type === "arrow" ? 12 : 4;
  let minX = Math.min(el.x, el.x + el.width) - pad;
  let minY = Math.min(el.y, el.y + el.height) - pad;
  let maxX = Math.max(el.x, el.x + el.width) + pad;
  let maxY = Math.max(el.y, el.y + el.height) + pad;
  const apex = curvedArrowApexBounds(el);
  if (apex) {
    minX = Math.min(minX, apex.minX);
    minY = Math.min(minY, apex.minY);
    maxX = Math.max(maxX, apex.maxX);
    maxY = Math.max(maxY, apex.maxY);
  }
  return { minX, minY, maxX, maxY };
}

export function computeElementsBounds(
  elements: readonly SceneElement[],
  padded = false,
): SceneBounds {
  let minX = Number.POSITIVE_INFINITY;
  let minY = Number.POSITIVE_INFINITY;
  let maxX = padded ? Number.NEGATIVE_INFINITY : 0;
  let maxY = padded ? Number.NEGATIVE_INFINITY : 0;
  for (const el of elements) {
    const b = sceneElementBounds(el, padded);
    minX = Math.min(minX, b.minX);
    minY = Math.min(minY, b.minY);
    maxX = Math.max(maxX, b.maxX);
    maxY = Math.max(maxY, b.maxY);
  }
  return {
    minX: Number.isFinite(minX) ? minX : 0,
    minY: Number.isFinite(minY) ? minY : 0,
    maxX: Number.isFinite(maxX) ? maxX : 0,
    maxY: Number.isFinite(maxY) ? maxY : 0,
  };
}

export function cropRegionSceneForExport(
  scene: ExcalidrawScene,
): ExcalidrawScene {
  const bg = scene.backgroundRect;
  if (!scene.backgroundDataUrl || !bg || bg.w < 1 || bg.h < 1) return scene;
  let minX = bg.x;
  let minY = bg.y;
  let maxX = bg.x + bg.w;
  let maxY = bg.y + bg.h;
  if (scene.elements.length > 0) {
    const b = computeElementsBounds(scene.elements, true);
    minX = Math.min(minX, b.minX);
    minY = Math.min(minY, b.minY);
    maxX = Math.max(maxX, b.maxX);
    maxY = Math.max(maxY, b.maxY);
  }
  const cMinX = Math.max(0, Math.floor(minX));
  const cMinY = Math.max(0, Math.floor(minY));
  const nextW = Math.max(
    1,
    Math.min(Math.round(scene.canvasWidth), Math.ceil(maxX)) - cMinX,
  );
  const nextH = Math.max(
    1,
    Math.min(Math.round(scene.canvasHeight), Math.ceil(maxY)) - cMinY,
  );
  if (
    cMinX === 0 &&
    cMinY === 0 &&
    nextW === Math.round(scene.canvasWidth) &&
    nextH === Math.round(scene.canvasHeight)
  ) {
    return scene;
  }
  return {
    ...shiftSceneContents(scene, -cMinX, -cMinY),
    canvasWidth: nextW,
    canvasHeight: nextH,
  };
}

// ── Interactive Stage Geometry (Hit-Testing, Drafts, Text, Resize) ──

function pointHitsElement(el: SceneElement, x: number, y: number): boolean {
  const minX = Math.min(el.x, el.x + el.width) - 8;
  const maxX = Math.max(el.x, el.x + el.width) + 8;
  const minY = Math.min(el.y, el.y + el.height) - 8;
  const maxY = Math.max(el.y, el.y + el.height) + 8;
  return x >= minX && x <= maxX && y >= minY && y <= maxY;
}

export function hitElement(
  elements: SceneElement[],
  x: number,
  y: number,
): SceneElement | null {
  // Prefer diagram boxes and labels over crossing arrows/strokes
  for (let i = elements.length - 1; i >= 0; i -= 1) {
    const el = elements[i];
    if (
      el &&
      (el.type === "rectangle" || el.type === "text") &&
      pointHitsElement(el, x, y)
    ) {
      return el;
    }
  }
  for (let i = elements.length - 1; i >= 0; i -= 1) {
    const el = elements[i];
    if (el && pointHitsElement(el, x, y)) return el;
  }
  return null;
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

// ── Scene Snapshot Undo / Redo History ──

export interface SceneHistory {
  readonly undo: readonly ExcalidrawScene[];
  readonly redo: readonly ExcalidrawScene[];
}

export const EMPTY_SCENE_HISTORY: SceneHistory = { undo: [], redo: [] };
const MAX_SCENE_HISTORY = 100;

export function pushSceneHistory(
  history: SceneHistory,
  previous: ExcalidrawScene,
): SceneHistory {
  const nextUndo =
    history.undo.length >= MAX_SCENE_HISTORY
      ? [
          ...history.undo.slice(history.undo.length - MAX_SCENE_HISTORY + 1),
          previous,
        ]
      : [...history.undo, previous];
  return { undo: nextUndo, redo: [] };
}

export function undoSceneHistory(
  history: SceneHistory,
  current: ExcalidrawScene,
): { readonly history: SceneHistory; readonly scene: ExcalidrawScene } | null {
  const target = history.undo.at(-1);
  if (!target) return null;
  return {
    scene: target,
    history: {
      undo: history.undo.slice(0, -1),
      redo: [...history.redo, current],
    },
  };
}

export function redoSceneHistory(
  history: SceneHistory,
  current: ExcalidrawScene,
): { readonly history: SceneHistory; readonly scene: ExcalidrawScene } | null {
  const target = history.redo.at(-1);
  if (!target) return null;
  return {
    scene: target,
    history: {
      undo: [...history.undo, current],
      redo: history.redo.slice(0, -1),
    },
  };
}

// ── Reactive Stage Attach Status Store ──

export type StageAttachStatus =
  | { kind: "idle" }
  | { kind: "attaching" }
  | { kind: "error"; message: string };

const IDLE_ATTACH_STATUS: StageAttachStatus = { kind: "idle" };
const ATTACHING_STATUS: StageAttachStatus = { kind: "attaching" };

let stageAttachStatus: StageAttachStatus = IDLE_ATTACH_STATUS;
const stageAttachListeners = new Set<() => void>();

export function getStageAttachStatus(): StageAttachStatus {
  return stageAttachStatus;
}

export function setStageAttachStatus(next: StageAttachStatus): void {
  let resolved: StageAttachStatus = next;
  if (next.kind === "idle") resolved = IDLE_ATTACH_STATUS;
  else if (next.kind === "attaching") resolved = ATTACHING_STATUS;
  if (resolved === stageAttachStatus) return;
  stageAttachStatus = resolved;
  for (const listener of stageAttachListeners) listener();
}

export function subscribeStageAttachStatus(listener: () => void): () => void {
  stageAttachListeners.add(listener);
  return (): void => {
    stageAttachListeners.delete(listener);
  };
}
