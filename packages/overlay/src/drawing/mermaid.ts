/**
 * Turns Mermaid flowchart source into an editable ExcalidrawScene.
 */
import type { PageTheme } from "@ryansaxe/pair-protocol/page-theme";
import { NARROW_VIEWPORT_MAX_PX, readViewportSize } from "../viewport.ts";
import { buildMermaidEdges } from "./mermaidEdges.ts";
import {
  classifyBackEdges,
  computeMermaidLayers,
  layoutMermaidNodes,
} from "./mermaidLayout.ts";
import { parseMermaidGraph } from "./mermaidParser.ts";
import {
  computeElementsBounds,
  createBlankScene,
  getDiagramPalette,
  resolveDrawingTheme,
  type ExcalidrawScene,
  type SceneElement,
} from "./scene.ts";

function fitDiagramElements(
  elements: SceneElement[],
  base: { width: number; height: number; pad: number },
): { canvasWidth: number; canvasHeight: number } {
  const extent = computeElementsBounds(elements);
  const shiftX =
    extent.minX < base.pad ? Math.round(base.pad - extent.minX) : 0;
  const shiftY =
    extent.minY < base.pad ? Math.round(base.pad - extent.minY) : 0;
  const contentW = Math.ceil(
    Math.max(base.width, extent.maxX + base.pad) + shiftX,
  );
  const contentH = Math.ceil(
    Math.max(base.height, extent.maxY + base.pad) + shiftY,
  );
  const canvasWidth = Math.max(300, contentW);
  const canvasHeight = Math.max(220, contentH);
  const dx = shiftX + Math.max(0, Math.round((canvasWidth - contentW) / 2));
  if (dx !== 0 || shiftY !== 0) {
    for (const el of elements) {
      el.x += dx;
      el.y += shiftY;
    }
  }
  return { canvasWidth, canvasHeight };
}

export function mermaidToScene(
  source: string,
  theme?: PageTheme,
): ExcalidrawScene {
  const palette = getDiagramPalette(resolveDrawingTheme(theme));
  const { nodes, edges, direction } = parseMermaidGraph(source);
  const narrowViewport =
    typeof window !== "undefined" &&
    readViewportSize().width <= NARROW_VIEWPORT_MAX_PX;
  const horizontal =
    (direction === "LR" || direction === "RL") && !narrowViewport;
  const reverse =
    (horizontal && direction === "RL") || (!horizontal && direction === "BT");
  const nodeIds = [...nodes.keys()];
  const backEdges = classifyBackEdges(nodeIds, edges);
  const layers = computeMermaidLayers(nodeIds, edges, backEdges);
  const longestEdgeLabel = edges.reduce(
    (max, edge) => Math.max(max, edge.label?.length ?? 0),
    0,
  );
  const layout = layoutMermaidNodes(nodes, layers, {
    horizontal,
    reverse,
    compact: narrowViewport,
    longestEdgeLabel,
  });
  const nodeElements: SceneElement[] = nodeIds.map((id) => {
    const box = layout.boxes.get(id) ?? {
      x: 28,
      y: 28,
      width: 112,
      height: 46,
    };
    return {
      id: `node-${id}`,
      type: "rectangle",
      x: box.x,
      y: box.y,
      width: box.width,
      height: box.height,
      strokeColor: palette.stroke,
      text: layout.texts.get(id) ?? id,
    };
  });
  const elements = [
    ...nodeElements,
    ...buildMermaidEdges(edges, layout.boxes, {
      edgeColor: palette.edge,
      backEdges,
      horizontal,
    }),
  ];
  const { canvasWidth, canvasHeight } = fitDiagramElements(elements, {
    width: layout.contentWidth,
    height: layout.contentHeight,
    pad: narrowViewport ? 20 : 28,
  });
  return createBlankScene({
    width: canvasWidth,
    height: canvasHeight,
    elements,
  });
}
