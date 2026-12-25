/**
 * Single-pass TSX source analyzer (UI prop errors, unmapped Tailwind token
 * errors, stacked <Badge> errors, contrast warnings, and static <Diagram>
 * extraction) + top-level compile validation entry point.
 */
import { validateCompiledBundle } from "./tsx-bundle-validate.ts";
import {
  isIdentChar,
  readQuotedSpan,
  scanTemplateLiteral,
  skipBracedSpan,
  skipJsComment,
  skipSpaces,
} from "./tsx-lex.ts";
import {
  extractConstStringBindings,
  resolveAttrStaticString,
  validateStaticDiagrams,
} from "./tsx-static.ts";
import {
  RADIX_VALUE_EXPORTS,
  UI_VALUE_EXPORTS,
  checkStackedBadgeErrors,
  checkUiTagErrors,
  collectClassNameFindings,
} from "./tsx-ui-rules.ts";
import type { ParsedAttr, ParsedTag } from "./tsx-ui-rules.ts";

export { RADIX_VALUE_EXPORTS, UI_VALUE_EXPORTS };
export {
  isIdentChar,
  readQuotedSpan,
  skipBracedSpan,
  skipJsComment,
  skipJsTokenAt,
  skipSpaces,
} from "./tsx-lex.ts";

const UI_IMPORT_RE =
  /import\s*\{([^}]+)\}\s*from\s*["'](?:@\/ui(?:\/radix)?|@ryansaxe\/pair-ui(?:\/radix)?|@pair-mcp\/sdk)["']/g;
const CLASS_ATTR_NAMES = new Set(["className", "wrapperClassName"]);

function extractExprStringLiterals(expr: string): string[] {
  const literals: string[] = [];
  let i = 0;
  while (i < expr.length) {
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
      continue;
    }
    if (ch === "`") {
      i = scanTemplateLiteral(expr, i, {
        onText: (text) => literals.push(text),
        onExpr: (inner) => literals.push(...extractExprStringLiterals(inner)),
      });
      continue;
    }
    i += 1;
  }
  return literals;
}

function parseUiComponentImports(source: string): Map<string, string> {
  const map = new Map<string, string>();
  for (const match of source.matchAll(UI_IMPORT_RE)) {
    for (const raw of (match[1] ?? "").split(",")) {
      const cleaned = raw.replace(/^\s*type\s+/, "").trim();
      if (!cleaned) continue;
      const [importedRaw, localRaw] = cleaned.split(/\s+as\s+/);
      const imported = (importedRaw ?? "").trim();
      const local = (localRaw ?? imported).trim();
      if (/^[A-Z]/.test(imported) && /^[A-Za-z_$][\w$]*$/.test(local)) {
        map.set(local, imported);
      }
    }
  }
  return map;
}

function readJsxAttrQuotedSpan(
  source: string,
  start: number,
  quote: string,
): { readonly text: string; readonly end: number } {
  const close = source.indexOf(quote, start + 1);
  if (close === -1) {
    return { text: source.slice(start + 1), end: source.length };
  }
  return { text: source.slice(start + 1, close), end: close + 1 };
}

function readAttrValue(
  source: string,
  pos: number,
): {
  readonly stringValue: string | null;
  readonly exprText: string | null;
  readonly classLiterals: string[];
  readonly end: number;
} {
  const ch = source[pos];
  if (ch === '"' || ch === "'") {
    const q = readJsxAttrQuotedSpan(source, pos, ch);
    return {
      stringValue: q.text,
      exprText: null,
      classLiterals: [q.text],
      end: q.end,
    };
  }
  if (ch === "{") {
    const end = skipBracedSpan(source, pos);
    const expr = source.slice(pos + 1, end - 1).trim();
    const quoted = /^["']([^"'\\]*)["']$/.exec(expr);
    return {
      stringValue: quoted ? (quoted[1] ?? null) : null,
      exprText: expr,
      classLiterals: extractExprStringLiterals(expr),
      end,
    };
  }
  return { stringValue: null, exprText: null, classLiterals: [], end: pos };
}

function readTagAttrs(
  source: string,
  start: number,
  classGroups: string[][],
): {
  readonly attrs: Map<string, ParsedAttr>;
  readonly selfClosing: boolean;
  readonly end: number;
} | null {
  const attrs = new Map<string, ParsedAttr>();
  let i = start;
  while (i < source.length) {
    i = skipSpaces(source, i);
    if (source.startsWith("/>", i)) {
      return { attrs, selfClosing: true, end: i + 2 };
    }
    if (source[i] === ">") return { attrs, selfClosing: false, end: i + 1 };
    if (source[i] === "{") {
      i = skipBracedSpan(source, i);
      continue;
    }
    const name = /^[A-Za-z_$][\w$-]*/.exec(source.slice(i))?.[0];
    if (!name) return null;
    i = skipSpaces(source, i + name.length);
    if (source[i] !== "=") {
      attrs.set(name, { name, stringValue: null, exprText: null });
      continue;
    }
    const val = readAttrValue(source, skipSpaces(source, i + 1));
    attrs.set(name, {
      name,
      stringValue: val.stringValue,
      exprText: val.exprText,
    });
    if (CLASS_ATTR_NAMES.has(name) && val.classLiterals.length > 0) {
      classGroups.push(val.classLiterals);
    }
    i = val.end;
  }
  return null;
}

