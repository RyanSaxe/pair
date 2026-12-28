/**
 * Unified Code, Unified Diff, and Split Diff viewer for @/ui.
 */
import type { CSSProperties, ReactElement, ReactNode } from "react";
import { useState } from "react";
import {
  computeLineDiff,
  pairSplitRows,
  trimSingleTrailingNewline,
  type DiffRow,
} from "../diff.ts";
import { annotateElement } from "../hooks/useArtifactBridge.ts";
import { useCompactMedia } from "../hooks/useCompactMedia.ts";
import { useShikiTokens, type CodeToken } from "../hooks/useShikiTokens.ts";
import { CopyButton, cx, Icon } from "./shared.tsx";

export type CodeViewMode = "code" | "unified" | "split";

export interface CodeViewProps {
  id?: string;
  file?: string;
  title?: string;
  language?: string;
  code?: string;
  before?: string;
  after?: string;
  mode?: CodeViewMode;
  startLine?: number;
  className?: string;
  style?: CSSProperties;
}

const VIEW_MODES: ReadonlyArray<{ id: CodeViewMode; label: string }> = [
  { id: "code", label: "Code" },
  { id: "unified", label: "Unified" },
  { id: "split", label: "Split" },
];
const DIFF_VARS: ReadonlyArray<readonly [string, string]> = [
  ["addBg", "--pk-diff-add-bg"],
  ["addWord", "--pk-diff-add-word"],
  ["delBg", "--pk-diff-del-bg"],
  ["delWord", "--pk-diff-del-word"],
];
const WORD_CLASS = {
  add: "pk-code-word-add",
  del: "pk-code-word-del",
  ctx: "",
} as const;
const DIFF_SIGN = { add: "+", del: "−", ctx: "" } as const;

function tokenStyle(tok: CodeToken): CSSProperties | undefined {
  if (!tok.color && !tok.fontStyle) return undefined;
  return {
    color: tok.color,
    fontStyle:
      tok.fontStyle && (tok.fontStyle & 1) === 1 ? "italic" : undefined,
    fontWeight: tok.fontStyle && (tok.fontStyle & 2) === 2 ? 600 : undefined,
  };
}

function renderTokens(
  text: string,
  tokens: CodeToken[] | undefined,
  mark: { start: number; end: number; cls: string } | null,
): ReactNode {
  if (!tokens?.length) {
    if (!mark) return text || " ";
    return (
      <>
        {text.slice(0, mark.start)}
        <mark className={mark.cls}>{text.slice(mark.start, mark.end)}</mark>
        {text.slice(mark.end)}
      </>
    );
  }
  let offset = 0;
  return tokens.map((tok) => {
    const start = offset;
    offset += tok.content.length;
    const hitStart = mark ? Math.max(start, mark.start) : 0;
    const hitEnd = mark ? Math.min(offset, mark.end) : 0;
    return (
      <span key={`${start}:${tok.content}`} style={tokenStyle(tok)}>
        {mark && hitStart < hitEnd ? (
          <>
            {tok.content.slice(0, hitStart - start)}
            <mark className={mark.cls}>
              {tok.content.slice(hitStart - start, hitEnd - start)}
            </mark>
            {tok.content.slice(hitEnd - start)}
          </>
        ) : (
          tok.content
        )}
      </span>
    );
  });
}

function CodeLineRow(props: {
  file: string;
  ln?: number;
  side?: "old" | "new";
  kind?: "ctx" | "add" | "del";
  text: string;
  tokens?: CodeToken[];
  emphasis?: { start: number; end: number };
}): ReactElement {
  const { ln, file, kind } = props;
  const side = props.side ?? (kind === "del" ? "old" : "new");
  const escaped = file.replaceAll("\\", "\\\\").replaceAll('"', '\\"');
  const onAnnotate = () =>
    annotateElement(
      `[data-code-file="${escaped}"] [data-code-line="${ln}"][data-code-side="${side}"]`,
      `${file}:${ln}`,
    );
  const cls = kind ? WORD_CLASS[kind] : "";
  const mark = props.emphasis && cls ? { ...props.emphasis, cls } : null;

  return (
    <div
      className="pk-code-line"
      data-code-line={ln}
      data-code-side={ln === undefined ? undefined : side}
      data-diff={kind === "ctx" ? undefined : kind}
    >
      {ln === undefined ? (
        <>
          <span data-pair-ignore="true" aria-hidden="true" />
          <span className="pk-code-ln" data-pair-ignore="true" />
        </>
      ) : (
        <>
          <button
            type="button"
            className="pk-code-add-btn"
            data-pair-ignore="true"
            tabIndex={-1}
            aria-hidden="true"
            title={`Add note on ${file}:${ln}`}
            onClick={onAnnotate}
          >
            <Icon name="plus" />
          </button>
          <button
            type="button"
            className="pk-code-ln"
            data-pair-ignore="true"
            aria-label={`Annotate ${file}:${ln}`}
            title={`Add note on ${file}:${ln}`}
            onClick={onAnnotate}
          >
            {ln}
          </button>
        </>
      )}
      <span className="pk-code-sign" data-pair-ignore="true" aria-hidden="true">
        {kind ? DIFF_SIGN[kind] : ""}
      </span>
      <span className="pk-code-text">
        {renderTokens(props.text, props.tokens, mark)}
      </span>
    </div>
  );
}

