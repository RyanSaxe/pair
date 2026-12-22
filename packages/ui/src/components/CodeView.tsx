/**
 * Unified Code, Unified Diff, and Split Diff viewer for @/ui.
 * Owns diff pairing, header controls, and view mode switching while delegating
 * per-line rendering and token emphasis to CodeLineRow.
 */
import type { CSSProperties, ReactElement } from "react";
import { useRef, useState } from "react";
import {
  computeLineDiff,
  pairSplitRows,
  trimSingleTrailingNewline,
  type DiffRow,
} from "../diff.ts";
import { useCompactMedia } from "../hooks/useCompactMedia.ts";
import { useShikiTokens, type CodeToken } from "../hooks/useShikiTokens.ts";
import { cx } from "./classNames.ts";
import { CodeLineRow } from "./CodeLine.tsx";

export type CodeViewMode = "code" | "unified" | "split";

const VIEW_MODES: ReadonlyArray<{ id: CodeViewMode; label: string }> = [
  { id: "code", label: "Code" },
  { id: "unified", label: "Unified" },
  { id: "split", label: "Split" },
];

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

interface DiffBodyProps {
  file: string;
  rows: DiffRow[];
  startLine: number;
  beforeTokens: CodeToken[][] | null;
  afterTokens: CodeToken[][] | null;
}

function diffCssVars(overrides?: Record<string, string>): CSSProperties {
  if (!overrides) return {};
  const style: Record<string, string> = {};
  if (overrides.addBg) style["--pk-diff-add-bg"] = overrides.addBg;
  if (overrides.addWord) style["--pk-diff-add-word"] = overrides.addWord;
  if (overrides.delBg) style["--pk-diff-del-bg"] = overrides.delBg;
  if (overrides.delWord) style["--pk-diff-del-word"] = overrides.delWord;
  return style;
}

function resolveSplitLine(input: {
  row?: DiffRow;
  side: "old" | "new";
  lineOffset: number;
  tokens: CodeToken[][] | null;
}): { lineNumber?: number; lineTokens?: CodeToken[] } {
  const rawLine =
    input.side === "old" ? input.row?.oldLine : input.row?.newLine;
  if (rawLine === undefined) return {};
  return {
    lineNumber: rawLine + input.lineOffset,
    lineTokens: input.tokens?.[rawLine - 1],
  };
}

function UnifiedDiffBody(props: DiffBodyProps): ReactElement {
  const offset = props.startLine - 1;
  return (
    <div className="pk-code-scroll">
      <div className="pk-code-lines">
        {props.rows.map((row) => {
          const rawLine = row.newLine ?? row.oldLine;
          const lineNum = rawLine === undefined ? undefined : rawLine + offset;
          const tokens =
            row.kind === "del"
              ? props.beforeTokens?.[Math.max(0, (row.oldLine ?? 1) - 1)]
              : props.afterTokens?.[Math.max(0, (row.newLine ?? 1) - 1)];
          return (
            <CodeLineRow
              key={`u-${row.kind}-${row.oldLine ?? 0}-${row.newLine ?? 0}`}
              file={props.file}
              lineNumber={lineNum}
              kind={row.kind}
              text={row.text}
              tokens={tokens}
              emphasis={row.emphasis}
            />
          );
        })}
      </div>
    </div>
  );
}

function SplitCell(props: {
  file: string;
  row?: DiffRow;
  lineOffset: number;
  tokens: CodeToken[][] | null;
  side: "old" | "new";
}): ReactElement {
  const { lineNumber, lineTokens } = resolveSplitLine(props);
  return (
    <div className="pk-split-cell">
      <CodeLineRow
        file={props.file}
        lineNumber={lineNumber}
        side={props.side}
        kind={props.row?.kind}
        text={props.row?.text ?? ""}
        tokens={lineTokens}
        emphasis={props.row?.emphasis}
      />
    </div>
  );
}

function SplitPaneLine(props: {
  file: string;
  row?: DiffRow;
  lineOffset: number;
  tokens: CodeToken[][] | null;
  side: "old" | "new";
}): ReactElement {
  const { lineNumber, lineTokens } = resolveSplitLine(props);
  return (
    <CodeLineRow
      file={props.file}
      lineNumber={lineNumber}
      side={props.side}
      kind={props.row?.kind}
      text={props.row?.text ?? ""}
      tokens={lineTokens}
      emphasis={props.row?.emphasis}
    />
  );
}

function SplitPane(props: {
  file: string;
  pairs: Array<{ left?: DiffRow; right?: DiffRow }>;
  lineOffset: number;
  tokens: CodeToken[][] | null;
  side: "old" | "new";
}): ReactElement {
  return (
    <div className="pk-split-pane">
      <div className="pk-code-lines">
        {props.pairs.map((pair) => (
          <SplitPaneLine
            key={`${props.side}-${pair.left?.oldLine ?? "x"}-${pair.right?.newLine ?? "x"}`}
            file={props.file}
            row={props.side === "old" ? pair.left : pair.right}
            lineOffset={props.lineOffset}
            tokens={props.tokens}
            side={props.side}
          />
        ))}
      </div>
    </div>
  );
}

