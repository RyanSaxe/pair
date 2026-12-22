/**
 * Pure block-level GitHub Flavored Markdown parser (fenced code blocks, GFM
 * pipe tables, headings, blockquotes, horizontal rules, ordered/unordered/task
 * lists, and paragraphs) shared between the overlay renderer and unit tests.
 */

export type MarkdownTableAlign = "left" | "center" | "right" | null;

export interface MarkdownListItem {
  readonly line: number;
  readonly text: string;
  readonly checked?: boolean;
}

export interface MarkdownTableCell {
  readonly id: string;
  readonly text: string;
  readonly align: MarkdownTableAlign;
}

export interface MarkdownTableRow {
  readonly line: number;
  readonly cells: MarkdownTableCell[];
}

export type MarkdownBlock =
  | { kind: "code"; startLine: number; lang: string; content: string }
  | { kind: "heading"; startLine: number; level: number; text: string }
  | { kind: "hr"; startLine: number }
  | { kind: "quote"; startLine: number; text: string }
  | {
      kind: "table";
      startLine: number;
      headers: MarkdownTableCell[];
      rows: MarkdownTableRow[];
    }
  | {
      kind: "list";
      startLine: number;
      ordered?: boolean;
      start?: number;
      items: MarkdownListItem[];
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

function splitTableCells(line: string): string[] {
  const trimmed = line.trim();
  const stripped = trimmed.replace(/^\|/, "").replace(/(?<!\\)\|$/, "");
  const cells: string[] = [];
  let current = "";
  for (let i = 0; i < stripped.length; i += 1) {
    const ch = stripped[i] ?? "";
    if (ch === "\\" && stripped[i + 1] === "|") {
      current += "|";
      i += 1;
    } else if (ch === "|") {
      cells.push(current.trim());
      current = "";
    } else {
      current += ch;
    }
  }
  cells.push(current.trim());
  return cells;
}

function parseTableAlign(cell: string): MarkdownTableAlign {
  const s = cell.trim();
  const left = s.startsWith(":");
  const right = s.endsWith(":");
  if (left && right) return "center";
  if (right) return "right";
  if (left) return "left";
  return null;
}

function isTableStart(lines: readonly string[], idx: number): boolean {
  const header = lines[idx] ?? "";
  const sep = lines[idx + 1] ?? "";
  if (!header.includes("|") || !sep.includes("-")) return false;
  if (!TABLE_SEP_RE.test(sep)) return false;
  const headerCells = splitTableCells(header);
  const sepCells = splitTableCells(sep);
  return headerCells.length >= 2 && sepCells.length === headerCells.length;
}

function consumeFencedBlock(
  lines: readonly string[],
  startIdx: number,
  lang: string,
): { block: MarkdownBlock; nextIdx: number } {
  const codeLines: string[] = [];
  let idx = startIdx + 1;
  while (idx < lines.length) {
    const line = lines[idx] ?? "";
    if (FENCE_CLOSE_RE.test(line)) {
      idx += 1;
      break;
    }
    codeLines.push(line);
    idx += 1;
  }
  return {
    block: {
      kind: "code",
      startLine: startIdx,
      lang,
      content: codeLines.join("\n"),
    },
    nextIdx: idx,
  };
}

function consumeTable(
  lines: readonly string[],
  startIdx: number,
): { block: MarkdownBlock; nextIdx: number } {
  const rawHeaders = splitTableCells(lines[startIdx] ?? "");
  const aligns = splitTableCells(lines[startIdx + 1] ?? "").map(
    parseTableAlign,
  );
  const headers: MarkdownTableCell[] = rawHeaders.map((text, col) => ({
    id: `h:${startIdx}:${col}`,
    text,
    align: aligns[col] ?? null,
  }));
  const rows: MarkdownTableRow[] = [];
  let idx = startIdx + 2;
  while (idx < lines.length) {
    const line = lines[idx] ?? "";
    if (line.trim() === "" || !line.includes("|")) break;
    if (FENCE_OPEN_RE.test(line) || HEADING_RE.test(line)) break;
    const raw = splitTableCells(line);
    const cells: MarkdownTableCell[] = headers.map((h, col) => ({
      id: `c:${idx}:${col}`,
      text: raw[col] ?? "",
      align: h.align,
    }));
    rows.push({ line: idx, cells });
    idx += 1;
  }
  return {
    block: { kind: "table", startLine: startIdx, headers, rows },
    nextIdx: idx,
  };
}

function consumeQuote(
  lines: readonly string[],
  startIdx: number,
): { block: MarkdownBlock; nextIdx: number } {
  const quoteLines: string[] = [];
  let idx = startIdx;
  while (idx < lines.length) {
    const match = QUOTE_RE.exec(lines[idx] ?? "");
    if (!match) break;
    quoteLines.push(match[1] ?? "");
    idx += 1;
  }
  return {
    block: { kind: "quote", startLine: startIdx, text: quoteLines.join("\n") },
    nextIdx: idx,
  };
}

function parseListItem(line: number, rawText: string): MarkdownListItem {
  const task = TASK_RE.exec(rawText);
  if (task) {
    return {
      line,
      text: task[2] ?? "",
      checked: task[1]?.toLowerCase() === "x",
    };
  }
  return { line, text: rawText };
}

function consumeBulletList(
  lines: readonly string[],
  startIdx: number,
): { block: MarkdownBlock; nextIdx: number } {
  const items: MarkdownListItem[] = [];
  let idx = startIdx;
  while (idx < lines.length) {
    const match = BULLET_RE.exec(lines[idx] ?? "");
    if (!match?.[1]) break;
    items.push(parseListItem(idx, match[1]));
    idx += 1;
  }
  return { block: { kind: "list", startLine: startIdx, items }, nextIdx: idx };
}

function consumeOrderedList(
  lines: readonly string[],
  startIdx: number,
): { block: MarkdownBlock; nextIdx: number } {
  const items: MarkdownListItem[] = [];
  let idx = startIdx;
  let start = 1;
  while (idx < lines.length) {
    const match = ORDERED_RE.exec(lines[idx] ?? "");
    if (!match?.[2]) break;
    if (items.length === 0) {
      const parsedNum = Number.parseInt(match[1] ?? "1", 10);
      if (Number.isFinite(parsedNum) && parsedNum > 0) start = parsedNum;
    }
    items.push({ line: idx, text: match[2] });
    idx += 1;
  }
  return {
    block: { kind: "list", ordered: true, start, startLine: startIdx, items },
    nextIdx: idx,
  };
}

function isBlockStarter(lines: readonly string[], idx: number): boolean {
  const line = lines[idx] ?? "";
  return (
    line.trim() === "" ||
    FENCE_OPEN_RE.test(line) ||
    HEADING_RE.test(line) ||
    HR_RE.test(line) ||
    QUOTE_RE.test(line) ||
    BULLET_RE.test(line) ||
    ORDERED_RE.test(line) ||
    isTableStart(lines, idx)
  );
}

function consumeParagraph(
  lines: readonly string[],
  startIdx: number,
): { block: MarkdownBlock; nextIdx: number } {
  const paraLines: string[] = [];
  let idx = startIdx;
  while (idx < lines.length) {
    if (idx > startIdx && isBlockStarter(lines, idx)) break;
    const line = lines[idx] ?? "";
    if (line.trim() === "") break;
    paraLines.push(line);
    idx += 1;
  }
  return {
    block: {
      kind: "paragraph",
      startLine: startIdx,
      text: paraLines.join("\n"),
    },
    nextIdx: idx,
  };
}

export function hasBlockMarkdownSyntax(text: string): boolean {
  const normalized = text.replaceAll("\r\n", "\n");
  if (normalized.includes("```")) return true;
  const lines = normalized.split("\n");
  return lines.some(
    (line, idx) =>
      BULLET_RE.test(line) ||
      ORDERED_RE.test(line) ||
      HEADING_RE.test(line) ||
      QUOTE_RE.test(line) ||
      HR_RE.test(line) ||
      isTableStart(lines, idx),
  );
}

function tryParseSingleLineBlock(
  line: string,
  idx: number,
): { block: MarkdownBlock; nextIdx: number } | null {
  const heading = HEADING_RE.exec(line);
  if (heading?.[1] && heading[2]) {
    return {
      block: {
        kind: "heading",
        startLine: idx,
        level: heading[1].length,
        text: heading[2],
      },
      nextIdx: idx + 1,
    };
  }
  if (HR_RE.test(line)) {
    return { block: { kind: "hr", startLine: idx }, nextIdx: idx + 1 };
  }
  return null;
}

function parseNextBlock(
  lines: readonly string[],
  idx: number,
): { block: MarkdownBlock; nextIdx: number } {
  const line = lines[idx] ?? "";
  const fence = FENCE_OPEN_RE.exec(line);
  if (fence) return consumeFencedBlock(lines, idx, fence[1] ?? "");
  if (isTableStart(lines, idx)) return consumeTable(lines, idx);
  const single = tryParseSingleLineBlock(line, idx);
  if (single) return single;
  if (QUOTE_RE.test(line)) return consumeQuote(lines, idx);
  if (BULLET_RE.test(line)) return consumeBulletList(lines, idx);
  if (ORDERED_RE.test(line)) return consumeOrderedList(lines, idx);
  return consumeParagraph(lines, idx);
}

export function parseMarkdownBlocks(text: string): MarkdownBlock[] {
  const lines = text.replaceAll("\r\n", "\n").split("\n");
  const blocks: MarkdownBlock[] = [];
  let idx = 0;
  while (idx < lines.length) {
    if ((lines[idx] ?? "").trim() === "") {
      idx += 1;
      continue;
    }
    const parsed = parseNextBlock(lines, idx);
    blocks.push(parsed.block);
    idx = parsed.nextIdx;
  }
  return blocks;
}
