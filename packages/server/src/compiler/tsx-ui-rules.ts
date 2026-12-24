/**
 * Declarative @/ui and @/ui/radix export manifests, structural prop validation
 * rules, Tailwind contrast/unmapped token checks, and stacked <Badge> guards.
 */
import {
  parseStaticObjectArray,
  resolveAttrStaticString,
} from "./tsx-static.ts";
import type { StaticObjectItem } from "./tsx-static.ts";

export const UI_EXPORT_NAMES = [
  "Accordion",
  "Alert",
  "Badge",
  "Button",
  "Callout",
  "Card",
  "Chart",
  "Checklist",
  "CodeView",
  "DataTable",
  "Decision",
  "Diagram",
  "Dialog",
  "Formula",
  "Input",
  "Metric",
  "MetricGrid",
  "Page",
  "Plot",
  "Popover",
  "Progress",
  "Section",
  "Select",
  "Separator",
  "Slider",
  "Sources",
  "Steps",
  "Switch",
  "Table",
  "Tabs",
  "Textarea",
  "Tooltip",
  "annotateElement",
  "useArtifactData",
  "useFeedbackState",
  "useInputMeta",
  "usePageTheme",
] as const;

export const RADIX_EXPORT_NAMES = [
  "Accordion",
  "Dialog",
  "Popover",
  "Select",
  "Slider",
  "Switch",
  "Tooltip",
] as const;

export const UI_VALUE_EXPORTS: ReadonlySet<string> = new Set(UI_EXPORT_NAMES);
export const RADIX_VALUE_EXPORTS: ReadonlySet<string> = new Set(
  RADIX_EXPORT_NAMES,
);
export const UI_COMPONENT_EXPORTS: ReadonlySet<string> = new Set(
  UI_EXPORT_NAMES.filter((name) => /^[A-Z]/.test(name)),
);
export const UI_MODULE_SPECIFIERS: ReadonlySet<string> = new Set([
  "@/ui",
  "@ryansaxe/pair-ui",
  "@pair-mcp/sdk",
]);
export const RADIX_MODULE_SPECIFIERS: ReadonlySet<string> = new Set([
  "@/ui/radix",
  "@ryansaxe/pair-ui/radix",
]);

export interface ParsedAttr {
  readonly name: string;
  readonly stringValue: string | null;
  readonly exprText: string | null;
}

export interface ParsedTag {
  readonly canonical: string;
  readonly localName: string;
  readonly attrs: ReadonlyMap<string, ParsedAttr>;
  readonly hasChildren: boolean;
  readonly closeEnd: number;
}

export type AddFinding = (key: string, msg: string) => void;

interface PropRule {
  readonly badProps?: Readonly<Record<string, string>>;
  readonly allowedTones?: ReadonlySet<string>;
  readonly allowedVariants?: ReadonlySet<string>;
  readonly allowedSizes?: ReadonlySet<string>;
  readonly childrenHint?: {
    readonly requiredProp: string;
    readonly msg: string;
  };
}

const FULL_TONES = new Set(["default", "accent", "ok", "warn", "danger"]);
const ACCENT_TONES = new Set(["accent", "ok", "warn", "danger"]);
const BUTTON_VARIANTS = new Set([
  "default",
  "primary",
  "secondary",
  "outline",
  "ghost",
  "destructive",
]);
const BUTTON_SIZES = new Set(["sm", "md", "lg"]);

function mapBad(
  keys: readonly string[],
  template: string,
): Record<string, string> {
  return Object.fromEntries(keys.map((k) => [k, template.replace("$", k)]));
}

