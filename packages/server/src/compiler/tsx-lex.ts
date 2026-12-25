/**
 * Shared JS/TSX lexical scanners reused by TSX source analysis, bundle
 * validation, and text extraction.
 */

export function skipJsComment(source: string, i: number): number | null {
  if (source[i] !== "/") return null;
  if (source[i + 1] === "/") {
    const nl = source.indexOf("\n", i + 2);
    return nl === -1 ? source.length : nl + 1;
  }
  if (source[i + 1] === "*") {
    const end = source.indexOf("*/", i + 2);
    return end === -1 ? source.length : end + 2;
  }
  return null;
}

export function readQuotedSpan(
  source: string,
  start: number,
  quote: string,
): { readonly text: string; readonly end: number } {
  let i = start + 1;
  let text = "";
  while (i < source.length) {
    const ch = source[i];
    if (ch === "\\") {
      text += source[i + 1] ?? "";
      i += 2;
      continue;
    }
    if (ch === quote) return { text, end: i + 1 };
    text += ch;
    i += 1;
  }
  return { text, end: source.length };
}

function noopStr(_value: string): void {
  // Default callback when caller only needs the end offset.
}

export function scanTemplateLiteral(
  source: string,
  start: number,
  cbs: {
    onText?: (text: string) => void;
    onExpr?: (expr: string) => void;
  } = {},
): number {
  const onText = cbs.onText ?? noopStr;
  const onExpr = cbs.onExpr ?? noopStr;
  let i = start + 1;
  let buf = "";
  while (i < source.length) {
    const ch = source[i];
    if (ch === "\\") {
      buf += source[i + 1] ?? "";
      i += 2;
    } else if (ch === "`") {
      onText(buf);
      return i + 1;
    } else if (ch === "$" && source[i + 1] === "{") {
      onText(buf);
      buf = "";
      const end = skipBracedSpan(source, i + 1);
      onExpr(source.slice(i + 2, end - 1));
      i = end;
    } else {
      buf += ch;
      i += 1;
    }
  }
  onText(buf);
  return source.length;
}

export function skipJsTokenAt(source: string, i: number): number | null {
  const commentEnd = skipJsComment(source, i);
  if (commentEnd !== null) return commentEnd;
  const ch = source[i];
  if (ch === "'" || ch === '"') return readQuotedSpan(source, i, ch).end;
  if (ch === "`") return scanTemplateLiteral(source, i);
  return null;
}

export function skipBracedSpan(source: string, start: number): number {
  let i = start + 1;
  let depth = 1;
  while (i < source.length && depth > 0) {
    const skipped = skipJsTokenAt(source, i);
    if (skipped !== null) {
      i = skipped;
      continue;
    }
    if (source[i] === "{") depth += 1;
    else if (source[i] === "}") depth -= 1;
    i += 1;
  }
  return i;
}

export function skipSpaces(source: string, start: number): number {
  let i = start;
  while (i < source.length && /\s/.test(source[i] ?? "")) i += 1;
  return i;
}

export function isIdentChar(ch: string | undefined): boolean {
  return ch !== undefined && /[A-Za-z0-9_$]/.test(ch);
}
