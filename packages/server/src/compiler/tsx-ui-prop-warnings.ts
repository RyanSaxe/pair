/**
 * Non-blocking publish-time prop checks for JSX elements imported from "@/ui"
 * (or "@ryansaxe/pair-ui", "@pair-mcp/sdk", "@/ui/radix"). Scoped strictly to
 * imported local identifiers so user-defined components never trigger false
 * positives.
 */

const UI_SPECIFIER_RE =
  /import\s*\{([^}]+)\}\s*from\s*["'](?:@\/ui(?:\/radix)?|@ryansaxe\/pair-ui(?:\/radix)?|@pair-mcp\/sdk)["']/g;

interface ParsedAttr {
  readonly name: string;
  readonly stringValue: string | null;
  readonly exprText: string | null;
}

interface ParsedTag {
  readonly canonical: string;
  readonly localName: string;
  readonly attrs: ReadonlyMap<string, ParsedAttr>;
  readonly hasChildren: boolean;
  readonly closeEnd: number;
}

interface PropWarningRule {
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

const UI_PROP_RULES: Readonly<Record<string, PropWarningRule>> = {
  Table: {
    badProps: {
      columns:
        '<Table> wraps HTML children (<thead>/<tbody>) and ignores "columns". Use <DataTable columns={[{ key, header }]} rows={...} /> for structured data.',
      rows: '<Table> wraps HTML children and ignores "rows". Use <DataTable columns={[{ key, header }]} rows={...} />.',
      data: '<Table> wraps HTML children and ignores "data". Use <DataTable columns={[{ key, header }]} rows={...} />.',
      headers:
        '<Table> wraps HTML children and ignores "headers". Use <DataTable columns={[{ key, header }]} rows={...} />.',
    },
  },
  DataTable: {
    badProps: {
      data: '<DataTable> takes "rows" instead of "data" (passing "data" leaves rows undefined).',
    },
  },
  Callout: {
    badProps: {
      variant:
        '<Callout> uses tone="accent" | "ok" | "warn" | "danger", not "variant".',
      type: '<Callout> uses tone="accent" | "ok" | "warn" | "danger", not "type".',
      severity:
        '<Callout> uses tone="accent" | "ok" | "warn" | "danger", not "severity".',
      color:
        '<Callout> uses tone="accent" | "ok" | "warn" | "danger", not "color".',
    },
    allowedTones: ACCENT_TONES,
  },
  Alert: {
    badProps: {
      variant:
        '<Alert> uses tone="default" | "accent" | "ok" | "warn" | "danger", not "variant".',
      type: '<Alert> uses tone="default" | "accent" | "ok" | "warn" | "danger", not "type".',
      severity:
        '<Alert> uses tone="default" | "accent" | "ok" | "warn" | "danger", not "severity".',
      color:
        '<Alert> uses tone="default" | "accent" | "ok" | "warn" | "danger", not "color".',
    },
    allowedTones: FULL_TONES,
  },
  Badge: {
    badProps: {
      variant:
        '<Badge> uses tone="default" | "accent" | "ok" | "warn" | "danger", not "variant".',
      type: '<Badge> uses tone="default" | "accent" | "ok" | "warn" | "danger", not "type".',
      color:
        '<Badge> uses tone="default" | "accent" | "ok" | "warn" | "danger", not "color".',
    },
    allowedTones: FULL_TONES,
  },
  Progress: {
    badProps: {
      variant:
        '<Progress> uses tone="accent" | "ok" | "warn" | "danger", not "variant".',
      color:
        '<Progress> uses tone="accent" | "ok" | "warn" | "danger", not "color".',
    },
    allowedTones: ACCENT_TONES,
  },
  Button: {
    badProps: {
      tone: '<Button> uses "variant" ("default" | "primary" | "secondary" | "outline" | "ghost" | "destructive"), not "tone".',
      color:
        '<Button> uses "variant" ("default" | "primary" | "secondary" | "outline" | "ghost" | "destructive"), not "color".',
    },
    allowedVariants: BUTTON_VARIANTS,
    allowedSizes: BUTTON_SIZES,
  },
  Diagram: {
    badProps: {
      code: '<Diagram> requires "source" (Mermaid string), not "code".',
      chart: '<Diagram> requires "source" (Mermaid string), not "chart".',
      definition:
        '<Diagram> requires "source" (Mermaid string), not "definition".',
      mermaid: '<Diagram> requires "source" (Mermaid string), not "mermaid".',
    },
    childrenHint: {
      requiredProp: "source",
      msg: '<Diagram> takes source="..." instead of JSX children.',
    },
  },
  Chart: {
    badProps: {
      options:
        '<Chart> requires singular "option" (EChartsOption), not "options".',
      config: '<Chart> requires "option" (EChartsOption), not "config".',
      spec: '<Chart> requires "option" (EChartsOption), not "spec".',
    },
  },
  Plot: {
    badProps: {
      options:
        '<Plot> requires render={(Plot, width, theme) => ...}, not "options".',
      spec: '<Plot> requires render={(Plot, width, theme) => ...}, not "spec".',
      marks:
        '<Plot> requires render={(Plot, width, theme) => ...}, not "marks".',
    },
    childrenHint: {
      requiredProp: "render",
      msg: "<Plot> takes render={(Plot, width, theme) => ...} instead of JSX children.",
    },
  },
  CodeView: {
    badProps: {
      source: '<CodeView> takes "code" (or "before" + "after"), not "source".',
      content:
        '<CodeView> takes "code" (or "before" + "after"), not "content".',
      value: '<CodeView> takes "code" (or "before" + "after"), not "value".',
      lang: '<CodeView> uses "language", not "lang".',
      filename: '<CodeView> uses "file" or "title", not "filename".',
      path: '<CodeView> uses "file" or "title", not "path".',
      old: '<CodeView> uses "before" and "after" for diffs, not "old".',
      original:
        '<CodeView> uses "before" and "after" for diffs, not "original".',
      modified:
        '<CodeView> uses "before" and "after" for diffs, not "modified".',
    },
    childrenHint: {
      requiredProp: "code",
      msg: '<CodeView> takes code="..." (or before/after) instead of JSX children.',
    },
  },
  Formula: {
    badProps: {
      latex: '<Formula> requires "tex", not "latex".',
      expression: '<Formula> requires "tex", not "expression".',
      formula: '<Formula> requires "tex", not "formula".',
      source: '<Formula> requires "tex", not "source".',
    },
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
      choices: '<Decision> requires "options", not "choices".',
      items: '<Decision> requires "options", not "items".',
      title: '<Decision> uses "label" for the prompt heading, not "title".',
      question:
        '<Decision> uses "label" for the prompt heading, not "question".',
      prompt: '<Decision> uses "label" for the prompt heading, not "prompt".',
      name: '<Decision> requires "id" (used as the feedback key), not "name".',
    },
  },
  Checklist: {
    badProps: {
      tasks: '<Checklist> requires "items", not "tasks".',
      options: '<Checklist> requires "items", not "options".',
      choices: '<Checklist> requires "items", not "choices".',
      title: '<Checklist> uses "label" for the heading, not "title".',
      name: '<Checklist> requires "id" (used as the feedback key), not "name".',
      defaultValue:
        '<Checklist> uses "defaultChecked" (string[]), not "defaultValue".',
    },
  },
  Sources: {
    badProps: {
      sources: '<Sources> requires "items", not "sources".',
    },
  },
  Steps: {
    badProps: {
      steps: '<Steps> requires "items", not "steps".',
    },
  },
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
    badProps: {
      sections: '<Accordion> requires "items", not "sections".',
    },
    childrenHint: {
      requiredProp: "items",
      msg: "<Accordion> takes items={[{ value, title, content }]} instead of JSX children.",
    },
  },
  Slider: {
    badProps: {
      onChange: '<Slider> uses "onValueChange", not "onChange".',
    },
  },
  Switch: {
    badProps: {
      onChange: '<Switch> uses "onCheckedChange", not "onChange".',
    },
  },
  Dialog: {
    badProps: {
      onClose: '<Dialog> uses "onOpenChange", not "onClose".',
    },
  },
  Popover: {
    badProps: {
      content:
        '<Popover> renders its popup from JSX children and takes "trigger", not "content".',
    },
  },
  Tooltip: {
    badProps: {
      text: '<Tooltip> requires "content", not "text".',
      label: '<Tooltip> requires "content", not "label".',
      title: '<Tooltip> requires "content", not "title".',
    },
  },
  Input: {
    badProps: {
      onValueChange:
        '<Input> uses standard React "onChange", not "onValueChange".',
      helperText: '<Input> uses "hint", not "helperText".',
      description: '<Input> uses "hint", not "description".',
    },
  },
  Textarea: {
    badProps: {
      onValueChange:
        '<Textarea> uses standard React "onChange", not "onValueChange".',
      helperText: '<Textarea> uses "hint", not "helperText".',
      description: '<Textarea> uses "hint", not "description".',
    },
  },
  Page: {
    badProps: {
      description: '<Page> uses "subtitle", not "description".',
    },
  },
  Card: {
    badProps: {
      description: '<Card> uses "subtitle", not "description".',
    },
  },
  Section: {
    badProps: {
      subtitle: '<Section> uses "description", not "subtitle".',
    },
  },
  Metric: {
    badProps: {
      title: '<Metric> uses "label", not "title".',
    },
  },
};

