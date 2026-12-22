/**
 * Mermaid flowchart parser, direction-preserving cycle-safe layered graph
 * layout (with DFS back-edge detection and curved back-edge routing),
 * high-contrast light/dark diagram palette, and ExcalidrawScene builder.
 */
import {
  detectDocumentTheme,
  type PageTheme,
} from "@ryansaxe/pair-protocol/page-theme";
import { NARROW_VIEWPORT_MAX_PX, readViewportSize } from "../viewport.ts";
import type { ExcalidrawScene, SceneElement } from "./scene.ts";

export interface DiagramPalette {
  fill: string;
  stroke: string;
  text: string;
  edge: string;
}

interface NodeMeasure {
  width: number;
  height: number;
  text: string;
}

interface NodeBox {
  x: number;
  y: number;
  width: number;
  height: number;
}

interface ParsedEdge {
  from: string;
  to: string;
  label?: string;
}

interface ParsedNodeToken {
  id: string;
  label?: string;
  nextIndex: number;
}

interface ParsedEdgeToken {
  label?: string;
  nextIndex: number;
}

const DIRECTIVE_RE =
  /^(?:flowchart|graph|subgraph|direction|classDef|class|style|linkStyle|click|accTitle|accDescr)\b|^end$/i;
const NODE_ID_RE = /^[A-Za-z0-9_]+(?:-[A-Za-z0-9_]+)*/;
const CLASS_SHORTHAND_RE = /^:::[A-Za-z0-9_-]+/;
const CONNECTOR_RE =
  /^(?:<)?(?:-+\.+->|-+\.+-|-+\.+[ox]|--+>|---|--[ox]|==+>|===|==[ox]|~~+>|~~~)(?:\s*\|([^|]*)\|)?/;
const INLINE_EDGE_RES: ReadonlyArray<RegExp> = [
  /^--\s+(.+?)\s+(?:--+>|---|--[ox])/,
  /^-\.\s+(.+?)\s+\.+(?:->|-|[ox])/,
  /^==\s+(.+?)\s+(?:==+>|===|==[ox])/,
];
interface ShapeSpec {
  open: string;
  close: string;
  nest?: boolean;
}

const NODE_SHAPES: ReadonlyArray<ShapeSpec> = [
  { open: "(((", close: ")))" },
  { open: "([", close: "])" },
  { open: "[(", close: ")]" },
  { open: "[[", close: "]]" },
  { open: "((", close: "))" },
  { open: "{{", close: "}}" },
  { open: "[/", close: "/]" },
  { open: "[\\", close: "\\]" },
  { open: "[/", close: "\\]" },
  { open: "[\\", close: "/]" },
  { open: "[", close: "]", nest: true },
  { open: "(", close: ")", nest: true },
  { open: "{", close: "}", nest: true },
  { open: ">", close: "]" },
];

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

function resolveDiagramTheme(theme?: PageTheme): PageTheme {
  if (theme) return theme;
  if (typeof document === "undefined") return "light";
  return detectDocumentTheme();
}

function unquoteLabel(raw: string): string {
  const trimmed = raw.trim();
  if (trimmed.length < 2) return trimmed;
  const first = trimmed[0];
  const last = trimmed[trimmed.length - 1];
  if ((first === '"' && last === '"') || (first === "'" && last === "'")) {
    return trimmed.slice(1, -1).trim();
  }
  return trimmed;
}

function stripMermaidLine(rawLine: string): string {
  let inQuotes = false;
  let cut = rawLine.length;
  for (let i = 0; i < rawLine.length; i += 1) {
    const ch = rawLine[i];
    if (ch === '"' && rawLine[i - 1] !== "\\") {
      inQuotes = !inQuotes;
    } else if (!inQuotes && ch === "%" && rawLine[i + 1] === "%") {
      cut = i;
      break;
    }
  }
  return rawLine.slice(0, cut).trim().replace(/;+$/, "").trim();
}

function skipSpaces(line: string, pos: number): number {
  let i = pos;
  while (i < line.length && /\s/.test(line[i] ?? "")) i += 1;
  return i;
}