const UI_PROP_RULES: Readonly<Record<string, PropRule>> = {
  Table: {
    badProps: {
      columns:
        '<Table> wraps HTML children (<thead>/<tbody>) and ignores "columns". Use <DataTable columns={[{ key, header }]} rows={...} /> for structured data.',
      ...mapBad(
        ["rows", "data", "headers"],
        '<Table> wraps HTML children and ignores "$". Use <DataTable columns={[{ key, header }]} rows={...} />.',
      ),
    },
  },
  DataTable: {
    badProps: {
      data: '<DataTable> takes "rows" instead of "data" (passing "data" leaves rows undefined).',
    },
  },
  Callout: {
    badProps: mapBad(
      ["variant", "type", "severity", "color"],
      '<Callout> uses tone="default" | "accent" | "ok" | "warn" | "danger", not "$".',
    ),
    allowedTones: FULL_TONES,
  },
  Alert: {
    badProps: mapBad(
      ["variant", "type", "severity", "color"],
      '<Alert> uses tone="default" | "accent" | "ok" | "warn" | "danger", not "$".',
    ),
    allowedTones: FULL_TONES,
  },
  Badge: {
    badProps: mapBad(
      ["variant", "type", "color"],
      '<Badge> uses tone="default" | "accent" | "ok" | "warn" | "danger", not "$".',
    ),
    allowedTones: FULL_TONES,
  },
  Progress: {
    badProps: mapBad(
      ["variant", "color"],
      '<Progress> uses tone="accent" | "ok" | "warn" | "danger", not "$".',
    ),
    allowedTones: ACCENT_TONES,
  },
  Button: {
    badProps: mapBad(
      ["tone", "color"],
      '<Button> uses "variant" ("default" | "primary" | "secondary" | "outline" | "ghost" | "destructive"), not "$".',
    ),
    allowedVariants: BUTTON_VARIANTS,
    allowedSizes: BUTTON_SIZES,
  },
  Diagram: {
    badProps: mapBad(
      ["code", "chart", "definition", "mermaid"],
      '<Diagram> requires "source" (Mermaid string), not "$".',
    ),
    childrenHint: {
      requiredProp: "source",
      msg: '<Diagram> takes source="..." instead of JSX children.',
    },
  },
  Chart: {
    badProps: {
      options:
        '<Chart> requires singular "option" (EChartsOption), not "options".',
      ...mapBad(
        ["config", "spec"],
        '<Chart> requires "option" (EChartsOption), not "$".',
      ),
    },
  },
  Plot: {
    badProps: mapBad(
      ["options", "spec", "marks"],
      '<Plot> requires render={(Plot, width, theme) => ...}, not "$".',
    ),
    childrenHint: {
      requiredProp: "render",
      msg: "<Plot> takes render={(Plot, width, theme) => ...} instead of JSX children.",
    },
  },
  CodeView: {
    badProps: {
      ...mapBad(
        ["source", "content", "value"],
        '<CodeView> takes "code" (or "before" + "after"), not "$".',
      ),
      lang: '<CodeView> uses "language", not "lang".',
      ...mapBad(
        ["filename", "path"],
        '<CodeView> uses "file" or "title", not "$".',
      ),
      ...mapBad(
        ["old", "original", "modified"],
        '<CodeView> uses "before" and "after" for diffs, not "$".',
      ),
    },
    childrenHint: {
      requiredProp: "code",
      msg: '<CodeView> takes code="..." (or before/after) instead of JSX children.',
    },
  },
  Formula: {
    badProps: mapBad(
      ["latex", "expression", "formula", "source"],
      '<Formula> requires "tex", not "$".',
    ),
    childrenHint: {
      requiredProp: "tex",
      msg: '<Formula> takes tex="..." instead of JSX children.',
    },
  },
  Tabs: {
    badProps: {
      items: '<Tabs> requires tabs={[{ id, label, content }]}, not "items".',
      defaultValue: '<Tabs> uses "defaultTab", not "defaultValue".',
    },
    childrenHint: {
      requiredProp: "tabs",
      msg: "<Tabs> takes tabs={[{ id, label, content }]} instead of JSX children.",
    },
  },
  Decision: {
    badProps: {
      ...mapBad(
        ["choices", "items"],
        '<Decision> requires "options", not "$".',
      ),
      ...mapBad(
        ["title", "question", "prompt"],
        '<Decision> uses "label" for the prompt heading, not "$".',
      ),
      name: '<Decision> requires "id" (used as the feedback key), not "name".',
      defaultValue:
        '<Decision> must not pass "defaultValue" because decisions start unselected so the reviewer chooses. Put your recommendation in the option description instead.',
    },
  },
  Checklist: {
    badProps: {
      ...mapBad(
        ["tasks", "options", "choices"],
        '<Checklist> requires "items", not "$".',
      ),
      title: '<Checklist> uses "label" for the heading, not "title".',
      name: '<Checklist> requires "id" (used as the feedback key), not "name".',
      defaultValue:
        '<Checklist> uses "defaultChecked" (string[]), not "defaultValue".',
    },
  },
  Sources: {
    badProps: { sources: '<Sources> requires "items", not "sources".' },
  },
  Steps: { badProps: { steps: '<Steps> requires "items", not "steps".' } },
  Select: {
    badProps: {
      items: '<Select> requires "options", not "items".',
      onChange: '<Select> uses "onValueChange", not "onChange".',
    },
    childrenHint: {
      requiredProp: "options",
      msg: "<Select> takes options={[{ value, label }]} instead of JSX children.",
    },
  },
  Accordion: {
    badProps: { sections: '<Accordion> requires "items", not "sections".' },
    childrenHint: {
      requiredProp: "items",
      msg: "<Accordion> takes items={[{ value, title, content }]} instead of JSX children.",
    },
  },
  Slider: {
    badProps: { onChange: '<Slider> uses "onValueChange", not "onChange".' },
  },
  Switch: {
    badProps: { onChange: '<Switch> uses "onCheckedChange", not "onChange".' },
  },
  Dialog: {
    badProps: { onClose: '<Dialog> uses "onOpenChange", not "onClose".' },
  },
  Popover: {
    badProps: {
      content:
        '<Popover> renders its popup from JSX children and takes "trigger", not "content".',
    },
  },
  Tooltip: {
    badProps: mapBad(
      ["text", "label", "title"],
      '<Tooltip> requires "content", not "$".',
    ),
  },
  Input: {
    badProps: {
      onValueChange:
        '<Input> uses standard React "onChange", not "onValueChange".',
      ...mapBad(["helperText", "description"], '<Input> uses "hint", not "$".'),
    },
  },
  Textarea: {
    badProps: {
      onValueChange:
        '<Textarea> uses standard React "onChange", not "onValueChange".',
      ...mapBad(
        ["helperText", "description"],
        '<Textarea> uses "hint", not "$".',
      ),
    },
  },
  Page: {
    badProps: { description: '<Page> uses "subtitle", not "description".' },
  },
  Card: {
    badProps: { description: '<Card> uses "subtitle", not "description".' },
  },
  Section: {
    badProps: { subtitle: '<Section> uses "description", not "subtitle".' },
  },
  Metric: { badProps: { title: '<Metric> uses "label", not "title".' } },
};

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