interface BodyCtx {
  file: string;
  rows: DiffRow[];
  startLine: number;
  beforeTokens: CodeToken[][] | null;
  afterTokens: CodeToken[][] | null;
  afterCode: string;
  wrap: boolean;
}

function splitLineEl(
  ctx: BodyCtx,
  row: DiffRow | undefined,
  side: "old" | "new",
): ReactElement {
  if (!row) return <CodeLineRow file={ctx.file} side={side} text="" />;
  const raw = side === "old" ? row.oldLine : row.newLine;
  const tokens = side === "old" ? ctx.beforeTokens : ctx.afterTokens;
  return (
    <CodeLineRow
      file={ctx.file}
      ln={raw === undefined ? undefined : raw + ctx.startLine - 1}
      side={side}
      kind={row.kind}
      text={row.text}
      tokens={raw === undefined ? undefined : tokens?.[raw - 1]}
      emphasis={row.emphasis}
    />
  );
}

function renderSplit(ctx: BodyCtx): ReactElement {
  const pairs = pairSplitRows(ctx.rows);
  if (!ctx.wrap) {
    return (
      <div className="pk-split-panes">
        {(["old", "new"] as const).map((side) => (
          <div key={side} className="pk-split-pane">
            <div className="pk-code-lines">
              {pairs.map((p) => (
                <div
                  key={`${side}-${p.left?.oldLine ?? "x"}-${p.right?.newLine ?? "x"}`}
                  style={{ display: "contents" }}
                >
                  {splitLineEl(ctx, side === "old" ? p.left : p.right, side)}
                </div>
              ))}
            </div>
          </div>
        ))}
      </div>
    );
  }
  return (
    <div className="pk-split pk-code-scroll">
      {pairs.map((p) => (
        <div
          key={`p-${p.left?.oldLine ?? "x"}-${p.right?.newLine ?? "x"}`}
          className="pk-split-row"
        >
          <div className="pk-split-cell">{splitLineEl(ctx, p.left, "old")}</div>
          <div className="pk-split-cell">
            {splitLineEl(ctx, p.right, "new")}
          </div>
        </div>
      ))}
    </div>
  );
}

function renderBody(
  ctx: BodyCtx,
  isDiff: boolean,
  mode: CodeViewMode,
): ReactElement {
  if (!isDiff || mode === "code") {
    return (
      <div className="pk-code-scroll">
        <div className="pk-code-lines">
          {ctx.afterCode.split("\n").map((text, offset) => (
            <CodeLineRow
              key={`c-${ctx.startLine + offset}`}
              file={ctx.file}
              ln={ctx.startLine + offset}
              text={text}
              tokens={ctx.afterTokens?.[offset]}
            />
          ))}
        </div>
      </div>
    );
  }
  if (mode === "split") return renderSplit(ctx);
  const offset = ctx.startLine - 1;
  return (
    <div className="pk-code-scroll">
      <div className="pk-code-lines">
        {ctx.rows.map((row) => {
          const raw = row.newLine ?? row.oldLine;
          const tok =
            row.kind === "del"
              ? ctx.beforeTokens?.[Math.max(0, (row.oldLine ?? 1) - 1)]
              : ctx.afterTokens?.[Math.max(0, (row.newLine ?? 1) - 1)];
          return (
            <CodeLineRow
              key={`u-${row.kind}-${row.oldLine ?? 0}-${row.newLine ?? 0}`}
              file={ctx.file}
              ln={raw === undefined ? undefined : raw + offset}
              kind={row.kind}
              text={row.text}
              tokens={tok}
              emphasis={row.emphasis}
            />
          );
        })}
      </div>
    </div>
  );
}

