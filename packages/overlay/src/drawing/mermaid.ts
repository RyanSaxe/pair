import {
  type NodeBox,
  classifyBackEdges,
  computeMermaidLayers,
  layoutMermaidNodes,
  type ParsedEdge,
  parseMermaidGraph,
} from "./mermaidParser.ts";
import {
  type SceneElement,
  computeElementsBounds,
  createBlankScene,
  getDiagramPalette,
  resolveDrawingTheme,
  type ExcalidrawScene,
} from "./scene.ts";
import type { PageTheme } from "@ryansaxe/pair-protocol/page-theme";
import { NARROW_VIEWPORT_MAX_PX, readViewportSize } from "../viewport.ts";

function projectBox(
  box: NodeBox,
  horizontal: boolean,
): { p0: number; p1: number; c0: number; c1: number } {
  return horizontal
    ? { p0: box.x, p1: box.x + box.width, c0: box.y, c1: box.y + box.height }
    : { p0: box.y, p1: box.y + box.height, c0: box.x, c1: box.x + box.width };
}

function buildDirectEndpoints(
  a: NodeBox,
  b: NodeBox,
  selfLoop: boolean,
): { x1: number; y1: number; x2: number; y2: number } {
  if (selfLoop) {
    return {
      x1: a.x + a.width,
      y1: Math.round(a.y + a.height * 0.25),
      x2: a.x + a.width,
      y2: Math.round(a.y + a.height * 0.75),
    };
  }
  const ax = a.x + a.width / 2;
  const ay = a.y + a.height / 2;
  const bx = b.x + b.width / 2;
  const by = b.y + b.height / 2;
  if (b.x >= a.x + a.width) {
    return { x1: a.x + a.width, y1: ay, x2: b.x, y2: by };
  }
  if (a.x >= b.x + b.width) {
    return { x1: a.x, y1: ay, x2: b.x + b.width, y2: by };
  }
  if (a.y >= b.y + b.height) {
    return { x1: ax, y1: a.y, x2: bx, y2: b.y + b.height };
  }
  return { x1: ax, y1: a.y + a.height, x2: bx, y2: b.y };
}

function collectSpannedObstacles(
  edge: ParsedEdge,
  boxes: Map<string, NodeBox>,
  horizontal: boolean,
): NodeBox[] {
  const a = boxes.get(edge.from);
  const b = boxes.get(edge.to);
  if (!a || !b) return [];
  const pa = projectBox(a, horizontal);
  const pb = projectBox(b, horizontal);
  const minP = Math.min(pa.p1, pb.p1);
  const maxP = Math.max(pa.p0, pb.p0);
  if (maxP <= minP) return [];
  const minC = Math.min(pa.c0, pb.c0);
  const maxC = Math.max(pa.c1, pb.c1);
  return [...boxes.entries()]
    .filter(([id, box]) => {
      if (id === edge.from || id === edge.to) return false;
      const p = projectBox(box, horizontal);
      return p.p1 > minP && p.p0 < maxP && p.c1 > minC && p.c0 < maxC;
    })
    .map(([, box]) => box);
}

function allocateOuterLane(
  lanes: Array<Array<[number, number]>>,
  start: number,
  end: number,
): number {
  const lo = Math.min(start, end);
  const hi = Math.max(start, end);
  for (let i = 0; i < lanes.length; i += 1) {
    const spans = lanes[i];
    if (spans && !spans.some(([s, e]) => lo < e - 12 && hi > s + 12)) {
      spans.push([lo, hi]);
      return i;
    }
  }
  lanes.push([[lo, hi]]);
  return lanes.length - 1;
}