function parseImportedUiComponents(source: string): Map<string, string> {
  const map = new Map<string, string>();
  const re = new RegExp(UI_SPECIFIER_RE.source, "g");
  let match: RegExpExecArray | null;
  while ((match = re.exec(source)) !== null) {
    const body = match[1] ?? "";
    for (const raw of body.split(",")) {
      const cleaned = raw.replace(/^\s*type\s+/, "").trim();
      if (!cleaned) continue;
      const parts = cleaned.split(/\s+as\s+/);
      const imported = (parts[0] ?? "").trim();
      const local = (parts[1] ?? imported).trim();
      if (/^[A-Z]/.test(imported) && /^[A-Za-z_$][\w$]*$/.test(local)) {
        map.set(local, imported);
      }
    }
  }
  return map;
}

function skipJsComment(source: string, i: number): number | null {
  if (source[i] === "/" && source[i + 1] === "/") {
    const nl = source.indexOf("\n", i + 2);
    return nl === -1 ? source.length : nl + 1;
  }
  if (source[i] === "/" && source[i + 1] === "*") {
    const end = source.indexOf("*/", i + 2);
    return end === -1 ? source.length : end + 2;
  }
  return null;
}

function skipQuotedSpan(source: string, start: number, quote: string): number {
  let i = start + 1;
  while (i < source.length) {
    if (source[i] === "\\") {
      i += 2;
      continue;
    }
    if (source[i] === quote) return i + 1;
    i += 1;
  }
  return source.length;
}

