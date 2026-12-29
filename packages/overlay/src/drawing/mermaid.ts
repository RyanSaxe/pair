import type { PageTheme } from "@ryansaxe/pair-protocol/page-theme";
import { NARROW_VIEWPORT_MAX_PX, readViewportSize } from "../viewport.ts";
import {
  type ExcalidrawScene,
  type SceneElement,
  computeElementsBounds,
  createBlankScene,
  getDiagramPalette,
  resolveDrawingTheme,
} from "./scene.ts";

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
interface NodeBox {
  x: number;
  y: number;
  width: number;
  height: number;
}

const DIRECTIVE_RE =
  /^(?:flowchart|graph|subgraph|direction|classDef|class|style|linkStyle|click|accTitle|accDescr)\b|^end$/i;
const HEADER_DIR_RE = /^(?:flowchart|graph)\s+(TD|TB|BT|LR|RL)\b/i;
const SUB_DIR_RE = /^direction\s+(TD|TB|BT|LR|RL)\b/i;
const NODE_ID_RE = /^[A-Za-z0-9_]+(?:-[A-Za-z0-9_]+)*/;
const CLASS_SHORTHAND_RE = /^:::[A-Za-z0-9_-]+/;
const CONNECTOR_RE =
  /^(?:<)?(?:-+\.+->|-+\.+-|-+\.+[ox]|--+>|---|--[ox]|==+>|===|==[ox]|~~+>|~~~)(?:\s*\|([^|]*)\|)?/;
const INLINE_EDGE_RES: readonly RegExp[] = [
  /^--\s+(.+?)\s+(?:--+>|---|--[ox])/,
  /^-\.\s+(.+?)\s+\.+(?:->|-|[ox])/,
  /^==\s+(.+?)\s+(?:==+>|===|==[ox])/,
];
const VALID_DIRS: readonly FlowchartDirection[] = [
  "TD",
  "TB",
  "BT",
  "LR",
  "RL",
];
const NODE_SHAPES: readonly ShapeSpec[] = [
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
    if (line[i] === '"' && line[i - 1] !== "\\") inQuotes = !inQuotes;
    else if (!inQuotes && shape.nest && line[i] === shape.open) depth += 1;
    else if (!inQuotes && line.startsWith(shape.close, i)) {
      if (depth === 0) return i;
      depth -= 1;
    }
  }
  return -1;
}

function readNodeToken(
  line: string,
  start: number,
): { id: string; label?: string; nextIndex: number } | null {
  const pos = skipSpaces(line, start);
  const id = NODE_ID_RE.exec(line.slice(pos))?.[0];
  if (!id) return null;
  let nextIndex = pos + id.length;
  let label: string | undefined;
  for (const shape of NODE_SHAPES) {
    if (!line.startsWith(shape.open, nextIndex)) continue;
    const closeIdx = findShapeClose(line, nextIndex + shape.open.length, shape);
    if (closeIdx !== -1) {
      label =
        unquoteLabel(line.slice(nextIndex + shape.open.length, closeIdx)) ||
        undefined;
      nextIndex = closeIdx + shape.close.length;
    }
    break;
  }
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
  for (const re of [CONNECTOR_RE, ...INLINE_EDGE_RES]) {
    const match = re.exec(slice);
    if (!match) continue;
    return {
      label: (match[1] ? unquoteLabel(match[1]) : "") || undefined,
      nextIndex: pos + match[0].length,
    };
  }
  return null;
}

const parseDir = (raw?: string): FlowchartDirection | null => {
  const upper = raw?.toUpperCase();
  return VALID_DIRS.find((d) => d === upper) ?? null;
};

function parseMermaidLine(
  line: string,
  nodes: Map<string, string>,
  edges: ParsedEdge[],
): void {
  if (DIRECTIVE_RE.test(line)) return;
  const record = (tok: { id: string; label?: string }): void => {
    if (tok.label) nodes.set(tok.id, tok.label);
    else if (!nodes.has(tok.id)) nodes.set(tok.id, tok.id);
  };
  let cur = readNodeToken(line, 0);
  if (!cur) return;
  record(cur);
  while (cur.nextIndex < line.length) {
    const edge = readEdgeToken(line, cur.nextIndex);
    const next = edge ? readNodeToken(line, edge.nextIndex) : null;
    if (!edge || !next) break;
    record(next);
    edges.push({ from: cur.id, to: next.id, label: edge.label });
    cur = next;
  }
}

