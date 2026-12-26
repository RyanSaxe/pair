/**
 * Single-pass TSX source analyzer (UI prop errors, unmapped Tailwind token
 * errors, stacked <Badge> errors, contrast warnings, and static <Diagram>
 * extraction) + top-level compile validation entry point.
 */
import {
  isIdentChar,
  readQuotedSpan,
  scanTemplateLiteral,
  skipBracedSpan,
  skipJsComment,
  skipSpaces,
  validateCompiledBundle,
} from "./tsx-bundle-validate.ts";
import {
  extractConstStringBindings,
  parseStaticObjectArray,
  resolveAttrStaticString,
  validateStaticDiagrams,
} from "./tsx-static.ts";
import type { StaticObjectItem } from "./tsx-static.ts";
import {
  RADIX_VALUE_EXPORTS,
  UI_PROP_RULES,
  UI_VALUE_EXPORTS,
  checkStackedBadgeErrors,
  collectClassNameFindings,
} from "./tsx-ui-manifest.ts";
import type { AddFinding, ParsedAttr, ParsedTag } from "./tsx-ui-manifest.ts";

export { RADIX_VALUE_EXPORTS, UI_VALUE_EXPORTS };
export {
  isIdentChar,
  readQuotedSpan,
  skipBracedSpan,
  skipJsComment,
  skipJsTokenAt,
  skipSpaces,
} from "./tsx-bundle-validate.ts";

const FORMULA_PART_ID_RE = /^[a-zA-Z0-9_-]+$/;
const MAX_FORMULA_PARTS = 6;

function checkDecisionOptionItem(
  item: StaticObjectItem,
  add: AddFinding,
): void {
  const valProp = item.props.get("value");
  const idProp = item.props.get("id");
  const hasVal = valProp !== undefined && !valProp.isExplicitlyEmpty;
  const hasId = idProp !== undefined && !idProp.isExplicitlyEmpty;
  if (hasVal || hasId) return;
  if (!valProp && !idProp) {
    if (!item.hasSpread) {
      add(
        "ui-decision-option-key",
        '<Decision> every option must include a non-empty "value" (or "id") string.',
      );
    }
    return;
  }
  const keyName = valProp ? "value" : "id";
  add(
    "ui-decision-option-empty",
    `<Decision> option "${keyName}" must be a non-empty string.`,
  );
}

function checkChecklistItemEntry(
  item: StaticObjectItem,
  add: AddFinding,
): void {
  const idProp = item.props.get("id");
  if (!idProp && !item.hasSpread) {
    if (item.props.has("value")) {
      add(
        "ui-checklist-item-value",
        '<Checklist> items require "id" (non-empty string), not "value".',
      );
    } else {
      add(
        "ui-checklist-item-id",
        '<Checklist> every item must include a non-empty "id" string.',
      );
    }
    return;
  }
  if (idProp?.isExplicitlyEmpty) {
    add(
      "ui-checklist-item-empty",
      '<Checklist> item "id" must be a non-empty string.',
    );
  }
}

function collectFormulaPartIds(
  items: ReadonlyArray<StaticObjectItem | null>,
  add: AddFinding,
): { readonly seenIds: Set<string>; readonly allStatic: boolean } {
  const seenIds = new Set<string>();
  let allStatic = true;
  for (let idx = 0; idx < items.length; idx += 1) {
    const item = items[idx];
    if (!item) {
      allStatic = false;
      continue;
    }
    const idProp = item.props.get("id");
    if (!idProp) {
      if (item.hasSpread) allStatic = false;
      else seenIds.add(`part-${idx}`);
      continue;
    }
    if (idProp.isExplicitlyEmpty) {
      add(
        "ui-formula-part-id-empty",
        '<Formula> part "id" must be a non-empty string matching ^[a-zA-Z0-9_-]+$.',
      );
      allStatic = false;
      continue;
    }
    if (idProp.staticString === null) {
      allStatic = false;
      continue;
    }
    const trimmed = idProp.staticString.trim();
    if (!FORMULA_PART_ID_RE.test(trimmed)) {
      add(
        `ui-formula-part-id-invalid:${trimmed}`,
        `<Formula> part id "${idProp.staticString}" is invalid (expected ^[a-zA-Z0-9_-]+$).`,
      );
    } else if (seenIds.has(trimmed)) {
      add(
        `ui-formula-part-id-dup:${trimmed}`,
        `<Formula> duplicate part id "${trimmed}".`,
      );
    } else {
      seenIds.add(trimmed);
    }
  }
  return { seenIds, allStatic };
}

