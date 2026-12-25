/**
 * Structural @/ui prop validation rules and per-component semantic checks.
 */
import {
  parseStaticObjectArray,
  resolveAttrStaticString,
} from "./tsx-static.ts";
import type { StaticObjectItem } from "./tsx-static.ts";
import { UI_PROP_RULES } from "./tsx-ui-manifest.ts";
import type { AddFinding, ParsedTag } from "./tsx-ui-manifest.ts";

export {
  RADIX_EXPORT_NAMES,
  RADIX_MODULE_SPECIFIERS,
  RADIX_VALUE_EXPORTS,
  UI_COMPONENT_EXPORTS,
  UI_EXPORT_NAMES,
  UI_MODULE_SPECIFIERS,
  UI_VALUE_EXPORTS,
} from "./tsx-ui-manifest.ts";
export type { AddFinding, ParsedAttr, ParsedTag } from "./tsx-ui-manifest.ts";
export {
  checkStackedBadgeErrors,
  collectClassNameFindings,
} from "./tsx-class-rules.ts";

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

export function checkUiTagErrors(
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
