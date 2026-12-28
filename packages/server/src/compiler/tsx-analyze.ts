/**
 * Single-pass TSX source analyzer (UI prop errors, unmapped Tailwind token
 * errors, stacked <Badge> errors, contrast warnings, static object-array &
 * <Diagram> validation) + top-level compile validation entry point.
 */
import {
  decodeJsStringLiteral,
  extractExprStringLiterals,
  findMatchingBracket,
  isIdentChar,
  readJsxAttrQuotedSpan,
  readQuotedSpan,
  scanTemplateLiteral,
  skipBracedSpan,
  skipJsComment,
  skipSpaces,
  splitTopLevelCommas,
  stripLeadingJsComments,
} from "./js-scan.ts";
import { validateCompiledBundle } from "./tsx-bundle-validate.ts";
import {
  RADIX_VALUE_EXPORTS,
  UI_PROP_RULES,
  UI_VALUE_EXPORTS,
  checkStackedBadgeErrors,
  collectClassNameFindings,
} from "./tsx-ui-manifest.ts";
import type { AddFinding, ParsedAttr, ParsedTag } from "./tsx-ui-manifest.ts";

export { RADIX_VALUE_EXPORTS, UI_VALUE_EXPORTS };

interface StaticPropValue {
  readonly staticString: string | null;
  readonly isExplicitlyEmpty: boolean;
}
interface StaticObjectItem {
  readonly props: ReadonlyMap<string, StaticPropValue>;
  readonly hasSpread: boolean;
}