function skipBracedSpan(source: string, start: number): number {
  let i = start + 1;
  let depth = 1;
  while (i < source.length && depth > 0) {
    const commentEnd = skipJsComment(source, i);
    if (commentEnd !== null) {
      i = commentEnd;
      continue;
    }
    const ch = source[i];
    if (ch === '"' || ch === "'" || ch === "`") {
      i = skipQuotedSpan(source, i, ch);
      continue;
    }
    if (ch === "{") depth += 1;
    else if (ch === "}") depth -= 1;
    i += 1;
  }
  return i;
}

function skipSpaces(source: string, start: number): number {
  let i = start;
  while (i < source.length && /\s/.test(source[i] ?? "")) i += 1;
  return i;
}

function readAttrValue(
  source: string,
  pos: number,
): {
  readonly stringValue: string | null;
  readonly exprText: string | null;
  readonly end: number;
} {
  const ch = source[pos];
  if (ch === '"' || ch === "'") {
    const end = skipQuotedSpan(source, pos, ch);
    return {
      stringValue: source.slice(pos + 1, end - 1),
      exprText: null,
      end,
    };
  }
  if (ch === "{") {
    const end = skipBracedSpan(source, pos);
    const expr = source.slice(pos + 1, end - 1).trim();
    const quoted = /^["']([^"'\\]*)["']$/.exec(expr);
    return {
      stringValue: quoted ? (quoted[1] ?? null) : null,
      exprText: expr,
      end,
    };
  }
  return { stringValue: null, exprText: null, end: pos };
}

