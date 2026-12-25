function isTagNameBoundary(ch: string | undefined): boolean {
  return ch === undefined || ch === ">" || ch === "/" || /\s/.test(ch);
}

function scanTagClose(html: string, start: number): number {
  let quote = "";
  for (let i = start; i < html.length; i += 1) {
    const ch = html[i] ?? "";
    if (quote.length > 0) {
      if (ch === quote) quote = "";
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
    } else if (ch === ">") {
      return i;
    }
  }
  return -1;
}

function matchRawTagOpen(
  lower: string,
  pos: number,
): "script" | "style" | null {
  if (lower.startsWith("<script", pos) && isTagNameBoundary(lower[pos + 7])) {
    return "script";
  }
  if (lower.startsWith("<style", pos) && isTagNameBoundary(lower[pos + 6])) {
    return "style";
  }
  return null;
}

function findRawTagCloseEnd(
  lower: string,
  tagName: "script" | "style",
  start: number,
): number {
  const needle = `</${tagName}`;
  let idx = lower.indexOf(needle, start);
  while (idx !== -1) {
    const afterName = idx + needle.length;
    if (isTagNameBoundary(lower[afterName])) {
      const closeGt = lower.indexOf(">", afterName);
      if (closeGt !== -1) return closeGt + 1;
    }
    idx = lower.indexOf(needle, idx + 2);
  }
  return -1;
}

function consumeRawElement(options: {
  readonly content: string;
  readonly lower: string;
  readonly pos: number;
  readonly rawTag: "script" | "style";
}): number {
  const { content, lower, pos, rawTag } = options;
  const openEnd = scanTagClose(content, pos + rawTag.length + 1);
  const closeEnd =
    openEnd === -1 ? -1 : findRawTagCloseEnd(lower, rawTag, openEnd + 1);
  if (closeEnd === -1) {
    throw new Error(
      `Invalid HTML: unclosed <${rawTag}> tag. Add a matching </${rawTag}> closing tag.`,
    );
  }
  return closeEnd;
}

function advanceHtmlToken(content: string, lower: string, pos: number): number {
  if (lower.startsWith("<!--", pos)) {
    const end = lower.indexOf("-->", pos + 4);
    return end === -1 ? content.length : end + 3;
  }
  const rawTag = matchRawTagOpen(lower, pos);
  if (rawTag !== null) {
    return consumeRawElement({ content, lower, pos, rawTag });
  }
  if (content[pos] === "<" && /[a-z]/i.test(content[pos + 1] ?? "")) {
    const end = scanTagClose(content, pos + 2);
    return end === -1 ? pos + 1 : end + 1;
  }
  return pos + 1;
}

const MUTED_TEXT_COLOR_RE =
  /(?:^|[;{\s])color\s*:\s*var\(\s*--muted\s*(?:,|\))/i;
const HTML_NON_PROSE_BLOCKS_RE =
  /<!--[\s\S]*?-->|<script\b[^>]*>[\s\S]*?<\/script\s*>|<style\b[^>]*>[\s\S]*?<\/style\s*>|<pre\b[^>]*>[\s\S]*?<\/pre\s*>|<code\b[^>]*>[\s\S]*?<\/code\s*>/gi;
const TSX_IMPORT_AS_HTML_RE =
  /(?:^|[;\n])\s*import\s+(?:type\s+)?(?:\*\s+as\s+[\w$]+|[\w$]+(?:\s*,\s*\{[^}]*\})?|\{[^}]*\})\s+from\s+["'](?:@\/ui(?:\/radix)?|@ryansaxe\/pair-ui(?:\/radix)?|@pair-mcp\/sdk|react|lucide-react|echarts|@observablehq\/plot|pele|temml|@\/components\/[^"']+)["']/;
const TSX_EXPORT_AS_HTML_RE =
  /(?:^|[;\n])\s*export\s+(?:default\s+(?:async\s+)?(?:function|class)\b|default\s*\(|(?:async\s+)?function\s+[A-Z][\w$]*\s*\()/;

function looksLikeTsxInHtml(content: string): boolean {
  const topLevel = content.replace(HTML_NON_PROSE_BLOCKS_RE, "");
  return (
    TSX_IMPORT_AS_HTML_RE.test(topLevel) || TSX_EXPORT_AS_HTML_RE.test(topLevel)
  );
}

export function validateHtmlContent(content: string): void {
  if (content.trim().length === 0) {
    throw new Error("Invalid HTML: content must not be empty.");
  }
  if (looksLikeTsxInHtml(content)) {
    throw new Error(
      'Invalid HTML: content contains TSX module syntax. Pass kind: "tsx" instead of kind: "html".',
    );
  }
  if (MUTED_TEXT_COLOR_RE.test(content)) {
    throw new Error(
      "Invalid HTML: do not use `color: var(--muted)` for text (`--muted` is a surface background fill and renders dark-on-dark). Use `var(--fg-2)` or `var(--muted-foreground)` instead.",
    );
  }
  const lower = content.toLowerCase();
  let i = 0;
  while (i < content.length) {
    i = advanceHtmlToken(content, lower, i);
  }
}
