/**
 * Single code or diff line renderer for CodeView.
 * Renders [data-code-line] rows with gutter annotation trigger, line number,
 * diff sign glyph, Shiki token spans, and whole-token word emphasis marks.
 */
import type { CSSProperties, ReactElement, ReactNode } from "react";
import { annotateElement } from "../hooks/useArtifactBridge.ts";
import type { CodeToken } from "../hooks/useShikiTokens.ts";

export interface CodeLineRowProps {
  file: string;
  lineNumber?: number;
  side?: "old" | "new";
  kind?: "ctx" | "add" | "del";
  text: string;
  tokens?: CodeToken[];
  emphasis?: { start: number; end: number };
}

export function tokenStyle(tok: CodeToken): CSSProperties | undefined {
  if (!tok.color && !tok.fontStyle) return undefined;
  return {
    color: tok.color,
    fontStyle:
      tok.fontStyle && (tok.fontStyle & 1) === 1 ? "italic" : undefined,
    fontWeight: tok.fontStyle && (tok.fontStyle & 2) === 2 ? 600 : undefined,
  };
}

export function sliceTokenForEmphasis(
  tok: CodeToken,
  start: number,
  mark: { start: number; end: number; cls: string },
): ReactNode {
  const end = start + tok.content.length;
  const hitStart = Math.max(start, mark.start);
  const hitEnd = Math.min(end, mark.end);
  const style = tokenStyle(tok);
  if (hitStart >= hitEnd) {
    return (
      <span key={`${start}:${tok.content}`} style={style}>
        {tok.content}
      </span>
    );
  }
  const before = tok.content.slice(0, hitStart - start);
  const mid = tok.content.slice(hitStart - start, hitEnd - start);
  const after = tok.content.slice(hitEnd - start);
  return (
    <span key={`${start}:${tok.content}`} style={style}>
      {before}
      <mark className={mark.cls}>{mid}</mark>
      {after}
    </span>
  );
}

export function renderTokenText(opts: {
  text: string;
  tokens?: CodeToken[];
  emphasis?: { start: number; end: number };
  kind?: "ctx" | "add" | "del";
}): ReactNode {
  const { text, tokens, emphasis, kind } = opts;
  let cls: string | null = null;
  if (kind === "add") cls = "pk-code-word-add";
  else if (kind === "del") cls = "pk-code-word-del";
  const mark = emphasis && cls ? { ...emphasis, cls } : null;

  if (!tokens || tokens.length === 0) {
    if (mark) {
      return (
        <>
          {text.slice(0, mark.start)}
          <mark className={mark.cls}>{text.slice(mark.start, mark.end)}</mark>
          {text.slice(mark.end)}
        </>
      );
    }
    return text || " ";
  }
  let offset = 0;
  return tokens.map((tok) => {
    const start = offset;
    offset += tok.content.length;
    if (mark) return sliceTokenForEmphasis(tok, start, mark);
    return (
      <span key={`${start}:${tok.content}`} style={tokenStyle(tok)}>
        {tok.content}
      </span>
    );
  });
}

export function signGlyph(kind?: "ctx" | "add" | "del"): string {
  if (kind === "add") return "+";
  if (kind === "del") return "−";
  return "";
}

export function CodeLineRow(props: CodeLineRowProps): ReactElement {
  const ln = props.lineNumber;
  const side = props.side ?? (props.kind === "del" ? "old" : "new");
  const escaped = props.file.replaceAll("\\", "\\\\").replaceAll('"', '\\"');
  const selector =
    ln === undefined
      ? `[data-code-file="${escaped}"]`
      : `[data-code-file="${escaped}"] [data-code-line="${ln}"][data-code-side="${side}"]`;
  const label = ln === undefined ? props.file : `${props.file}:${ln}`;

  return (
    <div
      className="pk-code-line"
      data-code-line={ln}
      data-code-side={ln === undefined ? undefined : side}
      data-diff={props.kind === "ctx" ? undefined : props.kind}
    >
      {ln === undefined ? (
        <span data-pair-ignore="true" aria-hidden="true" />
      ) : (
        <button
          type="button"
          className="pk-code-add-btn"
          data-pair-ignore="true"
          tabIndex={-1}
          aria-hidden="true"
          title={`Add note on ${label}`}
          onClick={() => annotateElement(selector, label)}
        >
          <svg
            width="11"
            height="11"
            viewBox="0 0 12 12"
            fill="none"
            aria-hidden="true"
          >
            <path
              d="M6 2.5v7M2.5 6h7"
              stroke="currentColor"
              strokeWidth="1.6"
              strokeLinecap="round"
            />
          </svg>
        </button>
      )}
      {ln === undefined ? (
        <span className="pk-code-ln" data-pair-ignore="true" />
      ) : (
        <button
          type="button"
          className="pk-code-ln"
          data-pair-ignore="true"
          aria-label={`Annotate ${label}`}
          title={`Add note on ${label}`}
          onClick={() => annotateElement(selector, label)}
        >
          {ln}
        </button>
      )}
      <span className="pk-code-sign" data-pair-ignore="true" aria-hidden="true">
        {signGlyph(props.kind)}
      </span>
      <span className="pk-code-text">
        {renderTokenText({
          text: props.text,
          tokens: props.tokens,
          emphasis: props.emphasis,
          kind: props.kind,
        })}
      </span>
    </div>
  );
}
