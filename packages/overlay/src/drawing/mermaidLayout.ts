/**
 * Cycle-safe layered layout for a parsed flowchart: back-edge detection, layers,
 * and node boxes.
 */
import type { ParsedEdge } from "./mermaidParser.ts";

export interface NodeBox {
  x: number;
  y: number;
  width: number;
  height: number;
}

export function classifyBackEdges(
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

export function computeMermaidLayers(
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

export function layoutMermaidNodes(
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