function readTagAttrs(
  source: string,
  start: number,
): {
  readonly attrs: Map<string, ParsedAttr>;
  readonly selfClosing: boolean;
  readonly end: number;
} | null {
  const attrs = new Map<string, ParsedAttr>();
  let i = start;
  while (i < source.length) {
    i = skipSpaces(source, i);
    const ch = source[i];
    if (ch === "/" && source[i + 1] === ">") {
      return { attrs, selfClosing: true, end: i + 2 };
    }
    if (ch === ">") return { attrs, selfClosing: false, end: i + 1 };
    if (ch === "{") {
      i = skipBracedSpan(source, i);
      continue;
    }
    const nameMatch = /^[A-Za-z_$][\w$-]*/.exec(source.slice(i));
    if (!nameMatch) return null;
    const name = nameMatch[0];
    i = skipSpaces(source, i + name.length);
    if (source[i] !== "=") {
      attrs.set(name, { name, stringValue: null, exprText: null });
      continue;
    }
    i = skipSpaces(source, i + 1);
    const val = readAttrValue(source, i);
    attrs.set(name, {
      name,
      stringValue: val.stringValue,
      exprText: val.exprText,
    });
    i = val.end;
  }
  return null;
}

function hasNonEmptyJsxChildren(
  source: string,
  afterOpenTag: number,
  localName: string,
): boolean {
  const closeToken = `</${localName}>`;
  const closeIdx = source.indexOf(closeToken, afterOpenTag);
  if (closeIdx === -1) return false;
  return source.slice(afterOpenTag, closeIdx).trim().length > 0;
}

function matchUiTagHead(
  source: string,
  pos: number,
  imports: ReadonlyMap<string, string>,
): {
  readonly localName: string;
  readonly canonical: string;
  readonly afterName: number;
} | null {
  if (source[pos] !== "<") return null;
  const nameMatch = /^([A-Z][\w$]*)[\s/>]/.exec(source.slice(pos + 1));
  if (!nameMatch) return null;
  const localName = nameMatch[1] ?? "";
  const canonical = imports.get(localName);
  if (!canonical) return null;
  return { localName, canonical, afterName: pos + 1 + localName.length };
}

function findClosingTagEnd(
  source: string,
  afterOpenTag: number,
  localName: string,
): number {
  const closeToken = `</${localName}>`;
  const closeIdx = source.indexOf(closeToken, afterOpenTag);
  return closeIdx === -1 ? afterOpenTag : closeIdx + closeToken.length;
}

function tryReadUiTag(
  source: string,
  pos: number,
  imports: ReadonlyMap<string, string>,
): { readonly tag: ParsedTag; readonly end: number } | null {
  const head = matchUiTagHead(source, pos, imports);
  if (!head) return null;
  const parsed = readTagAttrs(source, head.afterName);
  if (!parsed) return null;
  const hasChildren =
    !parsed.selfClosing &&
    hasNonEmptyJsxChildren(source, parsed.end, head.localName);
  const closeEnd = parsed.selfClosing
    ? parsed.end
    : findClosingTagEnd(source, parsed.end, head.localName);
  return {
    tag: {
      canonical: head.canonical,
      localName: head.localName,
      attrs: parsed.attrs,
      hasChildren,
      closeEnd,
    },
    end: parsed.end,
  };
}