function checkFormulaTexPartLinks(opts: {
  readonly staticTex: string;
  readonly hasPartsProp: boolean;
  readonly knownIds: ReadonlySet<string> | null;
  readonly add: AddFinding;
}): void {
  for (const match of opts.staticTex.matchAll(/\\part\{([^}]*)\}/g)) {
    const id = match[1] ?? "";
    if (!opts.hasPartsProp) {
      opts.add(
        `ui-formula-part-missing-prop:${id}`,
        `<Formula> uses \\part{${id}} in "tex" without a "parts" prop.`,
      );
    } else if (opts.knownIds !== null && !opts.knownIds.has(id)) {
      opts.add(
        `ui-formula-part-unmatched:${id}`,
        `<Formula> \\part{${id}} in "tex" has no matching entry in "parts".`,
      );
    }
  }
}

function checkFormulaPartsAndTex(
  tag: ParsedTag,
  add: AddFinding,
  constStrings?: ReadonlyMap<string, string>,
): void {
  const partsAttr = tag.attrs.get("parts");
  const parsedParts = partsAttr?.exprText
    ? parseStaticObjectArray(partsAttr.exprText)
    : null;
  let knownIds: Set<string> | null = null;
  if (parsedParts !== null) {
    if (parsedParts.items.length > MAX_FORMULA_PARTS) {
      add(
        "ui-formula-parts-limit",
        `<Formula> supports at most ${MAX_FORMULA_PARTS} annotated parts (found ${parsedParts.items.length}). Split complex equations into separate <Formula> blocks.`,
      );
    }
    const collected = collectFormulaPartIds(parsedParts.items, add);
    if (!parsedParts.hasSpread && collected.allStatic) {
      knownIds = collected.seenIds;
    }
  }
  const staticTex = resolveAttrStaticString(tag.attrs.get("tex"), constStrings);
  if (staticTex === null) return;
  checkFormulaTexPartLinks({
    staticTex,
    hasPartsProp: partsAttr !== undefined,
    knownIds,
    add,
  });
}

const SPECIAL_CHECKS: Readonly<
  Record<
    string,
    (
      tag: ParsedTag,
      add: AddFinding,
      constStrings?: ReadonlyMap<string, string>,
    ) => void
  >