const matchDir = (re: RegExp, line: string): FlowchartDirection | null =>
  parseDir(re.exec(line)?.[1]);

function parseMermaidGraph(source: string): {
  nodes: Map<string, string>;
  edges: ParsedEdge[];
  direction: FlowchartDirection;
} {
  const nodes = new Map<string, string>();
  const edges: ParsedEdge[] = [];
  let headerDir: FlowchartDirection | null = null;
  let subDir: FlowchartDirection | null = null;
  let inFrontmatter = false;
  for (const rawLine of source.split("\n")) {
    if (rawLine.trim() === "---") {
      inFrontmatter = !inFrontmatter;
      continue;
    }
    const line = stripMermaidLine(rawLine);
    if (!line) continue;
    if (!inFrontmatter) {
      headerDir ??= matchDir(HEADER_DIR_RE, line);
      subDir ??= matchDir(SUB_DIR_RE, line);
    }
    parseMermaidLine(line, nodes, edges);
  }
  return { nodes, edges, direction: headerDir ?? subDir ?? "TD" };
}

function classifyBackEdges(
  nodeIds: string[],
  edges: ParsedEdge[],
): Set<number> {
  const outEdges = new Map<string, number[]>(nodeIds.map((id) => [id, []]));
  const inDeg = new Map<string, number>(nodeIds.map((id) => [id, 0]));
  edges.forEach((edge, idx) => {
    outEdges.get(edge.from)?.push(idx);
    inDeg.set(edge.to, (inDeg.get(edge.to) ?? 0) + 1);
  });
  const back = new Set<number>();
  const state = new Map<string, number>();
  const visit = (nodeId: string): void => {
    state.set(nodeId, 1);
    for (const idx of outEdges.get(nodeId) ?? []) {
      const target = edges[idx]?.to;
      if (!target) continue;
      const st = state.get(target) ?? 0;
      if (st === 1) back.add(idx);
      else if (st === 0) visit(target);
    }
    state.set(nodeId, 2);
  };
  const roots = nodeIds.filter((id) => (inDeg.get(id) ?? 0) === 0);
  for (const id of [...roots, ...nodeIds]) {
    if ((state.get(id) ?? 0) === 0) visit(id);
  }
  return back;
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
  const remap = new Map(used.map((layer, i) => [layer, i]));
  return new Map(
    nodeIds.map((id) => [id, remap.get(layers.get(id) ?? 0) ?? 0]),
  );
}

function measureNodeBox(label: string) {
  const raw = label
    .split(/<br\s*\/?>|\\n|\n/i)
    .map((l) => l.trim())
    .filter(Boolean);
  const lines = raw.length > 0 ? raw : [label];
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
  const offsets: number[] = [];
  if (sizes.length === 0) return { offsets, total: pad * 2 };
  let cursor = pad;
  for (const raw of sizes) {
    offsets.push(cursor);
    cursor += (Number.isFinite(raw) ? raw : 0) + gap;
  }
  return { offsets, total: cursor - gap + pad };
}

