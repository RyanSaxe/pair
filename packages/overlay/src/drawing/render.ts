/**
 * Unified SVG preview renderer and 2x HTML Canvas PNG exporter for
 * ExcalidrawScene elements, sharing arrow geometry and diagram palette styling.
 */
import { createElement, type ReactElement } from "react";
import type { PageTheme } from "@ryansaxe/pair-protocol/page-theme";
import {
  getDiagramPalette,
  resolveDrawingTheme,
  validateSceneForExport,
  type DiagramPalette,
  type ExcalidrawScene,
  type SceneElement,
} from "./scene.ts";

export interface ArrowGeometry {
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  ctrl?: { x: number; y: number };
  labelX: number;
  labelY: number;
  p1x: number;
  p1y: number;
  p2x: number;
  p2y: number;
}

export function computeArrowGeometry(el: SceneElement): ArrowGeometry {
  const x1 = el.x;
  const y1 = el.y;
  const x2 = el.x + el.width;
  const y2 = el.y + el.height;
  const len = Math.hypot(el.width, el.height);
  let ctrl: { x: number; y: number } | undefined;
  let labelX = (x1 + x2) / 2;
  let labelY = (y1 + y2) / 2;
  let angle = Math.atan2(el.height, el.width);
  if (el.curveOffset && len >= 1) {
    const cx = labelX + (-el.height / len) * el.curveOffset;
    const cy = labelY + (el.width / len) * el.curveOffset;
    ctrl = { x: cx, y: cy };
    labelX = 0.25 * x1 + 0.5 * cx + 0.25 * x2;
    labelY = 0.25 * y1 + 0.5 * cy + 0.25 * y2;
    angle = Math.atan2(y2 - cy, x2 - cx);
  }
  return {
    x1,
    y1,
    x2,
    y2,
    ctrl,
    labelX,
    labelY,
    p1x: x2 - 10 * Math.cos(angle - 0.5),
    p1y: y2 - 10 * Math.sin(angle - 0.5),
    p2x: x2 - 10 * Math.cos(angle + 0.5),
    p2y: y2 - 10 * Math.sin(angle + 0.5),
  };
}

export function loadImageElement(
  src: string,
  crossOrigin?: string,
): Promise<HTMLImageElement | null> {
  return new Promise((resolve) => {
    const img = new Image();
    if (crossOrigin) img.crossOrigin = crossOrigin;
    img.addEventListener("load", () => resolve(img), { once: true });
    img.addEventListener("error", () => resolve(null), { once: true });
    img.src = src;
  });
}

// ── SVG Element Renderer ──

function renderArrowSvg(
  el: SceneElement,
  palette: DiagramPalette,
): ReactElement {
  const g = computeArrowGeometry(el);
  const stroke = el.id.startsWith("edge-") ? palette.edge : el.strokeColor;
  const shaft = g.ctrl
    ? createElement("path", {
        d: `M ${g.x1} ${g.y1} Q ${g.ctrl.x} ${g.ctrl.y} ${g.x2} ${g.y2}`,
        strokeLinecap: "round",
      })
    : createElement("line", {
        x1: g.x1,
        y1: g.y1,
        x2: g.x2,
        y2: g.y2,
        strokeLinecap: "round",
      });
  const labelW = el.text
    ? Math.max(24, Math.ceil(el.text.length * 6.8) + 12)
    : 0;
  return createElement(
    "g",
    { key: el.id, stroke, strokeWidth: 2.25, fill: "none" },
    shaft,
    createElement("polyline", {
      points: `${g.p1x},${g.p1y} ${g.x2},${g.y2} ${g.p2x},${g.p2y}`,
      strokeLinecap: "round",
      strokeLinejoin: "round",
    }),
    el.text
      ? createElement(
          "g",
          { stroke: "none" },
          createElement("rect", {
            x: g.labelX - labelW / 2,
            y: g.labelY - 10,
            width: labelW,
            height: 20,
            rx: 4,
            fill: palette.fill,
          }),
          createElement(
            "text",
            {
              x: g.labelX,
              y: g.labelY,
              fill: palette.text,
              fontSize: 11.5,
              fontWeight: 500,
              textAnchor: "middle",
              dominantBaseline: "central",
            },
            el.text,
          ),
        )
      : null,
  );
}

