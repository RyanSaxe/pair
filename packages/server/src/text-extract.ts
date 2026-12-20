const READABLE_PROP_NAMES = new Set([
  "alt",
  "badge",
  "caption",
  "delta",
  "description",
  "detail",
  "emptyText",
  "excerpt",
  "heading",
  "label",
  "message",
  "note",
  "placeholder",
  "question",
  "subtitle",
  "summary",
  "text",
  "title",
]);

const HEADING_PROP_NAMES = new Set(["heading", "subtitle", "title"]);

const JSX_PRECEDING_TOKENS = new Set([
  "",
  "return",
  "(",
  "=>",
  "?",
  ":",
  ",",
  "[",
  "=",
  "&&",
  "||",
  "??",
  "{",
]);

const ENTITY_MAP: Readonly<Record<string, string>> = {
  "&nbsp;": " ",
  "&amp;": "&",
  "&lt;": "<",
  "&gt;": ">",
  "&quot;": '"',
  "&#39;": "'",
  "&apos;": "'",
  "&mdash;": "-",
  "&ndash;": "-",
  "&rarr;": "->",
  "&larr;": "<-",
};

function decodeBasicEntities(text: string): string {
  return text.replace(
    /&(?:nbsp|amp|lt|gt|quot|#39|apos|mdash|ndash|rarr|larr);/gi,
    (match) => ENTITY_MAP[match.toLowerCase()] ?? match,
  );
}

function normalizeExtractedSeparators(text: string): string {
  return text
    .replace(/\s+/g, " ")
    .trim()
    .replace(/(?:\s*·\s*){2,}/g, " · ")
    .replace(/^(?:\s*·\s*)+/g, "")
    .replace(/(?:\s*·\s*)+$/g, "");
}

function isIdentStart(ch: string | undefined): boolean {
  if (!ch) return false;
  return (
    (ch >= "a" && ch <= "z") ||
    (ch >= "A" && ch <= "Z") ||
    ch === "_" ||
    ch === "$"
  );
}

function isIdentPart(ch: string | undefined): boolean {
  if (!ch) return false;
  return isIdentStart(ch) || (ch >= "0" && ch <= "9");
}

function isTagNamePart(ch: string | undefined): boolean {
  if (!ch) return false;
  return isIdentPart(ch) || ch === "." || ch === "-" || ch === ":";
}

function isWhitespace(ch: string | undefined): boolean {
  return ch === " " || ch === "\t" || ch === "\n" || ch === "\r" || ch === "\f";
}

function stripImportStatements(raw: string): string {
  return raw.replace(
    /^\s*import\s+(?:type\s+)?(?:[^;]*?\s+from\s+)?["'][^"'\n]+["']\s*;?/gm,
    " ",
  );
}

function unescapeStringChar(escaped: string): string {
  if (escaped === "n" || escaped === "r" || escaped === "t") return " ";
  return escaped;
}

class TsxTextScanner {
  private readonly src: string;
  private pos = 0;
  private lastToken = "";
  private readonly chunks: string[] = [];

  constructor(src: string) {
    this.src = src;
  }

  run(): string {
    this.scanJs();
    return normalizeExtractedSeparators(this.chunks.join(" "));
  }

  private pushChunk(raw: string): void {
    const cleaned = decodeBasicEntities(raw).trim();
    if (cleaned.length > 0) {
      this.chunks.push(cleaned);
    }
  }

  private pushSeparator(): void {
    const last = this.chunks[this.chunks.length - 1];
    if (last && last !== "·") {
      this.chunks.push("·");
    }
  }

  private skipWhitespace(): void {
    while (this.pos < this.src.length && isWhitespace(this.src[this.pos])) {
      this.pos += 1;
    }
  }

  private skipLineComment(): void {
    const nl = this.src.indexOf("\n", this.pos + 2);
    this.pos = nl === -1 ? this.src.length : nl + 1;
  }

  private skipBlockComment(): void {
    const end = this.src.indexOf("*/", this.pos + 2);
    this.pos = end === -1 ? this.src.length : end + 2;
  }

  private readQuotedString(): string {
    const quote = this.src[this.pos];
    this.pos += 1;
    let out = "";
    while (this.pos < this.src.length) {
      const ch = this.src[this.pos];
      if (ch === "\\") {
        const next = this.src[this.pos + 1];
        if (next !== undefined) out += unescapeStringChar(next);
        this.pos += 2;
        continue;
      }
      if (ch === quote) {
        this.pos += 1;
        break;
      }
      out += ch ?? "";
      this.pos += 1;
    }
    return out;
  }

  private readTemplateEscape(collectText: boolean): string {
    const next = this.src[this.pos + 1];
    this.pos += 2;
    return collectText && next !== undefined ? unescapeStringChar(next) : "";
  }

  private readTemplateExpr(collectText: boolean): string {
    this.pos += 2;
    this.lastToken = "{";
    this.scanJs("}");
    if (this.src[this.pos] === "}") this.pos += 1;
    return collectText ? " " : "";
  }

  private readTemplateLiteral(collectText: boolean): string {
    this.pos += 1;
    let out = "";
    while (this.pos < this.src.length) {
      const ch = this.src[this.pos];
      if (ch === "\\") {
        out += this.readTemplateEscape(collectText);
        continue;
      }
      if (ch === "`") {
        this.pos += 1;
        break;
      }
      if (ch === "$" && this.src[this.pos + 1] === "{") {
        out += this.readTemplateExpr(collectText);
        continue;
      }
      if (collectText) out += ch ?? "";
      this.pos += 1;
    }
    return out;
  }

  private readIdentifier(): string {
    const start = this.pos;
    while (this.pos < this.src.length && isIdentPart(this.src[this.pos])) {
      this.pos += 1;
    }
    return this.src.slice(start, this.pos);
  }

  private readTagName(): string {
    const start = this.pos;
    while (this.pos < this.src.length && isTagNamePart(this.src[this.pos])) {
      this.pos += 1;
    }
    return this.src.slice(start, this.pos);
  }

  private canStartJsx(): boolean {
    if (!JSX_PRECEDING_TOKENS.has(this.lastToken)) return false;
    const next = this.src[this.pos + 1];
    if (next === ">") return true;
    return isIdentStart(next);
  }

  private tryReadReadableStringValue(): boolean {
    this.skipWhitespace();
    const ch = this.src[this.pos];
    if (ch === '"' || ch === "'") {
      this.pushChunk(this.readQuotedString());
      this.lastToken = "string";
      return true;
    }
    if (ch === "`") {
      this.pushChunk(this.readTemplateLiteral(true));
      this.lastToken = "string";
      return true;
    }
    return false;
  }

  private handleJsIdentifier(): void {
    const ident = this.readIdentifier();
    this.lastToken = ident;
    if (!READABLE_PROP_NAMES.has(ident)) return;
    const saved = this.pos;
    this.skipWhitespace();
    if (this.src[this.pos] !== ":" || this.src[this.pos + 1] === ":") {
      this.pos = saved;
      return;
    }
    this.pos += 1;
    this.lastToken = ":";
    this.tryReadReadableStringValue();
  }

  private handleJsPunctuation(): void {
    const two = this.src.slice(this.pos, this.pos + 2);
    if (two === "=>" || two === "&&" || two === "||" || two === "??") {
      this.lastToken = two;
      this.pos += 2;
      return;
    }
    const ch = this.src[this.pos] ?? "";
    this.pos += 1;
    if (ch === "{") {
      this.lastToken = "{";
      this.scanJs("}");
      if (this.src[this.pos] === "}") this.pos += 1;
      this.lastToken = "}";
      return;
    }
    this.lastToken = ch;
  }

  private trySkipComment(): boolean {
    if (this.src[this.pos] !== "/") return false;
    const next = this.src[this.pos + 1];
    if (next === "/") {
      this.skipLineComment();
      return true;
    }
    if (next === "*") {
      this.skipBlockComment();
      return true;
    }
    return false;
  }

  private trySkipString(): boolean {
    const ch = this.src[this.pos];
    if (ch === '"' || ch === "'") {
      this.readQuotedString();
      this.lastToken = "string";
      return true;
    }
    if (ch === "`") {
      this.readTemplateLiteral(false);
      this.lastToken = "string";
      return true;
    }
    return false;
  }

  private stepJs(): void {
    if (this.trySkipComment() || this.trySkipString()) return;
    const ch = this.src[this.pos];
    if (ch === "<" && this.canStartJsx()) {
      this.scanJsxElement();
      this.lastToken = "jsx";
      return;
    }
    if (isIdentStart(ch)) {
      this.handleJsIdentifier();
      return;
    }
    this.handleJsPunctuation();
  }

  private scanJs(stopChar?: string): void {
    while (this.pos < this.src.length) {
      this.skipWhitespace();
      if (this.pos >= this.src.length) return;
      if (stopChar !== undefined && this.src[this.pos] === stopChar) return;
      this.stepJs();
    }
  }

  private scanJsxAttrExpression(readable: boolean): void {
    this.pos += 1;
    this.lastToken = "{";
    if (readable) {
      this.tryReadReadableStringValue();
    }
    this.scanJs("}");
    if (this.src[this.pos] === "}") this.pos += 1;
  }

  private scanJsxAttrValue(readable: boolean, separatorAfter = false): void {
    this.skipWhitespace();
    const ch = this.src[this.pos];
    if (ch === '"' || ch === "'") {
      const value = this.readQuotedString();
      if (readable) {
        this.pushChunk(value);
        if (separatorAfter) this.pushSeparator();
      }
      return;
    }
    if (ch === "{") {
      this.scanJsxAttrExpression(readable);
      if (readable && separatorAfter) this.pushSeparator();
    }
  }

  private scanJsxAttributes(): boolean {
    while (this.pos < this.src.length) {
      this.skipWhitespace();
      if (this.pos >= this.src.length) return true;
      if (this.src.startsWith("/>", this.pos)) {
        this.pos += 2;
        return true;
      }
      if (this.src[this.pos] === ">") {
        this.pos += 1;
        return false;
      }
      if (this.src[this.pos] === "{") {
        this.scanJsxAttrExpression(false);
        continue;
      }
      const attrName = this.readTagName();
      if (!attrName) {
        this.pos += 1;
        continue;
      }
      this.skipWhitespace();
      if (this.src[this.pos] !== "=") continue;
      this.pos += 1;
      this.scanJsxAttrValue(
        READABLE_PROP_NAMES.has(attrName),
        HEADING_PROP_NAMES.has(attrName),
      );
    }
    return true;
  }

  private scanJsxElement(): void {
    this.pos += 1;
    if (this.src[this.pos] === ">") {
      this.pos += 1;
      this.scanJsxChildren();
      return;
    }
    const tagName = this.readTagName();
    const selfClosing = this.scanJsxAttributes();
    if (!selfClosing) {
      this.scanJsxChildren();
      if (/^h[1-6]$/i.test(tagName)) {
        this.pushSeparator();
      }
    }
  }

  private scanJsxChildExpression(): void {
    this.pos += 1;
    this.lastToken = "{";
    this.tryReadReadableStringValue();
    this.scanJs("}");
    if (this.src[this.pos] === "}") this.pos += 1;
  }

  private readJsxTextChunk(): void {
    const start = this.pos;
    while (
      this.pos < this.src.length &&
      this.src[this.pos] !== "<" &&
      this.src[this.pos] !== "{"
    ) {
      this.pos += 1;
    }
    this.pushChunk(this.src.slice(start, this.pos));
  }

  private scanJsxChildren(): void {
    while (this.pos < this.src.length) {
      if (this.src.startsWith("</", this.pos)) {
        const end = this.src.indexOf(">", this.pos + 2);
        this.pos = end === -1 ? this.src.length : end + 1;
        return;
      }
      const ch = this.src[this.pos];
      if (ch === "<") {
        const next = this.src[this.pos + 1];
        if (next === ">" || isIdentStart(next)) {
          this.scanJsxElement();
        } else {
          this.pos += 1;
        }
        continue;
      }
      if (ch === "{") {
        this.scanJsxChildExpression();
        continue;
      }
      this.readJsxTextChunk();
    }
  }
}

function extractHtmlText(raw: string): string {
  const stripped = raw
    .replace(/<script\b(?:[^>"']|"[^"]*"|'[^']*')*>[\s\S]*?<\/script>/gi, " ")
    .replace(/<style\b(?:[^>"']|"[^"]*"|'[^']*')*>[\s\S]*?<\/style>/gi, " ")
    .replace(/<!--[\s\S]*?-->/g, " ")
    .replace(/<\/h[1-6]\s*>/gi, " · ")
    .replace(/<(?:[^>"']|"[^"]*"|'[^']*')*>/g, " ");
  return normalizeExtractedSeparators(decodeBasicEntities(stripped));
}

function extractTsxText(raw: string): string {
  const withoutImports = stripImportStatements(raw);
  return new TsxTextScanner(withoutImports).run();
}

const MAX_JSON_INDEX_DEPTH = 8;
const MAX_JSON_INDEX_CHARS = 8_000;

function appendJsonString(
  value: string,
  out: { parts: string[]; len: number },
): void {
  const trimmed = value.trim();
  if (!trimmed || /^data:image\//i.test(trimmed)) return;
  out.parts.push(trimmed);
  out.len += trimmed.length + 1;
}

function collectJsonStrings(
  value: unknown,
  depth: number,
  out: { parts: string[]; len: number },
): void {
  if (depth > MAX_JSON_INDEX_DEPTH || out.len >= MAX_JSON_INDEX_CHARS) return;
  if (typeof value === "string") {
    appendJsonString(value, out);
    return;
  }
  if (!value || typeof value !== "object") return;
  const children = Array.isArray(value) ? value : Object.values(value);
  for (const item of children) {
    collectJsonStrings(item, depth + 1, out);
    if (out.len >= MAX_JSON_INDEX_CHARS) break;
  }
}

export function extractJsonIndexableText(data: unknown): string {
  if (data === null || data === undefined) return "";
  const out: { parts: string[]; len: number } = { parts: [], len: 0 };
  collectJsonStrings(data, 0, out);
  return out.parts.join(" ").slice(0, MAX_JSON_INDEX_CHARS);
}

export function extractIndexableText(
  content: string,
  kind: "html" | "tsx",
): string {
  if (kind === "tsx") {
    return extractTsxText(content);
  }
  return extractHtmlText(content);
}