function CodeHeader(props: {
  file: string;
  isDiff: boolean;
  isNarrow: boolean;
  rows: readonly DiffRow[];
  mode: CodeViewMode;
  wrap: boolean;
  afterCode: string;
  onMode: (m: CodeViewMode) => void;
  onWrap: () => void;
}): ReactElement {
  const slash = props.file.lastIndexOf("/");
  const dir = slash < 0 ? "" : props.file.slice(0, slash + 1);
  const base = slash < 0 ? props.file : props.file.slice(slash + 1);
  const modes = props.isNarrow
    ? VIEW_MODES.filter((m) => m.id !== "split")
    : VIEW_MODES;
  return (
    <div className="pk-code-head">
      <span className="pk-code-file" title={props.file}>
        <span className="pk-code-path">
          {dir && (
            <span className="pk-code-dir">
              <bdi>{dir}</bdi>
            </span>
          )}
          <span className="pk-code-base">{base}</span>
        </span>
        {props.isDiff && (
          <span className="pk-code-stat">
            <span className="pk-code-stat-add">
              +{props.rows.filter((r) => r.kind === "add").length}
            </span>
            <span className="pk-code-stat-del">
              −{props.rows.filter((r) => r.kind === "del").length}
            </span>
          </span>
        )}
      </span>
      <div className="pk-code-meta" data-pair-ignore="true">
        {props.isDiff && (
          <>
            <fieldset className="pk-code-seg" aria-label="Diff view mode">
              {modes.map((m) => (
                <button
                  key={m.id}
                  type="button"
                  className={
                    m.id === "split"
                      ? "pk-code-seg-btn pk-split-btn"
                      : "pk-code-seg-btn"
                  }
                  aria-pressed={props.mode === m.id}
                  onClick={() => props.onMode(m.id)}
                >
                  {m.label}
                </button>
              ))}
            </fieldset>
            <span className="pk-code-sep" aria-hidden="true" />
          </>
        )}
        <div className="pk-code-actions">
          <button
            type="button"
            className="pk-code-action"
            aria-pressed={props.wrap}
            onClick={props.onWrap}
          >
            <Icon name="wrap" />
            <span>Wrap</span>
          </button>
          <CopyButton text={props.afterCode} variant="code" resetMs={1500} />
        </div>
      </div>
    </div>
  );
}

function diffStyle(overrides?: Record<string, string>): CSSProperties {
  if (!overrides) return {};
  const out: Record<string, string> = {};
  for (const [k, cssVar] of DIFF_VARS) {
    if (overrides[k]) out[cssVar] = overrides[k];
  }
  return out;
}

function resolveInputs(props: CodeViewProps) {
  const isDiff = props.before !== undefined && props.after !== undefined;
  const fallbackMode: CodeViewMode = isDiff ? "unified" : "code";
  return {
    file: (props.file ?? props.title ?? "").trim() || "snippet",
    isDiff,
    beforeCode: trimSingleTrailingNewline(props.before ?? ""),
    afterCode: trimSingleTrailingNewline(
      (isDiff ? props.after : props.code) ?? "",
    ),
    initialMode: props.mode ?? fallbackMode,
  };
}

export function CodeView(props: CodeViewProps): ReactElement {
  const { file, isDiff, beforeCode, afterCode, initialMode } =
    resolveInputs(props);
  const isNarrow = useCompactMedia("(max-width: 640px)");
  const [viewMode, setViewMode] = useState<CodeViewMode>(initialMode);
  const [wrap, setWrap] = useState(false);
  const mode: CodeViewMode =
    isNarrow && viewMode === "split" ? "unified" : viewMode;
  const beforeShiki = useShikiTokens(beforeCode, props.language);
  const afterShiki = useShikiTokens(afterCode, props.language);
  const rows = isDiff ? computeLineDiff(beforeCode, afterCode) : [];

  return (
    <div
      id={props.id}
      className={cx("pk-code", props.className)}
      data-code-file={file}
      data-wrap={wrap}
      style={{ ...diffStyle(afterShiki.diffOverrides), ...props.style }}
    >
      <CodeHeader
        file={file}
        isDiff={isDiff}
        isNarrow={isNarrow}
        rows={rows}
        mode={mode}
        wrap={wrap}
        afterCode={afterCode}
        onMode={setViewMode}
        onWrap={() => setWrap((w) => !w)}
      />
      {renderBody(
        {
          file,
          rows,
          startLine: props.startLine ?? 1,
          beforeTokens: beforeShiki.lines,
          afterTokens: afterShiki.lines,
          afterCode,
          wrap,
        },
        isDiff,
        mode,
      )}
    </div>
  );
}
