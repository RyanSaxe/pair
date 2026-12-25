/**
 * Excalidraw v2-compatible scene model: palette, bounds, export validation and
 * cropping, and undo history.
 */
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