function renderRectangleSvg(
  el: SceneElement,
  palette: DiagramPalette,
): ReactElement {
  const isNode = el.id.startsWith("node-") || Boolean(el.text);
  const lines = el.text ? el.text.split("\n") : [];
  const cx = el.x + el.width / 2;
  const cy = el.y + el.height / 2;
  const startY = cy - ((lines.length - 1) * 20) / 2;
  return createElement(
    "g",
    { key: el.id },
    createElement("rect", {
      x: el.x,
      y: el.y,
      width: Math.max(1, el.width),
      height: Math.max(1, el.height),
      rx: 8,
      fill: isNode ? palette.fill : "none",
      stroke: isNode ? palette.stroke : el.strokeColor,
      strokeWidth: 2.25,
    }),
    lines.length > 0
      ? createElement(
          "text",
          {
            x: cx,
            y: lines.length === 1 ? cy : undefined,
            fill: isNode ? palette.text : el.strokeColor,
            fontSize: 13,
            fontWeight: 500,
            textAnchor: "middle",
            dominantBaseline: "central",
          },
          lines.length === 1
            ? lines[0]
            : lines.map((line, i) =>
                createElement(
                  "tspan",
                  { key: `${el.id}-l-${i}`, x: cx, y: startY + i * 20 },
                  line,
                ),
              ),
        )
      : null,
  );
}

export function renderSvgElement(
  el: SceneElement,
  theme?: PageTheme,
): ReactElement | null {
  const palette = getDiagramPalette(resolveDrawingTheme(theme));
  if (el.type === "freedraw") {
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
  if (el.type === "rectangle") return renderRectangleSvg(el, palette);
  if (el.type === "arrow") return renderArrowSvg(el, palette);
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
}

// ── 2x HTML Canvas PNG Exporter ──

const FONT_STACK = "-apple-system, BlinkMacSystemFont, sans-serif";

function drawArrowCanvas(
  ctx: CanvasRenderingContext2D,
  el: SceneElement,
  palette: DiagramPalette,
): void {
  const g = computeArrowGeometry(el);
  ctx.strokeStyle = el.id.startsWith("edge-") ? palette.edge : el.strokeColor;
  ctx.beginPath();
  ctx.moveTo(g.x1, g.y1);
  if (g.ctrl) ctx.quadraticCurveTo(g.ctrl.x, g.ctrl.y, g.x2, g.y2);
  else ctx.lineTo(g.x2, g.y2);
  ctx.stroke();
  ctx.beginPath();
  ctx.moveTo(g.p1x, g.p1y);
  ctx.lineTo(g.x2, g.y2);
  ctx.lineTo(g.p2x, g.p2y);
  ctx.stroke();
  if (!el.text) return;
  ctx.font = `500 11.5px ${FONT_STACK}`;
  const boxW = Math.ceil(ctx.measureText(el.text).width) + 12;
  ctx.fillStyle = palette.fill;
  ctx.beginPath();
  ctx.roundRect(g.labelX - boxW / 2, g.labelY - 10, boxW, 20, 4);
  ctx.fill();
  ctx.fillStyle = palette.text;
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillText(el.text, g.labelX, g.labelY);
}

function drawRectangleCanvas(
  ctx: CanvasRenderingContext2D,
  el: SceneElement,
  palette: DiagramPalette,
): void {
  const isNode = el.id.startsWith("node-") || Boolean(el.text);
  ctx.beginPath();
  ctx.roundRect(el.x, el.y, el.width, el.height, 8);
  if (isNode) {
    ctx.fillStyle = palette.fill;
    ctx.fill();
  }
  ctx.strokeStyle = isNode ? palette.stroke : el.strokeColor;
  ctx.stroke();
  if (!el.text) return;
  ctx.fillStyle = isNode ? palette.text : el.strokeColor;
  ctx.font = `500 13px ${FONT_STACK}`;
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  const lines = el.text.split("\n");
  const startY = el.y + el.height / 2 - ((lines.length - 1) * 20) / 2;
  lines.forEach((line, i) =>
    ctx.fillText(line, el.x + el.width / 2, startY + i * 20),
  );
}

function drawElementOnCanvas(
  ctx: CanvasRenderingContext2D,
  el: SceneElement,
  palette: DiagramPalette,
): void {
  ctx.lineWidth = 2.25;
  ctx.lineCap = "round";
  ctx.lineJoin = "round";
  if (el.type === "freedraw" && el.points && el.points.length > 0) {
    ctx.strokeStyle = el.strokeColor;
    ctx.beginPath();
    el.points.forEach((pt, i) => {
      if (i === 0) ctx.moveTo(el.x + pt[0], el.y + pt[1]);
      else ctx.lineTo(el.x + pt[0], el.y + pt[1]);
    });
    ctx.stroke();
  } else if (el.type === "arrow") {
    drawArrowCanvas(ctx, el, palette);
  } else if (el.type === "rectangle") {
    drawRectangleCanvas(ctx, el, palette);
  } else if (el.type === "text" && el.text) {
    ctx.fillStyle = el.strokeColor;
    ctx.font = `600 14px ${FONT_STACK}`;
    ctx.textAlign = "left";
    ctx.textBaseline = "top";
    ctx.fillText(el.text, el.x, el.y);
  }
}

export function createCanvas2d(opts: {
  width: number;
  height: number;
  scale?: number;
  bgFill?: string;
}): { canvas: HTMLCanvasElement; ctx: CanvasRenderingContext2D } | null {
  const scale = opts.scale ?? 1;
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.round(opts.width * scale));
  canvas.height = Math.max(1, Math.round(opts.height * scale));
  const ctx = canvas.getContext("2d");
  if (!ctx) return null;
  if (scale !== 1) ctx.scale(scale, scale);
  if (opts.bgFill) {
    ctx.fillStyle = opts.bgFill;
    ctx.fillRect(0, 0, opts.width, opts.height);
  }
  return { canvas, ctx };
}

