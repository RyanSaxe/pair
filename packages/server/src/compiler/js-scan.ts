/**
 * Shared JS/TSX/JSX and HTML lexical scanners, string literal decoding,
 * balanced bracket/expression helpers, and single-flight promise dedup.
 */

export function singleFlight<K, V>(
  inFlight: Map<K, Promise<V>>,
  key: K,
  work: () => Promise<V>,
): Promise<V> {
  const existing = inFlight.get(key);
  if (existing) return existing;
  const pending = work().finally(() => {
    inFlight.delete(key);
  });
  inFlight.set(key, pending);
  return pending;
}

export const isIdentStart = (ch: string | undefined): boolean =>
  ch !== undefined && /[A-Za-z_$]/.test(ch);

export const isIdentChar = (ch: string | undefined): boolean =>
  ch !== undefined && /[A-Za-z0-9_$]/.test(ch);

export const isTagNamePart = (ch: string | undefined): boolean =>
  isIdentChar(ch) || ch === "." || ch === "-" || ch === ":";

export function skipSpaces(src: string, start: number): number {
  let i = start;
  while (i < src.length && /\s/.test(src[i] ?? "")) i += 1;
  return i;
}

export function skipJsComment(src: string, i: number): number | null {
  if (src[i] !== "/") return null;
  if (src[i + 1] === "/") {
    const nl = src.indexOf("\n", i + 2);
    return nl === -1 ? src.length : nl + 1;
  }
  if (src[i + 1] === "*") {
    const end = src.indexOf("*/", i + 2);
    return end === -1 ? src.length : end + 2;
  }
  return null;
}

export function stripLeadingJsComments(raw: string): string {
  let i = 0;
  while (i < raw.length) {
    i = skipSpaces(raw, i);
    const end = skipJsComment(raw, i);
    if (end === null) break;
    i = end;
  }
  return raw.slice(i);
}

export function readQuotedSpan(
  src: string,
  start: number,
  quote: string,
): { readonly text: string; readonly end: number } {
  let i = start + 1;
  let text = "";
  while (i < src.length) {
    const ch = src[i];
    if (ch === "\\") {
      text += src[i + 1] ?? "";
      i += 2;
    } else if (ch === quote) {
      return { text, end: i + 1 };
    } else {
      text += ch;
      i += 1;
    }
  }
  return { text, end: src.length };
}

export function readJsxAttrQuotedSpan(
  src: string,
  start: number,
  quote: string,
): { readonly text: string; readonly end: number } {
  const close = src.indexOf(quote, start + 1);
  return close === -1
    ? { text: src.slice(start + 1), end: src.length }
    : { text: src.slice(start + 1, close), end: close + 1 };
}

function noopStr(_v: string): void {
  // Default callback when caller only needs end offset.
}

export function scanTemplateLiteral(
  src: string,
  start: number,
  cbs: {
    readonly onText?: (text: string) => void;
    readonly onExpr?: (expr: string) => void;
  } = {},
): number {
  const onText = cbs.onText ?? noopStr;
  const onExpr = cbs.onExpr ?? noopStr;
  let i = start + 1;
  let buf = "";
  while (i < src.length) {
    const ch = src[i];
    if (ch === "\\") {
      buf += src[i + 1] ?? "";
      i += 2;
    } else if (ch === "`") {
      onText(buf);
      return i + 1;
    } else if (ch === "$" && src[i + 1] === "{") {
      onText(buf);
      buf = "";
      const end = skipBracedSpan(src, i + 1);
      onExpr(src.slice(i + 2, end - 1));
      i = end;
    } else {
      buf += ch;
      i += 1;
    }
  }
  onText(buf);
  return src.length;
}

export function skipJsTokenAt(src: string, i: number): number | null {
  const commentEnd = skipJsComment(src, i);
  if (commentEnd !== null) return commentEnd;
  const ch = src[i];
  if (ch === "'" || ch === '"') return readQuotedSpan(src, i, ch).end;
  if (ch === "`") return scanTemplateLiteral(src, i);
  return null;
}

const OPEN_TO_CLOSE: Readonly<Record<string, string>> = {
  "{": "}",
  "[": "]",
  "(": ")",
};
const OPEN_SET = new Set(["{", "[", "("]);
const CLOSE_SET = new Set(["}", "]", ")"]);

export function findMatchingBracket(src: string, start: number): number {
  const open = src[start] ?? "";
  const close = OPEN_TO_CLOSE[open];
  if (!close) return -1;
  let depth = 0;
  for (let i = start; i < src.length;) {
    const skipped = skipJsTokenAt(src, i);
    if (skipped !== null) {
      i = skipped;
      continue;
    }
    if (src[i] === open) depth += 1;
    else if (src[i] === close && (depth -= 1) === 0) return i;
    i += 1;
  }
  return -1;
}

