import type { ArtifactKind } from "@ryansaxe/pair-protocol";

const ANONYMOUS_DECISION = Symbol("anonymous-decision");
type DecisionTagResult = string | typeof ANONYMOUS_DECISION | null;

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

function isIdentStart(ch: string | undefined): boolean {
  return ch !== undefined && /[A-Za-z_$]/.test(ch);
}

function isIdentChar(ch: string | undefined): boolean {
  return ch !== undefined && /[A-Za-z0-9_$]/.test(ch);
}

function isTagNamePart(ch: string | undefined): boolean {
  return isIdentChar(ch) || ch === "." || ch === "-" || ch === ":";
}

function skipSpaces(src: string, start: number): number {
  let i = start;
  while (i < src.length && /\s/.test(src[i] ?? "")) i += 1;
  return i;
}

function skipJsComment(src: string, i: number): number | null {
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

function skipQuoted(src: string, start: number, quote: string): number {
  let i = start + 1;
  while (i < src.length) {
    if (src[i] === "\\") {
      i += 2;
      continue;
    }
    if (src[i] === quote) return i + 1;
    i += 1;
  }
  return src.length;
}

function readQuotedValue(
  src: string,
  start: number,
  quote: string,
): { readonly value: string; readonly end: number } {
  const end = skipQuoted(src, start, quote);
  const innerEnd = end > start + 1 && src[end - 1] === quote ? end - 1 : end;
  return { value: src.slice(start + 1, innerEnd), end };
}

function isDecisionTagOrKind(
  tagName: string,
  attrs: ReadonlyMap<string, string | null>,
): boolean {
  return (
    tagName === "Decision" ||
    attrs.get("data-pair-kind")?.toLowerCase() === "decision"
  );
}

function classifyDecisionAttrs(
  tagName: string,
  attrs: ReadonlyMap<string, string | null>,
): DecisionTagResult {
  const named = attrs.get("data-choice-group") || attrs.get("data-choice");
  if (named) return named;
  if (isDecisionTagOrKind(tagName, attrs)) {
    return attrs.get("id") || ANONYMOUS_DECISION;
  }
  if (attrs.has("data-choice")) return ANONYMOUS_DECISION;
  const cls = attrs.get("class") ?? attrs.get("className") ?? "";
  return /\bdecision\b/i.test(cls) ? ANONYMOUS_DECISION : null;
}

function recordDecision(
  result: DecisionTagResult,
  named: Set<string>,
  counter: { anonymous: number },
): void {
  if (result === ANONYMOUS_DECISION) counter.anonymous += 1;
  else if (result !== null) named.add(result);
}

class TsxDecisionScanner {
  private readonly src: string;
  private pos = 0;
  private lastToken = "";
  private readonly named = new Set<string>();
  private readonly counter = { anonymous: 0 };

  constructor(src: string) {
    this.src = src;
  }

  run(): number {
    this.scanJs();
    return this.named.size + this.counter.anonymous;
  }

  private readWord(pred: (ch: string | undefined) => boolean): string {
    const start = this.pos;
    while (this.pos < this.src.length && pred(this.src[this.pos])) {
      this.pos += 1;
    }
    return this.src.slice(start, this.pos);
  }

  private scanTemplate(): void {
    this.pos += 1;
    while (this.pos < this.src.length) {
      const ch = this.src[this.pos];
      if (ch === "\\") {
        this.pos += 2;
      } else if (ch === "`") {
        this.pos += 1;
        return;
      } else if (ch === "$" && this.src[this.pos + 1] === "{") {
        this.pos += 1;
        this.scanBraced();
      } else {
        this.pos += 1;
      }
    }
  }

  private scanBraced(): void {
    this.pos += 1;
    this.lastToken = "{";
    this.scanJs("}");
    if (this.src[this.pos] === "}") this.pos += 1;
    this.lastToken = "}";
  }

  private handleJsPunctuation(): void {
    const two = this.src.slice(this.pos, this.pos + 2);
    if (two === "=>" || two === "&&" || two === "||" || two === "??") {
      this.lastToken = two;
      this.pos += 2;
      return;
    }
    const ch = this.src[this.pos] ?? "";
    if (ch === "{") {
      this.scanBraced();
      return;
    }
    this.pos += 1;
    this.lastToken = ch;
  }

  private canStartJsxAtPos(): boolean {
    if (this.src[this.pos] !== "<") return false;
    if (!JSX_PRECEDING_TOKENS.has(this.lastToken)) return false;
    const next = this.src[this.pos + 1];
    return next === ">" || isIdentStart(next);
  }

  private stepJs(): void {
    const ch = this.src[this.pos];
    if (ch === '"' || ch === "'") {
      this.pos = skipQuoted(this.src, this.pos, ch);
      this.lastToken = "string";
    } else if (ch === "`") {
      this.scanTemplate();
      this.lastToken = "string";
    } else if (this.canStartJsxAtPos()) {
      this.scanJsxElement();
      this.lastToken = "jsx";
    } else if (isIdentStart(ch)) {
      this.lastToken = this.readWord(isIdentChar);
    } else {
      this.handleJsPunctuation();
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

  private readJsxAttrValue(): string | null {
    this.pos = skipSpaces(this.src, this.pos);
    const ch = this.src[this.pos];
    if (ch === '"' || ch === "'") {
      const q = readQuotedValue(this.src, this.pos, ch);
      this.pos = q.end;
      return q.value;
    }
    if (ch === "{") {
      const exprStart = this.pos + 1;
      this.scanBraced();
      const expr = this.src.slice(exprStart, this.pos - 1).trim();
      const quoted = /^["']([^"'\\]*)["']$/.exec(expr);
      return quoted?.[1] ?? null;
    }
    return null;
  }

  private scanJsxAttrs(): {
    readonly attrs: Map<string, string | null>;
    readonly selfClosing: boolean;
  } {
    const attrs = new Map<string, string | null>();
    while (this.pos < this.src.length) {
      this.pos = skipSpaces(this.src, this.pos);
      if (this.pos >= this.src.length) return { attrs, selfClosing: true };
      if (this.src.startsWith("/>", this.pos)) {
        this.pos += 2;
        return { attrs, selfClosing: true };
      }
      if (this.src[this.pos] === ">") {
        this.pos += 1;
        return { attrs, selfClosing: false };
      }
      if (this.src[this.pos] === "{") {
        this.scanBraced();
        continue;
      }
      const name = this.readWord(isTagNamePart);
      if (!name) {
        this.pos += 1;
        continue;
      }
      this.pos = skipSpaces(this.src, this.pos);
      if (this.src[this.pos] !== "=") {
        attrs.set(name, null);
        continue;
      }
      this.pos += 1;
      attrs.set(name, this.readJsxAttrValue());
    }
    return { attrs, selfClosing: true };
  }

  private scanJsxElement(): void {
    this.pos += 1;
    if (this.src[this.pos] === ">") {
      this.pos += 1;
      this.scanJsxChildren();
      return;
    }
    const tagName = this.readWord(isTagNamePart);
    const { attrs, selfClosing } = this.scanJsxAttrs();
    recordDecision(
      classifyDecisionAttrs(tagName, attrs),
      this.named,
      this.counter,
    );
    if (!selfClosing) this.scanJsxChildren();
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
        this.scanBraced();
      } else {
        this.pos += 1;
      }
    }
  }
}

function stripHtmlNonMarkup(html: string): string {
  return html
    .replace(/<script\b(?:[^>"']|"[^"]*"|'[^']*')*>[\s\S]*?<\/script>/gi, " ")
    .replace(/<style\b(?:[^>"']|"[^"]*"|'[^']*')*>[\s\S]*?<\/style>/gi, " ")
    .replace(/<!--[\s\S]*?-->/g, " ");
}

function readHtmlAttrValue(
  tagText: string,
  pos: number,
): { readonly value: string; readonly end: number } {
  const q = tagText[pos];
  if (q === '"' || q === "'") return readQuotedValue(tagText, pos, q);
  let end = pos;
  while (end < tagText.length && !/[\s/>]/.test(tagText[end] ?? "")) end += 1;
  return { value: tagText.slice(pos, end), end };
}

function readHtmlAttrName(
  tagText: string,
  pos: number,
): { readonly name: string; readonly end: number } {
  let end = pos;
  while (end < tagText.length && isTagNamePart(tagText[end])) end += 1;
  return { name: tagText.slice(pos, end).toLowerCase(), end };
}

function parseHtmlTagAttrs(tagText: string): {
  readonly tagName: string;
  readonly attrs: Map<string, string | null>;
} {
  const attrs = new Map<string, string | null>();
  const nameMatch = /^<([A-Za-z][A-Za-z0-9:._-]*)/.exec(tagText);
  const tagName = nameMatch?.[1] ?? "";
  let i = nameMatch ? nameMatch[0].length : 1;
  while (i < tagText.length) {
    i = skipSpaces(tagText, i);
    const ch = tagText[i];
    if (!ch || ch === ">" || ch === "/") break;
    const attr = readHtmlAttrName(tagText, i);
    if (!attr.name) {
      i += 1;
      continue;
    }
    i = skipSpaces(tagText, attr.end);
    if (tagText[i] !== "=") {
      attrs.set(attr.name, null);
      continue;
    }
    const parsed = readHtmlAttrValue(tagText, skipSpaces(tagText, i + 1));
    attrs.set(attr.name, parsed.value);
    i = parsed.end;
  }
  return { tagName, attrs };
}

function countHtmlOpenDecisions(html: string): number {
  const cleaned = stripHtmlNonMarkup(html);
  const openTagRe = /<[a-zA-Z](?:[^>"']|"[^"]*"|'[^']*')*>/g;
  const named = new Set<string>();
  const counter = { anonymous: 0 };
  for (const match of cleaned.matchAll(openTagRe)) {
    const { tagName, attrs } = parseHtmlTagAttrs(match[0]);
    recordDecision(classifyDecisionAttrs(tagName, attrs), named, counter);
  }
  return named.size + counter.anonymous;
}

function looksLikeTsxSource(source: string): boolean {
  if (/(?:<!doctype\b|<!--|<script\b|<style\b)/i.test(source)) return false;
  return (
    /\b(?:import|export|function|const|let|var|return)\b/.test(source) ||
    /\/\*|\/\//.test(source) ||
    /<[A-Z]/.test(source)
  );
}

export function scanOpenDecisions(source: string, kind?: ArtifactKind): number {
  if (kind === "tsx") return new TsxDecisionScanner(source).run();
  if (kind === "html") return countHtmlOpenDecisions(source);
  return looksLikeTsxSource(source)
    ? new TsxDecisionScanner(source).run()
    : countHtmlOpenDecisions(source);
}
