/**
 * Plain code, unified diff, and split diff body renderers for CodeView.
 */
import type { ReactElement } from "react";
import { pairSplitRows, type DiffRow } from "../diff.ts";
import type { CodeToken } from "../hooks/useShikiTokens.ts";
import { CodeLineRow } from "./CodeLine.tsx";

export interface DiffBodyProps {
  file: string;
  rows: DiffRow[];
  startLine: number;
  beforeTokens: CodeToken[][] | null;
  afterTokens: CodeToken[][] | null;
}

interface SplitLineProps {
  file: string;
  row?: DiffRow;
  lineOffset: number;
  tokens: CodeToken[][] | null;
  side: "old" | "new";
}

function resolveSplitLine(input: SplitLineProps): {
  lineNumber?: number;
  lineTokens?: CodeToken[];
} {
  const rawLine =
    input.side === "old" ? input.row?.oldLine : input.row?.newLine;
  if (rawLine === undefined) return {};
  return {
    lineNumber: rawLine + input.lineOffset,
    lineTokens: input.tokens?.[rawLine - 1],
  };
}

function SplitPaneLine(props: SplitLineProps): ReactElement {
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

export function UnifiedDiffBody(props: DiffBodyProps): ReactElement {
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

export function SplitDiffBody(
  props: DiffBodyProps & { wrap: boolean },
): ReactElement {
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
          <div className="pk-split-cell">
            <SplitPaneLine
              file={props.file}
              row={pair.left}
              lineOffset={lineOffset}
              tokens={props.beforeTokens}
              side="old"
            />
          </div>
          <div className="pk-split-cell">
            <SplitPaneLine
              file={props.file}
              row={pair.right}
              lineOffset={lineOffset}
              tokens={props.afterTokens}
              side="new"
            />
          </div>
        </div>
      ))}
    </div>
  );
}

export function PlainCodeBody(props: {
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