function findShapeClose(line: string, start: number, shape: ShapeSpec): number {
  let inQuotes = false;
  let depth = 0;
  for (let i = start; i < line.length; i += 1) {
    if (line[i] === '"' && line[i - 1] !== "\\") {
      inQuotes = !inQuotes;
      continue;
    }
    if (inQuotes) continue;
    if (shape.nest && line[i] === shape.open) {
      depth += 1;
      continue;
    }
    if (!line.startsWith(shape.close, i)) continue;
    if (depth === 0) return i;
    depth -= 1;
  }
  return -1;
}

function readNodeShape(
  line: string,
  pos: number,
): { label: string; nextIndex: number } | null {
  for (const shape of NODE_SHAPES) {
    if (!line.startsWith(shape.open, pos)) continue;
    const closeIdx = findShapeClose(line, pos + shape.open.length, shape);
    if (closeIdx === -1) return null;
    const raw = line.slice(pos + shape.open.length, closeIdx);
    return {
      label: unquoteLabel(raw),
      nextIndex: closeIdx + shape.close.length,
    };
  }
  return null;
}

function readNodeToken(line: string, start: number): ParsedNodeToken | null {
  const pos = skipSpaces(line, start);
  const idMatch = NODE_ID_RE.exec(line.slice(pos));
  const id = idMatch?.[0];
  if (!id) return null;
  let nextIndex = pos + id.length;
  let label: string | undefined;
  const shape = readNodeShape(line, nextIndex);
  if (shape) {
    label = shape.label || undefined;
    nextIndex = shape.nextIndex;
  }
  const classMatch = CLASS_SHORTHAND_RE.exec(line.slice(nextIndex));
  if (classMatch) nextIndex += classMatch[0].length;
  return { id, label, nextIndex };
}

function readEdgeToken(line: string, start: number): ParsedEdgeToken | null {
  const pos = skipSpaces(line, start);
  const slice = line.slice(pos);
  const connMatch = CONNECTOR_RE.exec(slice);
  if (connMatch) {
    const label = connMatch[1] ? unquoteLabel(connMatch[1]) : undefined;
    return { label: label || undefined, nextIndex: pos + connMatch[0].length };
  }
  for (const re of INLINE_EDGE_RES) {
    const inlineMatch = re.exec(slice);
    if (!inlineMatch) continue;
    const label = inlineMatch[1] ? unquoteLabel(inlineMatch[1]) : undefined;
    return {
      label: label || undefined,
      nextIndex: pos + inlineMatch[0].length,
    };
  }
  return null;
}

function recordNode(nodes: Map<string, string>, token: ParsedNodeToken): void {
  if (token.label) {
    nodes.set(token.id, token.label);
    return;
  }
  if (!nodes.has(token.id)) {
    nodes.set(token.id, token.id);
  }
}

function parseMermaidLine(
  rawLine: string,
  nodes: Map<string, string>,
  edges: ParsedEdge[],
): void {
  const line = stripMermaidLine(rawLine);
  if (!line || DIRECTIVE_RE.test(line)) return;
  let current = readNodeToken(line, 0);
  if (!current) return;
  recordNode(nodes, current);
  while (current.nextIndex < line.length) {
    const edge = readEdgeToken(line, current.nextIndex);
    if (!edge) break;
    const next = readNodeToken(line, edge.nextIndex);
    if (!next) break;
    recordNode(nodes, next);
    edges.push({ from: current.id, to: next.id, label: edge.label });
    current = next;
  }
}

function splitLabelLines(label: string): string[] {
  const lines = label
    .split(/<br\s*\/?>|\\n|\n/i)
    .map((line) => line.trim())
    .filter((line) => line.length > 0);
  return lines.length > 0 ? lines : [label];
}

function measureNodeBox(label: string): NodeMeasure {
  const lines = splitLabelLines(label);
  let longest = 0;
  for (const line of lines) {
    if (line.length > longest) longest = line.length;
  }
  const width = Math.max(112, Math.min(240, Math.ceil(longest * 8.2) + 32));
  const height = Math.max(46, lines.length * 20 + 24);
  return { width, height, text: lines.join("\n") };
}

