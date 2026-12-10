/**
 * High-DPI (2x) HTML Canvas PNG exporter for ExcalidrawScene drawings and
 * optional captured region backgrounds.
 */
import { computeArrowGeometry, type ArrowGeometry } from "./geometry.ts";
import { getDiagramPalette, type DiagramPalette } from "./mermaid.ts";
import {
  validateSceneForExport,
  type ExcalidrawScene,
  type SceneElement,
} from "./scene.ts";

function drawFreedraw(ctx: CanvasRenderingContext2D, el: SceneElement): void {
  const points = el.points;
  if (!points || points.length === 0) return;
  ctx.strokeStyle = el.strokeColor;
  ctx.beginPath();
  for (let i = 0; i < points.length; i += 1) {
    const pt = points[i];
    if (!pt) continue;
    if (i === 0) ctx.moveTo(el.x + pt[0], el.y + pt[1]);
    else ctx.lineTo(el.x + pt[0], el.y + pt[1]);
  }
  ctx.stroke();
}

function drawEdgeLabel(
  ctx: CanvasRenderingContext2D,
  label: { text: string; x: number; y: number },
  palette: DiagramPalette,
): void {
  ctx.font = "500 11.5px -apple-system, BlinkMacSystemFont, sans-serif";
  const padX = 6;
  const boxW = Math.ceil(ctx.measureText(label.text).width) + padX * 2;
  const boxH = 20;
  ctx.fillStyle = palette.fill;
  ctx.beginPath();
  ctx.roundRect(label.x - boxW / 2, label.y - boxH / 2, boxW, boxH, 4);
  ctx.fill();
  ctx.fillStyle = palette.text;
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillText(label.text, label.x, label.y);
}

function drawArrowShaft(
  ctx: CanvasRenderingContext2D,
  geom: ArrowGeometry,
): void {
  ctx.beginPath();
  ctx.moveTo(geom.x1, geom.y1);
  if (geom.ctrl) {
    ctx.quadraticCurveTo(geom.ctrl.x, geom.ctrl.y, geom.x2, geom.y2);
  } else {
    ctx.lineTo(geom.x2, geom.y2);
  }
  ctx.stroke();
}

function drawArrow(
  ctx: CanvasRenderingContext2D,
  el: SceneElement,
  palette: DiagramPalette,
): void {
  const geom = computeArrowGeometry(el);
  ctx.strokeStyle = el.id.startsWith("edge-") ? palette.edge : el.strokeColor;
  drawArrowShaft(ctx, geom);
  ctx.beginPath();
  ctx.moveTo(geom.x2, geom.y2);
  ctx.lineTo(
    geom.x2 - 10 * Math.cos(geom.angle - 0.5),
    geom.y2 - 10 * Math.sin(geom.angle - 0.5),
  );
  ctx.moveTo(geom.x2, geom.y2);
  ctx.lineTo(
    geom.x2 - 10 * Math.cos(geom.angle + 0.5),
    geom.y2 - 10 * Math.sin(geom.angle + 0.5),
  );
  ctx.stroke();
  if (el.text) {
    drawEdgeLabel(
      ctx,
      { text: el.text, x: geom.labelX, y: geom.labelY },
      palette,
    );
  }
}

function drawRectangle(
  ctx: CanvasRenderingContext2D,
  el: SceneElement,
  palette: DiagramPalette,
): void {
  const isDiagramNode = el.id.startsWith("node-") || Boolean(el.text);
  ctx.beginPath();
  ctx.roundRect(el.x, el.y, el.width, el.height, 8);
  if (isDiagramNode) {
    ctx.fillStyle = palette.fill;
    ctx.fill();
  }
  ctx.strokeStyle = isDiagramNode ? palette.stroke : el.strokeColor;
  ctx.stroke();
  if (!el.text) return;
  ctx.fillStyle = isDiagramNode ? palette.text : el.strokeColor;
  ctx.font = "500 13px -apple-system, BlinkMacSystemFont, sans-serif";
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  const lines = el.text.split("\n");
  const cx = el.x + el.width / 2;
  const cy = el.y + el.height / 2;
  const lineHeight = 20;
  const startY = cy - ((lines.length - 1) * lineHeight) / 2;
  lines.forEach((line, index) => {
    ctx.fillText(line, cx, startY + index * lineHeight);
  });
}