export function skipBracedSpan(src: string, start: number): number {
  const close = findMatchingBracket(src, start);
  return close === -1 ? src.length : close + 1;
}

function pushTrimmed(out: string[], raw: string): void {
  const trimmed = raw.trim();
  if (trimmed) out.push(trimmed);
}

export function splitTopLevelCommas(body: string): string[] {
  const parts: string[] = [];
  let start = 0;
  let depth = 0;
  for (let i = 0; i < body.length;) {
    const skipped = skipJsTokenAt(body, i);
    if (skipped !== null) {
      i = skipped;
      continue;
    }
    const ch = body[i] ?? "";
    if (OPEN_SET.has(ch)) depth += 1;
    else if (CLOSE_SET.has(ch) && depth > 0) depth -= 1;
    else if (ch === "," && depth === 0) {
      pushTrimmed(parts, body.slice(start, i));
      start = i + 1;
    }
    i += 1;
  }
  pushTrimmed(parts, body.slice(start));
  return parts;
}

const SIMPLE_ESCAPES: Readonly<Record<string, string>> = {
  n: "\n",
  r: "\r",
  t: "\t",
  b: "\b",
  f: "\f",
  v: "\v",
  "0": "\0",
  "\\": "\\",
  "'": "'",
  '"': '"',
  "`": "`",
  $: "$",
};

function decodeHexOrUnicode(
  raw: string,
  index: number,
  esc: string,
): { readonly ch: string; readonly next: number } | null {
  const re =
    esc === "x"
      ? /^x([0-9a-fA-F]{2})/
      : /^u(?:\{([0-9a-fA-F]+)\}|([0-9a-fA-F]{4}))/;
  const m = re.exec(raw.slice(index + 1));
  const hex = m?.[1] ?? m?.[2];
  if (!m || !hex) return null;
  const cp = Number.parseInt(hex, 16);
  return cp <= 0x10ffff
    ? { ch: String.fromCodePoint(cp), next: index + 1 + m[0].length }
    : null;
}

function decodeEscapeAt(
  raw: string,
  index: number,
): { readonly ch: string; readonly next: number } {
  const esc = raw[index + 1];
  if (esc === undefined) return { ch: "", next: raw.length };
  if (esc === "\n") return { ch: "", next: index + 2 };
  if (esc === "\r") {
    return { ch: "", next: raw[index + 2] === "\n" ? index + 3 : index + 2 };
  }
  if (esc === "x" || esc === "u") {
    const hex = decodeHexOrUnicode(raw, index, esc);
    if (hex) return hex;
  }
  return { ch: SIMPLE_ESCAPES[esc] ?? esc, next: index + 2 };
}

function decodeQuotedBody(trimmed: string, q: string): string | null {
  let out = "";
  const end = trimmed.length - 1;
  for (let i = 1; i < end;) {
    const ch = trimmed[i];
    if (ch === "\\") {
      const dec = decodeEscapeAt(trimmed, i);
      if (dec.next > end) return null;
      out += dec.ch;
      i = dec.next;
    } else if (
      ch === q ||
      (q === "`" && ch === "$" && trimmed[i + 1] === "{")
    ) {
      return null;
    } else {
      out += ch;
      i += 1;
    }
  }
  return out;
}

export function decodeJsStringLiteral(expr: string): string | null {
  const trimmed = expr.trim();
  if (trimmed.length < 2) return null;
  if (trimmed.startsWith("String.raw`") && trimmed.endsWith("`")) {
    const inner = trimmed.slice("String.raw`".length, -1);
    return /(?<!\\)(?:`|(?:\$\{))/.test(inner.replace(/\\./g, ""))
      ? null
      : inner;
  }
  const q = trimmed[0];
  return (q === '"' || q === "'" || q === "`") && trimmed.at(-1) === q
    ? decodeQuotedBody(trimmed, q)
    : null;
}

export function extractExprStringLiterals(expr: string): string[] {
  const literals: string[] = [];
  for (let i = 0; i < expr.length;) {
    const commentEnd = skipJsComment(expr, i);
    if (commentEnd !== null) {
      i = commentEnd;
      continue;
    }
    const ch = expr[i];
    if (ch === '"' || ch === "'") {
      const q = readQuotedSpan(expr, i, ch);
      literals.push(q.text);
      i = q.end;
    } else if (ch === "`") {
      i = scanTemplateLiteral(expr, i, {
        onText: (t) => literals.push(t),
        onExpr: (inner) => literals.push(...extractExprStringLiterals(inner)),
      });
    } else {
      i += 1;
    }
  }
  return literals;
}

export interface ScannedJsxAttr {
  readonly name: string;
  readonly stringValue: string | null;
  readonly exprText: string | null;
}

export interface JsxScanVisitor {
  onOpenTag?: (tag: {
    readonly tagName: string;
    readonly attrs: ReadonlyMap<string, ScannedJsxAttr>;
    readonly selfClosing: boolean;
  }) => void;
  onCloseTag?: (tagName: string) => void;
  onJsxText?: (text: string) => void;
  onJsxExprText?: (text: string) => void;
  onObjectPropString?: (propName: string, value: string) => void;
}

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
  "jsx",
]);
const TWO_CHAR_OPS = new Set(["=>", "&&", "||", "??"]);