type FlowchartDirection = "TD" | "TB" | "BT" | "LR" | "RL";

const HEADER_DIR_RE = /^(?:flowchart|graph)\s+(TD|TB|BT|LR|RL)\b/i;
const SUB_DIR_RE = /^direction\s+(TD|TB|BT|LR|RL)\b/i;
const VALID_DIRS = new Set<FlowchartDirection>(["TD", "TB", "BT", "LR", "RL"]);

function toDirection(raw?: string): FlowchartDirection | null {
  if (!raw) return null;
  const upper = raw.toUpperCase();
  for (const dir of VALID_DIRS) {
    if (dir === upper) return dir;
  }
  return null;
}

function stripFrontmatterLines(source: string): string[] {
  const out: string[] = [];
  let inFrontmatter = false;
  for (const rawLine of source.split("\n")) {
    const trimmed = rawLine.trim();
    if (trimmed === "---") {
      inFrontmatter = !inFrontmatter;
      continue;
    }
    if (!inFrontmatter && trimmed !== "" && !trimmed.startsWith("%%")) {
      out.push(trimmed);
    }
  }
  return out;
}

function parseMermaidDirection(source: string): FlowchartDirection {
  let fallback: FlowchartDirection | null = null;
  for (const line of stripFrontmatterLines(source)) {
    const header = toDirection(HEADER_DIR_RE.exec(line)?.[1]);
    if (header) return header;
    fallback ??= toDirection(SUB_DIR_RE.exec(line)?.[1]);
  }
  return fallback ?? "TD";
}

function parseMermaidGraph(source: string): {
  nodes: Map<string, string>;
  edges: ParsedEdge[];
  direction: FlowchartDirection;
} {
  const nodes = new Map<string, string>();
  const edges: ParsedEdge[] = [];
  for (const rawLine of source.split("\n")) {
    parseMermaidLine(rawLine, nodes, edges);
  }
  return { nodes, edges, direction: parseMermaidDirection(source) };
}

function buildAdjacency(
  nodeIds: string[],
  edges: ParsedEdge[],
): { outEdges: Map<string, number[]>; inDegree: Map<string, number> } {
  const outEdges = new Map<string, number[]>();
  const inDegree = new Map<string, number>();
  for (const id of nodeIds) {
    outEdges.set(id, []);
    inDegree.set(id, 0);
  }
  edges.forEach((edge, idx) => {
    outEdges.get(edge.from)?.push(idx);
    inDegree.set(edge.to, (inDegree.get(edge.to) ?? 0) + 1);
  });
  return { outEdges, inDegree };
}

function visitForBackEdges(
  nodeId: string,
  graph: {
    edges: ParsedEdge[];
    outEdges: Map<string, number[]>;
    visitState: Map<string, number>;
    backEdges: Set<number>;
  },
): void {
  graph.visitState.set(nodeId, 1);
  for (const edgeIdx of graph.outEdges.get(nodeId) ?? []) {
    const target = graph.edges[edgeIdx]?.to;
    if (!target) continue;
    const state = graph.visitState.get(target) ?? 0;
    if (state === 1) {
      graph.backEdges.add(edgeIdx);
    } else if (state === 0) {
      visitForBackEdges(target, graph);
    }
  }
  graph.visitState.set(nodeId, 2);
}

function classifyBackEdges(
  nodeIds: string[],
  edges: ParsedEdge[],
): Set<number> {
  const { outEdges, inDegree } = buildAdjacency(nodeIds, edges);
  const backEdges = new Set<number>();
  const visitState = new Map<string, number>();
  for (const id of nodeIds) visitState.set(id, 0);

  const roots = nodeIds.filter((id) => (inDegree.get(id) ?? 0) === 0);
  for (const startId of [...roots, ...nodeIds]) {
    if ((visitState.get(startId) ?? 0) === 0) {
      visitForBackEdges(startId, { edges, outEdges, visitState, backEdges });
    }
  }
  return backEdges;
}

