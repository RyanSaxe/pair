/**
 * Lightweight GFM inline and block markdown renderer for overlay thread
 * messages, reply outcome cards, and review previews.
 */
import type { ReactElement, ReactNode } from "react";
import { useState } from "react";
import { Check, Copy } from "lucide-react";
import { useCopyFeedback } from "../components/OverlayControls.tsx";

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

const INLINE_MD_RE =
  /(`[^`\n]+`|\[[^\]\n]+\]\([^\s)\n]+\)|\*\*[^*\n]+\*\*|~~[^~\n]+~~|\*(?!\s)[^*\n]+(?<!\s)\*)/g;
const INLINE_CODE_RE = /(`[^`\n]+`)/g;
const LINK_RE = /^\[([^\]\n]+)\]\(([^\s)\n]+)\)$/;
const FENCE_OPEN_RE = /^```([^\s`]*)\s*$/;
const FENCE_CLOSE_RE = /^```\s*$/;
const HEADING_RE = /^(#{1,6})\s+(.+?)\s*#*\s*$/;
const HR_RE = /^\s*(?:-{3,}|\*{3,}|_{3,})\s*$/;
const QUOTE_RE = /^\s*>\s?(.*)$/;
const BULLET_RE = /^\s*[-*+]\s+(.+)$/;
const ORDERED_RE = /^\s*(\d+)[.)]\s+(.+)$/;
const TASK_RE = /^\[([ xX])\]\s+(.*)$/;
const TABLE_SEP_RE = /^\s*\|?\s*:?-{3,}:?\s*(?:\|\s*:?-{3,}:?\s*)*\|?\s*$/;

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

function consumeWhile(
  lines: readonly string[],
  startIdx: number,
  step: (line: string, idx: number) => boolean,
): number {
  let idx = startIdx;
  while (idx < lines.length && step(lines[idx] ?? "", idx)) idx += 1;
  return idx;
}

function consumeTable(
  lines: readonly string[],
  startIdx: number,
): { block: Block; nextIdx: number } {
  const aligns = splitTableCells(lines[startIdx + 1] ?? "").map(parseAlign);
  const headers: TableCell[] = splitTableCells(lines[startIdx] ?? "").map(
    (text, col) => ({
      id: `h:${startIdx}:${col}`,
      text,
      align: aligns[col] ?? null,
    }),
  );
  const rows: { line: number; cells: TableCell[] }[] = [];
  const nextIdx = consumeWhile(lines, startIdx + 2, (line, idx) => {
    if (
      !line.trim() ||
      !line.includes("|") ||
      FENCE_OPEN_RE.test(line) ||
      HEADING_RE.test(line)
    ) {
      return false;
    }
    const raw = splitTableCells(line);
    rows.push({
      line: idx,
      cells: headers.map((h, col) => ({
        id: `c:${idx}:${col}`,
        text: raw[col] ?? "",
        align: h.align,
      })),
    });
    return true;
  });
  return {
    block: { kind: "table", startLine: startIdx, headers, rows },
    nextIdx,
  };
}

function consumeListOrQuote(
  lines: readonly string[],
  startIdx: number,
): { block: Block; nextIdx: number } | null {
  const first = lines[startIdx] ?? "";
  if (QUOTE_RE.test(first)) {
    const out: string[] = [];
    const nextIdx = consumeWhile(lines, startIdx, (line) => {
      const m = QUOTE_RE.exec(line);
      if (!m) return false;
      out.push(m[1] ?? "");
      return true;
    });
    return {
      block: { kind: "quote", startLine: startIdx, text: out.join("\n") },
      nextIdx,
    };
  }
  if (BULLET_RE.test(first)) {
    const items: ListItem[] = [];
    const nextIdx = consumeWhile(lines, startIdx, (line, idx) => {
      const m = BULLET_RE.exec(line);
      if (!m?.[1]) return false;
      const t = TASK_RE.exec(m[1]);
      items.push(
        t
          ? {
              line: idx,
              text: t[2] ?? "",
              checked: t[1]?.toLowerCase() === "x",
            }
          : { line: idx, text: m[1] },
      );
      return true;
    });
    return { block: { kind: "list", startLine: startIdx, items }, nextIdx };
  }
  if (ORDERED_RE.test(first)) {
    const items: ListItem[] = [];
    let start = 1;
    const nextIdx = consumeWhile(lines, startIdx, (line, idx) => {
      const m = ORDERED_RE.exec(line);
      if (!m?.[2]) return false;
      if (items.length === 0) {
        const n = Number.parseInt(m[1] ?? "1", 10);
        if (Number.isFinite(n) && n > 0) start = n;
      }
      items.push({ line: idx, text: m[2] });
      return true;
    });
    return {
      block: { kind: "list", ordered: true, start, startLine: startIdx, items },
      nextIdx,
    };
  }
  return null;
}

function isBlockStarter(lines: readonly string[], idx: number): boolean {
  const line = lines[idx] ?? "";
  return (
    !line.trim() ||
    FENCE_OPEN_RE.test(line) ||
    HEADING_RE.test(line) ||
    HR_RE.test(line) ||
    QUOTE_RE.test(line) ||
    BULLET_RE.test(line) ||
    ORDERED_RE.test(line) ||
    isTableStart(lines, idx)
  );
}

function consumeCodeFence(
  lines: readonly string[],
  idx: number,
  lang: string,
): { block: Block; nextIdx: number } {
  const code: string[] = [];
  let nextIdx = idx + 1;
  while (nextIdx < lines.length) {
    const cur = lines[nextIdx] ?? "";
    nextIdx += 1;
    if (FENCE_CLOSE_RE.test(cur)) break;
    code.push(cur);
  }
  return {
    block: { kind: "code", startLine: idx, lang, content: code.join("\n") },
    nextIdx,
  };
}

function parseNextBlock(
  lines: readonly string[],
  idx: number,
): { block: Block; nextIdx: number } {
  const line = lines[idx] ?? "";
  const fence = FENCE_OPEN_RE.exec(line);
  if (fence) return consumeCodeFence(lines, idx, fence[1] ?? "");
  if (isTableStart(lines, idx)) return consumeTable(lines, idx);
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
  const structured = consumeListOrQuote(lines, idx);
  if (structured) return structured;
  const para: string[] = [];
  const nextIdx = consumeWhile(lines, idx, (cur, curIdx) => {
    if ((curIdx > idx && isBlockStarter(lines, curIdx)) || !cur.trim()) {
      return false;
    }
    para.push(cur);
    return true;
  });
  return {
    block: { kind: "paragraph", startLine: idx, text: para.join("\n") },
    nextIdx,
  };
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
          className="md-code-select"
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
        className="md-code-copy"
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
      className="md-task-item"
      data-checked={item.checked ? "true" : "false"}
    >
      <span className="md-task-box" aria-hidden="true">
        {item.checked ? <Check size={10} /> : null}
      </span>
      <span>{renderInlineMarkdown(item.text)}</span>
    </li>
  );
}

function renderTableBlock(
  block: Extract<Block, { kind: "table" }>,
): ReactElement {
  return (
    <div key={`table:${block.startLine}`} className="md-table-wrap">
      <table className="md-table">
        <thead>
          <tr>
            {block.headers.map((cell) => (
              <th
                key={cell.id}
                style={cell.align ? { textAlign: cell.align } : undefined}
              >
                {renderInlineMarkdown(cell.text)}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {block.rows.map((row) => (
            <tr key={`tr:${row.line}`}>
              {row.cells.map((cell) => (
                <td
                  key={cell.id}
                  style={cell.align ? { textAlign: cell.align } : undefined}
                >
                  {renderInlineMarkdown(cell.text)}
                </td>
              ))}
            </tr>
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
    <Tag key={`h:${startLine}`} className="md-h" data-level={String(level)}>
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
      <blockquote key={`q:${block.startLine}`} className="md-quote">
        {renderInlineMarkdown(block.text)}
      </blockquote>
    );
  }
  if (block.kind === "list") {
    return block.ordered ? (
      <ol
        key={`ol:${block.startLine}`}
        className="md-list md-ol"
        start={block.start && block.start !== 1 ? block.start : undefined}
      >
        {block.items.map(renderListItem)}
      </ol>
    ) : (
      <ul key={`ul:${block.startLine}`} className="md-list">
        {block.items.map(renderListItem)}
      </ul>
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
  const lines = normalized.split("\n");
  const hasBlock =
    normalized.includes("```") ||
    lines.some(
      (l, i) =>
        BULLET_RE.test(l) ||
        ORDERED_RE.test(l) ||
        HEADING_RE.test(l) ||
        QUOTE_RE.test(l) ||
        HR_RE.test(l) ||
        isTableStart(lines, i),
    );
  if (!hasBlock) return renderInlineMarkdown(normalized);
  const blocks: Block[] = [];
  let idx = 0;
  while (idx < lines.length) {
    if (!(lines[idx] ?? "").trim()) {
      idx += 1;
      continue;
    }
    const parsed = parseNextBlock(lines, idx);
    blocks.push(parsed.block);
    idx = parsed.nextIdx;
  }
  return blocks.map(renderBlock);
}