const SURFACE_TEXT_SUGGESTIONS: Readonly<Record<string, string>> = {
  "text-muted": "text-muted-foreground",
  "text-secondary": "text-secondary-foreground or text-muted-foreground",
  "text-card": "text-card-foreground or text-foreground",
  "text-popover": "text-popover-foreground or text-foreground",
  "text-background": "text-foreground",
};

const TEXT_BG_TOKENS = new Set([
  "bg-foreground",
  "bg-muted-foreground",
  "bg-card-foreground",
  "bg-popover-foreground",
  "bg-secondary-foreground",
]);

const UNMAPPED_TOKEN_SUGGESTIONS: Readonly<Record<string, string>> = {
  "bg-surface": "bg-card or bg-muted",
  "text-surface": "text-foreground or text-muted-foreground",
  "bg-page": "bg-background",
  "bg-canvas": "bg-background",
  "bg-wash": "bg-muted or bg-secondary",
  "bg-raise": "bg-popover or bg-card",
  "bg-elevated": "bg-popover or bg-card",
  "bg-subtle": "bg-muted",
  "bg-ink": "bg-popover or bg-card",
  "bg-panel": "bg-card or bg-popover",
  "text-fg": "text-foreground",
  "text-fg-2": "text-muted-foreground",
  "text-fg-3": "text-muted-foreground",
  "text-subtle": "text-muted-foreground",
  "border-line": "border-border",
  "border-line-2": "border-input",
  "border-subtle": "border-border",
  "border-surface": "border-border",
  "text-ok": "text-success",
  "bg-ok": "bg-success",
  "text-warn": "text-warning",
  "bg-warn": "bg-warning",
  "text-danger": "text-destructive",
  "bg-danger": "bg-destructive",
  "text-error": "text-destructive",
  "bg-error": "bg-destructive",
  "text-red": "text-destructive",
  "bg-red": "bg-destructive",
  "text-note": "text-primary",
  "bg-note": "bg-primary",
  "text-info": "text-primary",
  "bg-info": "bg-primary",
  "text-success-foreground": "text-foreground or text-primary-foreground",
  "text-warning-foreground": "text-foreground or text-primary-foreground",
};