function compactLayers(
  nodeIds: string[],
  rawLayers: Map<string, number>,
): Map<string, number> {
  const used = new Set<number>();
  for (const id of nodeIds) {
    const val = rawLayers.get(id) ?? 0;
    used.add(Number.isFinite(val) ? Math.max(0, Math.floor(val)) : 0);
  }
  const sorted = [...used].toSorted((a, b) => a - b);
  const remap = new Map<number, number>();
  sorted.forEach((layer, index) => remap.set(layer, index));
  const out = new Map<string, number>();
  for (const id of nodeIds) {
    out.set(id, remap.get(rawLayers.get(id) ?? 0) ?? 0);
  }
  return out;
}

function buildDagGraph(
  nodeIds: string[],
  edges: ParsedEdge[],
  backEdges: Set<number>,
): { dagOut: Map<string, string[]>; dagIn: Map<string, number> } {
  const dagOut = new Map<string, string[]>();
  const dagIn = new Map<string, number>();
  for (const id of nodeIds) {
    dagOut.set(id, []);
    dagIn.set(id, 0);
  }
  edges.forEach((edge, idx) => {
    if (backEdges.has(idx)) return;
    dagOut.get(edge.from)?.push(edge.to);
    dagIn.set(edge.to, (dagIn.get(edge.to) ?? 0) + 1);
  });
  return { dagOut, dagIn };
}

function computeMermaidLayers(
  nodeIds: string[],
  edges: ParsedEdge[],
  backEdges: Set<number>,
): Map<string, number> {
  const { dagOut, dagIn } = buildDagGraph(nodeIds, edges, backEdges);
  const layers = new Map<string, number>(nodeIds.map((id) => [id, 0]));
  const queue = nodeIds.filter((id) => (dagIn.get(id) ?? 0) === 0);
  for (const u of queue) {
    const nextLayer = (layers.get(u) ?? 0) + 1;
    for (const v of dagOut.get(u) ?? []) {
      layers.set(v, Math.max(layers.get(v) ?? 0, nextLayer));
      const remaining = (dagIn.get(v) ?? 1) - 1;
      dagIn.set(v, remaining);
      if (remaining === 0) queue.push(v);
    }
  }
  return compactLayers(nodeIds, layers);
}

function buildTrackOffsets(
  sizes: number[],
  pad: number,
  gap: number,
): { offsets: number[]; total: number } {
  if (sizes.length === 0) return { offsets: [], total: pad * 2 };
  const offsets: number[] = [];
  let cursor = pad;
  for (let i = 0; i < sizes.length; i += 1) {
    const raw = sizes[i];
    const size = raw !== undefined && Number.isFinite(raw) ? raw : 0;
    offsets.push(cursor);
    cursor += size + gap;
  }
  return { offsets, total: cursor - gap + pad };
}

function collectLayerBuckets(
  nodeIds: string[],
  layers: Map<string, number>,
  reverse: boolean,
): Map<number, string[]> {
  let maxLayer = 0;
  for (const id of nodeIds) {
    const layer = layers.get(id) ?? 0;
    if (layer > maxLayer) maxLayer = layer;
  }
  const buckets = new Map<number, string[]>();
  for (const id of nodeIds) {
    const rawLayer = layers.get(id) ?? 0;
    const layer = reverse ? maxLayer - rawLayer : rawLayer;
    const list = buckets.get(layer) ?? [];
    list.push(id);
    buckets.set(layer, list);
  }
  return buckets;
}

interface PlacedNode {
  id: string;
  col: number;
  row: number;
  measure: NodeMeasure;
}

