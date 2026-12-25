/**
 * Lightweight GFM inline and block markdown renderer for overlay thread
 * messages, reply outcome cards, and review previews.
 */
import type { ReactElement, ReactNode } from "react";
import { useState } from "react";
import { Check, Copy } from "lucide-react";
import { useCopyFeedback } from "../components/OverlayControls.tsx";
import {
  parseMarkdownBlocks,
  type Block,
  type ListItem,
  type TableCell,
} from "./markdownBlocks.ts";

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