const FIXED_COLOR_RE =
  /^(?:bg-white|bg-black|text-black|bg-(?:gray|slate|zinc|neutral|stone)-(?:50|100|900|950)|text-(?:gray|slate|zinc|neutral|stone)-(?:700|800|900|950))$/;

function stripVariantAndOpacity(rawToken: string): {
  readonly base: string;
  readonly hasDarkVariant: boolean;
} {
  const parts = rawToken.split(":");
  const utility = parts.at(-1) ?? rawToken;
  const slash = utility.indexOf("/");
  return {
    base: slash === -1 ? utility : utility.slice(0, slash),
    hasDarkVariant: parts.slice(0, -1).includes("dark"),
  };
}

interface ClassWarningHit {
  readonly token: string;
  readonly format: (tok: string, count: number) => string;
  count: number;
}

function countFmt(n: number): string {
  return n > 1 ? ` (${n}x)` : "";
}

interface ClassFindingMatch {
  readonly severity: "error" | "warning";
  readonly key: string;
  readonly token: string;
  readonly format: (t: string, n: number) => string;
}

function matchClassTokenFinding(
  rawToken: string,
  dark: { readonly hasDarkBg: boolean; readonly hasDarkText: boolean },
): ClassFindingMatch | null {
  const { base, hasDarkVariant } = stripVariantAndOpacity(rawToken);
  const surfaceHint = SURFACE_TEXT_SUGGESTIONS[base];
  if (surfaceHint) {
    return {
      severity: "warning",
      key: `surface-text:${base}`,
      token: base,
      format: (t, n) =>
        `Class "${t}"${countFmt(n)} paints a surface wash token as text color (very low contrast). Use "${surfaceHint}" instead.`,
    };
  }
  if (TEXT_BG_TOKENS.has(base)) {
    return {
      severity: "warning",
      key: `text-bg:${base}`,
      token: base,
      format: (t, n) =>
        `Class "${t}"${countFmt(n)} uses a text ink token as a background fill. Use a surface token such as "bg-card", "bg-muted", or "bg-secondary".`,
    };
  }
  const unmappedHint = UNMAPPED_TOKEN_SUGGESTIONS[base];
  if (unmappedHint) {
    return {
      severity: "error",
      key: `unmapped:${base}`,
      token: base,
      format: (t, n) =>
        `Class "${t}"${countFmt(n)} is not a mapped @/ui Tailwind color token and emits no CSS. Use "${unmappedHint}" instead.`,
    };
  }
  const paired =
    (base.startsWith("bg-") && dark.hasDarkBg) ||
    (base.startsWith("text-") && dark.hasDarkText);
  if (!hasDarkVariant && !paired && FIXED_COLOR_RE.test(base)) {
    return {
      severity: "warning",
      key: `fixed-color:${base}`,
      token: base,
      format: (t, n) =>
        `Class "${t}"${countFmt(n)} hardcodes a fixed light/dark color without a paired "dark:" variant in the same className. Prefer theme tokens ("bg-card", "bg-muted", "text-foreground") or pair with "dark:...".`,
    };
  }
  return null;
}

