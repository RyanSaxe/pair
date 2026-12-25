import {
  detectDocumentTheme,
  type PageTheme,
} from "@ryansaxe/pair-protocol/page-theme";
import { readViewportSize } from "../viewport.ts";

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

const DIAGRAM_PALETTES: Readonly<Record<PageTheme, DiagramPalette>> = {
  dark: {
    fill: "#1f2430",
    stroke: "#7aa2f7",
    text: "#e6edf3",
    edge: "#9aa5ce",
  },
  light: {
    fill: "#f8fafc",
    stroke: "#3b82f6",
    text: "#0f172a",
    edge: "#475569",
  },
};

export const getDiagramPalette = (theme: PageTheme): DiagramPalette =>
  DIAGRAM_PALETTES[theme];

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

function shiftSceneContents(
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

interface SceneBounds {
  readonly minX: number;
  readonly minY: number;
  readonly maxX: number;
  readonly maxY: number;
}

const NO_BOUNDS: SceneBounds = {
  minX: Number.POSITIVE_INFINITY,
  minY: Number.POSITIVE_INFINITY,
  maxX: Number.NEGATIVE_INFINITY,
  maxY: Number.NEGATIVE_INFINITY,
};

const unionBounds = (a: SceneBounds, b: SceneBounds): SceneBounds => ({
  minX: Math.min(a.minX, b.minX),
  minY: Math.min(a.minY, b.minY),
  maxX: Math.max(a.maxX, b.maxX),
  maxY: Math.max(a.maxY, b.maxY),
});

const padBounds = (b: SceneBounds, pad: number): SceneBounds => ({
  minX: b.minX - pad,
  minY: b.minY - pad,
  maxX: b.maxX + pad,
  maxY: b.maxY + pad,
});

const pointBounds = (x: number, y: number): SceneBounds => ({
  minX: x,
  minY: y,
  maxX: x,
  maxY: y,
});

const boxBounds = (
  el: SceneElement,
  width = el.width,
  height = el.height,
): SceneBounds =>
  unionBounds(
    pointBounds(el.x, el.y),
    pointBounds(el.x + width, el.y + height),
  );

/** Room for a curved arrow's bulge and the label that sits on it. */
function curvedArrowApexBounds(el: SceneElement): SceneBounds {
  const len = Math.hypot(el.width, el.height);
  if (el.type !== "arrow" || !el.curveOffset || len < 1) return NO_BOUNDS;
  const ax = el.x + el.width / 2 - (el.height / len) * el.curveOffset * 0.5;
  const ay = el.y + el.height / 2 + (el.width / len) * el.curveOffset * 0.5;
  const px = el.text ? Math.ceil(el.text.length * 3.5) + 10 : 12;
  const py = el.text ? 18 : 12;
  return { minX: ax - px, minY: ay - py, maxX: ax + px, maxY: ay + py };
}

function sceneElementBounds(el: SceneElement, padded: boolean): SceneBounds {
  if (el.type === "freedraw" && el.points?.length) {
    const drawn = el.points
      .map(([px, py]) => pointBounds(el.x + px, el.y + py))
      .reduce(unionBounds);
    return padBounds(drawn, padded ? 4 : 0);
  }
  if (el.type === "text" && padded) {
    const box = boxBounds(el, Math.max(24, el.width), Math.max(20, el.height));
    return padBounds(box, 2);
  }
  const pad = el.type === "arrow" ? 12 : 4;
  return unionBounds(
    padBounds(boxBounds(el), padded ? pad : 0),
    curvedArrowApexBounds(el),
  );
}

export function computeElementsBounds(
  elements: readonly SceneElement[],
  padded = false,
): SceneBounds {
  return elements.length === 0
    ? pointBounds(0, 0)
    : elements.map((el) => sceneElementBounds(el, padded)).reduce(unionBounds);
}

/** Trims a region screenshot to its image plus anything drawn outside it. */
export function cropRegionSceneForExport(
  scene: ExcalidrawScene,
): ExcalidrawScene {
  const bg = scene.backgroundRect;
  if (!scene.backgroundDataUrl || !bg || bg.w < 1 || bg.h < 1) return scene;
  const image = {
    minX: bg.x,
    minY: bg.y,
    maxX: bg.x + bg.w,
    maxY: bg.y + bg.h,
  };
  const { minX, minY, maxX, maxY } =
    scene.elements.length > 0
      ? unionBounds(image, computeElementsBounds(scene.elements, true))
      : image;
  const left = Math.max(0, Math.floor(minX));
  const top = Math.max(0, Math.floor(minY));
  const right = Math.min(Math.round(scene.canvasWidth), Math.ceil(maxX));
  const bottom = Math.min(Math.round(scene.canvasHeight), Math.ceil(maxY));
  return {
    ...shiftSceneContents(scene, -left, -top),
    canvasWidth: Math.max(1, right - left),
    canvasHeight: Math.max(1, bottom - top),
  };
}

// ── Undo / redo history ──

export interface SceneHistory {
  readonly undo: readonly ExcalidrawScene[];
  readonly redo: readonly ExcalidrawScene[];
}

interface HistoryStep {
  readonly history: SceneHistory;
  readonly scene: ExcalidrawScene;
}

export const EMPTY_SCENE_HISTORY: SceneHistory = { undo: [], redo: [] };
const MAX_SCENE_HISTORY = 100;

export const pushSceneHistory = (
  history: SceneHistory,
  previous: ExcalidrawScene,
): SceneHistory => ({
  undo: [...history.undo, previous].slice(-MAX_SCENE_HISTORY),
  redo: [],
});

export function undoSceneHistory(
  { undo, redo }: SceneHistory,
  current: ExcalidrawScene,
): HistoryStep | null {
  const scene = undo.at(-1);
  if (!scene) return null;
  return {
    scene,
    history: { undo: undo.slice(0, -1), redo: [...redo, current] },
  };
}

export function redoSceneHistory(
  { undo, redo }: SceneHistory,
  current: ExcalidrawScene,
): HistoryStep | null {
  const scene = redo.at(-1);
  if (!scene) return null;
  return {
    scene,
    history: { undo: [...undo, current], redo: redo.slice(0, -1) },
  };
}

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