function trackGap(compact: boolean, longestLabel: number, axis: "col" | "row") {
  if (axis === "row") {
    if (longestLabel > 0) return compact ? 52 : 58;
    return compact ? 38 : 44;
  }
  if (longestLabel <= 0) return compact ? 28 : 48;
  return compact
    ? 52
    : Math.max(92, Math.min(156, Math.ceil(longestLabel * 7.2) + 32));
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
) {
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

// ── Edge routing & scene assembly ──

const projectBox = (box: NodeBox, horizontal: boolean) =>
  horizontal
    ? { p0: box.x, p1: box.x + box.width, c0: box.y, c1: box.y + box.height }
    : { p0: box.y, p1: box.y + box.height, c0: box.x, c1: box.x + box.width };

function buildDirectEndpoints(a: NodeBox, b: NodeBox, selfLoop: boolean) {
  if (selfLoop) {
    return {
      x1: a.x + a.width,
      y1: Math.round(a.y + a.height * 0.25),
      x2: a.x + a.width,
      y2: Math.round(a.y + a.height * 0.75),
    };
  }
  const [ax, ay] = [a.x + a.width / 2, a.y + a.height / 2];
  const [bx, by] = [b.x + b.width / 2, b.y + b.height / 2];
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
  const [minC, maxC] = [Math.min(pa.c0, pb.c0), Math.max(pa.c1, pb.c1)];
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
  const [lo, hi] = [Math.min(start, end), Math.max(start, end)];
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
}) {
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
  let maxCross = Math.max(pa.c1, pb.c1);
  for (const box of opts.obstacles) {
    maxCross = Math.max(maxCross, projectBox(box, horizontal).c1);
  }
  const targetC = maxCross + (horizontal ? 38 + lane * 36 : 44 + lane * 40);
  const dp = p2 - p1;
  const len = Math.hypot(dp, pb.c1 - pa.c1);
  const bulge = targetC - (pa.c1 + pb.c1) / 2;
  const sign = horizontal ? 1 : -1;
  const raw =
    Math.abs(dp) >= 8
      ? (sign * 2 * bulge * len) / dp
      : sign * dir * Math.max(72, bulge);
  const curveOffset = Math.max(-280, Math.min(280, Math.round(raw)));
  return horizontal
    ? { x1: p1, y1: pa.c1, x2: p2, y2: pb.c1, curveOffset }
    : { x1: pa.c1, y1: p1, x2: pb.c1, y2: p2, curveOffset };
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
  edges.forEach((edge, idx) => {
    const a = boxes.get(edge.from);
    const b = boxes.get(edge.to);
    if (!a || !b) return;
    const selfLoop = edge.from === edge.to;
    const obstacles = selfLoop
      ? []
      : collectSpannedObstacles(edge, boxes, opts.horizontal);
    const routed =
      !selfLoop && (opts.backEdges.has(idx) || obstacles.length > 0)
        ? routeOuterArcEdge({
            a,
            b,
            obstacles,
            horizontal: opts.horizontal,
            lane: allocateOuterLane(
              outerLanes,
              opts.horizontal ? a.x + a.width / 2 : a.y + a.height / 2,
              opts.horizontal ? b.x + b.width / 2 : b.y + b.height / 2,
            ),
          })
        : {
            ...buildDirectEndpoints(a, b, selfLoop),
            curveOffset: parallelCurveOffset(
              parallelGroups.get(`${edge.from}\u0000${edge.to}`),
              idx,
              selfLoop,
            ),
          };
    out.push({
      id: `edge-${idx}`,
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
): { width: number; height: number } {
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
  const width = Math.max(300, contentW);
  const height = Math.max(220, contentH);
  const dx = shiftX + Math.max(0, Math.round((width - contentW) / 2));
  if (dx !== 0 || shiftY !== 0) {
    for (const el of elements) {
      el.x += dx;
      el.y += shiftY;
    }
  }
  return { width, height };
}

export function mermaidToScene(
  source: string,
  theme?: PageTheme,
): ExcalidrawScene {
  const palette = getDiagramPalette(resolveDrawingTheme(theme));
  const { nodes, edges, direction } = parseMermaidGraph(source);
  const narrow =
    typeof window !== "undefined" &&
    readViewportSize().width <= NARROW_VIEWPORT_MAX_PX;
  const horizontal = (direction === "LR" || direction === "RL") && !narrow;
  const reverse =
    (horizontal && direction === "RL") || (!horizontal && direction === "BT");
  const nodeIds = [...nodes.keys()];
  const backEdges = classifyBackEdges(nodeIds, edges);
  const layers = computeMermaidLayers(nodeIds, edges, backEdges);
  const longestEdgeLabel = edges.reduce(
    (m, e) => Math.max(m, e.label?.length ?? 0),
    0,
  );
  const layout = layoutMermaidNodes(nodes, layers, {
    horizontal,
    reverse,
    compact: narrow,
    longestEdgeLabel,
  });
  const elements: SceneElement[] = [
    ...nodeIds.map((id): SceneElement => {
      const box = layout.boxes.get(id);
      return {
        id: `node-${id}`,
        type: "rectangle",
        x: box?.x ?? 28,
        y: box?.y ?? 28,
        width: box?.width ?? 112,
        height: box?.height ?? 46,
        strokeColor: palette.stroke,
        text: layout.texts.get(id) ?? id,
      };
    }),
    ...buildMermaidEdges(edges, layout.boxes, {
      edgeColor: palette.edge,
      backEdges,
      horizontal,
    }),
  ];
  const { width, height } = fitDiagramElements(elements, {
    width: layout.contentWidth,
    height: layout.contentHeight,
    pad: narrow ? 20 : 28,
  });
  return createBlankScene({ width, height, elements });
}