function readWord(
  src: string,
  pos: number,
  pred: (ch: string | undefined) => boolean,
): { readonly word: string; readonly end: number } {
  let end = pos;
  while (end < src.length && pred(src[end])) end += 1;
  return { word: src.slice(pos, end), end };
}

const unescapeWs = (text: string): string => text.replace(/\\([nrt])/g, " ");

class JsxScanner {
  private readonly src: string;
  private readonly visitor: JsxScanVisitor;
  private pos = 0;
  private lastToken = "";

  constructor(src: string, visitor: JsxScanVisitor) {
    this.src = src;
    this.visitor = visitor;
  }

  run(): void {
    this.scanJs();
  }

  private readTemplate(collect: boolean): string {
    const parts: string[] = [];
    this.pos = scanTemplateLiteral(this.src, this.pos, {
      onText: (t) => {
        if (collect) parts.push(unescapeWs(t));
      },
      onExpr: (expr) => {
        new JsxScanner(expr, this.visitor).run();
        if (collect) parts.push(" ");
      },
    });
    return parts.join("");
  }

  private readStringAtPos(): string | null {
    this.pos = skipSpaces(this.src, this.pos);
    const ch = this.src[this.pos];
    if (ch === '"' || ch === "'") {
      const q = readQuotedSpan(this.src, this.pos, ch);
      this.pos = q.end;
      this.lastToken = "string";
      return unescapeWs(q.text);
    }
    if (ch === "`") {
      const val = this.readTemplate(true);
      this.lastToken = "string";
      return val;
    }
    return null;
  }

  private scanBraced(emitExprText: boolean): void {
    this.pos += 1;
    this.lastToken = "{";
    if (emitExprText && this.visitor.onJsxExprText) {
      const s = this.readStringAtPos();
      if (s !== null) this.visitor.onJsxExprText(s);
    }
    this.scanJs("}");
    if (this.src[this.pos] === "}") this.pos += 1;
    this.lastToken = "}";
  }

  private readAttrVal(name: string): ScannedJsxAttr {
    this.pos = skipSpaces(this.src, this.pos);
    const ch = this.src[this.pos];
    if (ch === '"' || ch === "'") {
      const q = readQuotedSpan(this.src, this.pos, ch);
      this.pos = q.end;
      return { name, stringValue: unescapeWs(q.text), exprText: null };
    }
    if (ch === "{") {
      const exprStart = this.pos + 1;
      this.scanBraced(false);
      const expr = this.src.slice(exprStart, this.pos - 1).trim();
      return {
        name,
        stringValue: /^["']([^"'\\]*)["']$/.exec(expr)?.[1] ?? null,
        exprText: expr,
      };
    }
    return { name, stringValue: null, exprText: null };
  }