function SplitDiffBody(props: DiffBodyProps & { wrap: boolean }): ReactElement {
  const pairs = pairSplitRows(props.rows);
  const lineOffset = props.startLine - 1;
  if (!props.wrap) {
    return (
      <div className="pk-split-panes">
        <SplitPane
          file={props.file}
          pairs={pairs}
          lineOffset={lineOffset}
          tokens={props.beforeTokens}
          side="old"
        />
        <SplitPane
          file={props.file}
          pairs={pairs}
          lineOffset={lineOffset}
          tokens={props.afterTokens}
          side="new"
        />
      </div>
    );
  }
  return (
    <div className="pk-split pk-code-scroll">
      {pairs.map((pair) => (
        <div
          key={`p-${pair.left?.oldLine ?? "x"}-${pair.right?.newLine ?? "x"}`}
          className="pk-split-row"
        >
          <SplitCell
            file={props.file}
            row={pair.left}
            lineOffset={lineOffset}
            tokens={props.beforeTokens}
            side="old"
          />
          <SplitCell
            file={props.file}
            row={pair.right}
            lineOffset={lineOffset}
            tokens={props.afterTokens}
            side="new"
          />
        </div>
      ))}
    </div>
  );
}

function PlainCodeBody(props: {
  file: string;
  code: string;
  startLine: number;
  tokens: CodeToken[][] | null;
}): ReactElement {
  return (
    <div className="pk-code-scroll">
      <div className="pk-code-lines">
        {props.code.split("\n").map((text, offset) => {
          const lineNumber = props.startLine + offset;
          return (
            <CodeLineRow
              key={`c-${lineNumber}`}
              file={props.file}
              lineNumber={lineNumber}
              text={text}
              tokens={props.tokens?.[offset]}
            />
          );
        })}
      </div>
    </div>
  );
}

function splitFilePath(file: string): { dir: string; base: string } {
  const slash = file.lastIndexOf("/");
  if (slash < 0) return { dir: "", base: file };
  return { dir: file.slice(0, slash + 1), base: file.slice(slash + 1) };
}

