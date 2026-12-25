import { type ReactElement, type ReactNode, useState } from "react";
import { Check, Copy } from "lucide-react";
import { useCopyFeedback } from "../components/OverlayControls.tsx";

/**
 * Splits GFM text into the block kinds overlay messages render: code, tables,
 * headings, rules, quotes, lists, and paragraphs.
 */

type Align = "left" | "center" | "right" | null;
interface ListItem {
  line: number;
  text: string;
  checked?: boolean;
}
interface TableCell {
  id: string;
  text: string;
  align: Align;
}
type Block =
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

function parseMarkdownBlocks(text: string): Block[] {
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

const INLINE_MD_RE =
  /(`[^`\n]+`|\[[^\]\n]+\]\([^\s)\n]+\)|\*\*[^*\n]+\*\*|~~[^~\n]+~~|\*(?!\s)[^*\n]+(?<!\s)\*)/g;
const INLINE_CODE_RE = /(`[^`\n]+`)/g;
const LINK_RE = /^\[([^\]\n]+)\]\(([^\s)\n]+)\)$/;

export function isSafeLinkHref(raw: string): boolean {
  try {
    if (raw.startsWith("/")) {
      return (
        new URL(raw, "http://pair.invalid").origin === "http://pair.invalid"
      );
    }
    const { protocol } = new URL(raw);
    return protocol === "http:" || protocol === "https:";
  } catch {
    return false;
  }
}

function renderCodeSpans(text: string, prefix: string): ReactNode {
  if (!text.includes("`")) return text;
  let offset = 0;
  return text.split(INLINE_CODE_RE).map((part) => {
    const start = offset;
    offset += part.length;
    return part.startsWith("`") && part.endsWith("`") && part.length > 2 ? (
      <code key={`${prefix}:${start}`}>{part.slice(1, -1)}</code>
    ) : (
      part
    );
  });
}

function unwrap(part: string, delim: string): string | null {
  return part.length > delim.length * 2 &&
    part.startsWith(delim) &&
    part.endsWith(delim)
    ? part.slice(delim.length, -delim.length)
    : null;
}

function renderLinkToken(part: string, key: string): ReactNode {
  const m = LINK_RE.exec(part);
  if (!m?.[1] || !m[2] || !isSafeLinkHref(m[2])) return part;
  return (
    <a key={key} href={m[2]} target="_blank" rel="noopener noreferrer">
      {renderCodeSpans(m[1], key)}
    </a>
  );
}

function renderInlineToken(part: string, key: string): ReactNode {
  const code = unwrap(part, "`");
  if (code !== null) return <code key={key}>{code}</code>;
  if (part.startsWith("[") && part.endsWith(")")) {
    return renderLinkToken(part, key);
  }
  const bold = unwrap(part, "**");
  if (bold !== null) {
    return <strong key={key}>{renderCodeSpans(bold, key)}</strong>;
  }
  const strike = unwrap(part, "~~");
  if (strike !== null) {
    return <del key={key}>{renderCodeSpans(strike, key)}</del>;
  }
  const italic = unwrap(part, "*");
  return italic === null ? (
    part
  ) : (
    <em key={key}>{renderCodeSpans(italic, key)}</em>
  );
}