  private scanJsxAttrs(): {
    readonly attrs: Map<string, ScannedJsxAttr>;
    readonly selfClosing: boolean;
  } {
    const attrs = new Map<string, ScannedJsxAttr>();
    while (this.pos < this.src.length) {
      this.pos = skipSpaces(this.src, this.pos);
      if (this.pos >= this.src.length) break;
      if (this.src.startsWith("/>", this.pos)) {
        this.pos += 2;
        return { attrs, selfClosing: true };
      }
      if (this.src[this.pos] === ">") {
        this.pos += 1;
        return { attrs, selfClosing: false };
      }
      if (this.src[this.pos] === "{") {
        this.scanBraced(false);
        continue;
      }
      const { word: name, end } = readWord(this.src, this.pos, isTagNamePart);
      if (!name) {
        this.pos += 1;
        continue;
      }
      this.pos = skipSpaces(this.src, end);
      if (this.src[this.pos] !== "=") {
        attrs.set(name, { name, stringValue: null, exprText: null });
        continue;
      }
      this.pos += 1;
      attrs.set(name, this.readAttrVal(name));
    }
    return { attrs, selfClosing: true };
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
    this.visitor.onJsxText?.(this.src.slice(start, this.pos));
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

  private scanJsxElement(): void {
    this.pos += 1;
    if (this.src[this.pos] === ">") {
      this.pos += 1;
      this.scanJsxChildren();
      return;
    }
    const { word: tagName, end } = readWord(this.src, this.pos, isTagNamePart);
    this.pos = end;
    const { attrs, selfClosing } = this.scanJsxAttrs();
    this.visitor.onOpenTag?.({ tagName, attrs, selfClosing });
    if (!selfClosing) {
      this.scanJsxChildren();
      this.visitor.onCloseTag?.(tagName);
    }
  }

  private handleJsIdent(): void {
    const { word, end } = readWord(this.src, this.pos, isIdentChar);
    this.pos = end;
    this.lastToken = word;
    if (!this.visitor.onObjectPropString) return;
    const saved = this.pos;
    this.pos = skipSpaces(this.src, this.pos);
    if (this.src[this.pos] !== ":" || this.src[this.pos + 1] === ":") {
      this.pos = saved;
      return;
    }
    this.pos += 1;
    this.lastToken = ":";
    const str = this.readStringAtPos();
    if (str !== null) this.visitor.onObjectPropString(word, str);
  }

  private canStartJsx(): boolean {
    if (this.src[this.pos] !== "<") return false;
    if (!JSX_PRECEDING_TOKENS.has(this.lastToken)) return false;
    const next = this.src[this.pos + 1];
    return next === ">" || isIdentStart(next);
  }

  private stepJs(): void {
    const ch = this.src[this.pos] ?? "";
    if (ch === '"' || ch === "'") {
      this.pos = readQuotedSpan(this.src, this.pos, ch).end;
      this.lastToken = "string";
    } else if (ch === "`") {
      this.readTemplate(false);
      this.lastToken = "string";
    } else if (this.canStartJsx()) {
      this.scanJsxElement();
      this.lastToken = "jsx";
    } else if (isIdentStart(ch)) {
      this.handleJsIdent();
    } else if (TWO_CHAR_OPS.has(this.src.slice(this.pos, this.pos + 2))) {
      this.lastToken = this.src.slice(this.pos, this.pos + 2);
      this.pos += 2;
    } else if (ch === "{") {
      this.scanBraced(false);
    } else {
      this.lastToken = ch;
      this.pos += 1;
    }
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
}

export function scanJsxSource(src: string, visitor: JsxScanVisitor): void {
  new JsxScanner(src, visitor).run();
}

function readHtmlAttrVal(tagText: string, pos: number) {
  const q = tagText[pos];
  if (q === '"' || q === "'") {
    const parsed = readQuotedSpan(tagText, pos, q);
    return { value: parsed.text, end: parsed.end };
  }
  let end = pos;
  while (end < tagText.length && !/[\s/>]/.test(tagText[end] ?? "")) end += 1;
  return { value: tagText.slice(pos, end), end };
}

function parseHtmlOpenTag(tagText: string): {
  readonly tagName: string;
  readonly attrs: Map<string, string | null>;
} {
  const attrs = new Map<string, string | null>();
  const nameMatch = /^<([A-Za-z][A-Za-z0-9:._-]*)/.exec(tagText);
  let i = nameMatch ? nameMatch[0].length : 1;
  while (i < tagText.length) {
    i = skipSpaces(tagText, i);
    const ch = tagText[i];
    if (!ch || ch === ">" || ch === "/") break;
    const { word, end } = readWord(tagText, i, isTagNamePart);
    if (!word) {
      i += 1;
      continue;
    }
    i = skipSpaces(tagText, end);
    if (tagText[i] !== "=") {
      attrs.set(word.toLowerCase(), null);
      continue;
    }
    const parsed = readHtmlAttrVal(tagText, skipSpaces(tagText, i + 1));
    attrs.set(word.toLowerCase(), parsed.value);
    i = parsed.end;
  }
  return { tagName: nameMatch?.[1] ?? "", attrs };
}

export function scanHtmlOpenTags(
  html: string,
  onTag: (tagName: string, attrs: ReadonlyMap<string, string | null>) => void,
): void {
  const cleaned = html
    .replace(/<script\b(?:[^>"']|"[^"]*"|'[^']*')*>[\s\S]*?<\/script>/gi, " ")
    .replace(/<style\b(?:[^>"']|"[^"]*"|'[^']*')*>[\s\S]*?<\/style>/gi, " ")
    .replace(/<!--[\s\S]*?-->/g, " ");
  for (const m of cleaned.matchAll(/<[a-zA-Z](?:[^>"']|"[^"]*"|'[^']*')*>/g)) {
    const { tagName, attrs } = parseHtmlOpenTag(m[0]);
    onTag(tagName, attrs);
  }
}