> = {
  DataTable(tag, add) {
    const colsExpr = tag.attrs.get("columns")?.exprText ?? "";
    if (
      colsExpr.startsWith("[") &&
      /\b(?:label|title|accessorKey|field)\s*:/.test(colsExpr) &&
      !/\bheader\s*:/.test(colsExpr)
    ) {
      add(
        "ui-datatable-col-header",
        '<DataTable> column definitions require "{ key, header }" (found label/title/accessorKey/field without "header", which renders blank column headers).',
      );
    }
  },
  Decision(tag, add) {
    const optsExpr = tag.attrs.get("options")?.exprText;
    if (!optsExpr) return;
    const parsed = parseStaticObjectArray(optsExpr);
    if (!parsed) return;
    for (const item of parsed.items) {
      if (item) checkDecisionOptionItem(item, add);
    }
  },
  Checklist(tag, add) {
    const itemsExpr = tag.attrs.get("items")?.exprText;
    if (!itemsExpr) return;
    const parsed = parseStaticObjectArray(itemsExpr);
    if (!parsed) return;
    for (const item of parsed.items) {
      if (item) checkChecklistItemEntry(item, add);
    }
  },
  CodeView(tag, add) {
    if (tag.attrs.has("before") !== tag.attrs.has("after")) {
      add(
        "ui-codeview-diff-pair",
        '<CodeView> diff mode requires both "before" and "after" props together.',
      );
    }
  },
  Formula(tag, add, constStrings) {
    if (tag.attrs.has("inline") && tag.attrs.has("parts")) {
      add(
        "ui-formula-inline-parts",
        '<Formula> cannot combine "inline" with "parts" (Temml rejects \\part inside inline mode).',
      );
    }
    const texExpr = tag.attrs.get("tex")?.exprText ?? "";
    if (
      texExpr.length > 0 &&
      !texExpr.startsWith("String.raw") &&
      /^["'`]/.test(texExpr) &&
      /\\(?:frac|text|theta|tau|times|nabla|neq|nu|rho|right|beta|begin|bar|binom)\b/.test(
        texExpr,
      )
    ) {
      add(
        "ui-formula-raw-escape",
        '<Formula> tex={...} contains LaTeX commands starting with \\f/\\t/\\n/\\r/\\b in a JS string literal. Wrap with String.raw`...` or pass a plain JSX string tex="..." so JS does not eat backslashes.',
      );
    }
    checkFormulaPartsAndTex(tag, add, constStrings);
  },
  Slider(tag, add) {
    for (const prop of ["value", "defaultValue"] as const) {
      const expr = tag.attrs.get(prop)?.exprText ?? "";
      if (/^-?\d+(?:\.\d+)?$/.test(expr)) {
        add(
          `ui-slider-scalar:${prop}`,
          `<Slider> "${prop}" expects a number array (for example ${prop}={[${expr}]}), not a scalar number.`,
        );
      }
    }
  },
  Select(tag, add) {
    const optsExpr = tag.attrs.get("options")?.exprText ?? "";
    if (/value\s*:\s*["']["']/.test(optsExpr)) {
      add(
        "ui-select-empty-value",
        '<Select> option values must be non-empty strings (Radix Select throws on value="").',
      );
    }
  },
};

function checkEnumProp(opts: {
  readonly tag: ParsedTag;
  readonly prop: string;
  readonly allowed: ReadonlySet<string> | undefined;
  readonly add: AddFinding;
}): void {
  const { tag, prop, allowed, add } = opts;
  const val = allowed ? tag.attrs.get(prop)?.stringValue : undefined;
  if (!val || allowed?.has(val)) return;
  const list = [...(allowed ?? [])].map((v) => `"${v}"`).join(" | ");
  const hint =
    tag.canonical === "Button" && prop === "variant" && val === "danger"
      ? ' Use variant="destructive" instead.'
      : "";
  add(
    `ui-enum:${tag.canonical}:${prop}:${val}`,
    `<${tag.canonical}> ${prop}="${val}" is not a valid value (expected ${list}).${hint}`,
  );
}

function checkUiTagErrors(
  tag: ParsedTag,
  add: AddFinding,
  constStrings?: ReadonlyMap<string, string>,
): void {
  if (tag.attrs.has("class")) {
    add(
      `ui-class-prop:${tag.canonical}`,
      `<${tag.canonical}> ignores "class" (use "className" instead).`,
    );
  }
  const rule = UI_PROP_RULES[tag.canonical];
  if (!rule) return;
  for (const [bad, msg] of Object.entries(rule.badProps ?? {})) {
    if (tag.attrs.has(bad)) add(`ui-bad-prop:${tag.canonical}:${bad}`, msg);
  }
  if (
    rule.childrenHint &&
    tag.hasChildren &&
    !tag.attrs.has(rule.childrenHint.requiredProp)
  ) {
    add(`ui-children:${tag.canonical}`, rule.childrenHint.msg);
  }
  checkEnumProp({ tag, prop: "tone", allowed: rule.allowedTones, add });
  checkEnumProp({ tag, prop: "variant", allowed: rule.allowedVariants, add });
  checkEnumProp({ tag, prop: "size", allowed: rule.allowedSizes, add });
  SPECIAL_CHECKS[tag.canonical]?.(tag, add, constStrings);
}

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
