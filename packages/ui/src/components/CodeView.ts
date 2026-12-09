import { createElement } from "react";
import type { ReactElement } from "react";
import { codeToHtml } from "shiki";
import type { BundledLanguage, BundledTheme } from "shiki";

export type DiffLineKind = "context" | "add" | "del";

export interface DiffLine {
  readonly kind: DiffLineKind;
  readonly text: string;
  readonly lineNumber?: number;
}

export interface HighlightCodeOptions {
  readonly code: string;
  readonly lang?: BundledLanguage | "text";
  readonly lightTheme?: BundledTheme;
  readonly darkTheme?: BundledTheme;
}

export async function highlightCodeHtml(
  options: HighlightCodeOptions,
): Promise<string> {
  return codeToHtml(options.code, {
    lang: options.lang ?? "text",
    themes: {
      light: options.lightTheme ?? "catppuccin-latte",
      dark: options.darkTheme ?? "catppuccin-mocha",
    },
  });
}

function splitLines(text: string): string[] {
  if (text.length === 0) return [];
  return text.split(/\r?\n/);
}

function readCell(
  table: readonly (readonly number[])[],
  i: number,
  j: number,
): number {
  return table[i]?.[j] ?? 0;
}

function buildLcsTable(
  before: readonly string[],
  after: readonly string[],
): number[][] {
  const rows = before.length + 1;
  const cols = after.length + 1;
  const table: number[][] = Array.from({ length: rows }, () =>
    Array.from({ length: cols }, () => 0),
  );
  for (let i = before.length - 1; i >= 0; i -= 1) {
    const row = table[i];
    if (!row) continue;
    for (let j = after.length - 1; j >= 0; j -= 1) {
      const match = before[i] === after[j];
      row[j] = match
        ? readCell(table, i + 1, j + 1) + 1
        : Math.max(readCell(table, i + 1, j), readCell(table, i, j + 1));
    }
  }
  return table;
}

function appendTailLines(options: {
  readonly lines: DiffLine[];
  readonly source: readonly string[];
  readonly startIndex: number;
  readonly kind: "add" | "del";
}): void {
  for (
    let index = options.startIndex;
    index < options.source.length;
    index += 1
  ) {
    options.lines.push({
      kind: options.kind,
      text: options.source[index] ?? "",
      lineNumber: index + 1,
    });
  }
}

export function computeUnifiedDiff(
  beforeText: string,
  afterText: string,
): DiffLine[] {
  const before = splitLines(beforeText);
  const after = splitLines(afterText);
  const table = buildLcsTable(before, after);
  const lines: DiffLine[] = [];
  let i = 0;
  let j = 0;

  while (i < before.length && j < after.length) {
    const left = before[i] ?? "";
    const right = after[j] ?? "";
    if (left === right) {
      lines.push({ kind: "context", text: left, lineNumber: j + 1 });
      i += 1;
      j += 1;
    } else if (readCell(table, i + 1, j) >= readCell(table, i, j + 1)) {
      lines.push({ kind: "del", text: left, lineNumber: i + 1 });
      i += 1;
    } else {
      lines.push({ kind: "add", text: right, lineNumber: j + 1 });
      j += 1;
    }
  }

  appendTailLines({ lines, source: before, startIndex: i, kind: "del" });
  appendTailLines({ lines, source: after, startIndex: j, kind: "add" });
  return lines;
}

function diffSign(kind: DiffLineKind): string {
  if (kind === "add") return "+";
  if (kind === "del") return "-";
  return " ";
}

function renderDiffLine(line: DiffLine, index: number): ReactElement {
  const lineClass =
    line.kind === "context" ? "pk-code-line" : `pk-code-line ${line.kind}`;
  const lnText = line.lineNumber === undefined ? "" : String(line.lineNumber);

  return createElement(
    "span",
    { key: `diff-${index}`, className: lineClass, "data-diff-kind": line.kind },
    createElement(
      "span",
      { className: "pk-code-ln", "aria-hidden": "true" },
      lnText,
    ),
    createElement(
      "span",
      { className: "pk-code-sign", "aria-hidden": "true" },
      diffSign(line.kind),
    ),
    createElement("span", { className: "pk-code-text" }, line.text),
  );
}

function renderCodeLine(
  text: string,
  lineNumber: number,
  index: number,
): ReactElement {
  return createElement(
    "span",
    { key: `line-${index}`, className: "pk-code-line" },
    createElement(
      "span",
      { className: "pk-code-ln", "aria-hidden": "true" },
      String(lineNumber),
    ),
    createElement("span", { className: "pk-code-text" }, text),
  );
}

export interface CodeViewProps {
  readonly title?: string;
  readonly language?: string;
  readonly code?: string;
  readonly startLine?: number;
  readonly before?: string;
  readonly after?: string;
  readonly diffLines?: readonly DiffLine[];
  readonly highlightedHtml?: string;
  readonly className?: string;
}

function renderCodeBody(props: CodeViewProps): ReactElement {
  if (props.diffLines) {
    return createElement(
      "pre",
      { className: "pk-code-pre" },
      createElement("code", null, props.diffLines.map(renderDiffLine)),
    );
  }
  if (props.before !== undefined || props.after !== undefined) {
    const computed = computeUnifiedDiff(props.before ?? "", props.after ?? "");
    return createElement(
      "pre",
      { className: "pk-code-pre" },
      createElement("code", null, computed.map(renderDiffLine)),
    );
  }
  if (props.highlightedHtml) {
    return createElement("div", {
      className: "pk-code-shiki",
      dangerouslySetInnerHTML: { __html: props.highlightedHtml },
    });
  }
  const startLine = props.startLine ?? 1;
  const lines = splitLines(props.code ?? "");
  return createElement(
    "pre",
    { className: "pk-code-pre" },
    createElement(
      "code",
      null,
      lines.map((line, index) =>
        renderCodeLine(line, startLine + index, index),
      ),
    ),
  );
}

export function CodeView(props: CodeViewProps): ReactElement {
  const hasHeader = Boolean(props.title || props.language);
  const header = hasHeader
    ? createElement(
        "div",
        { className: "pk-code-head" },
        createElement("span", null, props.title ?? ""),
        props.language
          ? createElement("span", { className: "pk-code-lang" }, props.language)
          : null,
      )
    : null;
  const className = props.className ? `pk-code ${props.className}` : "pk-code";

  return createElement("figure", { className }, header, renderCodeBody(props));
}
