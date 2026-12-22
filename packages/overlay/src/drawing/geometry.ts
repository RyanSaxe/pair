/**
 * Drawing stage SVG element renderer (including curved arrows and edge
 * labels), arrow geometry math, node-first hit-testing, draft shape
 * construction, and canvas resize / expansion math.
 */
import { createElement, type ReactElement } from "react";
import {
  detectDocumentTheme,
  type PageTheme,
} from "@ryansaxe/pair-protocol/page-theme";
import { readViewportSize } from "../viewport.ts";
import { getDiagramPalette } from "./mermaid.ts";
import {
  shiftSceneContents,
  type DrawTool,
  type ExcalidrawScene,
  type SceneElement,
} from "./scene.ts";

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

function renderFreedrawSvg(el: SceneElement): ReactElement | null {
  if (!el.points || el.points.length === 0) return null;
  const d = el.points
    .map((pt, i) => `${i === 0 ? "M" : "L"} ${el.x + pt[0]} ${el.y + pt[1]}`)
    .join(" ");
  return createElement("path", {
    key: el.id,
    d,
    fill: "none",
    stroke: el.strokeColor,
    strokeWidth: 2.25,
    strokeLinecap: "round",
    strokeLinejoin: "round",
  });
}

function resolveRenderTheme(theme?: PageTheme): PageTheme {
  if (theme) return theme;
  if (typeof document === "undefined") return "light";
  return detectDocumentTheme();
}

export interface ArrowGeometry {
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  ctrl?: { x: number; y: number };
  labelX: number;
  labelY: number;
  angle: number;
}

export function computeArrowGeometry(el: SceneElement): ArrowGeometry {
  const x1 = el.x;
  const y1 = el.y;
  const x2 = el.x + el.width;
  const y2 = el.y + el.height;
  const len = Math.hypot(el.width, el.height);
  if (el.curveOffset && len >= 1) {
    const nx = -el.height / len;
    const ny = el.width / len;
    const cx = (x1 + x2) / 2 + nx * el.curveOffset;
    const cy = (y1 + y2) / 2 + ny * el.curveOffset;
    return {
      x1,
      y1,
      x2,
      y2,
      ctrl: { x: cx, y: cy },
      labelX: 0.25 * x1 + 0.5 * cx + 0.25 * x2,
      labelY: 0.25 * y1 + 0.5 * cy + 0.25 * y2,
      angle: Math.atan2(y2 - cy, x2 - cx),
    };
  }
  return {
    x1,
    y1,
    x2,
    y2,
    labelX: (x1 + x2) / 2,
    labelY: (y1 + y2) / 2,
    angle: Math.atan2(el.height, el.width),
  };
}

function renderArrowLabelSvg(
  el: SceneElement,
  geom: ArrowGeometry,
  theme: PageTheme,
): ReactElement | null {
  if (!el.text) return null;
  const palette = getDiagramPalette(theme);
  const boxW = Math.max(24, Math.ceil(el.text.length * 6.8) + 12);
  const boxH = 20;
  return createElement(
    "g",
    { stroke: "none" },
    createElement("rect", {
      x: geom.labelX - boxW / 2,
      y: geom.labelY - boxH / 2,
      width: boxW,
      height: boxH,
      rx: 4,
      fill: palette.fill,
    }),
    createElement(
      "text",
      {
        x: geom.labelX,
        y: geom.labelY,
        fill: palette.text,
        fontSize: 11.5,
        fontWeight: 500,
        textAnchor: "middle",
        dominantBaseline: "central",
      },
      el.text,
    ),
  );
}

function renderArrowSvg(el: SceneElement, theme: PageTheme): ReactElement {
  const geom = computeArrowGeometry(el);
  const p1x = geom.x2 - 10 * Math.cos(geom.angle - 0.5);
  const p1y = geom.y2 - 10 * Math.sin(geom.angle - 0.5);
  const p2x = geom.x2 - 10 * Math.cos(geom.angle + 0.5);
  const p2y = geom.y2 - 10 * Math.sin(geom.angle + 0.5);
  const stroke = el.id.startsWith("edge-")
    ? getDiagramPalette(theme).edge
    : el.strokeColor;
  const shaft = geom.ctrl
    ? createElement("path", {
        d: `M ${geom.x1} ${geom.y1} Q ${geom.ctrl.x} ${geom.ctrl.y} ${geom.x2} ${geom.y2}`,
        strokeLinecap: "round",
      })
    : createElement("line", {
        x1: geom.x1,
        y1: geom.y1,
        x2: geom.x2,
        y2: geom.y2,
        strokeLinecap: "round",
      });
  return createElement(
    "g",
    { key: el.id, stroke, strokeWidth: 2.25, fill: "none" },
    shaft,
    createElement("polyline", {
      points: `${p1x},${p1y} ${geom.x2},${geom.y2} ${p2x},${p2y}`,
      strokeLinecap: "round",
      strokeLinejoin: "round",
    }),
    renderArrowLabelSvg(el, geom, theme),
  );
}