function CodeViewHeader(props: {
  file: string;
  isDiff: boolean;
  isNarrow: boolean;
  stats: { added: number; removed: number };
  viewMode: CodeViewMode;
  wrap: boolean;
  copied: boolean;
  onChangeMode: (mode: CodeViewMode) => void;
  onToggleWrap: () => void;
  onCopy: () => void;
}): ReactElement {
  const { dir, base } = splitFilePath(props.file);
  const visibleModes = props.isNarrow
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
            <span className="pk-code-stat-add">+{props.stats.added}</span>
            <span className="pk-code-stat-del">−{props.stats.removed}</span>
          </span>
        )}
      </span>
      <div className="pk-code-meta" data-pair-ignore="true">
        {props.isDiff && (
          <>
            <fieldset className="pk-code-seg" aria-label="Diff view mode">
              {visibleModes.map((m) => (
                <button
                  key={m.id}
                  type="button"
                  className={
                    m.id === "split"
                      ? "pk-code-seg-btn pk-split-btn"
                      : "pk-code-seg-btn"
                  }
                  aria-pressed={props.viewMode === m.id}
                  onClick={() => props.onChangeMode(m.id)}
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
            onClick={props.onToggleWrap}
          >
            <svg viewBox="0 0 16 16" aria-hidden="true">
              <path d="M2 4h12M2 8h8.5a2.5 2.5 0 0 1 0 5H8m0 0 2-2m-2 2 2 2M2 12h3" />
            </svg>
            <span>Wrap</span>
          </button>
          <button
            type="button"
            className="pk-code-action"
            data-copied={props.copied}
            onClick={props.onCopy}
          >
            <svg viewBox="0 0 16 16" aria-hidden="true">
              {props.copied ? (
                <path d="M3.5 8.5 6.5 11.5 13 4.5" />
              ) : (
                <>
                  <rect width="8.5" height="8.5" x="5.5" y="5.5" rx="1.5" />
                  <path d="M3.5 10.5H3A1.5 1.5 0 0 1 1.5 9V3A1.5 1.5 0 0 1 3 1.5h6A1.5 1.5 0 0 1 10.5 3v.5" />
                </>
              )}
            </svg>
            <span>{props.copied ? "Copied" : "Copy"}</span>
          </button>
        </div>
      </div>
    </div>
  );
}

function CodeViewBody(
  props: DiffBodyProps & {
    isDiff: boolean;
    viewMode: CodeViewMode;
    wrap: boolean;
    afterCode: string;
    startLine: number;
  },
): ReactElement {
  if (!props.isDiff || props.viewMode === "code") {
    return (
      <PlainCodeBody
        file={props.file}
        code={props.afterCode}
        startLine={props.startLine}
        tokens={props.afterTokens}
      />
    );
  }
  if (props.viewMode === "split") {
    return (
      <SplitDiffBody
        file={props.file}
        rows={props.rows}
        startLine={props.startLine}
        beforeTokens={props.beforeTokens}
        afterTokens={props.afterTokens}
        wrap={props.wrap}
      />
    );
  }
  return (
    <UnifiedDiffBody
      file={props.file}
      rows={props.rows}
      startLine={props.startLine}
      beforeTokens={props.beforeTokens}
      afterTokens={props.afterTokens}
    />
  );
}

function resolveEffectiveMode(
  viewMode: CodeViewMode,
  isNarrow: boolean,
): CodeViewMode {
  return isNarrow && viewMode === "split" ? "unified" : viewMode;
}

function copyWithRangeSelection(text: string): boolean {
  if (!document.body || typeof window === "undefined") return false;
  const span = document.createElement("span");
  span.textContent = text;
  span.contentEditable = "true";
  span.style.position = "fixed";
  span.style.top = "0";
  span.style.left = "0";
  span.style.opacity = "0";
  span.style.whiteSpace = "pre";
  span.style.userSelect = "text";
  document.body.append(span);
  const sel = window.getSelection();
  try {
    const range = document.createRange();
    range.selectNodeContents(span);
    sel?.removeAllRanges();
    sel?.addRange(range);
    return document.execCommand("copy");
  } catch {
    return false;
  } finally {
    sel?.removeAllRanges();
    span.remove();
  }
}

function copyWithTextareaFallback(text: string): boolean {
  if (typeof document === "undefined" || !document.body || text.length === 0) {
    return false;
  }
  const textarea = document.createElement("textarea");
  textarea.value = text;
  textarea.style.position = "fixed";
  textarea.style.top = "0";
  textarea.style.left = "0";
  textarea.style.width = "1px";
  textarea.style.height = "1px";
  textarea.style.padding = "0";
  textarea.style.border = "0";
  textarea.style.opacity = "0";
  textarea.style.fontSize = "16px";
  document.body.append(textarea);
  let ok = false;
  try {
    textarea.focus({ preventScroll: true });
    textarea.select();
    textarea.setSelectionRange(0, text.length);
    ok = document.execCommand("copy");
  } catch {
    ok = false;
  } finally {
    textarea.remove();
  }
  return ok || copyWithRangeSelection(text);
}

async function copyTextToClipboard(text: string): Promise<boolean> {
  if (text.length === 0) return false;
  const canUseAsyncClipboard =
    typeof window !== "undefined" &&
    window.isSecureContext &&
    typeof navigator !== "undefined" &&
    typeof navigator.clipboard?.writeText === "function";
  if (canUseAsyncClipboard) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      return copyWithTextareaFallback(text);
    }
  }
  return copyWithTextareaFallback(text);
}

function resolveCodeFile(props: CodeViewProps): string {
  const candidate = props.file?.trim() || props.title?.trim();
  return candidate && candidate.length > 0 ? candidate : "snippet";
}

export function CodeView(props: CodeViewProps): ReactElement {
  const file = resolveCodeFile(props);
  const isDiff = props.before !== undefined && props.after !== undefined;
  const isNarrow = useCompactMedia("(max-width: 640px)");
  const [viewMode, setViewMode] = useState<CodeViewMode>(
    props.mode ?? (isDiff ? "unified" : "code"),
  );
  const [wrap, setWrap] = useState(false);
  const [copied, setCopied] = useState(false);
  const copyTimerRef = useRef<number | null>(null);
  const effectiveMode = resolveEffectiveMode(viewMode, isNarrow);
  const beforeCode = trimSingleTrailingNewline(props.before ?? "");
  const afterCode = trimSingleTrailingNewline(
    isDiff ? (props.after ?? "") : (props.code ?? ""),
  );
  const beforeShiki = useShikiTokens(beforeCode, props.language);
  const afterShiki = useShikiTokens(afterCode, props.language);
  const rows = isDiff ? computeLineDiff(beforeCode, afterCode) : [];
  const stats = {
    added: rows.filter((r) => r.kind === "add").length,
    removed: rows.filter((r) => r.kind === "del").length,
  };

  const handleCopy = (): void => {
    void copyTextToClipboard(afterCode).then((ok) => {
      if (!ok) return;
      setCopied(true);
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
      }
      copyTimerRef.current = window.setTimeout(() => {
        copyTimerRef.current = null;
        setCopied(false);
      }, 1500);
    });
  };

  const mergedStyle: CSSProperties = {
    ...diffCssVars(afterShiki.diffOverrides),
    ...props.style,
  };

  return (
    <div
      id={props.id}
      className={cx("pk-code", props.className)}
      data-code-file={file}
      data-wrap={wrap}
      style={mergedStyle}
    >
      <CodeViewHeader
        file={file}
        isDiff={isDiff}
        isNarrow={isNarrow}
        stats={stats}
        viewMode={effectiveMode}
        wrap={wrap}
        copied={copied}
        onChangeMode={setViewMode}
        onToggleWrap={() => setWrap((w) => !w)}
        onCopy={handleCopy}
      />
      <CodeViewBody
        file={file}
        isDiff={isDiff}
        viewMode={effectiveMode}
        wrap={wrap}
        rows={rows}
        afterCode={afterCode}
        startLine={props.startLine ?? 1}
        beforeTokens={beforeShiki.lines}
        afterTokens={afterShiki.lines}
      />
    </div>
  );
}