function recordClassHit(
  hits: Map<string, ClassWarningHit>,
  match: ClassFindingMatch,
): void {
  const existing = hits.get(match.key);
  if (existing) {
    existing.count += 1;
  } else {
    hits.set(match.key, { token: match.token, format: match.format, count: 1 });
  }
}

export function collectClassNameFindings(
  groups: readonly (readonly string[])[],
): { readonly errors: string[]; readonly warnings: string[] } {
  const errorHits = new Map<string, ClassWarningHit>();
  const warningHits = new Map<string, ClassWarningHit>();
  for (const literals of groups) {
    const tokens = literals.join(" ").split(/\s+/).filter(Boolean);
    const parsed = tokens.map(stripVariantAndOpacity);
    const dark = {
      hasDarkBg: parsed.some(
        (p) => p.hasDarkVariant && p.base.startsWith("bg-"),
      ),
      hasDarkText: parsed.some(
        (p) => p.hasDarkVariant && p.base.startsWith("text-"),
      ),
    };
    for (const rawToken of tokens) {
      const m = matchClassTokenFinding(rawToken, dark);
      if (!m) continue;
      recordClassHit(m.severity === "error" ? errorHits : warningHits, m);
    }
  }
  return {
    errors: [...errorHits.values()].map((h) => h.format(h.token, h.count)),
    warnings: [...warningHits.values()].map((h) => h.format(h.token, h.count)),
  };
}

function skipWsAndJsxComments(source: string, start: number): number {
  let pos = start;
  while (pos < source.length) {
    pos += /^\s*/.exec(source.slice(pos))?.[0].length ?? 0;
    if (!source.startsWith("{/*", pos)) break;
    const end = source.indexOf("*/}", pos + 3);
    pos = end === -1 ? source.length : end + 3;
  }
  return pos;
}

function nextJsxTagName(source: string, pos: number): string | undefined {
  return /^<([A-Za-z][\w$]*)[\s/>]/.exec(source.slice(pos))?.[1];
}

function checkBadgeTagPlacement(opts: {
  readonly source: string;
  readonly closeEnd: number;
  readonly badgeLocals: ReadonlySet<string>;
  readonly pageLocals: ReadonlySet<string>;
  readonly add: AddFinding;
}): void {
  const { source, closeEnd, badgeLocals, pageLocals, add } = opts;
  const nextPos = skipWsAndJsxComments(source, closeEnd);
  const nextTag = nextJsxTagName(source, nextPos);
  if (nextTag && badgeLocals.has(nextTag)) {
    add(
      "ui-badge-strip",
      "Avoid stacking consecutive <Badge> pill strips (use plain metadata text, <Metric>, or a single meaningful status indicator instead).",
    );
    return;
  }
  const wrap = /^<\/(?:div|span|header|p|section)\s*>\s*/i.exec(
    source.slice(nextPos),
  );
  const afterTag = nextJsxTagName(
    source,
    wrap ? nextPos + wrap[0].length : nextPos,
  );
  if (
    afterTag === "h1" ||
    afterTag === "h2" ||
    (afterTag !== undefined && pageLocals.has(afterTag))
  ) {
    add(
      "ui-badge-above-heading",
      'Avoid placing decorative <Badge> pills directly above a page or section heading (use <Page subtitle="..."> or lead prose instead).',
    );
  }
}

export function checkStackedBadgeErrors(opts: {
  readonly source: string;
  readonly tags: readonly ParsedTag[];
  readonly imports: ReadonlyMap<string, string>;
  readonly add: AddFinding;
}): void {
  const { source, tags, imports, add } = opts;
  const badgeLocals = new Set<string>();
  const pageLocals = new Set<string>();
  for (const [local, canonical] of imports) {
    if (canonical === "Badge") badgeLocals.add(local);
    if (canonical === "Page") pageLocals.add(local);
  }
  if (badgeLocals.size === 0) return;
  for (const tag of tags) {
    if (tag.canonical === "Badge") {
      checkBadgeTagPlacement({
        source,
        closeEnd: tag.closeEnd,
        badgeLocals,
        pageLocals,
        add,
      });
    }
  }
}