function collectPlacedNodes(
  buckets: Map<number, string[]>,
  measures: Map<string, NodeMeasure>,
  horizontal: boolean,
): { placed: PlacedNode[]; colWidths: number[]; rowHeights: number[] } {
  const placed: PlacedNode[] = [];
  const colWidths: number[] = [];
  const rowHeights: number[] = [];
  const sortedLayers = [...buckets.keys()].toSorted((a, b) => a - b);
  for (const layer of sortedLayers) {
    const ids = buckets.get(layer) ?? [];
    ids.forEach((id, slot) => {
      const measure = measures.get(id) ?? measureNodeBox(id);
      const col = horizontal ? layer : slot;
      const row = horizontal ? slot : layer;
      colWidths[col] = Math.max(colWidths[col] ?? 0, measure.width);
      rowHeights[row] = Math.max(rowHeights[row] ?? 0, measure.height);
      placed.push({ id, col, row, measure });
    });
  }
  return { placed, colWidths, rowHeights };
}

function trackGap(
  compact: boolean,
  longestEdgeLabel: number,
  axis: "col" | "row",
): number {
  const hasEdgeLabels = longestEdgeLabel > 0;
  if (axis === "col") {
    if (hasEdgeLabels) {
      return compact
        ? 52
        : Math.max(92, Math.min(156, Math.ceil(longestEdgeLabel * 7.2) + 32));
    }
    return compact ? 28 : 48;
  }
  if (hasEdgeLabels) return compact ? 52 : 58;
  return compact ? 38 : 44;
}

function layoutMermaidNodes(
  nodes: Map<string, string>,
  layers: Map<string, number>,
  options: {
    horizontal: boolean;
    reverse: boolean;
    compact: boolean;
    longestEdgeLabel: number;
  },
): {
  boxes: Map<string, NodeBox>;
  measures: Map<string, NodeMeasure>;
  contentWidth: number;
  contentHeight: number;
} {
  const measures = new Map<string, NodeMeasure>();
  for (const [id, label] of nodes.entries()) {
    measures.set(id, measureNodeBox(label));
  }
  const buckets = collectLayerBuckets(
    [...nodes.keys()],
    layers,
    options.reverse,
  );
  const { placed, colWidths, rowHeights } = collectPlacedNodes(
    buckets,
    measures,
    options.horizontal,
  );
  const padX = options.compact ? 20 : 28;
  const padY = 28;
  const colTrack = buildTrackOffsets(
    colWidths,
    padX,
    trackGap(options.compact, options.longestEdgeLabel, "col"),
  );
  const rowTrack = buildTrackOffsets(
    rowHeights,
    padY,
    trackGap(options.compact, options.longestEdgeLabel, "row"),
  );

  const boxes = new Map<string, NodeBox>();
  for (const item of placed) {
    const colW = colWidths[item.col] ?? item.measure.width;
    const rowH = rowHeights[item.row] ?? item.measure.height;
    const x = Math.round(
      (colTrack.offsets[item.col] ?? padX) + (colW - item.measure.width) / 2,
    );
    const y = Math.round(
      (rowTrack.offsets[item.row] ?? padY) + (rowH - item.measure.height) / 2,
    );
    boxes.set(item.id, {
      x,
      y,
      width: item.measure.width,
      height: item.measure.height,
    });
  }

  return {
    boxes,
    measures,
    contentWidth: colTrack.total,
    contentHeight: rowTrack.total,
  };
}

