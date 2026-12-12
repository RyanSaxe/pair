/**
 * Pure block-level markdown parser (fenced code blocks, unordered bullet
 * lists, and paragraphs) shared between the overlay renderer and unit tests.
 */

export type MarkdownBlock =
  | { kind: "code"; startLine: number; lang: string; content: string }
  | {
      kind: "list";
      startLine: number;
      items: Array<{ line: number; text: string }>;
    }
  | { kind: "paragraph"; startLine: number; text: string };

const FENCE_OPEN_RE = /^```([^\s`]*)\s*$/;
const FENCE_CLOSE_RE = /^```\s*$/;
const BULLET_RE = /^\s*[-*]\s+(.+)$/;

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

function consumeBulletList(
  lines: readonly string[],
  startIdx: number,
): { block: MarkdownBlock; nextIdx: number } {
  const items: Array<{ line: number; text: string }> = [];
  let idx = startIdx;
  while (idx < lines.length) {
    const match = BULLET_RE.exec(lines[idx] ?? "");
    if (!match?.[1]) break;
    items.push({ line: idx, text: match[1] });
    idx += 1;
  }
  return { block: { kind: "list", startLine: startIdx, items }, nextIdx: idx };
}

function consumeParagraph(
  lines: readonly string[],
  startIdx: number,
): { block: MarkdownBlock; nextIdx: number } {
  const paraLines: string[] = [];
  let idx = startIdx;
  while (idx < lines.length) {
    const line = lines[idx] ?? "";
    if (
      line.trim() === "" ||
      FENCE_OPEN_RE.test(line) ||
      BULLET_RE.test(line)
    ) {
      break;
    }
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
  return (
    normalized.includes("```") ||
    normalized.split("\n").some((line) => BULLET_RE.test(line))
  );
}

export function parseMarkdownBlocks(text: string): MarkdownBlock[] {
  const lines = text.replaceAll("\r\n", "\n").split("\n");
  const blocks: MarkdownBlock[] = [];
  let idx = 0;
  while (idx < lines.length) {
    const line = lines[idx] ?? "";
    if (line.trim() === "") {
      idx += 1;
      continue;
    }
    const fence = FENCE_OPEN_RE.exec(line);
    if (fence) {
      const parsed = consumeFencedBlock(lines, idx, fence[1] ?? "");
      blocks.push(parsed.block);
      idx = parsed.nextIdx;
      continue;
    }
    if (BULLET_RE.test(line)) {
      const parsed = consumeBulletList(lines, idx);
      blocks.push(parsed.block);
      idx = parsed.nextIdx;
      continue;
    }
    const parsed = consumeParagraph(lines, idx);
    blocks.push(parsed.block);
    idx = parsed.nextIdx;
  }
  return blocks;
}