export function renderInlineMarkdown(text: string): ReactNode {
  if (!/[`*[~]/.test(text)) return text;
  let offset = 0;
  return text.split(INLINE_MD_RE).map((part) => {
    const start = offset;
    offset += part.length;
    return renderInlineToken(part, `${start}:${part}`);
  });
}

function selectAll(el: HTMLTextAreaElement | null): void {
  if (!el) return;
  el.focus({ preventScroll: true });
  el.select();
  el.setSelectionRange(0, el.value.length);
}

function MarkdownCodeBlock(props: {
  readonly lang: string;
  readonly content: string;
}): ReactElement {
  const { copied, copy } = useCopyFeedback();
  const [manualSelect, setManualSelect] = useState(false);
  let label = "Copy";
  if (manualSelect) label = "Done";
  else if (copied) label = "Copied";
  return (
    <div className="md-code-block" data-lang={props.lang || undefined}>
      {manualSelect ? (
        <textarea
          ref={selectAll}
          readOnly
          className="md-code-select ov-fg"
          aria-label="Selectable code"
          rows={Math.min(6, Math.max(2, props.content.split("\n").length + 1))}
          value={props.content}
          onFocus={(ev) => selectAll(ev.currentTarget)}
        />
      ) : (
        <pre className="md-pre" data-lang={props.lang || undefined}>
          <code>{props.content}</code>
        </pre>
      )}
      <button
        type="button"
        className="md-code-copy ov-inline ov-fg-2 ov-gap-4"
        data-copied={copied ? "true" : undefined}
        aria-label={label === "Copy" ? "Copy code" : label}
        onClick={() => {
          if (manualSelect) setManualSelect(false);
          else {
            void copy(props.content).then((ok) => !ok && setManualSelect(true));
          }
        }}
      >
        {copied ? (
          <Check size={12} aria-hidden="true" />
        ) : (
          <Copy size={12} aria-hidden="true" />
        )}
        <span>{label}</span>
      </button>
    </div>
  );
}

function renderListItem(item: ListItem): ReactElement {
  if (item.checked === undefined) {
    return <li key={`li:${item.line}`}>{renderInlineMarkdown(item.text)}</li>;
  }
  return (
    <li
      key={`li:${item.line}`}
      className="md-task-item ov-gap-6"
      data-checked={item.checked ? "true" : "false"}
    >
      <span className="md-task-box ov-glyph" aria-hidden="true">
        {item.checked ? <Check size={10} /> : null}
      </span>
      <span>{renderInlineMarkdown(item.text)}</span>
    </li>
  );
}

const renderCells = (Tag: "th" | "td", cells: readonly TableCell[]) =>
  cells.map((cell) => (
    <Tag
      key={cell.id}
      style={cell.align ? { textAlign: cell.align } : undefined}
    >
      {renderInlineMarkdown(cell.text)}
    </Tag>
  ));

function renderTableBlock(
  block: Extract<Block, { kind: "table" }>,
): ReactElement {
  return (
    <div key={`table:${block.startLine}`} className="md-table-wrap">
      <table className="md-table ov-num">
        <thead>
          <tr>{renderCells("th", block.headers)}</tr>
        </thead>
        <tbody>
          {block.rows.map((row) => (
            <tr key={`tr:${row.line}`}>{renderCells("td", row.cells)}</tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function renderHeading(
  startLine: number,
  level: number,
  text: string,
): ReactElement {
  let Tag: "h3" | "h4" | "h5" = "h5";
  if (level <= 2) Tag = "h3";
  else if (level === 3) Tag = "h4";
  return (
    <Tag
      key={`h:${startLine}`}
      className="md-h ov-fg"
      data-level={String(level)}
    >
      {renderInlineMarkdown(text)}
    </Tag>
  );
}

function renderBlock(block: Block): ReactElement {
  if (block.kind === "code") {
    return (
      <MarkdownCodeBlock
        key={`code:${block.startLine}:${block.lang}`}
        lang={block.lang}
        content={block.content}
      />
    );
  }
  if (block.kind === "table") return renderTableBlock(block);
  if (block.kind === "heading") {
    return renderHeading(block.startLine, block.level, block.text);
  }
  if (block.kind === "hr") {
    return <hr key={`hr:${block.startLine}`} className="md-hr" />;
  }
  if (block.kind === "quote") {
    return (
      <blockquote key={`q:${block.startLine}`} className="md-quote ov-fg-2">
        {renderInlineMarkdown(block.text)}
      </blockquote>
    );
  }
  if (block.kind === "list") {
    const items = block.items.map(renderListItem);
    const key = `list:${block.startLine}`;
    if (!block.ordered) {
      return (
        <ul key={key} className="md-list">
          {items}
        </ul>
      );
    }
    return (
      <ol
        key={key}
        className="md-list md-ol"
        start={block.start === 1 ? undefined : block.start}
      >
        {items}
      </ol>
    );
  }
  return (
    <p key={`p:${block.startLine}`} className="md-p">
      {renderInlineMarkdown(block.text)}
    </p>
  );
}

export function renderBlockMarkdown(text: string): ReactNode {
  const normalized = text.replaceAll("\r\n", "\n");
  const blocks = parseMarkdownBlocks(normalized);
  return blocks.every((block) => block.kind === "paragraph")
    ? renderInlineMarkdown(normalized)
    : blocks.map(renderBlock);
}
