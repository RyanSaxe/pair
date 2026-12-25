/**
 * Splits GFM text into the block kinds overlay messages render: code, tables,
 * headings, rules, quotes, lists, and paragraphs.
 */

type Align = "left" | "center" | "right" | null;
export interface ListItem {
  line: number;
  text: string;
  checked?: boolean;
}
export interface TableCell {
  id: string;
  text: string;
  align: Align;
}
export type Block =
  | { kind: "code"; startLine: number; lang: string; content: string }
  | { kind: "heading"; startLine: number; level: number; text: string }
  | { kind: "hr"; startLine: number }
  | { kind: "quote"; startLine: number; text: string }
  | {
      kind: "table";
      startLine: number;
      headers: TableCell[];
      rows: { line: number; cells: TableCell[] }[];
    }
  | {
      kind: "list";
      startLine: number;
      ordered?: boolean;
      start?: number;
      items: ListItem[];
    }
  | { kind: "paragraph"; startLine: number; text: string };

const FENCE_OPEN_RE = /^```([^\s`]*)\s*$/;
const FENCE_CLOSE_RE = /^```\s*$/;
const HEADING_RE = /^(#{1,6})\s+(.+?)\s*#*\s*$/;
const HR_RE = /^\s*(?:-{3,}|\*{3,}|_{3,})\s*$/;
const QUOTE_RE = /^\s*>\s?(.*)$/;
const BULLET_RE = /^\s*[-*+]\s+(.+)$/;
const ORDERED_RE = /^\s*(\d+)[.)]\s+(.+)$/;
const TASK_RE = /^\[([ xX])\]\s+(.*)$/;
const TABLE_SEP_RE = /^\s*\|?\s*:?-{3,}:?\s*(?:\|\s*:?-{3,}:?\s*)*\|?\s*$/;

interface ParsedBlock {
  readonly block: Block;
  readonly nextIdx: number;
}

function splitTableCells(line: string): string[] {
  const s = line
    .trim()
    .replace(/^\|/, "")
    .replace(/(?<!\\)\|$/, "");
  const cells: string[] = [];
  let cur = "";
  for (let i = 0; i < s.length; i += 1) {
    const ch = s[i] ?? "";
    if (ch === "\\" && s[i + 1] === "|") {
      cur += "|";
      i += 1;
    } else if (ch === "|") {
      cells.push(cur.trim());
      cur = "";
    } else {
      cur += ch;
    }
  }
  cells.push(cur.trim());
  return cells;
}

function isTableStart(lines: readonly string[], idx: number): boolean {
  const h = lines[idx] ?? "";
  const sep = lines[idx + 1] ?? "";
  if (!h.includes("|") || !sep.includes("-") || !TABLE_SEP_RE.test(sep)) {
    return false;
  }
  const cols = splitTableCells(h).length;
  return cols >= 2 && splitTableCells(sep).length === cols;
}

function parseAlign(cell: string): Align {
  const s = cell.trim();
  const l = s.startsWith(":");
  const r = s.endsWith(":");
  if (l && r) return "center";
  if (r) return "right";
  return l ? "left" : null;
}

/** Matches for the run of lines from `startIdx` that all fit `pattern`. */
function matchRun(
  lines: readonly string[],
  startIdx: number,
  pattern: RegExp,
): RegExpExecArray[] {
  const matches: RegExpExecArray[] = [];
  for (const line of lines.slice(startIdx)) {
    const match = pattern.exec(line);
    if (!match) break;
    matches.push(match);
  }
  return matches;
}

function parseCodeFence(
  lines: readonly string[],
  startLine: number,
  lang: string,
): ParsedBlock {
  const body = lines.slice(startLine + 1);
  const close = body.findIndex((line) => FENCE_CLOSE_RE.test(line));
  const code = close === -1 ? body : body.slice(0, close);
  return {
    block: { kind: "code", startLine, lang, content: code.join("\n") },
    nextIdx: startLine + code.length + 2,
  };
}

const isTableRow = (line: string): boolean =>
  line.includes("|") && !FENCE_OPEN_RE.test(line) && !HEADING_RE.test(line);

function parseTable(lines: readonly string[], startLine: number): ParsedBlock {
  const aligns = splitTableCells(lines[startLine + 1] ?? "").map(parseAlign);
  const toCells = (line: number): TableCell[] => {
    const texts = splitTableCells(lines[line] ?? "");
    return aligns.map((align, col) => ({
      id: `${line}:${col}`,
      text: texts[col] ?? "",
      align,
    }));
  };
  const rows: { line: number; cells: TableCell[] }[] = [];
  let nextIdx = startLine + 2;
  while (isTableRow(lines[nextIdx] ?? "")) {
    rows.push({ line: nextIdx, cells: toCells(nextIdx) });
    nextIdx += 1;
  }
  return {
    block: { kind: "table", startLine, headers: toCells(startLine), rows },
    nextIdx,
  };
}

function toBulletItem(text: string, line: number): ListItem {
  const task = TASK_RE.exec(text);
  return task
    ? { line, text: task[2] ?? "", checked: task[1]?.toLowerCase() === "x" }
    : { line, text };
}

function parseQuoteOrList(
  lines: readonly string[],
  startLine: number,
): ParsedBlock | null {
  const quoted = matchRun(lines, startLine, QUOTE_RE);
  if (quoted.length > 0) {
    const text = quoted.map((m) => m[1] ?? "").join("\n");
    return {
      block: { kind: "quote", startLine, text },
      nextIdx: startLine + quoted.length,
    };
  }
  const bullets = matchRun(lines, startLine, BULLET_RE);
  if (bullets.length > 0) {
    const items = bullets.map((m, i) =>
      toBulletItem(m[1] ?? "", startLine + i),
    );
    return {
      block: { kind: "list", startLine, items },
      nextIdx: startLine + bullets.length,
    };
  }
  const numbered = matchRun(lines, startLine, ORDERED_RE);
  if (numbered.length === 0) return null;
  return {
    block: {
      kind: "list",
      ordered: true,
      start: Number(numbered[0]?.[1]) || 1,
      startLine,
      items: numbered.map((m, i) => ({
        line: startLine + i,
        text: m[2] ?? "",
      })),
    },
    nextIdx: startLine + numbered.length,
  };
}

/** The block starting on this line, or null when it is paragraph text. */
function parseStructuredBlock(
  lines: readonly string[],
  startLine: number,
): ParsedBlock | null {
  const line = lines[startLine] ?? "";
  const fence = FENCE_OPEN_RE.exec(line);
  if (fence) return parseCodeFence(lines, startLine, fence[1] ?? "");
  if (isTableStart(lines, startLine)) return parseTable(lines, startLine);
  const heading = HEADING_RE.exec(line);
  if (heading) {
    const [, marks = "", text = ""] = heading;
    return {
      block: { kind: "heading", startLine, level: marks.length, text },
      nextIdx: startLine + 1,
    };
  }
  if (HR_RE.test(line)) {
    return { block: { kind: "hr", startLine }, nextIdx: startLine + 1 };
  }
  return parseQuoteOrList(lines, startLine);
}

export function parseMarkdownBlocks(text: string): Block[] {
  const lines = text.split("\n");
  const blocks: Block[] = [];
  let paragraph: { startLine: number; lines: string[] } | null = null;
  const flushParagraph = (): void => {
    if (!paragraph) return;
    const { startLine, lines: body } = paragraph;
    blocks.push({ kind: "paragraph", startLine, text: body.join("\n") });
    paragraph = null;
  };
  let idx = 0;
  while (idx < lines.length) {
    const line = lines[idx] ?? "";
    const parsed = parseStructuredBlock(lines, idx);
    if (parsed || !line.trim()) flushParagraph();
    if (parsed) {
      blocks.push(parsed.block);
      idx = parsed.nextIdx;
      continue;
    }
    if (line.trim()) {
      paragraph ??= { startLine: idx, lines: [] };
      paragraph.lines.push(line);
    }
    idx += 1;
  }
  flushParagraph();
  return blocks;
}
