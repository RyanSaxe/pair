import { Fragment, type ReactElement, type ReactNode, useState } from "react";
import { Lexer, type Token, type Tokens } from "marked";
import { Check, Copy } from "lucide-react";
import { useCopyFeedback } from "../components/OverlayControls.tsx";

const GFM_LEXER_OPTS = { gfm: true, breaks: false } as const;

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
      <div className="md-code-hd ov-split ov-gap-8">
        <span className="md-code-lang ov-truncate ov-fg-3">
          {props.lang || "code"}
        </span>
        <button
          type="button"
          className="md-code-copy ov-inline ov-fg-2 ov-gap-4 ov-fixed"
          data-copied={copied ? "true" : undefined}
          aria-label={label === "Copy" ? "Copy code" : label}
          onClick={() => {
            if (manualSelect) setManualSelect(false);
            else {
              void copy(props.content).then(
                (ok) => !ok && setManualSelect(true),
              );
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
    </div>
  );
}

function isTokenRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function readString(token: Token, key: string): string {
  if (!isTokenRecord(token)) return "";
  const val: unknown = Reflect.get(token, key);
  return typeof val === "string" ? val : "";
}

function readTokens(token: Token): readonly Token[] | undefined {
  if (!isTokenRecord(token)) return undefined;
  const val: unknown = Reflect.get(token, "tokens");
  return Array.isArray(val) ? val : undefined;
}

function renderLinkToken(token: Token, key: string): ReactNode {
  const href = readString(token, "href");
  if (!href || !isSafeLinkHref(href)) return token.raw;
  const nested = readTokens(token);
  const label =
    nested && nested.length > 0
      ? renderInlineTokens(nested, key)
      : readString(token, "text") || href;
  return (
    <a key={key} href={href} target="_blank" rel="noopener noreferrer">
      {label}
    </a>
  );
}

function renderTextToken(token: Token, key: string): ReactNode {
  const nested = readTokens(token);
  if (nested && nested.length > 0) {
    return <Fragment key={key}>{renderInlineTokens(nested, key)}</Fragment>;
  }
  return readString(token, "text") || token.raw;
}

function renderWrappedInline(token: Token, key: string): ReactNode {
  const inner =
    renderInlineTokens(readTokens(token), key) ?? readString(token, "text");
  if (token.type === "strong") return <strong key={key}>{inner}</strong>;
  if (token.type === "em") return <em key={key}>{inner}</em>;
  if (token.type === "del") return <del key={key}>{inner}</del>;
  return null;
}

function renderInlineToken(token: Token, key: string): ReactNode {
  const wrapped = renderWrappedInline(token, key);
  if (wrapped !== null) return wrapped;
  switch (token.type) {
    case "codespan":
      return <code key={key}>{readString(token, "text")}</code>;
    case "link":
      return renderLinkToken(token, key);
    case "br":
      return <br key={key} />;
    case "escape":
      return readString(token, "text");
    case "text":
      return renderTextToken(token, key);
    default:
      return token.raw;
  }
}

function renderInlineTokens(
  tokens: readonly Token[] | undefined,
  prefix: string,
): ReactNode {
  if (!tokens || tokens.length === 0) return null;
  let offset = 0;
  return tokens.map((tok) => {
    const start = offset;
    offset += Math.max(1, tok.raw.length);
    return renderInlineToken(tok, `${prefix}:${start}:${tok.type}`);
  });
}

export function renderInlineMarkdown(text: string): ReactNode {
  const tokens = Lexer.lexInline(text, GFM_LEXER_OPTS);
  if (
    tokens.length === 1 &&
    tokens[0]?.type === "text" &&
    !readTokens(tokens[0])
  ) {
    return readString(tokens[0], "text") || text;
  }
  return renderInlineTokens(tokens, "in");
}

function renderHeading(token: Token, key: string): ReactElement {
  const depthVal: unknown = isTokenRecord(token)
    ? Reflect.get(token, "depth")
    : 3;
  const depth = typeof depthVal === "number" ? depthVal : 3;
  let Tag: "h3" | "h4" | "h5" = "h5";
  if (depth <= 2) Tag = "h3";
  else if (depth === 3) Tag = "h4";
  return (
    <Tag key={key} className="md-h ov-fg" data-level={String(depth)}>
      {renderInlineTokens(readTokens(token), key) ?? readString(token, "text")}
    </Tag>
  );
}

function renderTableCells(
  Tag: "th" | "td",
  cells: readonly Tokens.TableCell[],
  prefix: string,
): ReactElement[] {
  let offset = 0;
  return cells.map((cell) => {
    const cellKey = `${prefix}:${offset}:${cell.text.slice(0, 12)}`;
    offset += Math.max(1, cell.text.length + 1);
    return (
      <Tag
        key={cellKey}
        style={cell.align ? { textAlign: cell.align } : undefined}
      >
        {renderInlineTokens(cell.tokens, cellKey)}
      </Tag>
    );
  });
}

function isTableToken(token: Token): token is Tokens.Table {
  return (
    token.type === "table" &&
    isTokenRecord(token) &&
    Array.isArray(Reflect.get(token, "header")) &&
    Array.isArray(Reflect.get(token, "rows"))
  );
}

function renderTableBlock(token: Tokens.Table, key: string): ReactElement {
  let rowOffset = 0;
  return (
    <div key={key} className="md-table-wrap">
      <table className="md-table ov-num">
        <thead>
          <tr>{renderTableCells("th", token.header, `${key}:h`)}</tr>
        </thead>
        <tbody>
          {token.rows.map((row) => {
            const rowKey = `${key}:r:${rowOffset}`;
            rowOffset +=
              row.reduce((sum, cell) => sum + cell.text.length + 1, 0) + 1;
            return <tr key={rowKey}>{renderTableCells("td", row, rowKey)}</tr>;
          })}
        </tbody>
      </table>
    </div>
  );
}

function renderListItemBody(tokens: readonly Token[], key: string): ReactNode {
  const visible = tokens.filter(
    (t) => t.type !== "checkbox" && t.type !== "space",
  );
  if (visible.length === 1 && visible[0]?.type === "text") {
    return renderTextToken(visible[0], `${key}:t`);
  }
  let offset = 0;
  return visible.map((child) => {
    const childKey = `${key}:${offset}:${child.type}`;
    offset += Math.max(1, child.raw.length);
    return child.type === "text" ? (
      <span key={childKey}>{renderTextToken(child, childKey)}</span>
    ) : (
      renderBlockToken(child, childKey)
    );
  });
}

function renderListItem(item: Tokens.ListItem, key: string): ReactElement {
  const body = renderListItemBody(item.tokens, key);
  if (!item.task) return <li key={key}>{body}</li>;
  return (
    <li
      key={key}
      className="md-task-item ov-gap-6"
      data-checked={item.checked ? "true" : "false"}
    >
      <span className="md-task-box ov-glyph" aria-hidden="true">
        {item.checked ? <Check size={10} /> : null}
      </span>
      <span>{body}</span>
    </li>
  );
}

function isListToken(token: Token): token is Tokens.List {
  return (
    token.type === "list" &&
    isTokenRecord(token) &&
    Array.isArray(Reflect.get(token, "items"))
  );
}

function renderListBlock(token: Tokens.List, key: string): ReactElement {
  let offset = 0;
  const items = token.items.map((item) => {
    const itemKey = `${key}:i:${offset}`;
    offset += Math.max(1, item.raw.length);
    return renderListItem(item, itemKey);
  });
  if (!token.ordered) {
    return (
      <ul key={key} className="md-list">
        {items}
      </ul>
    );
  }
  const start =
    typeof token.start === "number" && token.start !== 1
      ? token.start
      : undefined;
  return (
    <ol key={key} className="md-list md-ol" start={start}>
      {items}
    </ol>
  );
}

function renderContainerBlock(token: Token, key: string): ReactNode {
  if (isTableToken(token)) return renderTableBlock(token, key);
  if (isListToken(token)) return renderListBlock(token, key);
  if (token.type === "blockquote") {
    return (
      <blockquote key={key} className="md-quote ov-fg-2">
        {renderBlockTokens(readTokens(token), key)}
      </blockquote>
    );
  }
  return null;
}

function renderBlockToken(token: Token, key: string): ReactNode {
  if (token.type === "space" || token.type === "def") return null;
  const container = renderContainerBlock(token, key);
  if (container !== null) return container;
  if (token.type === "code") {
    return (
      <MarkdownCodeBlock
        key={key}
        lang={readString(token, "lang")}
        content={readString(token, "text")}
      />
    );
  }
  if (token.type === "heading") return renderHeading(token, key);
  if (token.type === "hr") return <hr key={key} className="md-hr" />;
  const content =
    token.type === "paragraph"
      ? (renderInlineTokens(readTokens(token), key) ??
        readString(token, "text"))
      : token.raw;
  return (
    <p key={key} className="md-p">
      {content}
    </p>
  );
}

function renderBlockTokens(
  tokens: readonly Token[] | undefined,
  prefix: string,
): ReactNode {
  if (!tokens || tokens.length === 0) return null;
  let offset = 0;
  return tokens.map((tok) => {
    const start = offset;
    offset += Math.max(1, tok.raw.length);
    return renderBlockToken(tok, `${prefix}:${start}:${tok.type}`);
  });
}

export function renderBlockMarkdown(text: string): ReactNode {
  const normalized = text.replaceAll("\r\n", "\n");
  const tokens = Lexer.lex(normalized, GFM_LEXER_OPTS);
  const meaningful = tokens.filter((t) => t.type !== "space");
  if (
    meaningful.length === 1 &&
    meaningful[0]?.type === "paragraph" &&
    !normalized.includes("\n\n")
  ) {
    return renderInlineTokens(readTokens(meaningful[0]), "p0");
  }
  return renderBlockTokens(tokens, "md");
}
