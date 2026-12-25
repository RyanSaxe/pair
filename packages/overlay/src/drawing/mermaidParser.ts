/**
 * Parses Mermaid flowchart source into nodes, edges, and a direction.
 */

export interface ParsedEdge {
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

export function parseMermaidGraph(source: string): {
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