function routeOuterArcEdge(opts: {
  a: NodeBox;
  b: NodeBox;
  obstacles: NodeBox[];
  horizontal: boolean;
  lane: number;
}): { x1: number; y1: number; x2: number; y2: number; curveOffset: number } {
  const { horizontal, lane } = opts;
  const pa = projectBox(opts.a, horizontal);
  const pb = projectBox(opts.b, horizontal);
  const ac = (pa.p0 + pa.p1) / 2;
  const bc = (pb.p0 + pb.p1) / 2;
  const dir = bc >= ac ? 1 : -1;
  const cap = horizontal ? 16 : 10;
  const ratio = horizontal ? 0.14 : 0.2;
  const p1 = Math.round(ac + dir * Math.min(cap, (pa.p1 - pa.p0) * ratio));
  const p2 = Math.round(bc - dir * Math.min(cap, (pb.p1 - pb.p0) * ratio));
  const c1 = pa.c1;
  const c2 = pb.c1;
  let maxCross = Math.max(c1, c2);
  for (const box of opts.obstacles) {
    maxCross = Math.max(maxCross, projectBox(box, horizontal).c1);
  }
  const targetC = maxCross + (horizontal ? 38 + lane * 36 : 44 + lane * 40);
  const dp = p2 - p1;
  const len = Math.hypot(dp, c2 - c1);
  const bulge = targetC - (c1 + c2) / 2;
  const sign = horizontal ? 1 : -1;
  const rawOffset =
    Math.abs(dp) >= 8
      ? (sign * 2 * bulge * len) / dp
      : sign * dir * Math.max(72, bulge);
  const curveOffset = Math.max(-280, Math.min(280, Math.round(rawOffset)));
  return horizontal
    ? { x1: p1, y1: c1, x2: p2, y2: c2, curveOffset }
    : { x1: c1, y1: p1, x2: c2, y2: p2, curveOffset };
}

function parallelCurveOffset(
  group: readonly number[] | undefined,
  edgeIdx: number,
  selfLoop: boolean,
): number | undefined {
  if (!group || group.length < 2) return selfLoop ? -44 : undefined;
  const pos = group.indexOf(edgeIdx);
  if (pos === -1) return selfLoop ? -44 : undefined;
  if (selfLoop) return -44 - pos * 28;
  const offset = Math.round((pos - (group.length - 1) / 2) * 88);
  return offset === 0 ? undefined : offset;
}

function buildMermaidEdges(
  edges: ParsedEdge[],
  boxes: Map<string, NodeBox>,
  opts: { edgeColor: string; backEdges: Set<number>; horizontal: boolean },
): SceneElement[] {
  const outerLanes: Array<Array<[number, number]>> = [];
  const parallelGroups = new Map<string, number[]>();
  edges.forEach((edge, idx) => {
    if (opts.backEdges.has(idx)) return;
    const key = `${edge.from}\u0000${edge.to}`;
    const list = parallelGroups.get(key) ?? [];
    list.push(idx);
    parallelGroups.set(key, list);
  });

  const out: SceneElement[] = [];
  edges.forEach((edge, edgeIdx) => {
    const a = boxes.get(edge.from);
    const b = boxes.get(edge.to);
    if (!a || !b) return;
    const selfLoop = edge.from === edge.to;
    const obstacles = selfLoop
      ? []
      : collectSpannedObstacles(edge, boxes, opts.horizontal);
    const group = parallelGroups.get(`${edge.from}\u0000${edge.to}`);
    let routed: {
      x1: number;
      y1: number;
      x2: number;
      y2: number;
      curveOffset?: number;
    };
    if (!selfLoop && (opts.backEdges.has(edgeIdx) || obstacles.length > 0)) {
      const spanA = opts.horizontal ? a.x + a.width / 2 : a.y + a.height / 2;
      const spanB = opts.horizontal ? b.x + b.width / 2 : b.y + b.height / 2;
      routed = routeOuterArcEdge({
        a,
        b,
        obstacles,
        horizontal: opts.horizontal,
        lane: allocateOuterLane(outerLanes, spanA, spanB),
      });
    } else {
      routed = {
        ...buildDirectEndpoints(a, b, selfLoop),
        curveOffset: parallelCurveOffset(group, edgeIdx, selfLoop),
      };
    }
    out.push({
      id: `edge-${edgeIdx}`,
      type: "arrow",
      x: routed.x1,
      y: routed.y1,
      width: routed.x2 - routed.x1,
      height: routed.y2 - routed.y1,
      strokeColor: opts.edgeColor,
      text: edge.label,
      fromId: `node-${edge.from}`,
      toId: `node-${edge.to}`,
      curveOffset: routed.curveOffset,
    });
  });
  return out;
}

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
