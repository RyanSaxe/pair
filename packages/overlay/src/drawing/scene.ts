/**
 * Excalidraw v2-compatible scene model, pure coordinate transforms, export
 * geometry validation, and reactive stage-attach upload status store.
 */

export type DrawTool = "pen" | "arrow" | "rect" | "text" | "move";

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

export function isExcalidrawScene(value: unknown): value is ExcalidrawScene {
  if (typeof value !== "object" || value === null) return false;
  return (
    "type" in value &&
    value.type === "excalidraw" &&
    "elements" in value &&
    Array.isArray(value.elements)
  );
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
  return {
    ...scene,
    backgroundRect: scene.backgroundRect
      ? {
          ...scene.backgroundRect,
          x: scene.backgroundRect.x + shiftX,
          y: scene.backgroundRect.y + shiftY,
        }
      : undefined,
    elements: scene.elements.map((el) => ({
      ...el,
      x: el.x + shiftX,
      y: el.y + shiftY,
    })),
  };
}

export function createBlankScene(options: {
  width: number;
  height: number;
  backgroundDataUrl?: string;
  backgroundColor?: string;
  backgroundRect?: { x: number; y: number; w: number; h: number };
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
    elements: [],
  };
}

function isValidSceneElement(el: SceneElement): boolean {
  if (![el.x, el.y, el.width, el.height].every(Number.isFinite)) {
    return false;
  }
  if (el.curveOffset !== undefined && !Number.isFinite(el.curveOffset)) {
    return false;
  }
  if (!el.points) return true;
  return el.points.every(
    (pt) => Number.isFinite(pt[0]) && Number.isFinite(pt[1]),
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
  if (next.kind === "idle") {
    if (stageAttachStatus === IDLE_ATTACH_STATUS) return;
    stageAttachStatus = IDLE_ATTACH_STATUS;
  } else if (next.kind === "attaching") {
    if (stageAttachStatus === ATTACHING_STATUS) return;
    stageAttachStatus = ATTACHING_STATUS;
  } else {
    stageAttachStatus = next;
  }
  for (const listener of stageAttachListeners) listener();
}

export function subscribeStageAttachStatus(listener: () => void): () => void {
  stageAttachListeners.add(listener);
  return (): void => {
    stageAttachListeners.delete(listener);
  };
}

function sceneElementBounds(el: SceneElement): {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
} {
  if (el.type === "freedraw" && el.points && el.points.length > 0) {
    let minX = Number.POSITIVE_INFINITY;
    let minY = Number.POSITIVE_INFINITY;
    let maxX = Number.NEGATIVE_INFINITY;
    let maxY = Number.NEGATIVE_INFINITY;
    for (const pt of el.points) {
      minX = Math.min(minX, el.x + pt[0]);
      minY = Math.min(minY, el.y + pt[1]);
      maxX = Math.max(maxX, el.x + pt[0]);
      maxY = Math.max(maxY, el.y + pt[1]);
    }
    return { minX: minX - 4, minY: minY - 4, maxX: maxX + 4, maxY: maxY + 4 };
  }
  if (el.type === "text") {
    return {
      minX: el.x - 2,
      minY: el.y - 2,
      maxX: el.x + Math.max(24, el.width) + 2,
      maxY: el.y + Math.max(20, el.height) + 2,
    };
  }
  const pad = el.type === "arrow" ? 12 + Math.abs(el.curveOffset ?? 0) : 4;
  return {
    minX: Math.min(el.x, el.x + el.width) - pad,
    minY: Math.min(el.y, el.y + el.height) - pad,
    maxX: Math.max(el.x, el.x + el.width) + pad,
    maxY: Math.max(el.y, el.y + el.height) + pad,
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
  for (const el of scene.elements) {
    const b = sceneElementBounds(el);
    minX = Math.min(minX, b.minX);
    minY = Math.min(minY, b.minY);
    maxX = Math.max(maxX, b.maxX);
    maxY = Math.max(maxY, b.maxY);
  }
  const cMinX = Math.max(0, Math.floor(minX));
  const cMinY = Math.max(0, Math.floor(minY));
  const cMaxX = Math.min(Math.round(scene.canvasWidth), Math.ceil(maxX));
  const cMaxY = Math.min(Math.round(scene.canvasHeight), Math.ceil(maxY));
  const nextW = Math.max(1, cMaxX - cMinX);
  const nextH = Math.max(1, cMaxY - cMinY);
  if (
    cMinX === 0 &&
    cMinY === 0 &&
    nextW === Math.round(scene.canvasWidth) &&
    nextH === Math.round(scene.canvasHeight)
  ) {
    return scene;
  }
  return {
    ...scene,
    canvasWidth: nextW,
    canvasHeight: nextH,
    backgroundRect: { x: bg.x - cMinX, y: bg.y - cMinY, w: bg.w, h: bg.h },
    elements: scene.elements.map((el) => ({
      ...el,
      x: el.x - cMinX,
      y: el.y - cMinY,
    })),
  };
}