function matchClassAttrName(source: string, pos: number): string | null {
  if (isIdentChar(source[pos - 1])) return null;
  if (source.startsWith("wrapperClassName", pos)) return "wrapperClassName";
  if (source.startsWith("className", pos)) return "className";
  return null;
}

function tryReadClassNameAttr(
  source: string,
  pos: number,
): { readonly literals: string[]; readonly end: number } | null {
  const attrName = matchClassAttrName(source, pos);
  if (!attrName) return null;
  const eqPos = skipSpaces(source, pos + attrName.length);
  if (source[eqPos] !== "=") return null;
  const val = readAttrValue(source, skipSpaces(source, eqPos + 1));
  return val.end > eqPos ? { literals: val.classLiterals, end: val.end } : null;
}

function tryReadUiTag(opts: {
  readonly source: string;
  readonly pos: number;
  readonly imports: ReadonlyMap<string, string>;
  readonly classGroups: string[][];
}): { readonly tag: ParsedTag; readonly end: number } | null {
  const { source, pos, imports, classGroups } = opts;
  if (source[pos] !== "<") return null;
  const localName = /^([A-Z][\w$]*)[\s/>]/.exec(source.slice(pos + 1))?.[1];
  const canonical = localName ? imports.get(localName) : undefined;
  if (!localName || !canonical) return null;
  const parsed = readTagAttrs(source, pos + 1 + localName.length, classGroups);
  if (!parsed) return null;
  const closeToken = `</${localName}>`;
  const closeIdx = parsed.selfClosing
    ? -1
    : source.indexOf(closeToken, parsed.end);
  return {
    tag: {
      canonical,
      localName,
      attrs: parsed.attrs,
      hasChildren:
        closeIdx !== -1 && source.slice(parsed.end, closeIdx).trim().length > 0,
      closeEnd: closeIdx === -1 ? parsed.end : closeIdx + closeToken.length,
    },
    end: parsed.end,
  };
}

function scanSourceOnce(
  source: string,
  imports: ReadonlyMap<string, string>,
): { readonly tags: ParsedTag[]; readonly classGroups: string[][] } {
  const tags: ParsedTag[] = [];
  const classGroups: string[][] = [];
  let i = 0;

  while (i < source.length) {
    const commentEnd = skipJsComment(source, i);
    if (commentEnd !== null) {
      i = commentEnd;
      continue;
    }
    const ch = source[i];
    if (ch === '"' || ch === "'" || ch === "`") {
      i = readQuotedSpan(source, i, ch).end;
      continue;
    }
    const tagHit = tryReadUiTag({ source, pos: i, imports, classGroups });
    if (tagHit) {
      tags.push(tagHit.tag);
      i = tagHit.end;
      continue;
    }
    const cls = tryReadClassNameAttr(source, i);
    if (cls) {
      if (cls.literals.length > 0) classGroups.push(cls.literals);
      i = cls.end;
      continue;
    }
    i += 1;
  }
  return { tags, classGroups };
}

export function analyzeTsxSource(source: string): {
  readonly errors: string[];
  readonly warnings: string[];
  readonly diagramSources: string[];
} {
  const imports = parseUiComponentImports(source);
  const { tags, classGroups } = scanSourceOnce(source, imports);
  const constStrings = extractConstStringBindings(source);

  const errorMap = new Map<string, string>();
  const addError = (key: string, msg: string): void => {
    if (!errorMap.has(key)) errorMap.set(key, msg);
  };
  const diagramSources: string[] = [];
  for (const tag of tags) {
    checkUiTagErrors(tag, addError, constStrings);
    if (tag.canonical === "Diagram" && tag.attrs.has("source")) {
      const staticSource = resolveAttrStaticString(
        tag.attrs.get("source"),
        constStrings,
      );
      if (staticSource !== null) diagramSources.push(staticSource);
    }
  }

  checkStackedBadgeErrors({ source, tags, imports, add: addError });
  const classFindings = collectClassNameFindings(classGroups);

  return {
    errors: [...errorMap.values(), ...classFindings.errors],
    warnings: classFindings.warnings,
    diagramSources,
  };
}

export function collectTsxAuthoringWarnings(source: string): string[] {
  return analyzeTsxSource(source).warnings;
}

export async function validateAndAnalyzeTsx(input: {
  readonly source: string;
  readonly code: string;
  readonly exports: readonly string[];
  readonly kind: "artifact" | "reply";
}): Promise<string[]> {
  validateCompiledBundle({
    code: input.code,
    exports: input.exports,
    kind: input.kind,
  });

  const { errors, warnings, diagramSources } = analyzeTsxSource(input.source);
  const diagramErrors = await validateStaticDiagrams(diagramSources);
  const allErrors = [...errors, ...diagramErrors];
  if (allErrors.length === 1) {
    throw new Error(`TSX validation error: ${allErrors[0]}`);
  }
  if (allErrors.length > 1) {
    throw new Error(`TSX validation errors:\n- ${allErrors.join("\n- ")}`);
  }
  return warnings;
}