const FORMULA_PART_ID_RE = /^[a-zA-Z0-9_-]+$/;
const MAX_FORMULA_PARTS = 6;
const UI_IMPORT_RE =
  /import\s*\{([^}]+)\}\s*from\s*["'](?:@\/ui(?:\/radix)?|@ryansaxe\/pair-ui(?:\/radix)?|@pair-mcp\/sdk)["']/g;
const CLASS_ATTR_NAMES = new Set(["className", "wrapperClassName"]);

function readObjectKey(entry: string) {
  const ident = /^([A-Za-z_$][\w$]*)\s*([\s\S]*)$/.exec(entry);
  if (ident?.[1]) return { key: ident[1], rest: ident[2] ?? "" };
  if (entry[0] === '"' || entry[0] === "'") {
    const end = readQuotedSpan(entry, 0, entry[0]).end;
    const key = decodeJsStringLiteral(entry.slice(0, end));
    if (key) return { key, rest: entry.slice(end).trimStart() };
  }
  return null;
}

function parseObjectProp(
  rawPart: string,
  props: Map<string, StaticPropValue>,
): boolean {
  const entry = stripLeadingJsComments(rawPart).trim();
  if (!entry) return false;
  if (entry.startsWith("...")) return true;
  const parsedKey = readObjectKey(entry);
  if (!parsedKey) return false;
  if (!parsedKey.rest) {
    props.set(parsedKey.key, { staticString: null, isExplicitlyEmpty: false });
    return false;
  }
  if (!parsedKey.rest.startsWith(":")) return false;
  const valRaw = stripLeadingJsComments(parsedKey.rest.slice(1)).trim();
  const staticString = decodeJsStringLiteral(valRaw);
  const isExplicitlyEmpty =
    (staticString !== null && staticString.trim().length === 0) ||
    valRaw === "undefined" ||
    valRaw === "null";
  props.set(parsedKey.key, { staticString, isExplicitlyEmpty });
  return false;
}

function parseStaticObjectItem(rawEntry: string): StaticObjectItem | null {
  const cleaned = stripLeadingJsComments(rawEntry).trim();
  if (
    !cleaned.startsWith("{") ||
    !cleaned.endsWith("}") ||
    findMatchingBracket(cleaned, 0) !== cleaned.length - 1
  ) {
    return null;
  }
  const props = new Map<string, StaticPropValue>();
  let hasSpread = false;
  for (const part of splitTopLevelCommas(cleaned.slice(1, -1))) {
    if (parseObjectProp(part, props)) hasSpread = true;
  }
  return { props, hasSpread };
}

function parseStaticObjectArray(expr: string) {
  const trimmed = stripLeadingJsComments(expr).trim();
  if (
    !trimmed.startsWith("[") ||
    !trimmed.endsWith("]") ||
    findMatchingBracket(trimmed, 0) !== trimmed.length - 1
  ) {
    return null;
  }
  const items: Array<StaticObjectItem | null> = [];
  let hasSpread = false;
  for (const raw of splitTopLevelCommas(trimmed.slice(1, -1))) {
    const cleaned = stripLeadingJsComments(raw).trim();
    if (!cleaned) continue;
    if (cleaned.startsWith("...")) hasSpread = true;
    else items.push(parseStaticObjectItem(cleaned));
  }
  return { items, hasSpread };
}

function readStaticStringAt(source: string, pos: number): string | null {
  const start = source.startsWith("String.raw`", pos)
    ? pos + "String.raw".length
    : pos;
  const ch = source[start];
  let end: number | null = null;
  if (ch === '"' || ch === "'") end = readQuotedSpan(source, start, ch).end;
  else if (ch === "`") end = scanTemplateLiteral(source, start);
  return end === null ? null : decodeJsStringLiteral(source.slice(pos, end));
}

function extractConstStringBindings(source: string): Map<string, string> {
  const bindings = new Map<string, string>();
  const ambiguous = new Set<string>();
  const re =
    /(?<![A-Za-z0-9_$.])const\s+([A-Za-z_$][\w$]*)(?:\s*:\s*string)?\s*=\s*/g;
  for (const m of source.matchAll(re)) {
    const name = m[1];
    if (!name) continue;
    const decoded = readStaticStringAt(
      source,
      skipSpaces(source, m.index + m[0].length),
    );
    if (decoded === null || bindings.has(name) || ambiguous.has(name)) {
      ambiguous.add(name);
      bindings.delete(name);
    } else {
      bindings.set(name, decoded);
    }
  }
  return bindings;
}

function resolveAttrStaticString(
  attr: ParsedAttr | undefined,
  constStrings?: ReadonlyMap<string, string>,
): string | null {
  if (!attr) return null;
  if (attr.exprText === null) return attr.stringValue;
  const decoded = decodeJsStringLiteral(attr.exprText);
  if (decoded !== null) return decoded;
  const trimmed = attr.exprText.trim();
  return /^[A-Za-z_$][\w$]*$/.test(trimmed)
    ? (constStrings?.get(trimmed) ?? null)
    : null;
}

let pelePromise: Promise<typeof import("pele")> | null = null;

async function validateStaticDiagrams(
  sources: readonly string[],
): Promise<string[]> {
  if (sources.length === 0) return [];
  const errors: string[] = [];
  let pele: typeof import("pele") | null = null;
  for (const src of sources) {
    if (src.trim().length === 0) {
      errors.push('<Diagram> requires a non-empty Mermaid "source" string.');
      continue;
    }
    pele ??= await (pelePromise ??= import("pele"));
    try {
      pele.parse(src);
    } catch (err: unknown) {
      errors.push(
        `Invalid <Diagram> Mermaid syntax: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }
  return errors;
}

function checkDecisionOptionItem(
  item: StaticObjectItem,
  add: AddFinding,
): void {
  const valProp = item.props.get("value");
  const idProp = item.props.get("id");
  if (
    (valProp && !valProp.isExplicitlyEmpty) ||
    (idProp && !idProp.isExplicitlyEmpty)
  ) {
    return;
  }
  if (!valProp && !idProp) {
    if (!item.hasSpread) {
      add(
        "ui-decision-option-key",
        '<Decision> every option must include a non-empty "value" (or "id") string.',
      );
    }
    return;
  }
  add(
    "ui-decision-option-empty",
    `<Decision> option "${valProp ? "value" : "id"}" must be a non-empty string.`,
  );
}

function checkChecklistItemEntry(
  item: StaticObjectItem,
  add: AddFinding,
): void {
  const idProp = item.props.get("id");
  if (!idProp && !item.hasSpread) {
    const hasVal = item.props.has("value");
    add(
      hasVal ? "ui-checklist-item-value" : "ui-checklist-item-id",
      hasVal
        ? '<Checklist> items require "id" (non-empty string), not "value".'
        : '<Checklist> every item must include a non-empty "id" string.',
    );
  } else if (idProp?.isExplicitlyEmpty) {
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
    const idProp = item?.props.get("id");
    if (!item) {
      allStatic = false;
    } else if (!idProp) {
      if (item.hasSpread) allStatic = false;
      else seenIds.add(`part-${idx}`);
    } else if (idProp.isExplicitlyEmpty) {
      add(
        "ui-formula-part-id-empty",
        '<Formula> part "id" must be a non-empty string matching ^[a-zA-Z0-9_-]+$.',
      );
      allStatic = false;
    } else if (idProp.staticString === null) {
      allStatic = false;
    } else {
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
  }
  return { seenIds, allStatic };
}

function checkFormulaTexLinks(
  staticTex: string,
  parts: {
    readonly hasProp: boolean;
    readonly knownIds: ReadonlySet<string> | null;
  },
  add: AddFinding,
): void {
  for (const m of staticTex.matchAll(/\\part\{([^}]*)\}/g)) {
    const id = m[1] ?? "";
    if (!parts.hasProp) {
      add(
        `ui-formula-part-missing-prop:${id}`,
        `<Formula> uses \\part{${id}} in "tex" without a "parts" prop.`,
      );
    } else if (parts.knownIds !== null && !parts.knownIds.has(id)) {
      add(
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
  if (staticTex !== null) {
    checkFormulaTexLinks(
      staticTex,
      { hasProp: Boolean(partsAttr), knownIds },
      add,
    );
  }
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
    const cols = tag.attrs.get("columns")?.exprText ?? "";
    if (
      cols.startsWith("[") &&
      /\b(?:label|title|accessorKey|field)\s*:/.test(cols) &&
      !/\bheader\s*:/.test(cols)
    ) {
      add(
        "ui-datatable-col-header",
        '<DataTable> column definitions require "{ key, header }" (found label/title/accessorKey/field without "header", which renders blank column headers).',
      );
    }
  },
  Decision(tag, add) {
    const expr = tag.attrs.get("options")?.exprText;
    for (const item of (expr ? parseStaticObjectArray(expr) : null)?.items ??
      []) {
      if (item) checkDecisionOptionItem(item, add);
    }
  },
  Checklist(tag, add) {
    const expr = tag.attrs.get("items")?.exprText;
    for (const item of (expr ? parseStaticObjectArray(expr) : null)?.items ??
      []) {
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
    if (/value\s*:\s*["']["']/.test(tag.attrs.get("options")?.exprText ?? "")) {
      add(
        "ui-select-empty-value",
        '<Select> option values must be non-empty strings (Radix Select throws on value="").',
      );
    }
  },
};

function checkEnumProp(
  tag: ParsedTag,
  spec: { readonly prop: string; readonly allowed?: ReadonlySet<string> },
  add: AddFinding,
): void {
  const val = spec.allowed ? tag.attrs.get(spec.prop)?.stringValue : undefined;
  if (!val || spec.allowed?.has(val)) return;
  const list = [...(spec.allowed ?? [])].map((v) => `"${v}"`).join(" | ");
  const hint =
    tag.canonical === "Button" && spec.prop === "variant" && val === "danger"
      ? ' Use variant="destructive" instead.'
      : "";
  add(
    `ui-enum:${tag.canonical}:${spec.prop}:${val}`,
    `<${tag.canonical}> ${spec.prop}="${val}" is not a valid value (expected ${list}).${hint}`,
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
  checkEnumProp(tag, { prop: "tone", allowed: rule.allowedTones }, add);
  checkEnumProp(tag, { prop: "variant", allowed: rule.allowedVariants }, add);
  checkEnumProp(tag, { prop: "size", allowed: rule.allowedSizes }, add);
  SPECIAL_CHECKS[tag.canonical]?.(tag, add, constStrings);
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
    return {
      stringValue: /^["']([^"'\\]*)["']$/.exec(expr)?.[1] ?? null,
      exprText: expr,
      classLiterals: extractExprStringLiterals(expr),
      end,
    };
  }
  return { stringValue: null, exprText: null, classLiterals: [], end: pos };
}

function readTagAttrs(source: string, start: number, classGroups: string[][]) {
  const attrs = new Map<string, ParsedAttr>();
  for (let i = start; i < source.length;) {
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

function tryReadClassNameAttr(source: string, pos: number) {
  if (isIdentChar(source[pos - 1])) return null;
  let attrName: string | null = null;
  if (source.startsWith("wrapperClassName", pos)) attrName = "wrapperClassName";
  else if (source.startsWith("className", pos)) attrName = "className";
  if (!attrName) return null;
  const eqPos = skipSpaces(source, pos + attrName.length);
  if (source[eqPos] !== "=") return null;
  const val = readAttrValue(source, skipSpaces(source, eqPos + 1));
  return val.end > eqPos ? { literals: val.classLiterals, end: val.end } : null;
}

function scanSourceOnce(source: string, imports: ReadonlyMap<string, string>) {
  const tags: ParsedTag[] = [];
  const classGroups: string[][] = [];
  for (let i = 0; i < source.length;) {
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

export async function validateAndAnalyzeTsx(input: {
  readonly source: string;
  readonly code: string;
  readonly exports: readonly string[];
  readonly kind: "artifact" | "reply";
}): Promise<string[]> {
  validateCompiledBundle(input);
  const imports = parseUiComponentImports(input.source);
  const { tags, classGroups } = scanSourceOnce(input.source, imports);
  const constStrings = extractConstStringBindings(input.source);
  const errorMap = new Map<string, string>();
  const addError: AddFinding = (key, msg) => {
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
  checkStackedBadgeErrors({
    source: input.source,
    tags,
    imports,
    add: addError,
  });
  const classFindings = collectClassNameFindings(classGroups);
  const allErrors = [
    ...errorMap.values(),
    ...classFindings.errors,
    ...(await validateStaticDiagrams(diagramSources)),
  ];
  if (allErrors.length === 1) {
    throw new Error(`TSX validation error: ${allErrors[0]}`);
  }
  if (allErrors.length > 1) {
    throw new Error(`TSX validation errors:\n- ${allErrors.join("\n- ")}`);
  }
  return classFindings.warnings;
}