async function drawSceneBackground(
  ctx: CanvasRenderingContext2D,
  scene: ExcalidrawScene,
): Promise<void> {
  if (!scene.backgroundDataUrl || !scene.backgroundRect) return;
  const img = await loadImageElement(scene.backgroundDataUrl);
  if (!img) return;
  try {
    const bg = scene.backgroundRect;
    ctx.drawImage(img, bg.x, bg.y, bg.w, bg.h);
  } catch {
    // Ignore background draw errors on restricted images
  }
}

function renderVectorFallback(opts: {
  width: number;
  height: number;
  scale: number;
  bgFill: string;
  elements: readonly SceneElement[];
  palette: DiagramPalette;
}): string {
  const clean = createCanvas2d(opts);
  if (!clean) return "";
  for (const el of opts.elements) {
    drawElementOnCanvas(clean.ctx, el, opts.palette);
  }
  return clean.canvas.toDataURL("image/png");
}

export async function exportSceneToPngBase64(
  scene: ExcalidrawScene,
  theme: PageTheme,
): Promise<{ dataBase64: string; width: number; height: number }> {
  const invalid = validateSceneForExport(scene);
  if (invalid) throw new Error(invalid);
  const scale = 2;
  const width = Math.round(scene.canvasWidth);
  const height = Math.round(scene.canvasHeight);
  const bgFill =
    scene.backgroundColor ?? (theme === "dark" ? "#1e1e2e" : "#f8f9fb");
  const surface = createCanvas2d({ width, height, scale, bgFill });
  if (!surface) throw new Error("Canvas 2D context unavailable");

  await drawSceneBackground(surface.ctx, scene);
  const palette = getDiagramPalette(theme);
  for (const el of scene.elements) {
    drawElementOnCanvas(surface.ctx, el, palette);
  }

  let dataUrl = "";
  try {
    dataUrl = surface.canvas.toDataURL("image/png");
  } catch {
    // WebKit may taint canvas when drawing SVG foreignObject fallback; export vectors cleanly
    dataUrl = renderVectorFallback({
      width,
      height,
      scale,
      bgFill,
      elements: scene.elements,
      palette,
    });
  }
  const prefix = "data:image/png;base64,";
  const dataBase64 = dataUrl.startsWith(prefix)
    ? dataUrl.slice(prefix.length)
    : "";
  if (dataBase64.length === 0) {
    throw new Error("Could not render drawing image.");
  }
  return { dataBase64, width, height };
}