function scanUiJsxTags(
  source: string,
  imports: ReadonlyMap<string, string>,
): ParsedTag[] {
  const tags: ParsedTag[] = [];
  let i = 0;
  while (i < source.length) {
    const commentEnd = skipJsComment(source, i);
    if (commentEnd !== null) {
      i = commentEnd;
      continue;
    }
    const ch = source[i];
    if (ch === '"' || ch === "'" || ch === "`") {
      i = skipQuotedSpan(source, i, ch);
      continue;
    }
    const hit = tryReadUiTag(source, i, imports);
    if (hit) {
      tags.push(hit.tag);
      i = hit.end;
      continue;
    }
    i += 1;
  }
  return tags;
}

type AddWarning = (key: string, msg: string) => void;

function checkDataTableCols(tag: ParsedTag, add: AddWarning): void {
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
}

function checkCodeViewDiffPair(tag: ParsedTag, add: AddWarning): void {
  if (tag.attrs.has("before") !== tag.attrs.has("after")) {
    add(
      "ui-codeview-diff-pair",
      '<CodeView> diff mode requires both "before" and "after" props together.',
    );
  }
}

function checkFormulaSpecial(tag: ParsedTag, add: AddWarning): void {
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
}

function checkSliderSpecial(tag: ParsedTag, add: AddWarning): void {
  for (const prop of ["value", "defaultValue"] as const) {
    const expr = tag.attrs.get(prop)?.exprText ?? "";
    if (/^-?\d+(?:\.\d+)?$/.test(expr)) {
      add(
        `ui-slider-scalar:${prop}`,
        `<Slider> "${prop}" expects a number array (for example ${prop}={[${expr}]}), not a scalar number.`,
      );
    }
  }
}

