/**
 * Static JS/TSX expression helpers for compile-time validation of @/ui props:
 * string literal decoding, unique const string bindings, static object-array
 * parsing (Decision options, Checklist items, Formula parts), and lazy-loaded
 * Pele Mermaid syntax validation.
 */
import type { ParsedAttr } from "./tsx-ui-manifest.ts";

export interface StaticPropValue {
  readonly staticString: string | null;
  readonly isExplicitlyEmpty: boolean;
  readonly raw: string;
}

export interface StaticObjectItem {
  readonly props: ReadonlyMap<string, StaticPropValue>;
  readonly hasSpread: boolean;
}

export interface StaticObjectArray {
  readonly items: ReadonlyArray<StaticObjectItem | null>;
  readonly hasSpread: boolean;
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

const OPEN_TO_CLOSE: Readonly<Record<string, string>> = {
  "{": "}",
  "[": "]",
  "(": ")",
};
const OPEN_SET = new Set(["{", "[", "("]);
const CLOSE_SET = new Set(["}", "]", ")"]);

function decodeUnicodeEscape(
  raw: string,
  index: number,
): { readonly ch: string; readonly next: number } | null {
  if (raw[index + 2] === "{") {
    const end = raw.indexOf("}", index + 3);
    const hex = end === -1 ? "" : raw.slice(index + 3, end);
    if (!/^[0-9a-fA-F]+$/.test(hex)) return null;
    const cp = Number.parseInt(hex, 16);
    return cp <= 0x10ffff
      ? { ch: String.fromCodePoint(cp), next: end + 1 }
      : null;
  }
  const hex = raw.slice(index + 2, index + 6);
  return /^[0-9a-fA-F]{4}$/.test(hex)
    ? { ch: String.fromCharCode(Number.parseInt(hex, 16)), next: index + 6 }
    : null;
}

function decodeHexEscape(
  raw: string,
  index: number,
): { readonly ch: string; readonly next: number } | null {
  const hex = raw.slice(index + 2, index + 4);
  return /^[0-9a-fA-F]{2}$/.test(hex)
    ? { ch: String.fromCharCode(Number.parseInt(hex, 16)), next: index + 4 }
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
  if (esc === "x") {
    const hit = decodeHexEscape(raw, index);
    if (hit) return hit;
  }
  if (esc === "u") {
    const hit = decodeUnicodeEscape(raw, index);
    if (hit) return hit;
  }
  return { ch: SIMPLE_ESCAPES[esc] ?? esc, next: index + 2 };
}

function decodeQuotedOrTemplate(raw: string, quote: string): string | null {
  let out = "";
  let i = 1;
  const end = raw.length - 1;
  while (i < end) {
    const ch = raw[i];
    if (ch === "\\") {
      const decoded = decodeEscapeAt(raw, i);
      if (decoded.next > end) return null;
      out += decoded.ch;
      i = decoded.next;
      continue;
    }
    if (ch === quote) return null;
    if (quote === "`" && ch === "$" && raw[i + 1] === "{") return null;
    out += ch;
    i += 1;
  }
  return out;
}

function decodeStringRaw(raw: string): string | null {
  const prefix = "String.raw`";
  if (!raw.startsWith(prefix) || !raw.endsWith("`")) return null;
  const inner = raw.slice(prefix.length, -1);
  let i = 0;
  while (i < inner.length) {
    if (inner[i] === "\\") {
      i += 2;
      continue;
    }
    if (inner[i] === "`") return null;
    if (inner[i] === "$" && inner[i + 1] === "{") return null;
    i += 1;
  }
  return inner;
}

export function decodeJsStringLiteral(expr: string): string | null {
  const trimmed = expr.trim();
  if (trimmed.length < 2) return null;
  if (trimmed.startsWith("String.raw`")) return decodeStringRaw(trimmed);
  const first = trimmed[0];
  const last = trimmed.at(-1);
  if ((first === '"' || first === "'" || first === "`") && last === first) {
    return decodeQuotedOrTemplate(trimmed, first);
  }
  return null;
}

function skipComment(text: string, i: number): number | null {
  if (text[i] !== "/") return null;
  if (text[i + 1] === "/") {
    const nl = text.indexOf("\n", i + 2);
    return nl === -1 ? text.length : nl + 1;
  }
  if (text[i + 1] === "*") {
    const end = text.indexOf("*/", i + 2);
    return end === -1 ? text.length : end + 2;
  }
  return null;
}

function skipQuoted(text: string, start: number, quote: string): number {
  let i = start + 1;
  while (i < text.length) {
    if (text[i] === "\\") i += 2;
    else if (text[i] === quote) return i + 1;
    else i += 1;
  }
  return text.length;
}

function skipTemplate(text: string, start: number): number {
  let i = start + 1;
  while (i < text.length) {
    const ch = text[i];
    if (ch === "\\") {
      i += 2;
    } else if (ch === "`") {
      return i + 1;
    } else if (ch === "$" && text[i + 1] === "{") {
      const close = findMatchingBracket(text, i + 1);
      i = close === -1 ? text.length : close + 1;
    } else {
      i += 1;
    }
  }
  return text.length;
}

function skipStringOrTemplate(text: string, start: number): number | null {
  const ch = text[start];
  if (ch === '"' || ch === "'") return skipQuoted(text, start, ch);
  if (ch === "`") return skipTemplate(text, start);
  return null;
}

function skipJsNoise(text: string, i: number): number | null {
  return skipComment(text, i) ?? skipStringOrTemplate(text, i);
}

function findMatchingBracket(text: string, start: number): number {
  const open = text[start] ?? "";
  const close = OPEN_TO_CLOSE[open];
  if (!close) return -1;
  let depth = 0;
  let i = start;
  while (i < text.length) {
    const skipped = skipJsNoise(text, i);
    if (skipped !== null) {
      i = skipped;
      continue;
    }
    if (text[i] === open) depth += 1;
    else if (text[i] === close) {
      depth -= 1;
      if (depth === 0) return i;
    }
    i += 1;
  }
  return -1;
}

function pushTrimmed(out: string[], raw: string): void {
  const trimmed = raw.trim();
  if (trimmed.length > 0) out.push(trimmed);
}

function splitTopLevelCommas(body: string): string[] {
  const parts: string[] = [];
  let start = 0;
  let depth = 0;
  let i = 0;
  while (i < body.length) {
    const skipped = skipJsNoise(body, i);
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

function stripLeadingComments(raw: string): string {
  let i = 0;
  while (i < raw.length) {
    while (i < raw.length && /\s/.test(raw[i] ?? "")) i += 1;
    const commentEnd = skipComment(raw, i);
    if (commentEnd === null) break;
    i = commentEnd;
  }
  return raw.slice(i);
}

function readPropertyKey(
  cleaned: string,
): { readonly key: string; readonly rest: string } | null {
  const identMatch = /^([A-Za-z_$][\w$]*)\s*([\s\S]*)$/.exec(cleaned);
  if (identMatch?.[1]) {
    return { key: identMatch[1], rest: identMatch[2] ?? "" };
  }
  if (cleaned[0] === '"' || cleaned[0] === "'") {
    const end = skipQuoted(cleaned, 0, cleaned[0]);
    const key = decodeJsStringLiteral(cleaned.slice(0, end));
    if (key) return { key, rest: cleaned.slice(end).trimStart() };
  }
  return null;
}

function parseObjectProperty(
  entry: string,
  props: Map<string, StaticPropValue>,
): boolean {
  const cleaned = stripLeadingComments(entry).trim();
  if (!cleaned) return false;
  if (cleaned.startsWith("...")) return true;
  const parsedKey = readPropertyKey(cleaned);
  if (!parsedKey) return false;
  const { key, rest } = parsedKey;
  if (rest.length === 0) {
    props.set(key, { staticString: null, isExplicitlyEmpty: false, raw: key });
    return false;
  }
  if (!rest.startsWith(":")) return false;
  const valRaw = stripLeadingComments(rest.slice(1)).trim();
  const staticString = decodeJsStringLiteral(valRaw);
  const isExplicitlyEmpty =
    (staticString !== null && staticString.trim().length === 0) ||
    valRaw === "undefined" ||
    valRaw === "null";
  props.set(key, { staticString, isExplicitlyEmpty, raw: valRaw });
  return false;
}

function parseStaticObjectItem(rawEntry: string): StaticObjectItem | null {
  const cleaned = stripLeadingComments(rawEntry).trim();
  if (!cleaned.startsWith("{") || !cleaned.endsWith("}")) return null;
  if (findMatchingBracket(cleaned, 0) !== cleaned.length - 1) return null;
  const props = new Map<string, StaticPropValue>();
  let hasSpread = false;
  for (const part of splitTopLevelCommas(cleaned.slice(1, -1))) {
    if (parseObjectProperty(part, props)) hasSpread = true;
  }
  return { props, hasSpread };
}

export function parseStaticObjectArray(expr: string): StaticObjectArray | null {
  const trimmed = stripLeadingComments(expr).trim();
  if (!trimmed.startsWith("[") || !trimmed.endsWith("]")) return null;
  if (findMatchingBracket(trimmed, 0) !== trimmed.length - 1) return null;
  const rawItems = splitTopLevelCommas(trimmed.slice(1, -1));
  const items: Array<StaticObjectItem | null> = [];
  let hasSpread = false;
  for (const entry of rawItems) {
    const cleaned = stripLeadingComments(entry).trim();
    if (!cleaned) continue;
    if (cleaned.startsWith("...")) {
      hasSpread = true;
      continue;
    }
    items.push(parseStaticObjectItem(cleaned));
  }
  return { items, hasSpread };
}

function readStaticStringAt(source: string, pos: number): string | null {
  const start = source.startsWith("String.raw`", pos)
    ? pos + "String.raw".length
    : pos;
  const end = skipStringOrTemplate(source, start);
  return end === null ? null : decodeJsStringLiteral(source.slice(pos, end));
}

export function extractConstStringBindings(
  source: string,
): Map<string, string> {
  const bindings = new Map<string, string>();
  const ambiguous = new Set<string>();
  const re =
    /(?<![A-Za-z0-9_$.])const\s+([A-Za-z_$][\w$]*)(?:\s*:\s*string)?\s*=\s*/g;
  for (const match of source.matchAll(re)) {
    const name = match[1];
    if (!name) continue;
    let pos = match.index + match[0].length;
    while (pos < source.length && /\s/.test(source[pos] ?? "")) pos += 1;
    const decoded = readStaticStringAt(source, pos);
    if (decoded === null || bindings.has(name) || ambiguous.has(name)) {
      ambiguous.add(name);
      bindings.delete(name);
      continue;
    }
    bindings.set(name, decoded);
  }
  return bindings;
}

export function resolveAttrStaticString(
  attr: ParsedAttr | undefined,
  constStrings?: ReadonlyMap<string, string>,
): string | null {
  if (!attr) return null;
  if (attr.exprText === null) return attr.stringValue;
  const decoded = decodeJsStringLiteral(attr.exprText);
  if (decoded !== null) return decoded;
  const trimmed = attr.exprText.trim();
  if (/^[A-Za-z_$][\w$]*$/.test(trimmed)) {
    return constStrings?.get(trimmed) ?? null;
  }
  return null;
}

let peleModulePromise: Promise<typeof import("pele")> | null = null;

async function loadPele(): Promise<typeof import("pele")> {
  peleModulePromise ??= import("pele");
  return peleModulePromise;
}

export async function validateStaticDiagrams(
  sources: readonly string[],
): Promise<string[]> {
  if (sources.length === 0) return [];
  const errors: string[] = [];
  let pele: typeof import("pele") | null = null;
  for (const diagramSource of sources) {
    if (diagramSource.trim().length === 0) {
      errors.push('<Diagram> requires a non-empty Mermaid "source" string.');
      continue;
    }
    pele ??= await loadPele();
    try {
      pele.parse(diagramSource);
    } catch (err: unknown) {
      const detail = err instanceof Error ? err.message : String(err);
      errors.push(`Invalid <Diagram> Mermaid syntax: ${detail}`);
    }
  }
  return errors;
}