function drawElementOnCanvas(
  ctx: CanvasRenderingContext2D,
  el: SceneElement,
  palette: DiagramPalette,
): void {
  ctx.lineWidth = 2.25;
  ctx.lineCap = "round";
  ctx.lineJoin = "round";

  if (el.type === "freedraw") {
    drawFreedraw(ctx, el);
    return;
  }
  if (el.type === "arrow") {
    drawArrow(ctx, el, palette);
    return;
  }
  if (el.type === "rectangle") {
    drawRectangle(ctx, el, palette);
    return;
  }
  if (el.type === "text" && el.text) {
    ctx.fillStyle = el.strokeColor;
    ctx.font = "600 14px -apple-system, BlinkMacSystemFont, sans-serif";
    ctx.textAlign = "left";
    ctx.textBaseline = "top";
    ctx.fillText(el.text, el.x, el.y);
  }
}

async function drawSceneBackground(
  ctx: CanvasRenderingContext2D,
  scene: ExcalidrawScene,
): Promise<void> {
  if (!scene.backgroundDataUrl || !scene.backgroundRect) return;
  const img = new Image();
  const loaded = new Promise<void>((resolve) => {
    img.addEventListener("load", () => resolve(), { once: true });
    img.addEventListener("error", () => resolve(), { once: true });
  });
  img.src = scene.backgroundDataUrl;
  await loaded;
  try {
    ctx.drawImage(
      img,
      scene.backgroundRect.x,
      scene.backgroundRect.y,
      scene.backgroundRect.w,
      scene.backgroundRect.h,
    );
  } catch {
    // Ignore background draw errors on restricted images
  }
}

function renderVectorFallbackDataUrl(opts: {
  width: number;
  height: number;
  scale: number;
  bgFill: string;
  elements: readonly SceneElement[];
  palette: DiagramPalette;
}): string {
  const cleanCanvas = document.createElement("canvas");
  cleanCanvas.width = Math.max(1, opts.width * opts.scale);
  cleanCanvas.height = Math.max(1, opts.height * opts.scale);
  const cleanCtx = cleanCanvas.getContext("2d");
  if (!cleanCtx) return "";
  cleanCtx.scale(opts.scale, opts.scale);
  cleanCtx.fillStyle = opts.bgFill;
  cleanCtx.fillRect(0, 0, opts.width, opts.height);
  for (const el of opts.elements) {
    drawElementOnCanvas(cleanCtx, el, opts.palette);
  }
  return cleanCanvas.toDataURL("image/png");
}

export async function exportSceneToPngBase64(
  scene: ExcalidrawScene,
  theme: "light" | "dark",
): Promise<{ dataBase64: string; width: number; height: number }> {
  const invalid = validateSceneForExport(scene);
  if (invalid) throw new Error(invalid);
  const scale = 2;
  const width = Math.round(scene.canvasWidth);
  const height = Math.round(scene.canvasHeight);
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, width * scale);
  canvas.height = Math.max(1, height * scale);
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("Canvas 2D context unavailable");
  ctx.scale(scale, scale);

  const bgFill =
    scene.backgroundColor ?? (theme === "dark" ? "#1e1e2e" : "#f8f9fb");
  ctx.fillStyle = bgFill;
  ctx.fillRect(0, 0, width, height);

  await drawSceneBackground(ctx, scene);

  const palette = getDiagramPalette(theme);
  for (const el of scene.elements) drawElementOnCanvas(ctx, el, palette);
  let dataUrl = "";
  try {
    dataUrl = canvas.toDataURL("image/png");
  } catch {
    // WebKit may taint canvas when drawing SVG foreignObject fallback; export vectors cleanly
    dataUrl = renderVectorFallbackDataUrl({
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
