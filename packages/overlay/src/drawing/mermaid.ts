/**
 * Mermaid flowchart parser, direction-preserving cycle-safe layered graph
 * layout (with DFS back-edge detection and curved outer-arc routing), and
 * ExcalidrawScene builder.
 */
import type { PageTheme } from "@ryansaxe/pair-protocol/page-theme";
import { NARROW_VIEWPORT_MAX_PX, readViewportSize } from "../viewport.ts";
import {
  computeElementsBounds,
  createBlankScene,
  getDiagramPalette,
  resolveDrawingTheme,
  type ExcalidrawScene,
  type SceneElement,
} from "./scene.ts";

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

type FlowchartDirection = "TD" | "TB" | "BT" | "LR" | "RL";

interface ShapeSpec {
  open: string;
  close: string;
  nest?: boolean;
}

const DIRECTIVE_RE =
  /^(?:flowchart|graph|subgraph|direction|classDef|class|style|linkStyle|click|accTitle|accDescr)\b|^end$/i;
const HEADER_DIR_RE = /^(?:flowchart|graph)\s+(TD|TB|BT|LR|RL)\b/i;
const SUB_DIR_RE = /^direction\s+(TD|TB|BT|LR|RL)\b/i;
const NODE_ID_RE = /^[A-Za-z0-9_]+(?:-[A-Za-z0-9_]+)*/;
const CLASS_SHORTHAND_RE = /^:::[A-Za-z0-9_-]+/;
const CONNECTOR_RE =
  /^(?:<)?(?:-+\.+->|-+\.+-|-+\.+[ox]|--+>|---|--[ox]|==+>|===|==[ox]|~~+>|~~~)(?:\s*\|([^|]*)\|)?/;
const INLINE_EDGE_RES: ReadonlyArray<RegExp> = [
  /^--\s+(.+?)\s+(?:--+>|---|--[ox])/,
  /^-\.\s+(.+?)\s+\.+(?:->|-|[ox])/,
  /^==\s+(.+?)\s+(?:==+>|===|==[ox])/,
];
const VALID_DIRS: ReadonlyArray<FlowchartDirection> = [
  "TD",
  "TB",
  "BT",
  "LR",
  "RL",
];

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

function unquoteLabel(raw: string): string {
  const s = raw.trim();
  if (
    s.length >= 2 &&
    ((s[0] === '"' && s.at(-1) === '"') || (s[0] === "'" && s.at(-1) === "'"))
  ) {
    return s.slice(1, -1).trim();
  }
  return s;
}

function stripMermaidLine(rawLine: string): string {
  let inQuotes = false;
  let cut = rawLine.length;
  for (let i = 0; i < rawLine.length; i += 1) {
    const ch = rawLine[i];
    if (ch === '"' && rawLine[i - 1] !== "\\") inQuotes = !inQuotes;
    else if (!inQuotes && ch === "%" && rawLine[i + 1] === "%") {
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
    } else if (!inQuotes && shape.nest && line[i] === shape.open) {
      depth += 1;
    } else if (!inQuotes && line.startsWith(shape.close, i)) {
      if (depth === 0) return i;
      depth -= 1;
    }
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
    return {
      label: unquoteLabel(line.slice(pos + shape.open.length, closeIdx)),
      nextIndex: closeIdx + shape.close.length,
    };
  }
  return null;
}

function readNodeToken(
  line: string,
  start: number,
): { id: string; label?: string; nextIndex: number } | null {
  const pos = skipSpaces(line, start);
  const id = NODE_ID_RE.exec(line.slice(pos))?.[0];
  if (!id) return null;
  let nextIndex = pos + id.length;
  const shape = readNodeShape(line, nextIndex);
  const label = shape?.label || undefined;
  if (shape) nextIndex = shape.nextIndex;
  const cls = CLASS_SHORTHAND_RE.exec(line.slice(nextIndex));
  if (cls) nextIndex += cls[0].length;
  return { id, label, nextIndex };
}

function readEdgeToken(
  line: string,
  start: number,
): { label?: string; nextIndex: number } | null {
  const pos = skipSpaces(line, start);
  const slice = line.slice(pos);
  const conn = CONNECTOR_RE.exec(slice);
  if (conn) {
    return {
      label: (conn[1] ? unquoteLabel(conn[1]) : "") || undefined,
      nextIndex: pos + conn[0].length,
    };
  }
  for (const re of INLINE_EDGE_RES) {
    const match = re.exec(slice);
    if (!match) continue;
    return {
      label: (match[1] ? unquoteLabel(match[1]) : "") || undefined,
      nextIndex: pos + match[0].length,
    };
  }
  return null;
}