function checkSelectSpecial(tag: ParsedTag, add: AddWarning): void {
  const optsExpr = tag.attrs.get("options")?.exprText ?? "";
  if (/value\s*:\s*["']["']/.test(optsExpr)) {
    add(
      "ui-select-empty-value",
      '<Select> option values must be non-empty strings (Radix Select throws on value="").',
    );
  }
}

const SPECIAL_CHECKS: Readonly<
  Record<string, (tag: ParsedTag, add: AddWarning) => void>
> = {
  DataTable: checkDataTableCols,
  CodeView: checkCodeViewDiffPair,
  Formula: checkFormulaSpecial,
  Slider: checkSliderSpecial,
  Select: checkSelectSpecial,
};

function checkEnumValue(opts: {
  readonly tag: ParsedTag;
  readonly prop: string;
  readonly allowed: ReadonlySet<string> | undefined;
  readonly add: AddWarning;
}): void {
  const { tag, prop, allowed, add } = opts;
  if (!allowed) return;
  const val = tag.attrs.get(prop)?.stringValue;
  if (val && !allowed.has(val)) {
    const list = [...allowed].map((v) => `"${v}"`).join(" | ");
    const hint =
      tag.canonical === "Button" && prop === "variant" && val === "danger"
        ? ' Use variant="destructive" instead.'
        : "";
    add(
      `ui-enum:${tag.canonical}:${prop}:${val}`,
      `<${tag.canonical}> ${prop}="${val}" is not a valid value (expected ${list}).${hint}`,
    );
  }
}

function checkTag(tag: ParsedTag, add: AddWarning): void {
  if (tag.attrs.has("class")) {
    add(
      `ui-class-prop:${tag.canonical}`,
      `<${tag.canonical}> ignores "class" (use "className" instead).`,
    );
  }
  const rule = UI_PROP_RULES[tag.canonical];
  if (!rule) return;

  if (rule.badProps) {
    for (const [bad, msg] of Object.entries(rule.badProps)) {
      if (tag.attrs.has(bad)) {
        add(`ui-bad-prop:${tag.canonical}:${bad}`, msg);
      }
    }
  }
  if (
    rule.childrenHint &&
    tag.hasChildren &&
    !tag.attrs.has(rule.childrenHint.requiredProp)
  ) {
    add(`ui-children:${tag.canonical}`, rule.childrenHint.msg);
  }
  checkEnumValue({ tag, prop: "tone", allowed: rule.allowedTones, add });
  checkEnumValue({ tag, prop: "variant", allowed: rule.allowedVariants, add });
  checkEnumValue({ tag, prop: "size", allowed: rule.allowedSizes, add });
  SPECIAL_CHECKS[tag.canonical]?.(tag, add);
}

function skipWsAndJsxComments(source: string, start: number): number {
  let i = skipSpaces(source, start);
  while (i < source.length) {
    if (source.startsWith("{/*", i)) {
      const end = source.indexOf("*/}", i + 3);
      if (end === -1) return source.length;
      i = skipSpaces(source, end + 3);
      continue;
    }
    break;
  }
  return i;
}

function matchTagNameAt(source: string, pos: number): string | null {
  if (source[pos] !== "<") return null;
  const match = /^([A-Za-z][\w$]*)[\s/>]/.exec(source.slice(pos + 1));
  return match?.[1] ?? null;
}

function skipOptionalClosingWrapper(source: string, pos: number): number {
  const match = /^<\/(?:div|span|header|p|section)\s*>/i.exec(
    source.slice(pos),
  );
  return match ? skipWsAndJsxComments(source, pos + match[0].length) : pos;
}

function collectLocalAliases(
  imports: ReadonlyMap<string, string>,
  canonical: string,
): Set<string> {
  const locals = new Set<string>();
  for (const [local, target] of imports) {
    if (target === canonical) locals.add(local);
  }
  return locals;
}

function isHeadingTarget(
  tagName: string | null,
  pageLocals: ReadonlySet<string>,
): boolean {
  return (
    tagName === "h1" ||
    tagName === "h2" ||
    (tagName !== null && pageLocals.has(tagName))
  );
}

function checkStackedBadgeStrips(opts: {
  readonly source: string;
  readonly tags: readonly ParsedTag[];
  readonly imports: ReadonlyMap<string, string>;
  readonly add: AddWarning;
}): void {
  const { source, tags, imports, add } = opts;
  const badgeLocals = collectLocalAliases(imports, "Badge");
  if (badgeLocals.size === 0) return;
  const pageLocals = collectLocalAliases(imports, "Page");

  for (const tag of tags) {
    if (tag.canonical !== "Badge") continue;
    const nextPos = skipWsAndJsxComments(source, tag.closeEnd);
    const nextTag = matchTagNameAt(source, nextPos);
    if (nextTag && badgeLocals.has(nextTag)) {
      add(
        "ui-badge-strip",
        "Avoid stacking consecutive <Badge> pill strips (use plain metadata text, <Metric>, or a single meaningful status indicator instead).",
      );
      continue;
    }
    const afterWrap = skipOptionalClosingWrapper(source, nextPos);
    if (isHeadingTarget(matchTagNameAt(source, afterWrap), pageLocals)) {
      add(
        "ui-badge-above-heading",
        'Avoid placing decorative <Badge> pills directly above a page or section heading (use <Page subtitle="..."> or lead prose instead).',
      );
    }
  }
}

export function collectUiPropErrors(source: string): string[] {
  const imports = parseImportedUiComponents(source);
  if (imports.size === 0) return [];
  const tags = scanUiJsxTags(source, imports);
  const errors = new Map<string, string>();
  const add = (key: string, msg: string): void => {
    if (!errors.has(key)) errors.set(key, msg);
  };
  for (const tag of tags) {
    checkTag(tag, add);
  }
  return [...errors.values()];
}

export function validateTsxUiProps(source: string): void {
  const errors = collectUiPropErrors(source);
  if (errors.length === 0) return;
  if (errors.length === 1) {
    throw new Error(`Invalid @/ui prop: ${errors[0]}`);
  }
  throw new Error(`Invalid @/ui props:\n- ${errors.join("\n- ")}`);
}

export function collectUiPropWarnings(source: string): string[] {
  const imports = parseImportedUiComponents(source);
  if (imports.size === 0) return [];
  const tags = scanUiJsxTags(source, imports);
  const warnings = new Map<string, string>();
  const add = (key: string, msg: string): void => {
    if (!warnings.has(key)) warnings.set(key, msg);
  };
  checkStackedBadgeStrips({ source, tags, imports, add });
  return [...warnings.values()];
}
