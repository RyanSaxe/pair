/**
 * Shared lexical scanning helpers for TSX/JS source and compiled bundles:
 * comments, quoted strings, template literals, balanced braces, and whitespace.
 */

export function skipLineComment(source: string, start: number): number {
  const nl = source.indexOf("\n", start + 2);
  return nl === -1 ? source.length : nl + 1;
}

export function skipBlockComment(source: string, start: number): number {
  const end = source.indexOf("*/", start + 2);
  return end === -1 ? source.length : end + 2;
}

export function skipJsComment(source: string, i: number): number | null {
  const ch = source[i];
  const next = source[i + 1];
  if (ch === "/" && next === "/") return skipLineComment(source, i);
  if (ch === "/" && next === "*") return skipBlockComment(source, i);
  return null;
}

export function skipQuotedSpan(
  source: string,
  start: number,
  quote: string,
): number {
  let i = start + 1;
  while (i < source.length) {
    if (source[i] === "\\") {
      i += 2;
      continue;
    }
    if (source[i] === quote) return i + 1;
    i += 1;
  }
  return source.length;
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

export function skipTemplateLiteral(source: string, start: number): number {
  let i = start + 1;
  while (i < source.length) {
    const ch = source[i];
    if (ch === "\\") {
      i += 2;
      continue;
    }
    if (ch === "`") return i + 1;
    if (ch === "$" && source[i + 1] === "{") {
      i = skipBracedSpan(source, i + 1);
      continue;
    }
    i += 1;
  }
  return source.length;
}

export function skipJsTokenAt(source: string, i: number): number | null {
  const commentEnd = skipJsComment(source, i);
  if (commentEnd !== null) return commentEnd;
  const ch = source[i];
  if (ch === "'" || ch === '"') return skipQuotedSpan(source, i, ch);
  if (ch === "`") return skipTemplateLiteral(source, i);
  return null;
}

export function skipBracedSpan(source: string, start: number): number {
  let i = start + 1;
  let depth = 1;
  while (i < source.length && depth > 0) {
    const tokenEnd = skipJsTokenAt(source, i);
    if (tokenEnd !== null) {
      i = tokenEnd;
      continue;
    }
    const ch = source[i];
    if (ch === "{") depth += 1;
    else if (ch === "}") depth -= 1;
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
