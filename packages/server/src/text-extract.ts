import {
  isIdentChar,
  readQuotedSpan,
  skipJsComment,
  skipSpaces,
} from "./compiler/tsx-analyze.ts";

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
const MAX_JSON_INDEX_DEPTH = 8;
const MAX_JSON_INDEX_CHARS = 8_000;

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
    .replace(/^(?:\s*·\s*)+|(?:\s*·\s*)+$/g, "");
}

function isIdentStart(ch: string | undefined): boolean {
  return ch !== undefined && /[A-Za-z_$]/.test(ch);
}

function isTagNamePart(ch: string | undefined): boolean {
  return isIdentChar(ch) || ch === "." || ch === "-" || ch === ":";
}

function unescapeWhitespace(text: string): string {
  return text.replace(/\\([nrt])/g, " ");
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
    if (cleaned.length > 0) this.chunks.push(cleaned);
  }

  private pushSeparator(): void {
    if (this.chunks.length > 0 && this.chunks.at(-1) !== "·") {
      this.chunks.push("·");
    }
  }

  private readQuoted(): string {
    const quote = this.src[this.pos] ?? '"';
    const { text, end } = readQuotedSpan(this.src, this.pos, quote);
    this.pos = end;
    return unescapeWhitespace(text);
  }

  private readTemplateEscape(collectText: boolean): string {
    const next = this.src[this.pos + 1];
    this.pos += 2;
    if (!collectText || next === undefined) return "";
    return /[nrt]/.test(next) ? " " : next;
  }

  private readTemplate(collectText: boolean): string {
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
        this.pos += 1;
        this.scanBraced(false);
        if (collectText) out += " ";
        continue;
      }
      if (collectText) out += ch ?? "";
      this.pos += 1;
    }
    return out;
  }

  private readWord(pred: (ch: string | undefined) => boolean): string {
    const start = this.pos;
    while (this.pos < this.src.length && pred(this.src[this.pos])) {
      this.pos += 1;
    }
    return this.src.slice(start, this.pos);
  }

  private tryReadReadableString(): void {
    this.pos = skipSpaces(this.src, this.pos);
    const ch = this.src[this.pos];
    if (ch === '"' || ch === "'") {
      this.pushChunk(this.readQuoted());
      this.lastToken = "string";
    } else if (ch === "`") {
      this.pushChunk(this.readTemplate(true));
      this.lastToken = "string";
    }
  }

  private handleJsIdentifier(): void {
    const ident = this.readWord(isIdentChar);
    this.lastToken = ident;
    if (!READABLE_PROP_NAMES.has(ident)) return;
    const saved = this.pos;
    this.pos = skipSpaces(this.src, this.pos);
    if (this.src[this.pos] !== ":" || this.src[this.pos + 1] === ":") {
      this.pos = saved;
      return;
    }
    this.pos += 1;
    this.lastToken = ":";
    this.tryReadReadableString();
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

  private scanJs(stopChar?: string): void {
    while (this.pos < this.src.length) {
      this.pos = skipSpaces(this.src, this.pos);
      if (this.pos >= this.src.length || this.src[this.pos] === stopChar) {
        return;
      }
      const commentEnd = skipJsComment(this.src, this.pos);
      if (commentEnd !== null) {
        this.pos = commentEnd;
        continue;
      }
      this.stepJs();
    }
  }

  private stepJs(): void {
    const ch = this.src[this.pos];
    if (ch === '"' || ch === "'") {
      this.readQuoted();
      this.lastToken = "string";
    } else if (ch === "`") {
      this.readTemplate(false);
      this.lastToken = "string";
    } else if (
      ch === "<" &&
      JSX_PRECEDING_TOKENS.has(this.lastToken) &&
      (this.src[this.pos + 1] === ">" || isIdentStart(this.src[this.pos + 1]))
    ) {
      this.scanJsxElement();
      this.lastToken = "jsx";
    } else if (isIdentStart(ch)) {
      this.handleJsIdentifier();
    } else {
      this.handleJsPunctuation();
    }
  }

  private scanBraced(readable: boolean): void {
    this.pos += 1;
    this.lastToken = "{";
    if (readable) this.tryReadReadableString();
    this.scanJs("}");
    if (this.src[this.pos] === "}") this.pos += 1;
  }

  private scanJsxAttrValue(readable: boolean, sepAfter: boolean): void {
    this.pos = skipSpaces(this.src, this.pos);
    const ch = this.src[this.pos];
    if (ch === '"' || ch === "'") {
      const value = this.readQuoted();
      if (readable) {
        this.pushChunk(value);
        if (sepAfter) this.pushSeparator();
      }
    } else if (ch === "{") {
      this.scanBraced(readable);
      if (readable && sepAfter) this.pushSeparator();
    }
  }

  private scanJsxAttributes(): boolean {
    while (this.pos < this.src.length) {
      this.pos = skipSpaces(this.src, this.pos);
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
        this.scanBraced(false);
        continue;
      }
      const attrName = this.readWord(isTagNamePart);
      if (!attrName) {
        this.pos += 1;
        continue;
      }
      this.pos = skipSpaces(this.src, this.pos);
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
    const tagName = this.readWord(isTagNamePart);
    if (!this.scanJsxAttributes()) {
      this.scanJsxChildren();
      if (/^h[1-6]$/i.test(tagName)) this.pushSeparator();
    }
  }

  private readJsxText(): void {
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
        if (next === ">" || isIdentStart(next)) this.scanJsxElement();
        else this.pos += 1;
      } else if (ch === "{") {
        this.scanBraced(true);
      } else {
        this.readJsxText();
      }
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

function pushJsonString(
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
    pushJsonString(value, out);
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
  if (kind !== "tsx") return extractHtmlText(content);
  const withoutImports = content.replace(
    /^\s*import\s+(?:type\s+)?(?:[^;]*?\s+from\s+)?["'][^"'\n]+["']\s*;?/gm,
    " ",
  );
  return new TsxTextScanner(withoutImports).run();
}