function renderNodeLabelSvg(
  el: SceneElement,
  textColor: string,
): ReactElement | null {
  if (!el.text) return null;
  const lines = el.text.split("\n");
  const cx = el.x + el.width / 2;
  const cy = el.y + el.height / 2;
  if (lines.length <= 1) {
    return createElement(
      "text",
      {
        x: cx,
        y: cy,
        fill: textColor,
        fontSize: 13,
        fontWeight: 500,
        textAnchor: "middle",
        dominantBaseline: "central",
      },
      el.text,
    );
  }
  const lineHeight = 20;
  const startY = cy - ((lines.length - 1) * lineHeight) / 2;
  return createElement(
    "text",
    {
      x: cx,
      fill: textColor,
      fontSize: 13,
      fontWeight: 500,
      textAnchor: "middle",
      dominantBaseline: "central",
    },
    lines.map((line, index) =>
      createElement(
        "tspan",
        {
          key: `${el.id}-l-${index}`,
          x: cx,
          y: startY + index * lineHeight,
        },
        line,
      ),
    ),
  );
}

function renderRectangleSvg(el: SceneElement, theme: PageTheme): ReactElement {
  const isDiagramNode = el.id.startsWith("node-") || Boolean(el.text);
  const palette = getDiagramPalette(theme);
  const fill = isDiagramNode ? palette.fill : "none";
  const stroke = isDiagramNode ? palette.stroke : el.strokeColor;
  const textColor = isDiagramNode ? palette.text : el.strokeColor;
  return createElement(
    "g",
    { key: el.id },
    createElement("rect", {
      x: el.x,
      y: el.y,
      width: Math.max(1, el.width),
      height: Math.max(1, el.height),
      rx: 8,
      fill,
      stroke,
      strokeWidth: 2.25,
    }),
    renderNodeLabelSvg(el, textColor),
  );
}

export function renderSvgElement(
  el: SceneElement,
  theme?: PageTheme,
): ReactElement | null {
  const resolvedTheme = resolveRenderTheme(theme);
  switch (el.type) {
    case "freedraw":
      return renderFreedrawSvg(el);
    case "rectangle":
      return renderRectangleSvg(el, resolvedTheme);
    case "arrow":
      return renderArrowSvg(el, resolvedTheme);
    case "text":
      if (!el.text) return null;
      return createElement(
        "text",
        {
          key: el.id,
          x: el.x,
          y: el.y + 14,
          fill: el.strokeColor,
          fontSize: 14,
          fontWeight: 600,
        },
        el.text,
      );
    default: {
      const exhaustive: never = el.type;
      return exhaustive;
    }
  }
}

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
    const points: Array<[number, number]> = [
      ...(el.points ?? []),
      [pt.x - el.x, pt.y - el.y],
    ];
    return { ...el, points };
  }
  return { ...el, width: pt.x - el.x, height: pt.y - el.y };
}

export function nextStageSize(
  origin: ResizeOrigin,
  clientX: number,
  clientY: number,
): { width: number; height: number } {
  const vp = readViewportSize();
  const maxW = vp.width - 48;
  const maxH = vp.height - 120;
  const dx = origin.handle.includes("w")
    ? origin.startX - clientX
    : clientX - origin.startX;
  const dy = origin.handle.includes("n")
    ? origin.startY - clientY
    : clientY - origin.startY;
  const width =
    origin.handle === "s"
      ? origin.origW
      : Math.max(260, Math.min(maxW, origin.origW + dx));
  const height =
    origin.handle === "e"
      ? origin.origH
      : Math.max(180, Math.min(maxH, origin.origH + dy));
  return { width, height };
}

export function resizeStageScene(
  scene: ExcalidrawScene,
  origin: ResizeOrigin,
  client: { x: number; y: number },
): ExcalidrawScene {
  const { width, height } = nextStageSize(origin, client.x, client.y);
  const shiftX = origin.handle.includes("w") ? width - scene.canvasWidth : 0;
  const shiftY = origin.handle.includes("n") ? height - scene.canvasHeight : 0;
  const shifted = shiftSceneContents(scene, shiftX, shiftY);
  return { ...shifted, canvasWidth: width, canvasHeight: height };
}

export function expandStageCanvas(scene: ExcalidrawScene): ExcalidrawScene {
  const vp = readViewportSize();
  const maxW = Math.max(240, vp.width - 28);
  const maxH = Math.max(180, vp.height - 130);
  return {
    ...scene,
    canvasWidth: Math.min(maxW, scene.canvasWidth + 140),
    canvasHeight: Math.min(maxH, scene.canvasHeight + 100),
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
    return {
      ...scene,
      elements: scene.elements.map((el) =>
        el.id === input.renameId ? { ...el, text: trimmed } : el,
      ),
    };
  }
  const estWidth = Math.max(24, Math.ceil(trimmed.length * 8.6));
  const clampedX = Math.max(
    8,
    Math.min(input.x, Math.max(8, scene.canvasWidth - estWidth - 8)),
  );
  const clampedY = Math.max(
    4,
    Math.min(input.y, Math.max(4, scene.canvasHeight - 24)),
  );
  const next: SceneElement = {
    id: `el-${Date.now()}`,
    type: "text",
    x: clampedX,
    y: clampedY,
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