function recordNode(
  nodes: Map<string, string>,
  token: { id: string; label?: string },
): void {
  if (token.label) nodes.set(token.id, token.label);
  else if (!nodes.has(token.id)) nodes.set(token.id, token.id);
}

function parseMermaidLine(
  line: string,
  nodes: Map<string, string>,
  edges: ParsedEdge[],
): void {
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

function parseDirectionToken(raw?: string): FlowchartDirection | null {
  if (!raw) return null;
  const upper = raw.toUpperCase();
  return VALID_DIRS.find((d) => d === upper) ?? null;
}

function extractDirection(
  line: string,
  state: { header: FlowchartDirection | null; sub: FlowchartDirection | null },
): void {
  state.header ??= parseDirectionToken(HEADER_DIR_RE.exec(line)?.[1]);
  state.sub ??= parseDirectionToken(SUB_DIR_RE.exec(line)?.[1]);
}

function parseMermaidGraph(source: string): {
  nodes: Map<string, string>;
  edges: ParsedEdge[];
  direction: FlowchartDirection;
} {
  const nodes = new Map<string, string>();
  const edges: ParsedEdge[] = [];
  const dir: {
    header: FlowchartDirection | null;
    sub: FlowchartDirection | null;
  } = { header: null, sub: null };
  let inFrontmatter = false;
  for (const rawLine of source.split("\n")) {
    if (rawLine.trim() === "---") {
      inFrontmatter = !inFrontmatter;
      continue;
    }
    const line = stripMermaidLine(rawLine);
    if (!line) continue;
    if (!inFrontmatter) extractDirection(line, dir);
    parseMermaidLine(line, nodes, edges);
  }
  return { nodes, edges, direction: dir.header ?? dir.sub ?? "TD" };
}

// ── Cycle-Safe Layered Layout ──

function classifyBackEdges(
  nodeIds: string[],
  edges: ParsedEdge[],
): Set<number> {
  const outEdges = new Map<string, number[]>(nodeIds.map((id) => [id, []]));
  const inDegree = new Map<string, number>(nodeIds.map((id) => [id, 0]));
  edges.forEach((edge, idx) => {
    outEdges.get(edge.from)?.push(idx);
    inDegree.set(edge.to, (inDegree.get(edge.to) ?? 0) + 1);
  });
  const backEdges = new Set<number>();
  const state = new Map<string, number>();
  const visit = (nodeId: string): void => {
    state.set(nodeId, 1);
    for (const edgeIdx of outEdges.get(nodeId) ?? []) {
      const target = edges[edgeIdx]?.to;
      if (!target) continue;
      const st = state.get(target) ?? 0;
      if (st === 1) backEdges.add(edgeIdx);
      else if (st === 0) visit(target);
    }
    state.set(nodeId, 2);
  };
  const roots = nodeIds.filter((id) => (inDegree.get(id) ?? 0) === 0);
  for (const startId of [...roots, ...nodeIds]) {
    if ((state.get(startId) ?? 0) === 0) visit(startId);
  }
  return backEdges;
}

function computeMermaidLayers(
  nodeIds: string[],
  edges: ParsedEdge[],
  backEdges: Set<number>,
): Map<string, number> {
  const dagOut = new Map<string, string[]>(nodeIds.map((id) => [id, []]));
  const dagIn = new Map<string, number>(nodeIds.map((id) => [id, 0]));
  edges.forEach((edge, idx) => {
    if (backEdges.has(idx)) return;
    dagOut.get(edge.from)?.push(edge.to);
    dagIn.set(edge.to, (dagIn.get(edge.to) ?? 0) + 1);
  });
  const layers = new Map<string, number>(nodeIds.map((id) => [id, 0]));
  const queue = nodeIds.filter((id) => (dagIn.get(id) ?? 0) === 0);
  for (const u of queue) {
    const nextLayer = (layers.get(u) ?? 0) + 1;
    for (const v of dagOut.get(u) ?? []) {
      layers.set(v, Math.max(layers.get(v) ?? 0, nextLayer));
      const rem = (dagIn.get(v) ?? 1) - 1;
      dagIn.set(v, rem);
      if (rem === 0) queue.push(v);
    }
  }
  const used = [...new Set(nodeIds.map((id) => layers.get(id) ?? 0))].toSorted(
    (a, b) => a - b,
  );
  const remap = new Map(used.map((layer, index) => [layer, index]));
  return new Map(
    nodeIds.map((id) => [id, remap.get(layers.get(id) ?? 0) ?? 0]),
  );
}

function measureNodeBox(label: string): {
  width: number;
  height: number;
  text: string;
} {
  const rawLines = label
    .split(/<br\s*\/?>|\\n|\n/i)
    .map((line) => line.trim())
    .filter((line) => line.length > 0);
  const lines = rawLines.length > 0 ? rawLines : [label];
  const longest = lines.reduce((m, l) => Math.max(m, l.length), 0);
  return {
    width: Math.max(112, Math.min(240, Math.ceil(longest * 8.2) + 32)),
    height: Math.max(46, lines.length * 20 + 24),
    text: lines.join("\n"),
  };
}

function buildTrackOffsets(
  sizes: number[],
  pad: number,
  gap: number,
): { offsets: number[]; total: number } {
  if (sizes.length === 0) return { offsets: [], total: pad * 2 };
  const offsets: number[] = [];
  let cursor = pad;
  for (const raw of sizes) {
    offsets.push(cursor);
    cursor += (Number.isFinite(raw) ? raw : 0) + gap;
  }
  return { offsets, total: cursor - gap + pad };
}

function trackGap(
  compact: boolean,
  longestEdgeLabel: number,
  axis: "col" | "row",
): number {
  const hasLabels = longestEdgeLabel > 0;
  if (axis === "col") {
    if (!hasLabels) return compact ? 28 : 48;
    return compact
      ? 52
      : Math.max(92, Math.min(156, Math.ceil(longestEdgeLabel * 7.2) + 32));
  }
  if (hasLabels) return compact ? 52 : 58;
  return compact ? 38 : 44;
}

function collectLayerBuckets(
  ids: string[],
  layers: Map<string, number>,
  reverse: boolean,
): Map<number, string[]> {
  const maxLayer = ids.reduce((m, id) => Math.max(m, layers.get(id) ?? 0), 0);
  const buckets = new Map<number, string[]>();
  for (const id of ids) {
    const raw = layers.get(id) ?? 0;
    const layer = reverse ? maxLayer - raw : raw;
    const list = buckets.get(layer) ?? [];
    list.push(id);
    buckets.set(layer, list);
  }
  return buckets;
}

function layoutMermaidNodes(
  nodes: Map<string, string>,
  layers: Map<string, number>,
  opts: {
    horizontal: boolean;
    reverse: boolean;
    compact: boolean;
    longestEdgeLabel: number;
  },
): {
  boxes: Map<string, NodeBox>;
  texts: Map<string, string>;
  contentWidth: number;
  contentHeight: number;
} {
  const buckets = collectLayerBuckets([...nodes.keys()], layers, opts.reverse);
  const colWidths: number[] = [];
  const rowHeights: number[] = [];
  const texts = new Map<string, string>();
  const placed: Array<{
    id: string;
    col: number;
    row: number;
    width: number;
    height: number;
  }> = [];

  for (const layer of [...buckets.keys()].toSorted((a, b) => a - b)) {
    (buckets.get(layer) ?? []).forEach((id, slot) => {
      const m = measureNodeBox(nodes.get(id) ?? id);
      texts.set(id, m.text);
      const col = opts.horizontal ? layer : slot;
      const row = opts.horizontal ? slot : layer;
      colWidths[col] = Math.max(colWidths[col] ?? 0, m.width);
      rowHeights[row] = Math.max(rowHeights[row] ?? 0, m.height);
      placed.push({ id, col, row, width: m.width, height: m.height });
    });
  }

  const padX = opts.compact ? 20 : 28;
  const colTrack = buildTrackOffsets(
    colWidths,
    padX,
    trackGap(opts.compact, opts.longestEdgeLabel, "col"),
  );
  const rowTrack = buildTrackOffsets(
    rowHeights,
    28,
    trackGap(opts.compact, opts.longestEdgeLabel, "row"),
  );
  const boxes = new Map<string, NodeBox>();
  for (const p of placed) {
    const colW = colWidths[p.col] ?? p.width;
    const rowH = rowHeights[p.row] ?? p.height;
    boxes.set(p.id, {
      x: Math.round((colTrack.offsets[p.col] ?? padX) + (colW - p.width) / 2),
      y: Math.round((rowTrack.offsets[p.row] ?? 28) + (rowH - p.height) / 2),
      width: p.width,
      height: p.height,
    });
  }
  return {
    boxes,
    texts,
    contentWidth: colTrack.total,
    contentHeight: rowTrack.total,
  };
}

// ── Edge Routing (Direct, Parallel, Self-Loop, Outer Arc) ──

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