function buildEdgeEndpoints(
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

interface RoutedEdgeGeometry {
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  curveOffset?: number;
}

function projectBox(
  box: NodeBox,
  horizontal: boolean,
): { p0: number; p1: number; c0: number; c1: number } {
  return horizontal
    ? { p0: box.x, p1: box.x + box.width, c0: box.y, c1: box.y + box.height }
    : { p0: box.y, p1: box.y + box.height, c0: box.x, c1: box.x + box.width };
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
  const minPrimary = Math.min(pa.p1, pb.p1);
  const maxPrimary = Math.max(pa.p0, pb.p0);
  if (maxPrimary <= minPrimary) return [];
  const minCross = Math.min(pa.c0, pb.c0);
  const maxCross = Math.max(pa.c1, pb.c1);
  return [...boxes.entries()]
    .filter(([id, box]) => {
      if (id === edge.from || id === edge.to) return false;
      const p = projectBox(box, horizontal);
      return (
        p.p1 > minPrimary &&
        p.p0 < maxPrimary &&
        p.c1 > minCross &&
        p.c0 < maxCross
      );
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
    if (!spans) continue;
    const overlaps = spans.some(([s, e]) => lo < e - 12 && hi > s + 12);
    if (!overlaps) {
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
}): RoutedEdgeGeometry {
  const { a, b, obstacles, horizontal, lane } = opts;
  if (horizontal) {
    const acx = a.x + a.width / 2;
    const bcx = b.x + b.width / 2;
    const dir = bcx >= acx ? 1 : -1;
    const x1 = Math.round(acx + dir * Math.min(16, a.width * 0.14));
    const x2 = Math.round(bcx - dir * Math.min(16, b.width * 0.14));
    const y1 = a.y + a.height;
    const y2 = b.y + b.height;
    let maxBottom = Math.max(y1, y2);
    for (const box of obstacles) {
      maxBottom = Math.max(maxBottom, box.y + box.height);
    }
    const targetY = maxBottom + 38 + lane * 36;
    const dx = x2 - x1;
    const dy = y2 - y1;
    const len = Math.hypot(dx, dy);
    const bulgeY = targetY - (y1 + y2) / 2;
    const rawOffset =
      Math.abs(dx) >= 8 ? (2 * bulgeY * len) / dx : dir * Math.max(72, bulgeY);
    const curveOffset = Math.max(-280, Math.min(280, Math.round(rawOffset)));
    return { x1, y1, x2, y2, curveOffset };
  }
  const acy = a.y + a.height / 2;
  const bcy = b.y + b.height / 2;
  const dir = bcy >= acy ? 1 : -1;
  const x1 = a.x + a.width;
  const x2 = b.x + b.width;
  const y1 = Math.round(acy + dir * Math.min(10, a.height * 0.2));
  const y2 = Math.round(bcy - dir * Math.min(10, b.height * 0.2));
  let maxRight = Math.max(x1, x2);
  for (const box of obstacles) {
    maxRight = Math.max(maxRight, box.x + box.width);
  }
  const targetX = maxRight + 44 + lane * 40;
  const dx = x2 - x1;
  const dy = y2 - y1;
  const len = Math.hypot(dx, dy);
  const bulgeX = targetX - (x1 + x2) / 2;
  const rawOffset =
    Math.abs(dy) >= 8 ? (-2 * bulgeX * len) / dy : -dir * Math.max(72, bulgeX);
  const curveOffset = Math.max(-280, Math.min(280, Math.round(rawOffset)));
  return { x1, y1, x2, y2, curveOffset };
}

function countParallelEdgeGroups(
  edges: readonly ParsedEdge[],
  backEdges: ReadonlySet<number>,
): Map<string, number[]> {
  const groups = new Map<string, number[]>();
  edges.forEach((edge, idx) => {
    if (backEdges.has(idx)) return;
    const key = `${edge.from}\u0000${edge.to}`;
    const list = groups.get(key) ?? [];
    list.push(idx);
    groups.set(key, list);
  });
  return groups;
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
  const slot = pos - (group.length - 1) / 2;
  const offset = Math.round(slot * 88);
  return offset === 0 ? undefined : offset;
}

function buildMermaidEdges(
  edges: ParsedEdge[],
  boxes: Map<string, NodeBox>,
  opts: { edgeColor: string; backEdges: Set<number>; horizontal: boolean },
): SceneElement[] {
  const outerLanes: Array<Array<[number, number]>> = [];
  const parallelGroups = countParallelEdgeGroups(edges, opts.backEdges);
  const out: SceneElement[] = [];
  edges.forEach((edge, edgeIdx) => {
    const a = boxes.get(edge.from);
    const b = boxes.get(edge.to);
    if (!a || !b) return;
    const selfLoop = edge.from === edge.to;
    const isBackEdge = opts.backEdges.has(edgeIdx);
    const obstacles = selfLoop
      ? []
      : collectSpannedObstacles(edge, boxes, opts.horizontal);
    const group = parallelGroups.get(`${edge.from}\u0000${edge.to}`);
    let routed: RoutedEdgeGeometry;
    if (selfLoop) {
      routed = {
        ...buildEdgeEndpoints(a, b, true),
        curveOffset: parallelCurveOffset(group, edgeIdx, true),
      };
    } else if (isBackEdge || obstacles.length > 0) {
      const spanA = opts.horizontal ? a.x + a.width / 2 : a.y + a.height / 2;
      const spanB = opts.horizontal ? b.x + b.width / 2 : b.y + b.height / 2;
      const lane = allocateOuterLane(outerLanes, spanA, spanB);
      routed = routeOuterArcEdge({
        a,
        b,
        obstacles,
        horizontal: opts.horizontal,
        lane,
      });
    } else {
      routed = {
        ...buildEdgeEndpoints(a, b, false),
        curveOffset: parallelCurveOffset(group, edgeIdx, false),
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

function computeSceneExtent(elements: SceneElement[]): {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
} {
  let minX = Number.POSITIVE_INFINITY;
  let minY = Number.POSITIVE_INFINITY;
  let maxX = 0;
  let maxY = 0;
  for (const el of elements) {
    minX = Math.min(minX, el.x, el.x + el.width);
    minY = Math.min(minY, el.y, el.y + el.height);
    maxX = Math.max(maxX, el.x, el.x + el.width);
    maxY = Math.max(maxY, el.y, el.y + el.height);
    if (el.type === "arrow" && el.curveOffset) {
      const len = Math.hypot(el.width, el.height);
      if (len >= 1) {
        const apexX =
          el.x + el.width / 2 - (el.height / len) * el.curveOffset * 0.5;
        const apexY =
          el.y + el.height / 2 + (el.width / len) * el.curveOffset * 0.5;
        const padX = el.text ? Math.ceil(el.text.length * 3.5) + 10 : 12;
        const padY = el.text ? 18 : 12;
        minX = Math.min(minX, apexX - padX);
        minY = Math.min(minY, apexY - padY);
        maxX = Math.max(maxX, apexX + padX);
        maxY = Math.max(maxY, apexY + padY);
      }
    }
  }
  return {
    minX: Number.isFinite(minX) ? minX : 0,
    minY: Number.isFinite(minY) ? minY : 0,
    maxX,
    maxY,
  };
}

function buildNodeElements(
  nodeIds: string[],
  layout: { boxes: Map<string, NodeBox>; measures: Map<string, NodeMeasure> },
  strokeColor: string,
): SceneElement[] {
  return nodeIds.map((id) => {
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
      strokeColor,
      text: layout.measures.get(id)?.text ?? id,
    };
  });
}

function fitSceneToCanvas(
  elements: SceneElement[],
  base: { width: number; height: number; pad: number },
): { canvasWidth: number; canvasHeight: number } {
  const extent = computeSceneExtent(elements);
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
  const centerShiftX =
    shiftX + Math.max(0, Math.round((canvasWidth - contentW) / 2));
  if (centerShiftX !== 0 || shiftY !== 0) {
    for (const el of elements) {
      el.x += centerShiftX;
      el.y += shiftY;
    }
  }
  return { canvasWidth, canvasHeight };
}

export function mermaidToScene(
  source: string,
  theme?: PageTheme,
): ExcalidrawScene {
  const palette = getDiagramPalette(resolveDiagramTheme(theme));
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

  const elements: SceneElement[] = [
    ...buildNodeElements(nodeIds, layout, palette.stroke),
    ...buildMermaidEdges(edges, layout.boxes, {
      edgeColor: palette.edge,
      backEdges,
      horizontal,
    }),
  ];
  const { canvasWidth, canvasHeight } = fitSceneToCanvas(elements, {
    width: layout.contentWidth,
    height: layout.contentHeight,
    pad: narrowViewport ? 20 : 28,
  });

  return {
    type: "excalidraw",
    version: 2,
    source: "pair-mcp",
    canvasWidth,
    canvasHeight,
    elements,
  };
}
