/**
 * Renders scene elements as SVG for the live stage, and exports a scene as a 2x
 * PNG by drawing that same SVG onto a canvas.
 */
import { createElement, type ReactElement } from "react";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import type { PageTheme } from "@ryansaxe/pair-protocol/page-theme";
import {
  createCanvas2d,
  loadImageElement,
  svgToDataUrl,
} from "./canvasImage.ts";
import {
  getDiagramPalette,
  resolveDrawingTheme,
  validateSceneForExport,
  type DiagramPalette,
  type ExcalidrawScene,
  type SceneElement,
} from "./scene.ts";

interface ArrowGeometry {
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

function computeArrowGeometry(el: SceneElement): ArrowGeometry {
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
      // A box drawn up or left has a negative size.
      x: Math.min(el.x, el.x + el.width),
      y: Math.min(el.y, el.y + el.height),
      width: Math.max(1, Math.abs(el.width)),
      height: Math.max(1, Math.abs(el.height)),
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
                  {
                    key: `${el.id}-l-${i}`,
                    x: cx,
                    y: startY + i * 20,
                    // WebKit does not inherit this from the parent <text>.
                    dominantBaseline: "central",
                  },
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

// ── PNG export ──

const EXPORT_SCALE = 2;
const PNG_PREFIX = "data:image/png;base64,";

function renderElementsMarkup(
  elements: readonly SceneElement[],
  theme: PageTheme,
  size: { readonly width: number; readonly height: number },
): string {
  const { width, height } = size;
  const container = document.createElement("div");
  const root = createRoot(container);
  flushSync(() =>
    root.render(
      createElement(
        "svg",
        {
          xmlns: "http://www.w3.org/2000/svg",
          width: width * EXPORT_SCALE,
          height: height * EXPORT_SCALE,
          viewBox: `0 0 ${width} ${height}`,
          fontFamily: "-apple-system, BlinkMacSystemFont, sans-serif",
        },
        elements.map((el) => renderSvgElement(el, theme)),
      ),
    ),
  );
  const svg = container.firstElementChild;
  const markup = svg ? new XMLSerializer().serializeToString(svg) : "";
  root.unmount();
  return markup;
}

export async function exportSceneToPngBase64(
  scene: ExcalidrawScene,
  theme: PageTheme,
): Promise<{ dataBase64: string; width: number; height: number }> {
  const invalid = validateSceneForExport(scene);
  if (invalid) throw new Error(invalid);
  const width = Math.round(scene.canvasWidth);
  const height = Math.round(scene.canvasHeight);
  const bgFill =
    scene.backgroundColor ?? (theme === "dark" ? "#1e1e2e" : "#f8f9fb");
  const { backgroundDataUrl, backgroundRect: bg } = scene;
  const [vectors, background] = await Promise.all([
    loadImageElement(
      svgToDataUrl(
        renderElementsMarkup(scene.elements, theme, { width, height }),
      ),
    ),
    backgroundDataUrl && bg ? loadImageElement(backgroundDataUrl) : null,
  ]);
  if (!vectors) throw new Error("Could not render drawing image.");
  const encode = (backdrop: HTMLImageElement | null): string => {
    const surface = createCanvas2d({
      width,
      height,
      scale: EXPORT_SCALE,
      bgFill,
    });
    if (!surface) throw new Error("Canvas 2D context unavailable");
    const { canvas, ctx } = surface;
    if (backdrop && bg) ctx.drawImage(backdrop, bg.x, bg.y, bg.w, bg.h);
    ctx.drawImage(vectors, 0, 0, width, height);
    return canvas.toDataURL("image/png");
  };
  let dataUrl: string;
  try {
    dataUrl = encode(background);
  } catch (error) {
    // WebKit taints the canvas when a region capture stayed a foreignObject SVG.
    if (!background) throw error;
    dataUrl = encode(null);
  }
  if (!dataUrl.startsWith(PNG_PREFIX)) {
    throw new Error("Could not render drawing image.");
  }
  return { dataBase64: dataUrl.slice(PNG_PREFIX.length), width, height };
}
